import { computeCartTotals, formatMoney, roundMoney } from '../core/posEngine';
import type {
  Category,
  KdsTicket,
  KotStation,
  MenuItem,
  MenuModifier,
  Order,
  OrderItem,
  OrderType,
  PrinterSettings,
  ShopConfig,
} from '../types/pos';

export type ExternalOrderSource = 'website' | 'whatsapp';

export interface IncomingExternalOrderItem {
  menuItemId?: string;
  sku?: string;
  name: string;
  quantity: number;
  unitPrice?: number;
  variantName?: string;
  modifiers?: MenuModifier[];
  kitchenNote?: string;
}

export interface IncomingExternalOrder {
  id: string;
  shopId: string;
  source: ExternalOrderSource;
  orderType: OrderType;
  customerName: string;
  customerPhone: string;
  deliveryAddress?: string;
  tableName?: string;
  orderNote?: string;
  sourceDomain?: string;
  whatsappFrom?: string;
  whatsappMessageId?: string;
  items: IncomingExternalOrderItem[];
  createdAt: string;
}

export interface ParsedWhatsAppOrder {
  items: IncomingExternalOrderItem[];
  orderType: OrderType;
  customerName: string;
  customerPhone: string;
  deliveryAddress: string;
  tableName: string;
  orderNote: string;
  unmatchedLines: string[];
}

function normalizeToken(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function findMenuItemMatch(query: string, menuItems: MenuItem[]): {
  item: MenuItem;
  variantName?: string;
  unitPrice: number;
} | null {
  const cleanQuery = query.trim();
  if (!cleanQuery) return null;

  const lower = cleanQuery.toLowerCase();

  // Extract optional "(Variant)" suffix e.g. "Zinger Burger (Large)"
  let baseQuery = cleanQuery;
  let variantHint = '';
  const parenMatch = /^(.*?)\s*\(([^)]+)\)\s*$/.exec(cleanQuery);
  if (parenMatch) {
    baseQuery = parenMatch[1].trim();
    variantHint = parenMatch[2].trim().toLowerCase();
  }

  const baseNorm = normalizeToken(baseQuery);
  const fullNorm = normalizeToken(cleanQuery);

  // 1. Exact SKU, Barcode, or ID match
  const byCode = menuItems.find(
    (m) =>
      m.available !== false &&
      (m.id.toLowerCase() === lower ||
        m.sku.toLowerCase() === lower ||
        (m.barcode && m.barcode.toLowerCase() === lower) ||
        m.sku.toLowerCase() === baseQuery.toLowerCase())
  );
  if (byCode) {
    const matchedVariant = variantHint
      ? byCode.variants.find((v) => v.name.toLowerCase().includes(variantHint))
      : undefined;
    return {
      item: byCode,
      variantName: matchedVariant?.name,
      unitPrice: matchedVariant ? matchedVariant.priceOverride : byCode.price,
    };
  }

  // 2. Exact normalized name match
  const exact = menuItems.find(
    (m) =>
      m.available !== false &&
      (normalizeToken(m.name) === baseNorm || normalizeToken(m.name) === fullNorm)
  );
  if (exact) {
    const matchedVariant = variantHint
      ? exact.variants.find((v) => v.name.toLowerCase().includes(variantHint))
      : undefined;
    return {
      item: exact,
      variantName: matchedVariant?.name,
      unitPrice: matchedVariant ? matchedVariant.priceOverride : exact.price,
    };
  }

  // 3. Partial / contains / token overlap match (prefer longest matching menu name)
  const candidates = menuItems
    .filter((m) => m.available !== false)
    .map((m) => {
      const mNorm = normalizeToken(m.name);
      if (!mNorm || !baseNorm) return { m, score: 0 };
      if (mNorm.includes(baseNorm) || baseNorm.includes(mNorm)) {
        return { m, score: 100 + Math.min(mNorm.length, baseNorm.length) };
      }
      const queryWords = baseNorm.split(' ').filter((w) => w.length >= 2);
      const itemWords = new Set(mNorm.split(' ').filter((w) => w.length >= 2));
      const overlap = queryWords.filter((w) => itemWords.has(w)).length;
      if (overlap > 0 && overlap >= Math.ceil(queryWords.length * 0.6)) {
        return { m, score: overlap * 20 };
      }
      return { m, score: 0 };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score);

  if (candidates.length > 0) {
    const best = candidates[0].m;
    const matchedVariant = variantHint
      ? best.variants.find((v) => v.name.toLowerCase().includes(variantHint))
      : undefined;
    return {
      item: best,
      variantName: matchedVariant?.name,
      unitPrice: matchedVariant ? matchedVariant.priceOverride : best.price,
    };
  }

  return null;
}

export function parseWhatsAppOrderMessage(
  rawText: string,
  menuItems: MenuItem[],
  senderPhone = '',
  senderName = ''
): ParsedWhatsAppOrder {
  const result: ParsedWhatsAppOrder = {
    items: [],
    orderType: 'takeaway',
    customerName: senderName.trim() || 'WhatsApp Customer',
    customerPhone: senderPhone.trim(),
    deliveryAddress: '',
    tableName: '',
    orderNote: '',
    unmatchedLines: [],
  };

  if (!rawText || !rawText.trim()) {
    return result;
  }

  // Split by newlines, or commas when single-line order list is sent
  const rawLines = rawText
    .split(/\r?\n/)
    .flatMap((line) => {
      const trimmed = line.trim();
      if (!trimmed) return [];
      // Only split on commas if line isn't an Address/Note/Name metadata line
      if (/^(name|customer|phone|mobile|contact|address|addr|location|type|order\s*type|note|notes|table|instructions)\s*[:=-]/i.test(trimmed)) {
        return [trimmed];
      }
      return trimmed.includes(',') ? trimmed.split(',').map((s) => s.trim()).filter(Boolean) : [trimmed];
    });

  for (const line of rawLines) {
    const clean = line.replace(/^[-•*]\s*/, '').trim();
    if (!clean) continue;

    // Metadata key: value parsing
    const metaMatch = /^([a-zA-Z\s]+?)\s*[:=-]\s*(.+)$/.exec(clean);
    if (metaMatch) {
      const key = metaMatch[1].trim().toLowerCase();
      const val = metaMatch[2].trim();

      if (/^(name|customer|customer name)$/.test(key)) {
        if (val) result.customerName = val;
        continue;
      }
      if (/^(phone|mobile|cell|contact|tel|whatsapp)$/.test(key)) {
        if (val) result.customerPhone = val;
        continue;
      }
      if (/^(address|addr|location|deliver to|delivery address)$/.test(key)) {
        if (val) {
          result.deliveryAddress = val;
          result.orderType = 'delivery';
        }
        continue;
      }
      if (/^(table|tbl|table no|table number)$/.test(key)) {
        if (val) {
          result.tableName = val;
          result.orderType = 'dine_in';
        }
        continue;
      }
      if (/^(type|order type|service)$/.test(key)) {
        const lowerVal = val.toLowerCase();
        if (lowerVal.includes('deliv')) result.orderType = 'delivery';
        else if (lowerVal.includes('dine') || lowerVal.includes('table')) result.orderType = 'dine_in';
        else result.orderType = 'takeaway';
        continue;
      }
      if (/^(note|notes|instructions|comment|remarks)$/.test(key)) {
        result.orderNote = result.orderNote ? `${result.orderNote}; ${val}` : val;
        continue;
      }
    }

    // Inline keyword checks (e.g. "Delivery", "Takeaway", "Table 5")
    if (/^(delivery|deliver)$/i.test(clean)) {
      result.orderType = 'delivery';
      continue;
    }
    if (/^(takeaway|take away|pickup|pick up)$/i.test(clean)) {
      result.orderType = 'takeaway';
      continue;
    }
    const tableOnlyMatch = /^table\s*#?\s*([a-z0-9-]+)$/i.exec(clean);
    if (tableOnlyMatch) {
      result.tableName = `Table ${tableOnlyMatch[1]}`;
      result.orderType = 'dine_in';
      continue;
    }

    // Ignore conversational greetings / order header lines
    if (/^(hi|hello|salam|assalam|assalamu|new order|order|menu|please|thanks|thank you)[!.\s]*$/i.test(clean)) {
      continue;
    }

    // Item quantity + name patterns:
    // "2x Zinger Burger", "2 x Zinger Burger", "1.5*Chicken", "Zinger Burger x2", "Zinger Burger x 2", "2 Zinger Burger"
    let quantity = 1;
    let itemQuery = clean;
    let inlineNote: string | undefined;

    // Optional trailing note after " - " or " | "
    const noteSplit = /^(.*?)\s+(?:\||—|--)\s+(.+)$/.exec(itemQuery);
    if (noteSplit) {
      itemQuery = noteSplit[1].trim();
      inlineNote = noteSplit[2].trim();
    }

    const prefixQty = /^(\d+(?:\.\d+)?)\s*(?:x|\*|pcs?|qty)?\s+(.+)$/i.exec(itemQuery);
    const tightPrefixQty = /^(\d+(?:\.\d+)?)\s*[x*]\s*(.+)$/i.exec(itemQuery);
    const suffixQty = /^(.+?)\s*[x*]\s*(\d+(?:\.\d+)?)$/i.exec(itemQuery);

    if (tightPrefixQty) {
      quantity = Math.max(0.1, Number(tightPrefixQty[1]) || 1);
      itemQuery = tightPrefixQty[2].trim();
    } else if (prefixQty) {
      quantity = Math.max(0.1, Number(prefixQty[1]) || 1);
      itemQuery = prefixQty[2].trim();
    } else if (suffixQty) {
      itemQuery = suffixQty[1].trim();
      quantity = Math.max(0.1, Number(suffixQty[2]) || 1);
    }

    // Strip any trailing "@ PKR 500" or "= 500" copied from storefront formatted WhatsApp messages
    itemQuery = itemQuery.replace(/\s*(?:@|=)\s*[a-zA-Z]{0,4}\s*[\d,.]+\s*$/, '').trim();

    const matched = findMenuItemMatch(itemQuery, menuItems);
    if (matched) {
      result.items.push({
        menuItemId: matched.item.id,
        sku: matched.item.sku,
        name: matched.item.name,
        quantity,
        unitPrice: matched.unitPrice,
        variantName: matched.variantName,
        modifiers: [],
        kitchenNote: inlineNote,
      });
    } else {
      result.unmatchedLines.push(clean);
    }
  }

  if (result.deliveryAddress && result.orderType !== 'dine_in') {
    result.orderType = 'delivery';
  }

  return result;
}

function resolveCatalogItemAndPrice(
  incomingItem: IncomingExternalOrderItem,
  menuItems: MenuItem[],
  categories: Category[]
): {
  menuItem?: MenuItem;
  kotStation: KotStation;
  categoryId: string;
  resolvedName: string;
  resolvedUnitPrice: number;
  resolvedModifiers: MenuModifier[];
} {
  const catalogMatch = menuItems.find(
    (m) =>
      (incomingItem.menuItemId && m.id === incomingItem.menuItemId) ||
      (incomingItem.sku && m.sku.toLowerCase() === incomingItem.sku.toLowerCase()) ||
      normalizeToken(m.name) === normalizeToken(incomingItem.name)
  );

  if (!catalogMatch) {
    return {
      kotStation: 'hot_kitchen',
      categoryId: categories[0]?.id || 'cat_general',
      resolvedName: incomingItem.name,
      resolvedUnitPrice: Math.max(0, Number(incomingItem.unitPrice) || 0),
      resolvedModifiers: Array.isArray(incomingItem.modifiers) ? incomingItem.modifiers : [],
    };
  }

  const category = categories.find((c) => c.id === catalogMatch.categoryId);
  const kotStation: KotStation = category?.kotStation || 'hot_kitchen';

  // Recalculate unit price strictly from catalog (prevents price tampering from untrusted websites)
  const matchedVariant = incomingItem.variantName
    ? catalogMatch.variants.find(
        (v) => v.name.toLowerCase() === incomingItem.variantName!.toLowerCase()
      )
    : undefined;
  const resolvedUnitPrice = matchedVariant ? matchedVariant.priceOverride : catalogMatch.price;

  // Validate modifiers against catalog modifiers when defined
  const requestedModifiers = Array.isArray(incomingItem.modifiers) ? incomingItem.modifiers : [];
  const resolvedModifiers: MenuModifier[] = requestedModifiers
    .map((reqMod) => {
      const catMod = catalogMatch.modifiers.find(
        (m) => m.id === reqMod.id || m.name.toLowerCase() === reqMod.name.toLowerCase()
      );
      return catMod || null;
    })
    .filter((m): m is MenuModifier => m !== null);

  return {
    menuItem: catalogMatch,
    kotStation,
    categoryId: catalogMatch.categoryId,
    resolvedName: catalogMatch.name,
    resolvedUnitPrice,
    resolvedModifiers,
  };
}

export function buildAutoLandedPosOrderAndTickets(params: {
  shop: ShopConfig;
  categories: Category[];
  menuItems: MenuItem[];
  printers: PrinterSettings;
  incomingOrder: IncomingExternalOrder;
  nextOrderSeq: number;
  nextTokenNumber: number;
}): {
  order: Order;
  kdsTickets: KdsTicket[];
  nextOrderSeq: number;
  nextTokenNumber: number;
} {
  const { shop, categories, menuItems, printers, incomingOrder, nextOrderSeq, nextTokenNumber } =
    params;

  const orderId = `ord_ext_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const prefix = incomingOrder.source === 'whatsapp' ? 'WA' : 'WEB';
  const orderNumber = `${prefix}-${nextOrderSeq}`;
  const nowIso = incomingOrder.createdAt || new Date().toISOString();

  const orderItems: OrderItem[] = incomingOrder.items.map((rawItem, index) => {
    const resolved = resolveCatalogItemAndPrice(rawItem, menuItems, categories);
    return {
      lineId: `line_${Date.now()}_${index}_${Math.random().toString(36).slice(2, 5)}`,
      menuItemId: resolved.menuItem?.id || rawItem.menuItemId || `ext_${index}`,
      name: resolved.resolvedName,
      categoryId: resolved.categoryId,
      kotStation: resolved.kotStation,
      quantity: Math.max(0.1, roundMoney(Number(rawItem.quantity) || 1)),
      unitPrice: roundMoney(resolved.resolvedUnitPrice),
      variantName: rawItem.variantName,
      modifiers: resolved.resolvedModifiers,
      kitchenNote: rawItem.kitchenNote,
    };
  });

  const deliveryFee =
    incomingOrder.orderType === 'delivery' ? Number(shop.deliveryFee || 0) : 0;
  const serviceRate =
    incomingOrder.orderType === 'dine_in' ? Number(shop.serviceChargePercent || 0) : 0;

  const totals = computeCartTotals(
    orderItems,
    undefined,
    Number(shop.taxRate || 0),
    shop.taxMode || 'exclusive',
    0,
    serviceRate,
    deliveryFee,
    0
  );

  const sourceLabel =
    incomingOrder.source === 'whatsapp' ? 'WhatsApp Auto-Order' : 'Online Website';

  const order: Order = {
    id: orderId,
    shop_id: shop.shop_id,
    orderNumber,
    tokenNumber: nextTokenNumber,
    orderType: incomingOrder.orderType || 'takeaway',
    tableName: incomingOrder.tableName || undefined,
    orderNote: [
      incomingOrder.source === 'whatsapp'
        ? `[WhatsApp: ${incomingOrder.customerPhone || incomingOrder.whatsappFrom || 'Auto'}]`
        : incomingOrder.sourceDomain
          ? `[Website: ${incomingOrder.sourceDomain}]`
          : '[Website Order]',
      incomingOrder.orderNote,
    ]
      .filter(Boolean)
      .join(' '),
    status: 'open',
    sourceChannel: incomingOrder.source,
    externalOrderId: incomingOrder.id,
    items: orderItems,
    subtotal: totals.subtotal,
    discountTotal: totals.discountTotal,
    serviceChargeAmount: totals.serviceChargeAmount || undefined,
    deliveryFeeAmount: totals.deliveryFeeAmount || undefined,
    taxTotal: totals.taxTotal,
    grandTotal: totals.grandTotal,
    payments: [],
    paidTotal: 0,
    changeDue: 0,
    loyaltyPointsEarned: 0,
    loyaltyPointsRedeemed: 0,
    loyaltyDiscountAmount: 0,
    customerName: incomingOrder.customerName || sourceLabel,
    customerPhone: incomingOrder.customerPhone || incomingOrder.whatsappFrom || undefined,
    deliveryInfo:
      incomingOrder.orderType === 'delivery'
        ? {
            customerName: incomingOrder.customerName || sourceLabel,
            phone: incomingOrder.customerPhone || incomingOrder.whatsappFrom || '',
            address: incomingOrder.deliveryAddress || 'Address pending confirmation',
            riderName: '',
          }
        : undefined,
    createdByUserId: incomingOrder.source === 'whatsapp' ? 'whatsapp-auto' : 'website-auto',
    createdByName: sourceLabel,
    createdAt: nowIso,
    kotSentAt: nowIso,
  };

  // Build kitchen KOT tickets (respect splitKotByCategory)
  const stationGroups = new Map<KotStation, OrderItem[]>();
  if (printers.splitKotByCategory) {
    for (const item of orderItems) {
      const group = stationGroups.get(item.kotStation) || [];
      group.push(item);
      stationGroups.set(item.kotStation, group);
    }
  } else if (orderItems.length > 0) {
    stationGroups.set('hot_kitchen', orderItems);
  }

  const kdsTickets: KdsTicket[] = Array.from(stationGroups.entries()).map(([station, items]) => ({
    id: `kds_${Date.now()}_${station}_${Math.random().toString(36).slice(2, 5)}`,
    orderId,
    orderNumber,
    tokenNumber: nextTokenNumber,
    orderType: order.orderType,
    tableName:
      order.tableName ||
      (incomingOrder.source === 'whatsapp' ? 'WhatsApp' : 'Online Web'),
    waiterName: sourceLabel,
    station,
    status: 'queued',
    items,
    createdAt: nowIso,
  }));

  return {
    order,
    kdsTickets,
    nextOrderSeq: nextOrderSeq + 1,
    nextTokenNumber: nextTokenNumber + 1,
  };
}

export function buildWhatsAppConfirmationReply(
  order: Order,
  shopName: string,
  currency: string
): string {
  const lines = [
    `Order Received - ${shopName}`,
    `Order #: ${order.orderNumber} (Token #${String(order.tokenNumber).padStart(3, '0')})`,
    `Type: ${order.orderType.replace('_', ' ').toUpperCase()}`,
    ...order.items.map((i) => `- ${i.quantity}x ${i.name}${i.variantName ? ` (${i.variantName})` : ''}`),
    `Total: ${formatMoney(order.grandTotal, currency)}`,
    'Your order has been placed directly in our kitchen POS.',
  ];
  return lines.join('\n');
}
