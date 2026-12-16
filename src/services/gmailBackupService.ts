import { createBackupEnvelope, roundMoney, validateRestoreEnvelope } from '../core/posEngine';
import type { BackupEnvelope, ShopDatabase } from '../types/pos';

const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';

export interface GmailBackupSummaryItem {
  messageId: string;
  subject: string;
  shopId: string;
  checksum?: string;
  dateIso: string;
  snippet: string;
  filename?: string;
  attachmentId?: string;
}

export function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function utf8ToBase64Url(text: string): string {
  return utf8ToBase64(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToUtf8(base64Url: string): string {
  const padded = base64Url.replace(/-/g, '+').replace(/_/g, '/').padEnd(
    base64Url.length + ((4 - (base64Url.length % 4)) % 4),
    '='
  );
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export function buildEmailBackupSubject(shopId: string, checksum: string): string {
  return `[TRIVOX-BACKUP][${shopId}][${checksum}]`;
}

export function parseEmailBackupSubject(
  subject: string
): { shopId: string; checksum: string } | null {
  const match = /\[TRIVOX-BACKUP\]\[([^\]]+)\]\[([^\]]+)\]/i.exec(subject || '');
  if (!match) return null;
  return {
    shopId: match[1].trim(),
    checksum: match[2].trim(),
  };
}

export function buildRfc2822BackupMimeMessage(params: {
  toEmail: string;
  fromEmail: string;
  envelope: BackupEnvelope;
}): string {
  const { toEmail, fromEmail, envelope } = params;
  const db = envelope.data;
  const boundary = `trivox_backup_${Date.now().toString(36)}`;
  const datePart = (envelope.exported_at || new Date().toISOString()).slice(0, 10);
  const filename = `TrivoxPOS_${envelope.shop_id}_${datePart}_${envelope.checksum}.json`;
  const subject = buildEmailBackupSubject(envelope.shop_id, envelope.checksum);

  const settledRev = roundMoney(
    db.orders.filter((o) => o.status === 'settled').reduce((s, o) => s + o.grandTotal, 0)
  );
  const bodyText = [
    `Trivox POS Automatic Backup Archive`,
    `Shop: ${db.shop.name} (${db.shop.branch}, ${db.shop.city})`,
    `Shop ID: ${envelope.shop_id}`,
    `Timestamp: ${new Date(envelope.exported_at).toLocaleString()}`,
    `Checksum: ${envelope.checksum}`,
    `Menu Items: ${db.menuItems.length}`,
    `Orders: ${db.orders.length} (Settled Revenue: ${db.shop.currency} ${settledRev.toLocaleString()})`,
    `Customers: ${db.customers.length}`,
    `Shifts: ${db.shifts.length}`,
    ``,
    `To restore this backup on any device, open Trivox POS -> Backups & Cloud -> Gmail Auto-Backup -> Scan & Restore.`,
  ].join('\r\n');

  const jsonAttachmentBase64 = utf8ToBase64(JSON.stringify(envelope, null, 2));
  const wrappedAttachment =
    jsonAttachmentBase64.match(/.{1,76}/g)?.join('\r\n') || jsonAttachmentBase64;

  const mimeLines = [
    `From: ${fromEmail}`,
    `To: ${toEmail}`,
    `Subject: ${subject}`,
    `MIME-Version: 1.0`,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    ``,
    `--${boundary}`,
    `Content-Type: text/plain; charset="UTF-8"`,
    `Content-Transfer-Encoding: 7bit`,
    ``,
    bodyText,
    ``,
    `--${boundary}`,
    `Content-Type: application/json; name="${filename}"`,
    `Content-Disposition: attachment; filename="${filename}"`,
    `Content-Transfer-Encoding: base64`,
    ``,
    wrappedAttachment,
    `--${boundary}--`,
  ].join('\r\n');

  return utf8ToBase64Url(mimeLines);
}

export async function fetchGmailProfileEmail(accessToken: string): Promise<string> {
  const resp = await fetch(`${GMAIL_API_BASE}/profile`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    throw new Error(`Gmail profile check failed (${resp.status}): ${text || resp.statusText}`);
  }
  const data = (await resp.json()) as { emailAddress?: string };
  if (!data.emailAddress) {
    throw new Error('Could not determine connected Gmail email address.');
  }
  return data.emailAddress;
}

export async function sendBackupToConnectedEmail(
  db: ShopDatabase,
  accessToken: string,
  targetEmail?: string
): Promise<{
  messageId: string;
  email: string;
  checksum: string;
  sentAt: string;
}> {
  const email = (targetEmail || '').trim() || (await fetchGmailProfileEmail(accessToken));
  const envelope = createBackupEnvelope(db);
  const raw = buildRfc2822BackupMimeMessage({
    toEmail: email,
    fromEmail: email,
    envelope,
  });

  const resp = await fetch(`${GMAIL_API_BASE}/messages/send`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ raw }),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`Gmail backup send failed (${resp.status}): ${errText || resp.statusText}`);
  }

  const sentJson = (await resp.json()) as { id?: string };
  return {
    messageId: sentJson.id || `msg-${Date.now()}`,
    email,
    checksum: envelope.checksum,
    sentAt: envelope.exported_at,
  };
}

interface GmailMessagePart {
  filename?: string;
  mimeType?: string;
  body?: { attachmentId?: string; data?: string };
  parts?: GmailMessagePart[];
}

function findJsonBackupPart(part?: GmailMessagePart): GmailMessagePart | null {
  if (!part) return null;
  if (
    part.filename &&
    part.filename.toLowerCase().endsWith('.json') &&
    (part.body?.attachmentId || part.body?.data)
  ) {
    return part;
  }
  if (Array.isArray(part.parts)) {
    for (const child of part.parts) {
      const found = findJsonBackupPart(child);
      if (found) return found;
    }
  }
  return null;
}

export async function listEmailBackupsForShop(
  shopId: string,
  accessToken: string,
  maxResults = 12
): Promise<GmailBackupSummaryItem[]> {
  const q = `subject:"[TRIVOX-BACKUP][${shopId}]" has:attachment`;
  const listResp = await fetch(
    `${GMAIL_API_BASE}/messages?q=${encodeURIComponent(q)}&maxResults=${maxResults}`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!listResp.ok) {
    const errText = await listResp.text().catch(() => '');
    throw new Error(`Gmail search failed (${listResp.status}): ${errText || listResp.statusText}`);
  }
  const listJson = (await listResp.json()) as { messages?: Array<{ id: string }> };
  const ids = (listJson.messages || []).map((m) => m.id).slice(0, maxResults);
  if (ids.length === 0) return [];

  const details = await Promise.all(
    ids.map(async (id): Promise<GmailBackupSummaryItem | null> => {
      const msgResp = await fetch(`${GMAIL_API_BASE}/messages/${encodeURIComponent(id)}?format=full`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!msgResp.ok) return null;
      const msg = (await msgResp.json()) as {
        id: string;
        snippet?: string;
        internalDate?: string;
        payload?: GmailMessagePart & { headers?: Array<{ name?: string; value?: string }> };
      };
      const headers = msg.payload?.headers || [];
      const subject = headers.find((h) => h.name?.toLowerCase() === 'subject')?.value || '';
      const parsed = parseEmailBackupSubject(subject);
      if (!parsed || parsed.shopId !== shopId) return null;
      const part = findJsonBackupPart(msg.payload);
      const dateMs = Number(msg.internalDate || 0);
      return {
        messageId: msg.id,
        subject,
        shopId: parsed.shopId,
        checksum: parsed.checksum,
        dateIso: dateMs > 0 ? new Date(dateMs).toISOString() : new Date().toISOString(),
        snippet: msg.snippet || '',
        filename: part?.filename,
        attachmentId: part?.body?.attachmentId,
      };
    })
  );

  return details.filter((d): d is GmailBackupSummaryItem => Boolean(d));
}

export async function fetchAndParseEmailBackup(
  messageId: string,
  attachmentId: string | undefined,
  accessToken: string
): Promise<BackupEnvelope> {
  if (!attachmentId) {
    throw new Error('This Gmail backup message has no JSON attachment.');
  }
  const resp = await fetch(
    `${GMAIL_API_BASE}/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(
      attachmentId
    )}`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`Failed reading Gmail attachment (${resp.status}): ${errText || resp.statusText}`);
  }
  const att = (await resp.json()) as { data?: string };
  if (!att.data) {
    throw new Error('Gmail attachment returned empty content.');
  }
  const jsonText = base64UrlToUtf8(att.data);
  const parsed = JSON.parse(jsonText) as BackupEnvelope;
  return parsed;
}

export async function listAllAccountEmailBackups(
  accessToken: string,
  maxResults = 15
): Promise<GmailBackupSummaryItem[]> {
  const q = `subject:"[TRIVOX-BACKUP]" has:attachment`;
  const listResp = await fetch(
    `${GMAIL_API_BASE}/messages?q=${encodeURIComponent(q)}&maxResults=${maxResults}`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!listResp.ok) {
    return [];
  }
  const listJson = (await listResp.json()) as { messages?: Array<{ id: string }> };
  const ids = (listJson.messages || []).map((m) => m.id).slice(0, maxResults);
  if (ids.length === 0) return [];

  const details = await Promise.all(
    ids.map(async (id): Promise<GmailBackupSummaryItem | null> => {
      const msgResp = await fetch(`${GMAIL_API_BASE}/messages/${encodeURIComponent(id)}?format=full`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!msgResp.ok) return null;
      const msg = (await msgResp.json()) as {
        id: string;
        snippet?: string;
        internalDate?: string;
        payload?: GmailMessagePart & { headers?: Array<{ name?: string; value?: string }> };
      };
      const headers = msg.payload?.headers || [];
      const subject = headers.find((h) => h.name?.toLowerCase() === 'subject')?.value || '';
      const parsed = parseEmailBackupSubject(subject);
      if (!parsed) return null;
      const part = findJsonBackupPart(msg.payload);
      const dateMs = Number(msg.internalDate || 0);
      return {
        messageId: msg.id,
        subject,
        shopId: parsed.shopId,
        checksum: parsed.checksum,
        dateIso: dateMs > 0 ? new Date(dateMs).toISOString() : new Date().toISOString(),
        snippet: msg.snippet || '',
        filename: part?.filename,
        attachmentId: part?.body?.attachmentId,
      };
    })
  );

  return details
    .filter((d): d is GmailBackupSummaryItem => Boolean(d && d.attachmentId))
    .sort((a, b) => new Date(b.dateIso).getTime() - new Date(a.dateIso).getTime());
}

export async function findNewestValidGmailBackupForShop(
  shopId: string,
  shopName: string,
  accessToken: string
): Promise<{
  item: GmailBackupSummaryItem;
  envelope: BackupEnvelope;
  matchedBy: 'shop_id' | 'shop_name';
  allFound: GmailBackupSummaryItem[];
} | null> {
  const exactList = await listEmailBackupsForShop(shopId, accessToken, 12);
  for (const item of exactList) {
    if (!item.attachmentId) continue;
    try {
      const envelope = await fetchAndParseEmailBackup(item.messageId, item.attachmentId, accessToken);
      const check = validateRestoreEnvelope(envelope, shopId);
      if (check.validFormat && check.checksumMatch) {
        return { item, envelope, matchedBy: 'shop_id', allFound: exactList };
      }
    } catch {
      // Try next older backup if latest message attachment was corrupted
    }
  }

  // Fallback for new-device migration where user created/opened same shop name with another local shop_id
  const normalizedTargetName = shopName.trim().toLowerCase();
  if (!normalizedTargetName) return null;

  const accountList = await listAllAccountEmailBackups(accessToken, 15);
  for (const item of accountList) {
    if (!item.attachmentId) continue;
    try {
      const envelope = await fetchAndParseEmailBackup(item.messageId, item.attachmentId, accessToken);
      const check = validateRestoreEnvelope(envelope, shopId);
      if (!check.validFormat || !check.checksumMatch) continue;
      if (envelope.shop_name.trim().toLowerCase() === normalizedTargetName) {
        return {
          item,
          envelope,
          matchedBy: 'shop_name',
          allFound: exactList.length > 0 ? exactList : [item],
        };
      }
    } catch {
      // Continue scanning
    }
  }

  return null;
}
