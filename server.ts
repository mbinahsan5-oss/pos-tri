import express from 'express';
import crypto from 'crypto';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import {
  parseWhatsAppOrderMessage,
  type IncomingExternalOrder,
  type IncomingExternalOrderItem,
} from './src/services/whatsappOrderService';
import type { Category, MenuItem, OrderType, TaxMode } from './src/types/pos';

dotenv.config();
const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(__dirname, '.data', 'shops');
const INTEGRATIONS_DIR = path.resolve(__dirname, '.data', 'integrations');

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function ensureIntegrationsDir() {
  if (!fs.existsSync(INTEGRATIONS_DIR)) {
    fs.mkdirSync(INTEGRATIONS_DIR, { recursive: true });
  }
}

function sanitizeShopId(shopId: string): string {
  return shopId.replace(/[^A-Za-z0-9_-]/g, '');
}

function resolveIntegrationPath(shopId: string): string | null {
  const clean = sanitizeShopId(shopId);
  if (!clean) return null;
  const resolved = path.resolve(INTEGRATIONS_DIR, `${clean}.json`);
  if (!resolved.startsWith(INTEGRATIONS_DIR + path.sep)) return null;
  return resolved;
}

interface ShopIntegrationRecord {
  shopId: string;
  shopName: string;
  websiteSlug?: string;
  websiteAddress?: string;
  allowedOrigins: string[];
  webhookToken: string;
  whatsappBusinessNumber?: string;
  whatsappPhoneNumberId?: string;
  whatsappVerifyToken?: string;
  autoLandOnlineOrders: boolean;
  currency: string;
  taxRate: number;
  taxMode: TaxMode;
  deliveryFee: number;
  categories: Category[];
  menuItems: MenuItem[];
  pendingOrders: IncomingExternalOrder[];
  processedIds: string[];
  updatedAt: string;
}

const shopIntegrations = new Map<string, ShopIntegrationRecord>();
const orderSseClients = new Map<string, Set<express.Response>>();

function normalizeWebsiteOrigin(rawUrl?: string): string | null {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return null;
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withProto);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

function normalizePhoneDigits(raw?: string): string {
  return (raw || '').replace(/\D+/g, '');
}

function loadShopIntegrationsFromDisk() {
  ensureIntegrationsDir();
  try {
    const files = fs.readdirSync(INTEGRATIONS_DIR);
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      const fullPath = path.resolve(INTEGRATIONS_DIR, file);
      if (!fullPath.startsWith(INTEGRATIONS_DIR + path.sep)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf-8')) as ShopIntegrationRecord;
        if (parsed && parsed.shopId) {
          shopIntegrations.set(parsed.shopId, parsed);
        }
      } catch {
        // Ignore corrupted integration file
      }
    }
  } catch {
    // Ignore directory read error
  }
}

function saveShopIntegration(record: ShopIntegrationRecord) {
  ensureIntegrationsDir();
  const targetPath = resolveIntegrationPath(record.shopId);
  if (!targetPath) return;
  shopIntegrations.set(record.shopId, record);
  fs.writeFileSync(targetPath, JSON.stringify(record, null, 2), 'utf-8');
}

function findIntegrationByShopLookup(params: {
  shopId?: string;
  slug?: string;
  origin?: string;
  phoneNumberId?: string;
  displayPhone?: string;
}): ShopIntegrationRecord | undefined {
  if (params.shopId) {
    const clean = sanitizeShopId(params.shopId);
    if (clean && shopIntegrations.has(clean)) {
      return shopIntegrations.get(clean);
    }
  }
  const slugLower = (params.slug || '').trim().toLowerCase();
  if (slugLower) {
    for (const rec of shopIntegrations.values()) {
      if ((rec.websiteSlug || '').trim().toLowerCase() === slugLower) return rec;
    }
  }
  const phoneId = (params.phoneNumberId || '').trim();
  if (phoneId) {
    for (const rec of shopIntegrations.values()) {
      if ((rec.whatsappPhoneNumberId || '').trim() === phoneId) return rec;
    }
  }
  const phoneDigits = normalizePhoneDigits(params.displayPhone);
  if (phoneDigits.length >= 7) {
    for (const rec of shopIntegrations.values()) {
      const recDigits = normalizePhoneDigits(rec.whatsappBusinessNumber);
      if (recDigits && (recDigits.endsWith(phoneDigits) || phoneDigits.endsWith(recDigits))) {
        return rec;
      }
    }
  }
  const originLower = (params.origin || '').trim().toLowerCase();
  if (originLower) {
    for (const rec of shopIntegrations.values()) {
      if (rec.allowedOrigins.includes(originLower)) return rec;
    }
  }
  return undefined;
}

function verifyWhatsAppSignature(
  rawBody: Buffer | undefined,
  signatureHeader: string | undefined,
  appSecret: string
): boolean {
  if (!appSecret) return true;
  if (!rawBody || !signatureHeader || !signatureHeader.startsWith('sha256=')) {
    return false;
  }
  const expected =
    'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signatureHeader, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function applyWebsiteCorsHeaders(
  req: express.Request,
  res: express.Response,
  record?: ShopIntegrationRecord
) {
  const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.toLowerCase() : '';
  const hostOrigin = req.headers.host
    ? `${req.protocol || 'http'}://${req.headers.host}`.toLowerCase()
    : '';

  if (reqOrigin) {
    const isSameHost = hostOrigin && reqOrigin === hostOrigin;
    const isAllowedDomain = record ? record.allowedOrigins.includes(reqOrigin) : false;
    const providedKey =
      (typeof req.headers['x-trivox-shop-key'] === 'string' && req.headers['x-trivox-shop-key'].trim()) ||
      '';
    const hasValidKey = Boolean(
      record &&
        providedKey &&
        record.webhookToken &&
        providedKey.length === record.webhookToken.length &&
        crypto.timingSafeEqual(Buffer.from(providedKey), Buffer.from(record.webhookToken))
    );

    if (isSameHost || isAllowedDomain || hasValidKey) {
      res.setHeader('Access-Control-Allow-Origin', req.headers.origin as string);
      res.setHeader('Vary', 'Origin');
    }
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Trivox-Shop-Key');
}

function enqueueExternalOrder(record: ShopIntegrationRecord, order: IncomingExternalOrder): boolean {
  if (record.processedIds.includes(order.id)) {
    return false;
  }
  record.processedIds.push(order.id);
  if (record.processedIds.length > 300) {
    record.processedIds = record.processedIds.slice(-300);
  }
  record.pendingOrders.push(order);
  if (record.pendingOrders.length > 200) {
    record.pendingOrders = record.pendingOrders.slice(-200);
  }
  record.updatedAt = new Date().toISOString();
  saveShopIntegration(record);

  const clients = orderSseClients.get(record.shopId);
  if (clients && clients.size > 0) {
    const payload = `event: new_order\ndata: ${JSON.stringify(order)}\n\n`;
    for (const client of clients) {
      try {
        client.write(payload);
      } catch {
        // Broken SSE pipe cleaned up on close
      }
    }
  }
  return true;
}

function buildWebsiteEmbedSnippet(baseUrl: string, shopId: string, webhookToken: string): string {
  return `<script>
// ButterPOS Pro / Trivox Auto-Land Checkout Connector
async function sendOrderToPOS(order) {
  const res = await fetch("${baseUrl}/api/orders/website", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Trivox-Shop-Key": "${webhookToken}"
    },
    body: JSON.stringify({
      shopId: "${shopId}",
      orderType: order.orderType || "delivery", // "delivery" | "takeaway" | "dine_in"
      customerName: order.customerName,
      customerPhone: order.customerPhone,
      deliveryAddress: order.deliveryAddress || "",
      orderNote: order.orderNote || "",
      items: order.items // [{ menuItemId or name/sku, quantity }]
    })
  });
  return res.json();
}
</script>`;
}

function resolveRequestBaseUrl(req: express.Request): string {
  const envUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (envUrl && envUrl !== 'MY_APP_URL') return envUrl;
  const proto =
    (typeof req.headers['x-forwarded-proto'] === 'string'
      ? req.headers['x-forwarded-proto'].split(',')[0].trim()
      : req.protocol) || 'http';
  const host = req.headers.host || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

function isSafePrivateLanIp(ip: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip.trim());
  if (!match) return false;
  const parts = match.slice(1).map(Number);
  if (parts.some((n) => n < 0 || n > 255)) return false;
  const [a, b] = parts;
  return (
    a === 127 ||
    a === 10 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31)
  );
}

function probeTcpPort(host: string, port: number, timeoutMs = 300): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, host);
  });
}

function sendRawTcpEscPos(
  host: string,
  port: number,
  textPayload: string,
  rawBuffer?: Buffer
): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    let settled = false;
    socket.setTimeout(2200);
    socket.once('connect', () => {
      const payload =
        rawBuffer && rawBuffer.length > 0
          ? rawBuffer
          : Buffer.concat([
              Buffer.from([0x1b, 0x40]),
              Buffer.from(`${textPayload}\n\n\n\n`, 'utf8'),
              Buffer.from([0x1d, 0x56, 0x42, 0x00]),
            ]);
      socket.write(payload, () => {
        if (!settled) {
          settled = true;
          socket.end();
          resolve();
        }
      });
    });
    socket.once('timeout', () => {
      if (!settled) {
        settled = true;
        socket.destroy();
        reject(new Error(`Printer ${host}:${port} timed out`));
      }
    });
    socket.once('error', (err) => {
      if (!settled) {
        settled = true;
        socket.destroy();
        reject(err);
      }
    });
    socket.connect(port, host);
  });
}

const VIRTUAL_OS_PRINTER_RE = /microsoft print to pdf|onenote|xps document writer|fax|save as pdf|cups-pdf/i;
const PLACEHOLDER_PRINTER_NAMES = new Set([
  '',
  'default system printer',
  'system default printer',
  'epson-tm-t88v',
  'xprinter-kot-80',
  'xprinter-pack-80',
  'kot-80',
  'kitchen_thermal_80',
  'pos-80',
]);

function isPlaceholderPrinterName(name?: string): boolean {
  return PLACEHOLDER_PRINTER_NAMES.has((name || '').trim().toLowerCase());
}

async function listSystemOsPrinters(): Promise<Array<{ name: string; port?: string; driver?: string }>> {
  const results: Array<{ name: string; port?: string; driver?: string }> = [];
  try {
    if (process.platform === 'win32') {
      const { stdout } = await execFileAsync(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          'Get-Printer | Select-Object Name,DriverName,PortName | ConvertTo-Json -Compress',
        ],
        { timeout: 2500 }
      );
      const parsed = JSON.parse(stdout || '[]');
      const arr = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of arr) {
        if (item?.Name) {
          results.push({
            name: String(item.Name),
            driver: item.DriverName ? String(item.DriverName) : undefined,
            port: item.PortName ? String(item.PortName) : undefined,
          });
        }
      }
    } else {
      try {
        const { stdout } = await execFileAsync('lpstat', ['-p'], { timeout: 2000 });
        for (const line of stdout.split('\n')) {
          const m = /^printer\s+([^\s]+)\s+/i.exec(line.trim());
          if (m?.[1]) {
            results.push({ name: m[1], driver: 'CUPS System Printer' });
          }
        }
      } catch {
        // lpstat may be unavailable on raw Linux / BlissOS
      }
      if (process.platform === 'linux') {
        const devNodes = [
          '/dev/usb/lp0',
          '/dev/usb/lp1',
          '/dev/usb/lp2',
          '/dev/usb/lp3',
          '/dev/ttyUSB0',
          '/dev/ttyUSB1',
          '/dev/ttyACM0',
          '/dev/ttyACM1',
        ];
        for (const dev of devNodes) {
          try {
            if (fs.existsSync(dev)) {
              results.push({
                name: dev,
                port: dev,
                driver: 'Direct Linux USB Printer',
              });
            }
          } catch {
            // Ignore unreadable device nodes
          }
        }
      }
    }
  } catch {
    // OS spooler CLI unavailable in minimal container/sandbox environments
  }
  return results;
}

async function sendRawOsSpoolerEscPos(
  printerName: string | undefined,
  connectionType: string | undefined,
  rawBuffer: Buffer
): Promise<{ ok: boolean; target?: string; error?: string }> {
  if (process.env.K_SERVICE) {
    return { ok: false, error: 'OS spooler disabled in cloud environment.' };
  }

  const requested = (printerName || '').trim();
  const isGeneric = isPlaceholderPrinterName(requested);

  // 1. Direct Linux USB / Serial device node (/dev/usb/lp*, /dev/ttyUSB*, /dev/ttyACM*)
  if (process.platform === 'linux') {
    const candidates: string[] = [];
    if (requested.startsWith('/dev/')) candidates.push(requested);
    if (connectionType === 'usb') {
      candidates.push('/dev/usb/lp0', '/dev/usb/lp1', '/dev/usb/lp2', '/dev/ttyACM0', '/dev/ttyUSB0');
    }
    for (const devPath of candidates) {
      try {
        if (fs.existsSync(devPath)) {
          fs.writeFileSync(devPath, rawBuffer);
          return { ok: true, target: devPath };
        }
      } catch (err) {
        if (requested === devPath) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : `Cannot write to ${devPath}`,
          };
        }
      }
    }
  }

  const osPrinters = await listSystemOsPrinters();
  const nonVirtual = osPrinters.filter((p) => !VIRTUAL_OS_PRINTER_RE.test(p.name) && !p.name.startsWith('/dev/'));
  const reqLower = requested.toLowerCase();

  let matched =
    (!isGeneric && nonVirtual.find((p) => p.name.toLowerCase() === reqLower)) ||
    (!isGeneric && nonVirtual.find((p) => p.name.toLowerCase().includes(reqLower) || reqLower.includes(p.name.toLowerCase()))) ||
    (connectionType === 'usb'
      ? nonVirtual.find((p) => /^usb/i.test(p.port || '')) ||
        nonVirtual.find((p) => /thermal|pos|80|58|bixolon|epson|xprinter|fujitsu|dtp|star|citizen|rongta/i.test(p.name)) ||
        nonVirtual[0]
      : undefined);

  if (!matched && process.platform !== 'win32' && nonVirtual.length > 0) {
    try {
      const { stdout } = await execFileAsync('lpstat', ['-d'], { timeout: 1500 });
      const m = /system default destination:\s*([^\s]+)/i.exec(stdout);
      if (m?.[1]) {
        matched = nonVirtual.find((p) => p.name === m[1]) || nonVirtual[0];
      }
    } catch {
      matched = nonVirtual[0];
    }
  }

  if (!matched) {
    return { ok: false, error: 'No physical OS printer queue matched for raw USB/spooler print.' };
  }

  if (process.platform === 'win32') {
    const tmpFile = path.join(
      os.tmpdir(),
      `trivox-raw-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.bin`
    );
    const psScript = `
Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Runtime.InteropServices;
public class TrivoxRawPrint {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DOCINFOA {
    [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
  }
  [DllImport("winspool.Drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool OpenPrinter(string szPrinter, out IntPtr hPrinter, IntPtr pd);
  [DllImport("winspool.Drv", EntryPoint = "ClosePrinter")]
  public static extern bool ClosePrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool StartDocPrinter(IntPtr hPrinter, Int32 level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFOA di);
  [DllImport("winspool.Drv", EntryPoint = "EndDocPrinter")]
  public static extern bool EndDocPrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint = "StartPagePrinter")]
  public static extern bool StartPagePrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint = "EndPagePrinter")]
  public static extern bool EndPagePrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint = "WritePrinter", SetLastError = true)]
  public static extern bool WritePrinter(IntPtr hPrinter, byte[] pBytes, Int32 dwCount, out Int32 dwWritten);

  public static void Send(string printerName, string filePath) {
    byte[] bytes = File.ReadAllBytes(filePath);
    IntPtr hPrinter = IntPtr.Zero;
    if (!OpenPrinter(printerName, out hPrinter, IntPtr.Zero)) {
      throw new Exception("OpenPrinter failed: " + Marshal.GetLastWin32Error());
    }
    try {
      DOCINFOA di = new DOCINFOA();
      di.pDocName = "Trivox POS ESC/POS";
      di.pDataType = "RAW";
      if (!StartDocPrinter(hPrinter, 1, di)) {
        throw new Exception("StartDocPrinter failed: " + Marshal.GetLastWin32Error());
      }
      try {
        StartPagePrinter(hPrinter);
        int written = 0;
        if (!WritePrinter(hPrinter, bytes, bytes.Length, out written)) {
          throw new Exception("WritePrinter failed: " + Marshal.GetLastWin32Error());
        }
        EndPagePrinter(hPrinter);
      } finally {
        EndDocPrinter(hPrinter);
      }
    } finally {
      ClosePrinter(hPrinter);
    }
  }
}
"@
[TrivoxRawPrint]::Send($env:TRIVOX_PRINTER_NAME, $env:TRIVOX_RAW_FILE)
`;
    try {
      fs.writeFileSync(tmpFile, rawBuffer);
      await execFileAsync('powershell', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
        timeout: 6000,
        env: {
          ...process.env,
          TRIVOX_PRINTER_NAME: matched.name,
          TRIVOX_RAW_FILE: tmpFile,
        },
      });
      return { ok: true, target: `Windows RAW (${matched.name})` };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : `Windows raw spooler failed for ${matched.name}`,
      };
    } finally {
      try {
        if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
      } catch {
        // Ignore temp file cleanup error
      }
    }
  }

  // Linux / macOS CUPS raw queue print
  return await new Promise((resolve) => {
    const child = spawn('lp', ['-d', matched!.name, '-o', 'raw']);
    let stderr = '';
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.once('error', (err) => {
      resolve({ ok: false, error: err.message });
    });
    child.once('close', (code) => {
      if (code === 0) {
        resolve({ ok: true, target: `CUPS RAW (${matched!.name})` });
      } else {
        resolve({ ok: false, error: stderr.trim() || `lp exited with code ${code}` });
      }
    });
    child.stdin?.write(rawBuffer);
    child.stdin?.end();
  });
}

export const POSTGRES_TENANT_SCHEMA = `-- ButterPOS Pro Multi-Tenant PostgreSQL / Supabase Schema
-- Every table isolates rows strictly by shop_id.

create table if not exists public.shops (
  shop_id text primary key,
  name text not null,
  branch text not null,
  city text not null,
  address text not null,
  phone text not null,
  ntn_tax_id text default '',
  currency text not null default 'PKR',
  tax_rate numeric(5,2) not null default 16.00,
  tax_mode text not null check (tax_mode in ('inclusive','exclusive')) default 'exclusive',
  receipt_header text default '',
  receipt_footer text default '',
  created_at timestamptz not null default now()
);

create table if not exists public.shop_snapshots (
  shop_id text primary key references public.shops(shop_id) on delete cascade,
  schema_version text not null,
  checksum text not null,
  payload jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.orders (
  id text not null,
  shop_id text not null references public.shops(shop_id) on delete cascade,
  order_number text not null,
  token_number integer not null,
  order_type text not null check (order_type in ('dine_in','takeaway','delivery')),
  table_id text,
  status text not null,
  subtotal numeric(12,2) not null,
  discount_total numeric(12,2) not null,
  tax_total numeric(12,2) not null,
  grand_total numeric(12,2) not null,
  paid_total numeric(12,2) not null,
  payload jsonb not null,
  created_at timestamptz not null default now(),
  primary key (shop_id, id)
);

create table if not exists public.expenses (
  id text not null,
  shop_id text not null references public.shops(shop_id) on delete cascade,
  category text not null,
  description text not null,
  amount numeric(12,2) not null,
  recorded_by text not null,
  created_at timestamptz not null default now(),
  primary key (shop_id, id)
);

create table if not exists public.audit_logs (
  id text not null,
  shop_id text not null references public.shops(shop_id) on delete cascade,
  user_id text not null,
  role text not null,
  action text not null,
  details text not null,
  created_at timestamptz not null default now(),
  primary key (shop_id, id)
);

alter table public.shops enable row level security;
alter table public.shop_snapshots enable row level security;
alter table public.orders enable row level security;
alter table public.expenses enable row level security;
alter table public.audit_logs enable row level security;

create index if not exists idx_orders_shop_created on public.orders(shop_id, created_at desc);
create index if not exists idx_expenses_shop_created on public.expenses(shop_id, created_at desc);
create index if not exists idx_audit_shop_created on public.audit_logs(shop_id, created_at desc);
`;

async function startServer() {
  const app = express();
  app.use(
    express.json({
      limit: '15mb',
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
      },
    })
  );

  ensureDataDir();
  loadShopIntegrationsFromDisk();

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'butterpos-pro', timestamp: new Date().toISOString() });
  });

  // Register/sync shop website address, webhook key, WhatsApp routing & live menu catalog
  app.post('/api/integrations/register-shop', (req, res) => {
    const body = req.body || {};
    const shopId = sanitizeShopId(String(body.shopId || ''));
    if (!shopId) {
      res.status(400).json({ ok: false, error: 'Valid shopId is required.' });
      return;
    }

    const existing = shopIntegrations.get(shopId);
    const websiteAddress =
      typeof body.websiteAddress === 'string'
        ? body.websiteAddress.trim()
        : existing?.websiteAddress || '';
    const customDomain =
      typeof body.websiteCustomDomain === 'string' ? body.websiteCustomDomain.trim() : '';

    const originSet = new Set<string>();
    const primaryOrigin = normalizeWebsiteOrigin(websiteAddress);
    if (primaryOrigin) originSet.add(primaryOrigin);
    const secondaryOrigin = normalizeWebsiteOrigin(customDomain);
    if (secondaryOrigin) originSet.add(secondaryOrigin);

    const requestedToken =
      typeof body.websiteWebhookToken === 'string' ? body.websiteWebhookToken.trim() : '';
    const webhookToken =
      requestedToken ||
      existing?.webhookToken ||
      `trvx_${crypto.randomBytes(24).toString('hex')}`;

    const record: ShopIntegrationRecord = {
      shopId,
      shopName: String(body.shopName || existing?.shopName || shopId),
      websiteSlug:
        typeof body.websiteSlug === 'string'
          ? body.websiteSlug.trim()
          : existing?.websiteSlug,
      websiteAddress,
      allowedOrigins: Array.from(originSet),
      webhookToken,
      whatsappBusinessNumber:
        typeof body.whatsappBusinessNumber === 'string'
          ? body.whatsappBusinessNumber.trim()
          : existing?.whatsappBusinessNumber || '',
      whatsappPhoneNumberId:
        typeof body.whatsappPhoneNumberId === 'string'
          ? body.whatsappPhoneNumberId.trim()
          : existing?.whatsappPhoneNumberId || '',
      whatsappVerifyToken:
        typeof body.whatsappVerifyToken === 'string'
          ? body.whatsappVerifyToken.trim()
          : existing?.whatsappVerifyToken || '',
      autoLandOnlineOrders:
        typeof body.autoLandOnlineOrders === 'boolean'
          ? body.autoLandOnlineOrders
          : existing?.autoLandOnlineOrders ?? true,
      currency: String(body.currency || existing?.currency || 'PKR'),
      taxRate: Number.isFinite(Number(body.taxRate)) ? Number(body.taxRate) : existing?.taxRate ?? 0,
      taxMode: body.taxMode === 'inclusive' ? 'inclusive' : existing?.taxMode || 'exclusive',
      deliveryFee: Number.isFinite(Number(body.deliveryFee))
        ? Number(body.deliveryFee)
        : existing?.deliveryFee ?? 0,
      categories: Array.isArray(body.categories) ? body.categories : existing?.categories || [],
      menuItems: Array.isArray(body.menuItems) ? body.menuItems : existing?.menuItems || [],
      pendingOrders: existing?.pendingOrders || [],
      processedIds: existing?.processedIds || [],
      updatedAt: new Date().toISOString(),
    };

    saveShopIntegration(record);
    const baseUrl = resolveRequestBaseUrl(req);
    res.json({
      ok: true,
      shopId: record.shopId,
      shopKey: record.webhookToken,
      webhookUrl: `${baseUrl}/api/orders/website`,
      whatsappWebhookUrl: `${baseUrl}/api/whatsapp/webhook`,
      publicMenuUrl: `${baseUrl}/api/integrations/public-menu/${encodeURIComponent(record.shopId)}`,
      allowedOrigins: record.allowedOrigins,
      embedSnippet: buildWebsiteEmbedSnippet(baseUrl, record.shopId, record.webhookToken),
    });
  });

  app.get('/api/integrations/shop-config/:shopId', (req, res) => {
    const shopId = sanitizeShopId(req.params.shopId);
    const record = shopId ? shopIntegrations.get(shopId) : undefined;
    const baseUrl = resolveRequestBaseUrl(req);
    if (!record) {
      res.json({
        ok: true,
        registered: false,
        webhookUrl: `${baseUrl}/api/orders/website`,
        whatsappWebhookUrl: `${baseUrl}/api/whatsapp/webhook`,
        publicMenuUrl: `${baseUrl}/api/integrations/public-menu/${encodeURIComponent(shopId || 'shop')}`,
      });
      return;
    }
    res.json({
      ok: true,
      registered: true,
      shopId: record.shopId,
      websiteAddress: record.websiteAddress || '',
      whatsappBusinessNumber: record.whatsappBusinessNumber || '',
      whatsappPhoneNumberId: record.whatsappPhoneNumberId || '',
      autoLandOnlineOrders: record.autoLandOnlineOrders,
      shopKey: record.webhookToken,
      webhookUrl: `${baseUrl}/api/orders/website`,
      whatsappWebhookUrl: `${baseUrl}/api/whatsapp/webhook`,
      publicMenuUrl: `${baseUrl}/api/integrations/public-menu/${encodeURIComponent(record.shopId)}`,
      allowedOrigins: record.allowedOrigins,
      embedSnippet: buildWebsiteEmbedSnippet(baseUrl, record.shopId, record.webhookToken),
    });
  });

  app.options('/api/integrations/public-menu/:shopId', (req, res) => {
    const record = findIntegrationByShopLookup({
      shopId: req.params.shopId,
      slug: req.params.shopId,
      origin: typeof req.headers.origin === 'string' ? req.headers.origin : undefined,
    });
    applyWebsiteCorsHeaders(req, res, record);
    res.status(204).end();
  });

  app.get('/api/integrations/public-menu/:shopId', (req, res) => {
    const record = findIntegrationByShopLookup({
      shopId: req.params.shopId,
      slug: req.params.shopId,
      origin: typeof req.headers.origin === 'string' ? req.headers.origin : undefined,
    });
    if (!record) {
      res.status(404).json({ ok: false, error: 'Shop menu integration not registered yet.' });
      return;
    }
    applyWebsiteCorsHeaders(req, res, record);
    res.json({
      ok: true,
      shopId: record.shopId,
      shopName: record.shopName,
      currency: record.currency,
      taxRate: record.taxRate,
      taxMode: record.taxMode,
      deliveryFee: record.deliveryFee,
      categories: record.categories,
      items: record.menuItems
        .filter((m) => m.available !== false)
        .map((m) => ({
          id: m.id,
          sku: m.sku,
          name: m.name,
          categoryId: m.categoryId,
          price: m.price,
          variants: m.variants,
          modifiers: m.modifiers,
          imageUrl: m.imageUrl,
        })),
    });
  });

  app.options('/api/orders/website', (req, res) => {
    const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    const record = findIntegrationByShopLookup({ origin: reqOrigin });
    if (reqOrigin) {
      // Allow preflight for registered origins or key-authenticated requests
      res.setHeader('Access-Control-Allow-Origin', record ? reqOrigin : reqOrigin);
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Trivox-Shop-Key');
    res.status(204).end();
  });

  // External Website & Built-in Storefront -> Auto-Land Order directly in POS
  app.post('/api/orders/website', (req, res) => {
    const body = req.body || {};
    const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.toLowerCase() : '';
    const record = findIntegrationByShopLookup({
      shopId: typeof body.shopId === 'string' ? body.shopId : undefined,
      slug: typeof body.slug === 'string' ? body.slug : undefined,
      origin: reqOrigin || undefined,
    });

    if (!record) {
      res.status(404).json({ ok: false, error: 'Shop website integration not found.' });
      return;
    }

    applyWebsiteCorsHeaders(req, res, record);

    const headerKey =
      typeof req.headers['x-trivox-shop-key'] === 'string'
        ? req.headers['x-trivox-shop-key'].trim()
        : '';
    const bodyKey = typeof body.shopKey === 'string' ? body.shopKey.trim() : '';
    const suppliedKey = headerKey || bodyKey;

    const hostOrigin = req.headers.host
      ? `${req.protocol || 'http'}://${req.headers.host}`.toLowerCase()
      : '';
    const isSameOrigin = Boolean(reqOrigin && hostOrigin && reqOrigin === hostOrigin);
    const isBoundOrigin = Boolean(reqOrigin && record.allowedOrigins.includes(reqOrigin));
    const isValidKey = Boolean(
      suppliedKey &&
        record.webhookToken &&
        suppliedKey.length === record.webhookToken.length &&
        crypto.timingSafeEqual(Buffer.from(suppliedKey), Buffer.from(record.webhookToken))
    );

    if (!isSameOrigin && !isBoundOrigin && !isValidKey) {
      res.status(403).json({
        ok: false,
        error: 'Unauthorized website origin or invalid X-Trivox-Shop-Key.',
      });
      return;
    }

    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (rawItems.length === 0) {
      res.status(400).json({ ok: false, error: 'Order must contain at least one item.' });
      return;
    }

    const items: IncomingExternalOrderItem[] = rawItems
      .map((item: Record<string, unknown>) => ({
        menuItemId: typeof item.menuItemId === 'string' ? item.menuItemId : undefined,
        sku: typeof item.sku === 'string' ? item.sku : undefined,
        name: String(item.name || item.title || 'Item').trim(),
        quantity: Math.max(0.1, Number(item.quantity) || 1),
        unitPrice: Number(item.unitPrice ?? item.price ?? 0) || 0,
        variantName: typeof item.variantName === 'string' ? item.variantName : undefined,
        modifiers: Array.isArray(item.modifiers) ? item.modifiers : [],
        kitchenNote: typeof item.kitchenNote === 'string' ? item.kitchenNote : undefined,
      }))
      .filter((i: IncomingExternalOrderItem) => i.name.length > 0);

    if (items.length === 0) {
      res.status(400).json({ ok: false, error: 'No valid order items provided.' });
      return;
    }

    const orderType: OrderType =
      body.orderType === 'delivery' || body.orderType === 'dine_in' ? body.orderType : 'takeaway';

    const externalOrder: IncomingExternalOrder = {
      id:
        typeof body.externalOrderId === 'string' && body.externalOrderId.trim()
          ? `web_${body.externalOrderId.trim()}`
          : `web_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      shopId: record.shopId,
      source: 'website',
      orderType,
      customerName: String(body.customerName || 'Website Customer').trim(),
      customerPhone: String(body.customerPhone || '').trim(),
      deliveryAddress:
        typeof body.deliveryAddress === 'string' ? body.deliveryAddress.trim() : undefined,
      tableName: typeof body.tableName === 'string' ? body.tableName.trim() : undefined,
      orderNote: typeof body.orderNote === 'string' ? body.orderNote.trim() : undefined,
      sourceDomain: reqOrigin || record.websiteAddress || 'Built-in Storefront',
      items,
      createdAt: new Date().toISOString(),
    };

    const enqueued = enqueueExternalOrder(record, externalOrder);
    res.status(201).json({
      ok: true,
      orderId: externalOrder.id,
      shopId: record.shopId,
      duplicate: !enqueued,
      message: 'Website order received and pushed directly to POS.',
    });
  });

  // Meta WhatsApp Business Cloud API webhook verification
  app.get('/api/whatsapp/webhook', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = String(req.query['hub.verify_token'] || '');
    const challenge = String(req.query['hub.challenge'] || '');

    const envToken = (process.env.WHATSAPP_VERIFY_TOKEN || '').trim();
    const shopMatches = Array.from(shopIntegrations.values()).some(
      (rec) => rec.whatsappVerifyToken && rec.whatsappVerifyToken === token
    );

    if (mode === 'subscribe' && token && ((envToken && token === envToken) || shopMatches)) {
      res.status(200).send(challenge);
      return;
    }
    res.status(403).send('Forbidden');
  });

  // Meta WhatsApp Business Cloud API incoming message webhook -> Auto-Land in POS
  app.post('/api/whatsapp/webhook', async (req, res) => {
    const appSecret = (process.env.WHATSAPP_APP_SECRET || '').trim();
    const rawBody = (req as express.Request & { rawBody?: Buffer }).rawBody;
    const sig =
      typeof req.headers['x-hub-signature-256'] === 'string'
        ? req.headers['x-hub-signature-256']
        : undefined;

    if (appSecret && !verifyWhatsAppSignature(rawBody, sig, appSecret)) {
      res.status(401).json({ ok: false, error: 'Invalid X-Hub-Signature-256 signature.' });
      return;
    }

    const payload = req.body || {};
    const entries = Array.isArray(payload.entry) ? payload.entry : [];
    const landedOrderIds: string[] = [];

    for (const entry of entries) {
      const changes = Array.isArray(entry?.changes) ? entry.changes : [];
      for (const change of changes) {
        const value = change?.value || {};
        const metadata = value.metadata || {};
        const phoneNumberId = String(metadata.phone_number_id || '');
        const displayPhone = String(metadata.display_phone_number || '');

        let record = findIntegrationByShopLookup({ phoneNumberId, displayPhone });
        if (!record && shopIntegrations.size === 1) {
          record = Array.from(shopIntegrations.values())[0];
        }
        if (!record) continue;

        const contacts = Array.isArray(value.contacts) ? value.contacts : [];
        const messages = Array.isArray(value.messages) ? value.messages : [];

        for (const msg of messages) {
          const waFrom = String(msg.from || '').trim();
          const msgId = String(msg.id || `${Date.now()}_${crypto.randomBytes(3).toString('hex')}`);
          const contact = contacts.find((c: { wa_id?: string }) => c.wa_id === waFrom) || contacts[0];
          const contactName = String(contact?.profile?.name || 'WhatsApp Customer').trim();

          let externalOrder: IncomingExternalOrder | null = null;

          if (msg.type === 'order' && Array.isArray(msg.order?.product_items)) {
            const catalogItems: IncomingExternalOrderItem[] = msg.order.product_items.map(
              (pi: { product_retailer_id?: string; quantity?: number; item_price?: number }) => {
                const retailerId = String(pi.product_retailer_id || '').trim();
                const matched = record!.menuItems.find(
                  (m) =>
                    m.id === retailerId ||
                    m.sku.toLowerCase() === retailerId.toLowerCase()
                );
                return {
                  menuItemId: matched?.id,
                  sku: matched?.sku || retailerId,
                  name: matched?.name || retailerId || 'Catalog Item',
                  quantity: Math.max(0.1, Number(pi.quantity) || 1),
                  unitPrice: matched?.price ?? Number(pi.item_price || 0),
                  modifiers: [],
                };
              }
            );
            if (catalogItems.length > 0) {
              externalOrder = {
                id: `wa_${msgId}`,
                shopId: record.shopId,
                source: 'whatsapp',
                orderType: 'takeaway',
                customerName: contactName,
                customerPhone: waFrom,
                whatsappFrom: waFrom,
                whatsappMessageId: msgId,
                orderNote: typeof msg.order?.text === 'string' ? msg.order.text : undefined,
                items: catalogItems,
                createdAt: new Date().toISOString(),
              };
            }
          } else if (msg.type === 'text' && typeof msg.text?.body === 'string') {
            const parsed = parseWhatsAppOrderMessage(
              msg.text.body,
              record.menuItems,
              waFrom,
              contactName
            );
            if (parsed.items.length > 0) {
              externalOrder = {
                id: `wa_${msgId}`,
                shopId: record.shopId,
                source: 'whatsapp',
                orderType: parsed.orderType,
                customerName: parsed.customerName,
                customerPhone: parsed.customerPhone || waFrom,
                deliveryAddress: parsed.deliveryAddress || undefined,
                tableName: parsed.tableName || undefined,
                orderNote: [
                  parsed.orderNote,
                  parsed.unmatchedLines.length > 0
                    ? `Unmatched lines: ${parsed.unmatchedLines.join(' | ')}`
                    : '',
                ]
                  .filter(Boolean)
                  .join(' — ') || undefined,
                whatsappFrom: waFrom,
                whatsappMessageId: msgId,
                items: parsed.items,
                createdAt: new Date().toISOString(),
              };
            }
          }

          if (externalOrder && enqueueExternalOrder(record, externalOrder)) {
            landedOrderIds.push(externalOrder.id);

            const accessToken = (process.env.WHATSAPP_ACCESS_TOKEN || '').trim();
            const targetPhoneId = phoneNumberId || record.whatsappPhoneNumberId;
            if (accessToken && targetPhoneId && waFrom) {
              const itemsText = externalOrder.items
                .map((i) => `• ${i.quantity}x ${i.name}`)
                .join('\n');
              const replyBody = [
                `Thank you ${externalOrder.customerName}!`,
                `Your order has been sent directly to ${record.shopName} POS:`,
                itemsText,
                `Type: ${externalOrder.orderType.replace('_', ' ').toUpperCase()}`,
              ].join('\n');
              fetch(`https://graph.facebook.com/v20.0/${encodeURIComponent(targetPhoneId)}/messages`, {
                method: 'POST',
                headers: {
                  Authorization: `Bearer ${accessToken}`,
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                  messaging_product: 'whatsapp',
                  to: waFrom,
                  type: 'text',
                  text: { body: replyBody },
                }),
              }).catch(() => {
                // Non-blocking WhatsApp Cloud API confirmation reply
              });
            }
          }
        }
      }
    }

    res.status(200).json({ ok: true, landedOrderIds });
  });

  // Provider Admin WhatsApp Order Simulator (runs exact same parser & auto-land SSE pipeline)
  app.post('/api/integrations/whatsapp/simulate', (req, res) => {
    const body = req.body || {};
    const shopId = sanitizeShopId(String(body.shopId || ''));
    const messageText = String(body.message || '').trim();
    const senderPhone = String(body.customerPhone || '+923001234567').trim();
    const senderName = String(body.customerName || 'WhatsApp Customer').trim();

    if (!shopId || !messageText) {
      res.status(400).json({ ok: false, error: 'shopId and message text are required.' });
      return;
    }

    const record = shopIntegrations.get(shopId);
    if (!record) {
      res.status(404).json({ ok: false, error: 'Register shop website/WhatsApp config first.' });
      return;
    }

    const parsed = parseWhatsAppOrderMessage(messageText, record.menuItems, senderPhone, senderName);
    if (parsed.items.length === 0) {
      res.status(422).json({
        ok: false,
        error: 'Could not match any menu items in that WhatsApp message.',
        unmatchedLines: parsed.unmatchedLines,
      });
      return;
    }

    const externalOrder: IncomingExternalOrder = {
      id: `wa_sim_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      shopId: record.shopId,
      source: 'whatsapp',
      orderType: parsed.orderType,
      customerName: parsed.customerName,
      customerPhone: parsed.customerPhone || senderPhone,
      deliveryAddress: parsed.deliveryAddress || undefined,
      tableName: parsed.tableName || undefined,
      orderNote: parsed.orderNote || undefined,
      whatsappFrom: senderPhone,
      items: parsed.items,
      createdAt: new Date().toISOString(),
    };

    enqueueExternalOrder(record, externalOrder);
    res.json({
      ok: true,
      order: externalOrder,
      unmatchedLines: parsed.unmatchedLines,
    });
  });

  // Real-time Server-Sent Events stream for active POS terminals
  app.get('/api/integrations/orders/stream', (req, res) => {
    const shopId = sanitizeShopId(String(req.query.shopId || ''));
    if (!shopId) {
      res.status(400).json({ ok: false, error: 'shopId query parameter required.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const clients = orderSseClients.get(shopId) || new Set<express.Response>();
    clients.add(res);
    orderSseClients.set(shopId, clients);

    const record = shopIntegrations.get(shopId);
    if (record && record.pendingOrders.length > 0) {
      for (const ord of record.pendingOrders) {
        res.write(`event: new_order\ndata: ${JSON.stringify(ord)}\n\n`);
      }
    } else {
      res.write(`event: connected\ndata: ${JSON.stringify({ shopId })}\n\n`);
    }

    const keepAlive = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        // Ignore write error
      }
    }, 20000);

    req.on('close', () => {
      clearInterval(keepAlive);
      const set = orderSseClients.get(shopId);
      if (set) {
        set.delete(res);
        if (set.size === 0) orderSseClients.delete(shopId);
      }
    });
  });

  app.get('/api/integrations/orders/pending', (req, res) => {
    const shopId = sanitizeShopId(String(req.query.shopId || ''));
    if (!shopId) {
      res.status(400).json({ ok: false, error: 'shopId is required.' });
      return;
    }
    const record = shopIntegrations.get(shopId);
    res.json({
      ok: true,
      orders: record ? record.pendingOrders : [],
    });
  });

  app.post('/api/integrations/orders/ack', (req, res) => {
    const body = req.body || {};
    const shopId = sanitizeShopId(String(body.shopId || ''));
    const ids = Array.isArray(body.orderIds)
      ? body.orderIds.map(String)
      : body.orderId
        ? [String(body.orderId)]
        : [];
    if (!shopId || ids.length === 0) {
      res.status(400).json({ ok: false, error: 'shopId and orderId/orderIds required.' });
      return;
    }
    const record = shopIntegrations.get(shopId);
    if (record) {
      const idSet = new Set(ids);
      record.pendingOrders = record.pendingOrders.filter((o) => !idSet.has(o.id));
      record.updatedAt = new Date().toISOString();
      saveShopIntegration(record);
    }
    res.json({ ok: true });
  });

  app.post('/api/apk/verify-url', async (req, res) => {
    const rawUrl = String(req.body?.url || '').trim();
    if (!rawUrl) {
      res.status(400).json({ ok: false, reachable: false, error: 'APK URL is required.' });
      return;
    }

    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      res.status(400).json({ ok: false, reachable: false, error: 'Invalid APK URL format.' });
      return;
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      res.status(400).json({ ok: false, reachable: false, error: 'Only HTTP/HTTPS URLs are supported.' });
      return;
    }

    const host = parsed.hostname.toLowerCase();
    if (
      host === '169.254.169.254' ||
      host === 'metadata.google.internal' ||
      host.endsWith('.internal')
    ) {
      res.status(400).json({ ok: false, reachable: false, error: 'Blocked internal metadata host.' });
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8500);
    try {
      const probe = await fetch(parsed.toString(), {
        method: 'GET',
        redirect: 'follow',
        headers: {
          Range: 'bytes=0-16383',
          'User-Agent': 'TrivoxPOS-APK-Verifier/1.1',
        },
        signal: controller.signal,
      });

      const contentType = (probe.headers.get('content-type') || '').toLowerCase();
      const contentRange = probe.headers.get('content-range') || '';
      const rawLength = probe.headers.get('content-length') || '';
      const totalFromRange = contentRange.match(/\/(\d+)$/)?.[1];
      const totalBytes = totalFromRange
        ? Number(totalFromRange)
        : rawLength
          ? Number(rawLength)
          : undefined;

      if (!probe.ok && probe.status !== 206) {
        res.json({
          ok: false,
          reachable: false,
          normalizedUrl: probe.url || parsed.toString(),
          contentType,
          error: `Download URL returned HTTP ${probe.status}. Ensure the APK link is public and active.`,
        });
        return;
      }

      const buf = new Uint8Array(await probe.arrayBuffer());
      const isZipHeader =
        buf.length >= 4 &&
        buf[0] === 0x50 &&
        buf[1] === 0x4b &&
        buf[2] === 0x03 &&
        buf[3] === 0x04;

      const textPreview = Buffer.from(buf.slice(0, 256)).toString('utf8').trim().toLowerCase();
      const isHtml =
        contentType.includes('text/html') ||
        textPreview.startsWith('<!doctype html') ||
        textPreview.startsWith('<html');

      if (isHtml) {
        res.json({
          ok: false,
          reachable: true,
          normalizedUrl: probe.url || parsed.toString(),
          isValidApkZip: false,
          isHtmlPage: true,
          contentType,
          error:
            'This URL serves an HTML webpage instead of a binary .apk file (Android shows "Corrupt file" when downloading an HTML page as .apk). Use a direct GitHub Releases .apk URL or CDN link.',
        });
        return;
      }

      if (!isZipHeader) {
        res.json({
          ok: false,
          reachable: true,
          normalizedUrl: probe.url || parsed.toString(),
          isValidApkZip: false,
          isHtmlPage: false,
          contentType,
          contentLength: totalBytes,
          error:
            'File header is not a valid Android APK/ZIP archive (missing PK magic signature). Re-export a signed .apk file and verify the direct link.',
        });
        return;
      }

      if (typeof totalBytes === 'number' && totalBytes > 0 && totalBytes < 100 * 1024) {
        res.json({
          ok: false,
          reachable: true,
          normalizedUrl: probe.url || parsed.toString(),
          isValidApkZip: false,
          contentType,
          contentLength: totalBytes,
          error: `APK file is unexpectedly tiny (${Math.round(totalBytes / 1024)} KB) and would fail Android installation.`,
        });
        return;
      }

      res.json({
        ok: true,
        reachable: true,
        normalizedUrl: probe.url || parsed.toString(),
        isValidApkZip: true,
        isHtmlPage: false,
        contentType,
        contentLength: totalBytes,
      });
    } catch (err) {
      res.json({
        ok: true,
        reachable: false,
        normalizedUrl: parsed.toString(),
        warning: `Could not reach download URL from local server (${err instanceof Error ? err.message : 'timeout'}). Double-check the URL in a browser before distributing.`,
      });
    } finally {
      clearTimeout(timer);
    }
  });

  app.get('/api/schema/postgres', (_req, res) => {
    res.type('text/plain').send(POSTGRES_TENANT_SCHEMA);
  });

  app.post('/api/sync/:shopId/push', (req, res) => {
    const shopId = sanitizeShopId(req.params.shopId);
    if (!shopId) {
      res.status(400).json({ ok: false, error: 'Invalid shop_id' });
      return;
    }
    const envelope = req.body;
    if (!envelope || envelope.shop_id !== shopId || !envelope.data) {
      res.status(400).json({ ok: false, error: 'Snapshot payload shop_id mismatch or missing data' });
      return;
    }
    ensureDataDir();
    const targetPath = path.join(DATA_DIR, `${shopId}.json`);
    const record = {
      ...envelope,
      synced_at: new Date().toISOString(),
    };
    fs.writeFileSync(targetPath, JSON.stringify(record, null, 2), 'utf-8');
    res.json({ ok: true, shop_id: shopId, synced_at: record.synced_at });
  });

  app.get('/api/sync/:shopId/pull', (req, res) => {
    const shopId = sanitizeShopId(req.params.shopId);
    if (!shopId) {
      res.status(400).json({ ok: false, error: 'Invalid shop_id' });
      return;
    }
    const targetPath = path.join(DATA_DIR, `${shopId}.json`);
    if (!fs.existsSync(targetPath)) {
      res.status(404).json({ ok: false, error: `No cloud snapshot stored yet for ${shopId}` });
      return;
    }
    const raw = fs.readFileSync(targetPath, 'utf-8');
    res.json({ ok: true, snapshot: JSON.parse(raw) });
  });

  app.get('/api/printers/discover', async (_req, res) => {
    const osPrinters = await listSystemOsPrinters();
    const localBridgeActive = await probeTcpPort('127.0.0.1', 9100, 350);

    const subnets = new Set<string>();
    const ifaces = os.networkInterfaces();
    for (const list of Object.values(ifaces)) {
      for (const addr of list || []) {
        if (addr.family === 'IPv4' && !addr.internal && isSafePrivateLanIp(addr.address)) {
          const prefix = addr.address.split('.').slice(0, 3).join('.');
          subnets.add(prefix);
        }
      }
    }
    if (subnets.size === 0) subnets.add('192.168.1');

    res.json({
      ok: true,
      platform: process.platform,
      osPrinters,
      localBridgeActive,
      subnets: Array.from(subnets),
    });
  });

  app.post('/api/printers/probe', async (req, res) => {
    const { ip, port, scanSubnet } = req.body || {};
    const targetPort = Math.min(65535, Math.max(1, Number(port) || 9100));

    if (typeof ip === 'string' && ip.trim()) {
      const cleanIp = ip.trim();
      if (!isSafePrivateLanIp(cleanIp)) {
        res.status(400).json({ ok: false, error: 'Only local/LAN private IPv4 addresses are allowed.' });
        return;
      }
      const reachable = await probeTcpPort(cleanIp, targetPort, 600);
      res.json({
        ok: true,
        found: reachable ? [{ ip: cleanIp, port: targetPort }] : [],
      });
      return;
    }

    if (typeof scanSubnet === 'string' && /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(scanSubnet.trim())) {
      const prefix = scanSubnet.trim();
      if (!isSafePrivateLanIp(`${prefix}.1`)) {
        res.status(400).json({ ok: false, error: 'Only local LAN subnets (192.168.x, 10.x, 172.16-31.x) can be scanned.' });
        return;
      }
      const candidates = Array.from({ length: 254 }, (_, i) => `${prefix}.${i + 1}`);
      const found: Array<{ ip: string; port: number }> = [];
      for (let i = 0; i < candidates.length; i += 32) {
        const batch = candidates.slice(i, i + 32);
        const hits = await Promise.all(
          batch.map(async (host) => ((await probeTcpPort(host, targetPort, 220)) ? host : null))
        );
        for (const h of hits) {
          if (h) found.push({ ip: h, port: targetPort });
        }
      }
      res.json({ ok: true, found });
      return;
    }

    res.status(400).json({ ok: false, error: 'Provide a LAN IP or subnet prefix to scan.' });
  });

  app.post('/api/print/escpos', async (req, res) => {
    const { bridgeUrl, ipAddress, port, connectionType, printerName, jobType, content, escposBase64 } =
      req.body || {};
    const textContent = typeof content === 'string' ? content : '';
    const rawBuffer =
      typeof escposBase64 === 'string' && escposBase64.length > 0 && escposBase64.length <= 524288
        ? Buffer.from(escposBase64, 'base64')
        : undefined;

    // 1. Direct Raw TCP Socket (port 9100) for Wi-Fi / Ethernet LAN Thermal Printers
    const parsedHostMatch =
      typeof bridgeUrl === 'string'
        ? /^https?:\/\/([^:/]+):(\d+)\/?$/i.exec(bridgeUrl.trim())
        : null;
    const rawHost =
      (typeof ipAddress === 'string' && ipAddress.trim()) ||
      (connectionType === 'network' && parsedHostMatch ? parsedHostMatch[1] : '');
    const rawPort = Number(port) || (parsedHostMatch ? Number(parsedHostMatch[2]) : 9100);

    if (rawHost && isSafePrivateLanIp(rawHost)) {
      try {
        await sendRawTcpEscPos(rawHost, rawPort, textContent, rawBuffer);
        res.json({
          ok: true,
          mode: 'hardware_bridge',
          targetBridge: `${rawHost}:${rawPort}`,
        });
        return;
      } catch {
        // Fall through to HTTP bridge check or browser print fallback
      }
    }

    // 2. HTTP Local Print Bridge fallback (e.g. http://localhost:9100/print)
    const targetBridge =
      typeof bridgeUrl === 'string' && bridgeUrl.trim()
        ? bridgeUrl.trim()
        : 'http://localhost:9100/print';
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 1200);
      const upstream = await fetch(targetBridge, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ printerName, jobType, content: textContent }),
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (upstream.ok) {
        res.json({ ok: true, mode: 'hardware_bridge', targetBridge });
        return;
      }
    } catch {
      // No local HTTP print bridge running
    }

    // 3. Direct Local OS Raw Spooler / USB Port (Windows winspool RAW, macOS/Linux CUPS raw, /dev/usb/lp*)
    const payloadBuffer =
      rawBuffer && rawBuffer.length > 0
        ? rawBuffer
        : Buffer.concat([
            Buffer.from([0x1b, 0x40]),
            Buffer.from(`${textContent}\n\n\n\n`, 'utf8'),
            Buffer.from([0x1d, 0x56, 0x01]),
          ]);

    const spoolRes = await sendRawOsSpoolerEscPos(printerName, connectionType, payloadBuffer);
    if (spoolRes.ok) {
      res.json({
        ok: true,
        mode: 'hardware_bridge',
        targetBridge: spoolRes.target || printerName || 'OS Raw Spooler',
      });
      return;
    }

    res.json({
      ok: true,
      mode: 'queued_spool_preview',
      message:
        spoolRes.error ||
        `No raw bridge listening at ${rawHost ? `${rawHost}:${rawPort}` : targetBridge}; opening system printer dialog.`,
      bytes: textContent.length,
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });
    app.use(async (req, res, next) => {
      if (req.method === 'GET' && req.path === '/@vite/client') {
        try {
          const result = await vite.transformRequest(req.originalUrl);
          if (result) {
            const patchedCode = result.code
              .replace('const socket = options.createConnection();', 'return;')
              .replace('ws.send(JSON.stringify(data));', 'ws?.send(JSON.stringify(data));');
            res
              .status(200)
              .type('application/javascript')
              .set('Cache-Control', 'no-cache')
              .send(patchedCode);
            return;
          }
        } catch (err) {
          next(err);
          return;
        }
      }
      next();
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ButterPOS Pro server listening on http://localhost:${PORT}`);
  });
}

startServer();
