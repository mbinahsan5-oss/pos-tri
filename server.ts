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

dotenv.config();
const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(__dirname, '.data', 'shops');

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function sanitizeShopId(shopId: string): string {
  return shopId.replace(/[^A-Za-z0-9_-]/g, '');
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

export interface OsPrinterRecord {
  name: string;
  port?: string;
  driver?: string;
  /** 'spooler' = Windows/CUPS printer queue, 'usb_pnp' = raw Plug-and-Play USB hardware device */
  source?: 'spooler' | 'usb_pnp';
  usb?: boolean;
}

/** Matches every popular thermal / POS / receipt printer brand + generic USB printing devices. */
const USB_PRINTER_KEYWORDS =
  /printer|printing support|usbprint|thermal receipt|receipt|\bpos\b|dtp|xprinter|fujitsu|epson|bixolon|citizen|rongta|zj-?pos|mtp|pt-?210|srp-|tm-t|tsp|gprinter|escpos|star\b|clover|qunli|xiaoe|vision-tech/i;

/** False positives to drop (ACPI thermal sensors, batteries, etc. share words with printer keywords). */
const USB_PRINTER_FALSE_POSITIVES =
  /acpi|thermal zone|cooling|processor|battery|sensor|graphics|display|monitor|hub\b|no printer attached|virtual printer/i;

/** Does this PnP device id really point at USB hardware? */
function isUsbHardwareId(id?: string): boolean {
  return /^(usb|vid_|\\usb#)/i.test((id || '').trim());
}

let pnpCache: { at: number; rows: OsPrinterRecord[] } | null = null;
const PNP_CACHE_MS = 60000;

/**
 * Enumerate physically connected USB printer hardware on Windows even when the
 * printer has NO Windows print queue / driver installed yet (e.g. Fujitsu DTP-220
 * plugged in with a plain USB cable). Uses PnP device classes (Printer, USB, Ports)
 * plus Win32_PnPEntity as a second pass so nothing gets missed.
 */
async function listWindowsUsbPnpPrinters(): Promise<OsPrinterRecord[]> {
  if (pnpCache && Date.now() - pnpCache.at < PNP_CACHE_MS) return pnpCache.rows;
  const psScript = `
$ErrorActionPreference='SilentlyContinue'
$kw='printer|printing support|usbprint|thermal|receipt|\\bpos\\b|dtp|xprinter|fujitsu|epson|bixolon|citizen|rongta|zj-?pos|mtp|pt-?210|srp-|tm-t|tsp|gprinter|escpos|star|clover|qunli'
$bad='acpi|thermal zone|cooling|processor|battery|sensor|graphics|display|monitor|no printer attached|virtual printer'
$rows = @()
Get-PnpDevice -Class Printer,USB,Ports -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'OK' -and ($_.FriendlyName -match $kw -or $_.Class -eq 'Printer') -and $_.FriendlyName -notmatch $bad } | ForEach-Object {
  $rows += [pscustomobject]@{ Name = $_.FriendlyName; Class = [string]$_.Class; Id = [string]$_.InstanceId }
}
Get-CimInstance Win32_PnPEntity -ErrorAction SilentlyContinue | Where-Object { $_.ConfigManagerErrorCode -eq 0 -and ($_.Name -match $kw -or $_.PNPClass -eq 'Printer' -or $_.Name -match 'USB Printing Support') -and $_.Name -notmatch $bad } | ForEach-Object {
  $rows += [pscustomobject]@{ Name = $_.Name; Class = [string]$_.PNPClass; Id = [string]$_.DeviceID }
}
$unique = @($rows | Where-Object { $_.Name } | Sort-Object Name -Unique)
if ($unique.Count -gt 0) { ConvertTo-Json -InputObject $unique -Compress } else { '[]' }
`;
  try {
    const { stdout } = await execFileAsync(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      { timeout: 12000 }
    );
    const parsed = JSON.parse(stdout || '[]');
    const arr = Array.isArray(parsed) ? parsed : [parsed];
    const rows = arr
      .filter((item) => item && item.Name)
      .map((item) => ({
        name: String(item.Name).trim(),
        driver: 'USB PnP Hardware Device',
        port: item.Id ? String(item.Id).slice(0, 80) : 'USB',
        source: 'usb_pnp' as const,
        usb: true,
      }));
    if (rows.length > 0) pnpCache = { at: Date.now(), rows };
    return rows;
  } catch {
    // PnP module unavailable (Server Core / sandbox) — spooler listing still works
    return pnpCache?.rows || [];
  }
}

let osPrinterCache: { at: number; rows: OsPrinterRecord[] } | null = null;
const OS_PRINTER_CACHE_MS = 20000;

async function listSystemOsPrinters(forceRefresh = false): Promise<OsPrinterRecord[]> {
  if (!forceRefresh && osPrinterCache && Date.now() - osPrinterCache.at < OS_PRINTER_CACHE_MS) {
    return osPrinterCache.rows;
  }
  const results: OsPrinterRecord[] = [];
  try {
    if (process.platform === 'win32') {
      // Get-Printer + USB PnP enumeration in parallel — each PowerShell call costs ~1.5s startup
      const [queueRes, pnpDevices] = await Promise.all([
        execFileAsync(
          'powershell',
          [
            '-NoProfile',
            '-Command',
            'Get-Printer | Select-Object Name,DriverName,PortName | ConvertTo-Json -Compress',
          ],
          { timeout: 12000 }
        )
          .then(({ stdout }) => JSON.parse(stdout || '[]'))
          .catch(() => [] as unknown),
        listWindowsUsbPnpPrinters(),
      ]);

      const arr = Array.isArray(queueRes) ? queueRes : queueRes ? [queueRes] : [];
      for (const item of arr as Array<Record<string, unknown>>) {
        if (item?.Name) {
          results.push({
            name: String(item.Name),
            driver: item.DriverName ? String(item.DriverName) : undefined,
            port: item.PortName ? String(item.PortName) : undefined,
            source: 'spooler',
            usb: /^usb/i.test(String(item.PortName || '')),
          });
        }
      }

      // Merge raw USB Plug-and-Play hardware so printers without a driver/queue (DTP-220 etc.) still show up
      for (const dev of pnpDevices) {
        if (USB_PRINTER_FALSE_POSITIVES.test(dev.name)) continue;
        const devLower = dev.name.toLowerCase();
        const dup = results.find((r) => r.name.toLowerCase() === devLower);
        if (dup) {
          dup.usb = dup.usb || isUsbHardwareId(dev.port);
          continue;
        }
        // Skip PnP entries already covered by an installed queue (e.g. "HP ... PCL-3" vs queue "HP922A8E (HP ...)")
        const devTokens = devLower
          .replace(/[^a-z0-9]+/g, ' ')
          .split(' ')
          .filter((t) => t.length > 3);
        const coveredByQueue =
          devTokens.length > 0 &&
          results.some((r) => {
            const hay = `${r.name} ${r.driver || ''}`.toLowerCase();
            return devTokens.every((t) => hay.includes(t));
          });
        if (coveredByQueue) continue;
        dev.usb = isUsbHardwareId(dev.port);
        results.push(dev);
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
  // Cache only successful (non-empty) lists so a transient failure retries next call
  if (results.length > 0) {
    osPrinterCache = { at: Date.now(), rows: results };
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
  const queues = osPrinters.filter(
    (p) => p.source !== 'usb_pnp' && !VIRTUAL_OS_PRINTER_RE.test(p.name) && !p.name.startsWith('/dev/')
  );
  const usbPnpDevices = osPrinters.filter((p) => p.source === 'usb_pnp');
  const reqLower = requested.toLowerCase();

  // Ordered candidate list — exact driver/port/name matches first, then broad USB/thermal fallbacks
  const candidates: OsPrinterRecord[] = [];
  const addCandidate = (p?: OsPrinterRecord | null) => {
    if (p && !candidates.some((c) => c.name === p.name)) candidates.push(p);
  };

  if (!isGeneric && reqLower) {
    addCandidate(queues.find((p) => p.name.toLowerCase() === reqLower));
    addCandidate(queues.find((p) => (p.name.toLowerCase().includes(reqLower) || reqLower.includes(p.name.toLowerCase()))));
    addCandidate(queues.find((p) => (p.driver || '').toLowerCase().includes(reqLower)));
    addCandidate(queues.find((p) => (p.port || '').toLowerCase() === reqLower));
    // USB hardware matched by name but has no queue yet — resolve/create it (DTP-220 without driver)
    const requestedPnp = usbPnpDevices.find(
      (p) => p.name.toLowerCase().includes(reqLower) || reqLower.includes(p.name.toLowerCase())
    );
    if (requestedPnp && candidates.length === 0) {
      const resolved = await resolveUsbDeviceQueue(requestedPnp, queues);
      if (resolved) addCandidate(resolved);
    }
  }

  if (connectionType === 'usb' || isGeneric) {
    addCandidate(queues.find((p) => /^usb/i.test(p.port || '')));
    addCandidate(
      queues.find((p) =>
        /thermal|pos|80|58|bixolon|epson|xprinter|fujitsu|dtp|star|citizen|rongta|gprinter|srp|tsp/i.test(p.name)
      )
    );
  }

  // Windows: a fully generic target means "use the OS default printer"
  if (isGeneric && process.platform === 'win32' && candidates.length === 0) {
    try {
      const { stdout } = await execFileAsync(
        'powershell',
        ['-NoProfile', '-Command', '(Get-CimInstance Win32_Printer | Where-Object { $_.Default -eq $true }).Name | ConvertTo-Json -Compress'],
        { timeout: 2500 }
      );
      const defName = JSON.parse(stdout || 'null');
      if (typeof defName === 'string' && defName) addCandidate(queues.find((p) => p.name === defName));
    } catch {
      // Default printer query unavailable
    }
  }

  if (!isGeneric && connectionType !== 'usb' && candidates.length === 0 && queues.length > 0) {
    // No explicit match — still try the closest queue by keyword before giving up
    const escaped = reqLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    addCandidate(
      queues.find((p) => new RegExp(escaped, 'i').test(`${p.name} ${p.driver || ''} ${p.port || ''}`))
    );
  }

  if (candidates.length === 0 && process.platform !== 'win32' && queues.length > 0) {
    try {
      const { stdout } = await execFileAsync('lpstat', ['-d'], { timeout: 1500 });
      const m = /system default destination:\s*([^\s]+)/i.exec(stdout);
      if (m?.[1]) {
        addCandidate(queues.find((p) => p.name === m[1]) || queues[0]);
      } else {
        addCandidate(queues[0]);
      }
    } catch {
      addCandidate(queues[0]);
    }
  }

  // Last resort: USB hardware is plugged in but has no Windows queue/driver yet (classic DTP-220 case)
  if (candidates.length === 0 && process.platform === 'win32' && usbPnpDevices.length > 0) {
    const target = usbPnpDevices.find((p) => !isPlaceholderPrinterName(p.name)) || usbPnpDevices[0];
    const created = await ensureWindowsPrinterQueue(target);
    if (created) addCandidate(created);
  }

  if (candidates.length === 0) {
    return {
      ok: false,
      error: usbPnpDevices.length > 0
        ? `USB printer hardware detected (${usbPnpDevices.map((p) => p.name).join(', ')}) but no Windows print queue exists. Install the printer driver once in Windows Settings -> Printers & scanners, then retry.`
        : 'No physical OS printer queue matched for raw USB/spooler print.',
    };
  }

  // Try every candidate in order until one accepts the raw job
  let lastError = '';
  for (const candidate of candidates) {
    const attempt = await printViaQueue(candidate, rawBuffer);
    if (attempt.ok) return attempt;
    lastError = attempt.error || '';
  }
  return { ok: false, error: lastError || 'All matched printers failed to accept the raw ESC/POS job.' };
}

/**
 * Resolve a raw USB Plug-and-Print device to a printable Windows queue:
 * reuse an existing queue bound to it, otherwise auto-create one (best effort).
 */
async function resolveUsbDeviceQueue(
  device: OsPrinterRecord,
  queues: OsPrinterRecord[]
): Promise<OsPrinterRecord | null> {
  const devTokens = device.name
    .toLowerCase()
    .split(/[\s_/-]+/)
    .filter((t) => t.length > 3);
  const existing = queues.find((q) => {
    const hay = `${q.name} ${q.driver || ''}`.toLowerCase();
    return devTokens.some((t) => hay.includes(t));
  });
  if (existing) return existing;
  if (process.platform !== 'win32') return null;
  return ensureWindowsPrinterQueue(device);
}

/** Best-effort: create a Windows print queue for a USB printer device that has none yet. */
async function ensureWindowsPrinterQueue(device: OsPrinterRecord): Promise<OsPrinterRecord | null> {
  try {
    const script = `
$ErrorActionPreference='Stop'
$name = $env:TRIVOX_NEW_PRINTER_NAME
if (Get-Printer -Name $name -ErrorAction SilentlyContinue) { Write-Output $name; exit 0 }
$used = @(Get-Printer -ErrorAction SilentlyContinue | ForEach-Object { [string]$_.PortName })
$port = $null
# Prefer a USB port that no other printer queue is using (never hijack another printer's port)
$port = (Get-CimInstance Win32_PrinterPort -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^USB' -and ($used -notcontains $_.Name) } | Select-Object -First 1).Name
if (-not $port) {
  for ($i = 1; $i -le 9; $i++) {
    $cand = 'USB00' + $i
    if ($used -notcontains $cand -and -not (Get-CimInstance Win32_PrinterPort -Filter "Name='$cand'" -ErrorAction SilentlyContinue)) { $port = $cand; break }
  }
}
if (-not $port) { throw 'No free USB printer port available' }
$driver = 'Generic / Text Only'
if (-not (Get-PrinterDriver -Name $driver -ErrorAction SilentlyContinue)) {
  $driver = (Get-PrinterDriver -ErrorAction SilentlyContinue | Select-Object -First 1).Name
}
if (-not $driver) { throw 'No printer driver available' }
Add-Printer -Name $name -DriverName $driver -PortName $port -ErrorAction Stop
Write-Output $name
`;
    const safeName = device.name.replace(/[\\/:*?"<>|]/g, '').slice(0, 60) || 'ButterPOS USB Printer';
    const { stdout } = await execFileAsync(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      {
        timeout: 9000,
        env: { ...process.env, TRIVOX_NEW_PRINTER_NAME: safeName },
      }
    );
    const createdName = (stdout || '').trim().split('\n').pop()?.trim();
    if (createdName) {
      return { name: createdName, driver: 'Auto-created USB Queue', port: device.port, source: 'spooler', usb: true };
    }
  } catch {
    // Requires elevation or no driver present — caller reports the actionable error
  }
  return null;
}

/** Raw winspool (Windows) / CUPS lp (macOS/Linux) write for one concrete printer queue. */
async function printViaQueue(
  matched: OsPrinterRecord,
  rawBuffer: Buffer
): Promise<{ ok: boolean; target?: string; error?: string }> {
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

/** Website order persisted by the local backend, polled into the POS by the web orders bell. */
interface WebOrderStoredRecord {
  orderId: string;
  shopId: string;
  customerUid: string;
  customerName: string;
  customerPhone?: string;
  deliveryAddress?: string;
  orderType: 'takeaway' | 'delivery';
  status: 'pending' | 'accepted' | 'completed' | 'cancelled' | 'rejected';
  items: Array<{ itemId: string; name: string; unitPrice: number; quantity: number }>;
  grandTotal: number;
  note?: string;
  source?: string;
  createdAtMs: number;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '15mb' }));

  ensureDataDir();

  // ---------------------------------------------------------------------------
  // Per-shop Website -> POS order ingestion (API key protected)
  // Every shop's own website posts orders here; the POS polls and accepts them.
  // ---------------------------------------------------------------------------
  const API_KEYS_PATH = path.resolve(__dirname, '.data', 'api-keys.json');
  const WEB_ORDERS_DIR = path.resolve(__dirname, '.data', 'web-orders');

  interface WebsiteApiKeyRecord {
    apiKey: string;
    createdAt: string;
    rotatedAt?: string;
  }
  type WebsiteApiKeyStore = Record<string, WebsiteApiKeyRecord>;

  function loadApiKeyStore(): WebsiteApiKeyStore {
    try {
      if (fs.existsSync(API_KEYS_PATH)) {
        return JSON.parse(fs.readFileSync(API_KEYS_PATH, 'utf-8')) as WebsiteApiKeyStore;
      }
    } catch {
      // Corrupt store — start fresh
    }
    return {};
  }

  function saveApiKeyStore(store: WebsiteApiKeyStore) {
    fs.mkdirSync(path.dirname(API_KEYS_PATH), { recursive: true });
    fs.writeFileSync(API_KEYS_PATH, JSON.stringify(store, null, 2), 'utf-8');
  }

  function generateApiKey(): string {
    const bytes = crypto.randomBytes(24).toString('hex');
    return `bpos_live_${bytes}`;
  }

  function ensureWebOrdersFile(shopId: string): string {
    fs.mkdirSync(WEB_ORDERS_DIR, { recursive: true });
    const file = path.join(WEB_ORDERS_DIR, `${shopId}.json`);
    if (!fs.existsSync(file)) fs.writeFileSync(file, '[]', 'utf-8');
    return file;
  }

  function readWebOrders(shopId: string): WebOrderStoredRecord[] {
    try {
      const parsed = JSON.parse(fs.readFileSync(ensureWebOrdersFile(shopId), 'utf-8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function writeWebOrders(shopId: string, orders: WebOrderStoredRecord[]) {
    fs.writeFileSync(ensureWebOrdersFile(shopId), JSON.stringify(orders, null, 2), 'utf-8');
  }

  function keysMatch(provided: string | undefined, expected: string | undefined): boolean {
    if (!provided || !expected || provided.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < provided.length; i++) diff |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
    return diff === 0;
  }

  function extractApiKey(req: { header(name: string): string | undefined; query: Record<string, unknown>; body?: Record<string, unknown> }): string | undefined {
    const headerKey = req.header('x-api-key') || req.header('authorization')?.replace(/^Bearer\s+/i, '');
    const queryKey = typeof req.query.apiKey === 'string' ? req.query.apiKey : undefined;
    const bodyKey = req.body && typeof req.body.apiKey === 'string' ? req.body.apiKey : undefined;
    return headerKey || queryKey || bodyKey;
  }

  // CORS so each shop's own website (different domain) can POST orders from browser JS
  app.use('/api/web-orders', (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-API-Key, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  /** Create (first time) or fetch this shop's website integration API key. */
  app.get('/api/shop/:shopId/website-api-key', (req, res) => {
    const shopId = sanitizeShopId(req.params.shopId);
    if (!shopId) {
      res.status(400).json({ ok: false, error: 'Invalid shop_id' });
      return;
    }
    const store = loadApiKeyStore();
    const existing = store[shopId];
    if (existing) {
      res.json({ ok: true, shop_id: shopId, apiKey: existing.apiKey, createdAt: existing.createdAt });
      return;
    }
    const record: WebsiteApiKeyRecord = { apiKey: generateApiKey(), createdAt: new Date().toISOString() };
    store[shopId] = record;
    saveApiKeyStore(store);
    res.json({ ok: true, shop_id: shopId, apiKey: record.apiKey, createdAt: record.createdAt, created: true });
  });

  /** Rotate (regenerate) or revoke the shop's website API key. */
  app.post('/api/shop/:shopId/website-api-key', (req, res) => {
    const shopId = sanitizeShopId(req.params.shopId);
    if (!shopId) {
      res.status(400).json({ ok: false, error: 'Invalid shop_id' });
      return;
    }
    const action = String(req.body?.action || 'generate');
    const store = loadApiKeyStore();
    if (action === 'revoke') {
      delete store[shopId];
      saveApiKeyStore(store);
      res.json({ ok: true, shop_id: shopId, apiKey: null, revoked: true });
      return;
    }
    const record: WebsiteApiKeyRecord = {
      apiKey: generateApiKey(),
      createdAt: store[shopId]?.createdAt || new Date().toISOString(),
      rotatedAt: new Date().toISOString(),
    };
    store[shopId] = record;
    saveApiKeyStore(store);
    res.json({ ok: true, shop_id: shopId, apiKey: record.apiKey, rotated: true });
  });

  /**
   * POST /api/web-orders/:shopId  — called by the shop's own website.
   * Auth: X-API-Key header (or ?apiKey= / body.apiKey).
   */
  app.post('/api/web-orders/:shopId', (req, res) => {
    const shopId = sanitizeShopId(req.params.shopId);
    if (!shopId) {
      res.status(400).json({ ok: false, error: 'Invalid shop_id' });
      return;
    }
    const store = loadApiKeyStore();
    const expected = store[shopId]?.apiKey;
    if (!expected) {
      res.status(403).json({ ok: false, error: 'No API key generated yet for this shop. Open POS -> Settings -> Website & generate one first.' });
      return;
    }
    if (!keysMatch(extractApiKey(req), expected)) {
      res.status(401).json({ ok: false, error: 'Invalid or missing X-API-Key for this shop.' });
      return;
    }

    const body = req.body || {};
    const items = Array.isArray(body.items) ? body.items : [];
    const cleanItems = items
      .map((raw: Record<string, unknown>, idx: number) => ({
        itemId: String(raw.itemId || raw.id || `web-item-${idx + 1}`).slice(0, 120),
        name: String(raw.name || `Item ${idx + 1}`).slice(0, 160),
        unitPrice: Math.max(0, Number(raw.unitPrice ?? raw.price ?? 0) || 0),
        quantity: Math.max(1, Math.round(Number(raw.quantity ?? raw.qty ?? 1) || 1)),
      }))
      .filter((i: { name: string }) => i.name.trim().length > 0);

    if (cleanItems.length === 0) {
      res.status(400).json({ ok: false, error: 'Order must contain at least one item: items[] with name, unitPrice, quantity.' });
      return;
    }

    const orderType = body.orderType === 'delivery' ? 'delivery' : 'takeaway';
    const computedTotal = Number(
      cleanItems.reduce((sum: number, i: { unitPrice: number; quantity: number }) => sum + i.unitPrice * i.quantity, 0).toFixed(2)
    );
    const grandTotal = Number.isFinite(Number(body.grandTotal)) && Number(body.grandTotal) > 0
      ? Number(Number(body.grandTotal).toFixed(2))
      : computedTotal;

    const orderId = `web-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const record: WebOrderStoredRecord = {
      orderId,
      shopId,
      customerUid: 'website-api',
      customerName: String(body.customerName || body.name || 'Website Guest').slice(0, 120),
      customerPhone: body.customerPhone || body.phone ? String(body.customerPhone || body.phone).slice(0, 40) : undefined,
      deliveryAddress: orderType === 'delivery' && (body.deliveryAddress || body.address)
        ? String(body.deliveryAddress || body.address).slice(0, 300)
        : undefined,
      orderType,
      status: 'pending',
      items: cleanItems,
      grandTotal,
      note: body.note ? String(body.note).slice(0, 500) : undefined,
      source: body.source ? String(body.source).slice(0, 120) : 'shop_website',
      createdAtMs: Date.now(),
    };

    const orders = readWebOrders(shopId);
    orders.unshift(record);
    writeWebOrders(shopId, orders.slice(0, 300));

    res.json({ ok: true, shop_id: shopId, orderId, status: record.status, grandTotal, itemCount: cleanItems.length });
  });

  /** POS polls pending website orders here. */
  app.get('/api/web-orders/:shopId', (req, res) => {
    const shopId = sanitizeShopId(req.params.shopId);
    if (!shopId) {
      res.status(400).json({ ok: false, error: 'Invalid shop_id' });
      return;
    }
    const store = loadApiKeyStore();
    const expected = store[shopId]?.apiKey;
    if (!expected || !keysMatch(extractApiKey(req), expected)) {
      res.status(401).json({ ok: false, error: 'Valid shop API key required (X-API-Key header or ?apiKey=).' });
      return;
    }
    const status = typeof req.query.status === 'string' ? req.query.status : 'pending';
    const orders = readWebOrders(shopId).filter((o) => (status === 'all' ? true : o.status === status));
    res.json({ ok: true, shop_id: shopId, orders });
  });

  /** Update website order status (accepted / completed / cancelled / rejected) from the POS. */
  app.post('/api/web-orders/:shopId/:orderId/status', (req, res) => {
    const shopId = sanitizeShopId(req.params.shopId);
    const orderId = String(req.params.orderId || '');
    if (!shopId || !orderId) {
      res.status(400).json({ ok: false, error: 'Invalid shop_id or orderId' });
      return;
    }
    const store = loadApiKeyStore();
    const expected = store[shopId]?.apiKey;
    if (!expected || !keysMatch(extractApiKey(req), expected)) {
      res.status(401).json({ ok: false, error: 'Valid shop API key required (X-API-Key header or ?apiKey=).' });
      return;
    }
    const status = String(req.body?.status || '');
    if (!['pending', 'accepted', 'completed', 'cancelled', 'rejected'].includes(status)) {
      res.status(400).json({ ok: false, error: 'status must be pending|accepted|completed|cancelled|rejected' });
      return;
    }
    const orders = readWebOrders(shopId);
    const target = orders.find((o) => o.orderId === orderId);
    if (!target) {
      res.status(404).json({ ok: false, error: 'Order not found' });
      return;
    }
    target.status = status as WebOrderStoredRecord['status'];
    writeWebOrders(shopId, orders);
    res.json({ ok: true, shop_id: shopId, orderId, status: target.status });
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'butterpos-pro', timestamp: new Date().toISOString() });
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
    const osPrinters = await listSystemOsPrinters(true);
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
