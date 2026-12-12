/**
 * Website -> POS order ingestion over the local ButterPOS backend.
 *
 * Every shop gets its own API key. The shop's own website (any domain, any
 * framework) POSTs orders to /api/web-orders/:shopId with the X-API-Key header,
 * and the POS polls pending orders so staff can accept them into billing + KDS
 * exactly like storefront orders.
 */
import type { WebOrderRecord } from './firebaseSyncService';

const API_BASE = '/api';

export interface WebsiteOrderItemInput {
  itemId?: string;
  name: string;
  unitPrice: number;
  quantity: number;
}

export interface WebsiteOrderSubmission {
  customerName?: string;
  customerPhone?: string;
  orderType?: 'takeaway' | 'delivery';
  deliveryAddress?: string;
  note?: string;
  source?: string;
  items: WebsiteOrderItemInput[];
  grandTotal?: number;
}

export interface WebsiteOrderApiResult {
  ok: boolean;
  orderId?: string;
  grandTotal?: number;
  error?: string;
}

async function parseJsonSafe(resp: Response): Promise<Record<string, unknown> | null> {
  try {
    return (await resp.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Fetch (or lazily create) the shop's website API key. Returns null when the backend is offline. */
export async function ensureWebsiteApiKey(shopId: string): Promise<string | null> {
  if (!shopId) return null;
  try {
    const resp = await fetch(`${API_BASE}/shop/${encodeURIComponent(shopId)}/website-api-key`);
    if (!resp.ok) return null;
    const json = await parseJsonSafe(resp);
    const key = json?.apiKey;
    return typeof key === 'string' && key.length > 0 ? key : null;
  } catch {
    return null;
  }
}

/** Rotate the key (invalidates the old one — previous website integrations must update). */
export async function rotateWebsiteApiKey(shopId: string): Promise<string | null> {
  if (!shopId) return null;
  try {
    const resp = await fetch(`${API_BASE}/shop/${encodeURIComponent(shopId)}/website-api-key`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'generate' }),
    });
    if (!resp.ok) return null;
    const json = await parseJsonSafe(resp);
    const key = json?.apiKey;
    return typeof key === 'string' && key.length > 0 ? key : null;
  } catch {
    return null;
  }
}

/** Revoke the key so no website can push orders until a new one is generated. */
export async function revokeWebsiteApiKey(shopId: string): Promise<boolean> {
  if (!shopId) return false;
  try {
    const resp = await fetch(`${API_BASE}/shop/${encodeURIComponent(shopId)}/website-api-key`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'revoke' }),
    });
    return resp.ok;
  } catch {
    return false;
  }
}

/** Push an order from the shop's website into the POS pending queue. */
export async function submitWebsiteOrder(
  shopId: string,
  apiKey: string,
  order: WebsiteOrderSubmission
): Promise<WebsiteOrderApiResult> {
  try {
    const resp = await fetch(`${API_BASE}/web-orders/${encodeURIComponent(shopId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': apiKey },
      body: JSON.stringify(order),
    });
    const json = await parseJsonSafe(resp);
    if (!resp.ok || !json?.ok) {
      return {
        ok: false,
        error:
          (typeof json?.error === 'string' && json.error) ||
          `Order push failed (HTTP ${resp.status}).`,
      };
    }
    return {
      ok: true,
      orderId: typeof json.orderId === 'string' ? json.orderId : undefined,
      grandTotal: typeof json.grandTotal === 'number' ? json.grandTotal : undefined,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Could not reach the POS backend.',
    };
  }
}

/** Poll orders (default: pending) for the POS to accept into billing + KDS. */
export async function fetchWebsiteOrders(
  shopId: string,
  apiKey: string,
  status: 'pending' | 'accepted' | 'completed' | 'cancelled' | 'rejected' | 'all' = 'pending'
): Promise<WebOrderRecord[]> {
  try {
    const resp = await fetch(
      `${API_BASE}/web-orders/${encodeURIComponent(shopId)}?status=${status}&apiKey=${encodeURIComponent(apiKey)}`
    );
    if (!resp.ok) return [];
    const json = await parseJsonSafe(resp);
    const orders = json?.orders;
    return Array.isArray(orders) ? (orders as WebOrderRecord[]) : [];
  } catch {
    return [];
  }
}

/** Report an accept/complete/cancel decision back so the website stops seeing it as pending. */
export async function updateWebsiteOrderStatus(
  shopId: string,
  apiKey: string,
  orderId: string,
  status: 'accepted' | 'completed' | 'cancelled' | 'rejected'
): Promise<boolean> {
  try {
    const resp = await fetch(
      `${API_BASE}/web-orders/${encodeURIComponent(shopId)}/${encodeURIComponent(orderId)}/status`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-Key': apiKey },
        body: JSON.stringify({ status }),
      }
    );
    return resp.ok;
  } catch {
    return false;
  }
}

/**
 * Copy-paste integration snippets for a shop's own website developer:
 * plain fetch, curl, and an HTML button that posts a cart.
 */
export function buildWebsiteOrderSnippets(
  shopId: string,
  apiKey: string,
  baseUrl?: string
): { origin: string; fetchSnippet: string; curlSnippet: string; htmlSnippet: string; payloadSpec: string } {
  const origin =
    baseUrl ||
    (typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'http://localhost:3000');
  const endpoint = `${origin}/api/web-orders/${shopId}`;

  const fetchSnippet = `// ButterPOS Pro — send a website order straight into the POS
const BUTTERPOS_API_KEY = '${apiKey}';
const BUTTERPOS_ENDPOINT = '${endpoint}';

async function sendOrderToPos(cart, customer) {
  const res = await fetch(BUTTERPOS_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': BUTTERPOS_API_KEY
    },
    body: JSON.stringify({
      customerName: customer.name,
      customerPhone: customer.phone,
      orderType: 'delivery',            // 'takeaway' or 'delivery'
      deliveryAddress: customer.address, // required when orderType = 'delivery'
      note: 'Please call on arrival',
      source: 'myshop.com',
      items: cart.map((line) => ({
        itemId: line.id,
        name: line.name,
        unitPrice: line.price,
        quantity: line.qty
      }))
    })
  });
  const data = await res.json();
  if (!data.ok) throw new Error(data.error);
  console.log('Order sent to POS:', data.orderId, 'Total:', data.grandTotal);
  return data;
}`;

  const curlSnippet = `curl -X POST "${endpoint}" \\
  -H "Content-Type: application/json" \\
  -H "X-API-Key: ${apiKey}" \\
  -d '{
    "customerName": "Ali Khan",
    "customerPhone": "+92 300 1234567",
    "orderType": "delivery",
    "deliveryAddress": "House 12, Street 4, Lahore",
    "items": [
      { "name": "Zinger Burger", "unitPrice": 550, "quantity": 2 },
      { "name": "Pepsi 500ml",   "unitPrice": 120, "quantity": 1 }
    ]
  }'`;

  const htmlSnippet = `<!-- Paste into your shop's checkout page -->
<button id="pos-order-btn">Order via POS</button>
<script>
document.getElementById('pos-order-btn').onclick = async () => {
  const res = await fetch('${endpoint}', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': '${apiKey}'
    },
    body: JSON.stringify({
      customerName: document.getElementById('name').value,
      customerPhone: document.getElementById('phone').value,
      orderType: 'delivery',
      deliveryAddress: document.getElementById('address').value,
      items: [
        { name: 'Zinger Burger', unitPrice: 550, quantity: 2 }
      ]
    })
  });
  const data = await res.json();
  alert(data.ok ? 'Order sent to the restaurant!' : data.error);
};
</script>`;

  const payloadSpec = `POST ${endpoint}
Headers: Content-Type: application/json, X-API-Key: ${apiKey}

{
  "customerName":   "string  (optional)",
  "customerPhone":  "string  (optional)",
  "orderType":      "takeaway | delivery   (default: takeaway)",
  "deliveryAddress":"string  (required for delivery)",
  "note":           "string  (optional)",
  "source":         "string  (optional, e.g. myshop.com)",
  "grandTotal":     "number  (optional — server computes from items)",
  "items": [
    { "itemId": "string (optional)", "name": "string", "unitPrice": 0, "quantity": 1 }
  ]
}

Response: { ok, orderId, status: "pending", grandTotal, itemCount }
Then open the POS -> Website Orders bell to accept it into billing + KDS.`;

  return { origin, fetchSnippet, curlSnippet, htmlSnippet, payloadSpec };
}
