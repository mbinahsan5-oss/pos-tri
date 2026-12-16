import { generateEan13Barcode, roundMoney } from '../core/posEngine';
import type {
  Category,
  KotStation,
  MenuItem,
  MenuModifier,
  MenuVariant,
  ProductUnit,
  ShopConfig,
} from '../types/pos';

export type MenuImportMode = 'merge' | 'replace';

export interface ParsedMenuImport {
  format: 'json' | 'csv';
  categories: Category[];
  items: MenuItem[];
  warnings: string[];
}

const VALID_UNITS: ProductUnit[] = ['pcs', 'kg', 'g', 'ltr', 'pack', 'box'];

const VALID_ICON_KEYS = new Set<NonNullable<MenuItem['iconKey']>>([
  'burger',
  'chicken',
  'fries',
  'drink',
  'coffee',
  'dessert',
  'pizza',
  'grocery',
  'dairy',
  'produce',
  'bakery',
  'pantry',
  'household',
]);

function slugifyId(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

function parsePriceNumber(raw: unknown): number {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? Math.max(0, roundMoney(raw)) : 0;
  }
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/[^0-9.-]/g, '');
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? Math.max(0, roundMoney(parsed)) : 0;
  }
  return 0;
}

function parseBool(raw: unknown, fallback: boolean): boolean {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return raw !== 0;
  if (typeof raw === 'string') {
    const v = raw.trim().toLowerCase();
    if (['true', 'yes', '1', 'y', 'on', 'active'].includes(v)) return true;
    if (['false', 'no', '0', 'n', 'off', 'inactive'].includes(v)) return false;
  }
  return fallback;
}

export function inferKotStationFromCategoryName(name: string): KotStation {
  const q = name.toLowerCase();
  if (
    /drink|beverage|juice|shake|tea|coffee|cafe|chai|lassi|soda|mocktail|smoothie|cold|chiller/.test(
      q
    )
  ) {
    return 'bar_cafe';
  }
  if (/dessert|sweet|cake|ice\s*cream|pastry|bakery|mithai|gulab|kulfi|waffle|brownie/.test(q)) {
    return 'dessert';
  }
  return 'hot_kitchen';
}

export function inferIconKey(
  itemName: string,
  categoryName: string,
  requested?: unknown
): NonNullable<MenuItem['iconKey']> {
  if (typeof requested === 'string') {
    const norm = requested.trim().toLowerCase() as NonNullable<MenuItem['iconKey']>;
    if (VALID_ICON_KEYS.has(norm)) return norm;
  }
  const text = `${categoryName} ${itemName}`.toLowerCase();
  if (/pizza|calzone|margherita|pepperoni|fajita/.test(text)) return 'pizza';
  if (/burger|zinger|smash|slider|patty/.test(text)) return 'burger';
  if (/chicken|wing|broast|tikka|karahi|bbq|grill|shawarma|roll|paratha|kebab|biryani/.test(text)) {
    return 'chicken';
  }
  if (/fries|nugget|loaded|appetizer|starter|side|samosa|pakora/.test(text)) return 'fries';
  if (/coffee|espresso|latte|cappuccino|mocha|chai|tea/.test(text)) return 'coffee';
  if (/drink|cola|pepsi|sprite|juice|shake|lassi|water|soda|mojito|lemonade/.test(text)) {
    return 'drink';
  }
  if (/cake|dessert|ice\s*cream|brownie|cookie|sweet|pudding|halwa|gulab|waffle/.test(text)) {
    return 'dessert';
  }
  if (/milk|cheese|yogurt|butter|dairy|cream/.test(text)) return 'dairy';
  if (/bread|bun|bakery|croissant|biscuit|rusk/.test(text)) return 'bakery';
  if (/apple|banana|mango|onion|tomato|potato|veg|fruit|produce|salad/.test(text)) return 'produce';
  if (/rice|flour|atta|oil|sugar|spice|dal|lentil|pasta|pantry/.test(text)) return 'pantry';
  if (/soap|detergent|shampoo|tissue|clean|household/.test(text)) return 'household';
  return 'burger';
}

function parsePipeVariants(raw: unknown): MenuVariant[] {
  if (Array.isArray(raw)) {
    return raw
      .map((entry, idx): MenuVariant | null => {
        if (!entry || typeof entry !== 'object') return null;
        const obj = entry as Record<string, unknown>;
        const name = String(obj.name || obj.label || obj.size || '').trim();
        if (!name) return null;
        const priceOverride = parsePriceNumber(obj.priceOverride ?? obj.price ?? obj.rate);
        return {
          id: String(obj.id || `var-${idx + 1}-${slugifyId(name)}`),
          name,
          priceOverride,
        };
      })
      .filter((v): v is MenuVariant => v !== null);
  }
  if (typeof raw !== 'string' || !raw.trim()) return [];
  return raw
    .split(/[|;]+/)
    .map((token, idx): MenuVariant | null => {
      const part = token.trim();
      if (!part) return null;
      const sepIdx = part.lastIndexOf(':');
      if (sepIdx <= 0) {
        return null;
      }
      const name = part.slice(0, sepIdx).trim();
      const priceOverride = parsePriceNumber(part.slice(sepIdx + 1));
      if (!name) return null;
      return {
        id: `var-${idx + 1}-${slugifyId(name)}`,
        name,
        priceOverride,
      };
    })
    .filter((v): v is MenuVariant => v !== null);
}

function parsePipeModifiers(raw: unknown): MenuModifier[] {
  if (Array.isArray(raw)) {
    return raw
      .map((entry, idx): MenuModifier | null => {
        if (!entry || typeof entry !== 'object') return null;
        const obj = entry as Record<string, unknown>;
        const name = String(obj.name || obj.label || '').trim();
        if (!name) return null;
        const priceDelta = parsePriceNumber(obj.priceDelta ?? obj.price ?? obj.delta ?? 0);
        return {
          id: String(obj.id || `mod-${idx + 1}-${slugifyId(name)}`),
          name,
          priceDelta,
        };
      })
      .filter((m): m is MenuModifier => m !== null);
  }
  if (typeof raw !== 'string' || !raw.trim()) return [];
  return raw
    .split(/[|;]+/)
    .map((token, idx): MenuModifier | null => {
      const part = token.trim();
      if (!part) return null;
      const sepIdx = part.lastIndexOf(':');
      if (sepIdx === -1) {
        return {
          id: `mod-${idx + 1}-${slugifyId(part)}`,
          name: part,
          priceDelta: 0,
        };
      }
      const name = part.slice(0, sepIdx).trim();
      const priceDelta = parsePriceNumber(part.slice(sepIdx + 1));
      if (!name) return null;
      return {
        id: `mod-${idx + 1}-${slugifyId(name)}`,
        name,
        priceDelta,
      };
    })
    .filter((m): m is MenuModifier => m !== null);
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const clean = text.replace(/^\uFEFF/, '');

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') {
        i += 1;
      }
      row.push(field.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  row.push(field.trim());
  if (row.some((c) => c !== '')) {
    rows.push(row);
  }
  return rows;
}

function normalizeCategoryRecord(raw: Record<string, unknown>, fallbackOrder: number): Category | null {
  const name = String(raw.name || raw.category || raw.title || '').trim();
  if (!name) return null;
  const stationRaw = String(raw.kotStation || raw.station || '').trim();
  const kotStation: KotStation =
    stationRaw === 'hot_kitchen' || stationRaw === 'bar_cafe' || stationRaw === 'dessert'
      ? stationRaw
      : inferKotStationFromCategoryName(name);
  const id = String(raw.id || `cat-${slugifyId(name) || fallbackOrder}`);
  const sortOrder = Math.max(1, Math.round(Number(raw.sortOrder ?? raw.order ?? fallbackOrder) || fallbackOrder));
  return { id, name, kotStation, sortOrder };
}

function normalizeMenuItemInput(
  raw: Record<string, unknown>,
  index: number,
  categoryByKey: Map<string, Category>,
  orderedCategories: Category[],
  warnings: string[]
): MenuItem | null {
  const name = String(
    raw.name || raw.itemName || raw.item_name || raw.item || raw.product || raw.title || ''
  ).trim();
  if (!name) {
    warnings.push(`Row ${index + 1}: skipped because item name is empty.`);
    return null;
  }

  const rawCategoryId = String(raw.categoryId || '').trim();
  const rawCategoryName = String(
    raw.category || raw.categoryName || raw.cat || raw.aisle || raw.group || ''
  ).trim();
  const catLookupName = rawCategoryName || 'General Menu';
  const catSlug = slugifyId(catLookupName) || 'general-menu';

  let resolvedCat: Category | undefined =
    (rawCategoryId && categoryByKey.get(rawCategoryId.toLowerCase())) ||
    categoryByKey.get(catLookupName.toLowerCase()) ||
    categoryByKey.get(catSlug);

  if (!resolvedCat) {
    const stationRaw = String(raw.kotStation || raw.station || '').trim();
    const kotStation: KotStation =
      stationRaw === 'hot_kitchen' || stationRaw === 'bar_cafe' || stationRaw === 'dessert'
        ? stationRaw
        : inferKotStationFromCategoryName(catLookupName);
    resolvedCat = {
      id: rawCategoryId || `cat-${catSlug}`,
      name: catLookupName,
      kotStation,
      sortOrder: orderedCategories.length + 1,
    };
    orderedCategories.push(resolvedCat);
    categoryByKey.set(resolvedCat.id.toLowerCase(), resolvedCat);
    categoryByKey.set(resolvedCat.name.toLowerCase(), resolvedCat);
    categoryByKey.set(catSlug, resolvedCat);
  }

  const variants = parsePipeVariants(raw.variants);
  const modifiers = parsePipeModifiers(raw.modifiers);

  let price = parsePriceNumber(raw.price ?? raw.sellingPrice ?? raw.rate ?? raw.unitPrice);
  if (price === 0 && variants.length > 0) {
    price = variants[0].priceOverride;
  }

  const costRaw = raw.costPrice ?? raw.cost;
  const parsedCost = costRaw !== undefined && costRaw !== '' ? parsePriceNumber(costRaw) : undefined;
  const costPrice = parsedCost !== undefined && parsedCost > 0 ? parsedCost : undefined;

  const unitRaw = String(raw.unit || 'pcs').trim().toLowerCase() as ProductUnit;
  const unit: ProductUnit = VALID_UNITS.includes(unitRaw) ? unitRaw : 'pcs';

  const skuPrefix = (resolvedCat.name.replace(/[^A-Za-z]/g, '').toUpperCase() || 'ITM').slice(0, 3);
  const sku = String(raw.sku || `${skuPrefix}-${101 + index}`).trim();
  const barcode = String(raw.barcode || '').trim() || generateEan13Barcode(String(100000 + index));

  const trackStock = parseBool(raw.trackStock, false);
  const stockQty =
    raw.stockQty !== undefined && raw.stockQty !== ''
      ? Math.max(0, Number(raw.stockQty) || 0)
      : trackStock
      ? 25
      : 100;
  const lowStockThreshold =
    raw.lowStockThreshold !== undefined && raw.lowStockThreshold !== ''
      ? Math.max(0, Number(raw.lowStockThreshold) || 5)
      : 5;

  const available = parseBool(raw.available, true);
  const isFavorite = parseBool(raw.isFavorite ?? raw.favorite, false);
  const allowDecimalQty = parseBool(raw.allowDecimalQty, unit === 'kg');
  const expiryDate = raw.expiryDate ? String(raw.expiryDate).trim() : undefined;

  return {
    id: String(raw.id || `imp-${slugifyId(name) || 'item'}-${index + 1}-${Date.now().toString(36).slice(-4)}`),
    categoryId: resolvedCat.id,
    name,
    sku,
    barcode,
    price,
    costPrice,
    unit,
    allowDecimalQty,
    expiryDate,
    iconKey: inferIconKey(name, resolvedCat.name, raw.iconKey ?? raw.icon),
    trackStock,
    stockQty,
    lowStockThreshold,
    available,
    isFavorite,
    variants,
    modifiers,
  };
}

function cleanPastedJsonText(raw: string): string {
  let s = raw.replace(/^\uFEFF/, '').trim();
  // Strip optional markdown code fences (```json ... ```)
  const fenceMatch = s.match(/^```(?:json|js|txt)?\s*\r?\n?([\s\S]*?)\r?\n?```$/i);
  if (fenceMatch) {
    s = fenceMatch[1].trim();
  }
  // Normalize smart curly quotes pasted from WhatsApp/Notes
  s = s.replace(/[\u201C\u201D]/g, '"').replace(/[\u2018\u2019]/g, "'");
  return s;
}

function parseResilientJson(raw: string): unknown {
  const cleaned = cleanPastedJsonText(raw);
  try {
    return JSON.parse(cleaned);
  } catch {
    // Strip trailing commas before } or ] (safe outside double-quoted strings)
    const noTrailingCommas = cleaned.replace(
      /"(?:\\.|[^"\\])*"|(,\s*(?=[}\]]))/g,
      (m, comma) => (comma ? '' : m)
    );
    return JSON.parse(noTrailingCommas);
  }
}

export function parseImportedMenuText(rawText: string): ParsedMenuImport {
  const trimmed = cleanPastedJsonText(rawText);
  if (!trimmed) {
    throw new Error('Menu file is empty. Upload a .json or .csv menu file or paste data.');
  }

  const warnings: string[] = [];
  const orderedCategories: Category[] = [];
  const categoryByKey = new Map<string, Category>();

  const registerCategory = (cat: Category) => {
    const keyName = cat.name.toLowerCase();
    const keyId = cat.id.toLowerCase();
    if (categoryByKey.has(keyName) || categoryByKey.has(keyId)) return;
    orderedCategories.push(cat);
    categoryByKey.set(keyId, cat);
    categoryByKey.set(keyName, cat);
    categoryByKey.set(slugifyId(cat.name), cat);
  };

  const looksLikeJson = trimmed.startsWith('{') || trimmed.startsWith('[');
  if (looksLikeJson) {
    let parsed: unknown;
    try {
      parsed = parseResilientJson(rawText);
    } catch {
      throw new Error('Invalid JSON syntax in menu file. Check quotes and commas.');
    }

    // Unwrap common envelope keys ({ menu: {...} }, { data: {...} }, { catalog: {...} })
    if (parsed && !Array.isArray(parsed) && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      for (const wrapperKey of ['data', 'catalog', 'payload', 'menu']) {
        const inner = obj[wrapperKey];
        if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
          const innerObj = inner as Record<string, unknown>;
          if (
            Array.isArray(innerObj.items) ||
            Array.isArray(innerObj.categories) ||
            Array.isArray(innerObj.menuItems) ||
            Array.isArray(innerObj.products)
          ) {
            parsed = innerObj;
            break;
          }
        }
      }
    }

    let rawCategories: unknown[] = [];
    let rawItems: unknown[] = [];

    const appendNestedCategoryItems = (catRecord: Record<string, unknown>, fallbackName?: string) => {
      const catName = String(
        catRecord.name || catRecord.category || catRecord.title || fallbackName || ''
      ).trim();
      const nestedList = Array.isArray(catRecord.items)
        ? catRecord.items
        : Array.isArray(catRecord.menuItems)
        ? catRecord.menuItems
        : Array.isArray(catRecord.products)
        ? catRecord.products
        : null;
      if (nestedList) {
        nestedList.forEach((child) => {
          if (child && typeof child === 'object') {
            const childObj = child as Record<string, unknown>;
            rawItems.push(
              catName && !childObj.category && !childObj.categoryName && !childObj.categoryId
                ? { ...childObj, category: catName }
                : childObj
            );
          }
        });
      }
    };

    if (Array.isArray(parsed)) {
      // Support both flat item arrays AND category-block arrays [{ category: "Burgers", items: [...] }]
      parsed.forEach((entry) => {
        if (!entry || typeof entry !== 'object') return;
        const rec = entry as Record<string, unknown>;
        if (Array.isArray(rec.items) || Array.isArray(rec.menuItems) || Array.isArray(rec.products)) {
          rawCategories.push(rec);
          appendNestedCategoryItems(rec);
        } else {
          rawItems.push(rec);
        }
      });
    } else if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      if (Array.isArray(obj.categories)) {
        rawCategories = obj.categories;
        obj.categories.forEach((c) => {
          if (c && typeof c === 'object') {
            appendNestedCategoryItems(c as Record<string, unknown>);
          }
        });
      }
      if (Array.isArray(obj.items)) rawItems = [...rawItems, ...obj.items];
      else if (Array.isArray(obj.menuItems)) rawItems = [...rawItems, ...obj.menuItems];
      else if (Array.isArray(obj.products)) rawItems = [...rawItems, ...obj.products];
      else if (Array.isArray(obj.menu)) {
        obj.menu.forEach((entry) => {
          if (!entry || typeof entry !== 'object') return;
          const rec = entry as Record<string, unknown>;
          if (Array.isArray(rec.items) || Array.isArray(rec.menuItems) || Array.isArray(rec.products)) {
            rawCategories.push(rec);
            appendNestedCategoryItems(rec);
          } else {
            rawItems.push(rec);
          }
        });
      } else if (rawItems.length === 0) {
        // Check if object is a single item { name, price } or category map { "Burgers": [...], "Drinks": [...] }
        if (typeof obj.name === 'string' || typeof obj.item === 'string' || typeof obj.title === 'string') {
          rawItems.push(obj);
        } else {
          for (const [key, val] of Object.entries(obj)) {
            if (Array.isArray(val)) {
              rawCategories.push({ name: key });
              val.forEach((child) => {
                if (child && typeof child === 'object') {
                  const childObj = child as Record<string, unknown>;
                  rawItems.push(
                    !childObj.category && !childObj.categoryName && !childObj.categoryId
                      ? { ...childObj, category: key }
                      : childObj
                  );
                }
              });
            }
          }
        }
      }
    }

    rawCategories.forEach((rawCat, idx) => {
      if (typeof rawCat === 'string') {
        const c = normalizeCategoryRecord({ name: rawCat }, idx + 1);
        if (c) registerCategory(c);
      } else if (rawCat && typeof rawCat === 'object') {
        const c = normalizeCategoryRecord(rawCat as Record<string, unknown>, idx + 1);
        if (c) registerCategory(c);
      }
    });

    const items: MenuItem[] = [];
    rawItems.forEach((entry, idx) => {
      if (!entry || typeof entry !== 'object') return;
      const item = normalizeMenuItemInput(
        entry as Record<string, unknown>,
        idx,
        categoryByKey,
        orderedCategories,
        warnings
      );
      if (item) items.push(item);
    });

    if (items.length === 0) {
      throw new Error('No menu items found in JSON file. Expected an "items" array with item names and prices.');
    }

    return {
      format: 'json',
      categories: orderedCategories.sort((a, b) => a.sortOrder - b.sortOrder),
      items,
      warnings,
    };
  }

  // Parse CSV
  const rows = parseCsvRows(trimmed);
  if (rows.length < 2) {
    throw new Error('CSV must include a header row and at least one menu item row.');
  }

  const rawHeaders = rows[0];
  const headerKeys = rawHeaders.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));

  const getCol = (row: string[], ...candidates: string[]): string => {
    for (const candidate of candidates) {
      const idx = headerKeys.indexOf(candidate);
      if (idx >= 0 && row[idx] !== undefined) {
        return row[idx];
      }
    }
    return '';
  };

  const items: MenuItem[] = [];
  for (let r = 1; r < rows.length; r += 1) {
    const row = rows[r];
    const obj: Record<string, unknown> = {
      name: getCol(row, 'name', 'item', 'itemname', 'product', 'productname', 'title'),
      category: getCol(row, 'category', 'categoryname', 'cat', 'aisle', 'group', 'section'),
      price: getCol(row, 'price', 'sellingprice', 'rate', 'unitprice', 'amount'),
      costPrice: getCol(row, 'costprice', 'cost', 'purchaseprice'),
      sku: getCol(row, 'sku', 'code', 'itemcode'),
      barcode: getCol(row, 'barcode', 'ean', 'ean13', 'upc'),
      unit: getCol(row, 'unit', 'uom') || 'pcs',
      trackStock: getCol(row, 'trackstock', 'trackinventory'),
      stockQty: getCol(row, 'stockqty', 'stock', 'qty', 'quantity'),
      lowStockThreshold: getCol(row, 'lowstockthreshold', 'lowstock', 'minstock'),
      available: getCol(row, 'available', 'active', 'enabled') || 'true',
      isFavorite: getCol(row, 'isfavorite', 'favorite', 'fav', 'featured'),
      kotStation: getCol(row, 'kotstation', 'station', 'kitchen'),
      iconKey: getCol(row, 'iconkey', 'icon'),
      expiryDate: getCol(row, 'expirydate', 'expiry'),
      variants: getCol(row, 'variants', 'sizes', 'packs'),
      modifiers: getCol(row, 'modifiers', 'addons', 'extras'),
    };
    const item = normalizeMenuItemInput(obj, r - 1, categoryByKey, orderedCategories, warnings);
    if (item) items.push(item);
  }

  if (items.length === 0) {
    throw new Error('No valid menu items parsed from CSV. Ensure columns include Name, Category, and Price.');
  }

  return {
    format: 'csv',
    categories: orderedCategories.sort((a, b) => a.sortOrder - b.sortOrder),
    items,
    warnings,
  };
}

export function applyImportedMenuToDatabase(
  existingCategories: Category[],
  existingItems: MenuItem[],
  parsed: ParsedMenuImport,
  mode: MenuImportMode
): {
  categories: Category[];
  menuItems: MenuItem[];
  addedCount: number;
  updatedCount: number;
  createdCategoriesCount: number;
} {
  if (mode === 'replace') {
    return {
      categories: parsed.categories,
      menuItems: parsed.items,
      addedCount: parsed.items.length,
      updatedCount: 0,
      createdCategoriesCount: parsed.categories.length,
    };
  }

  // Merge mode: match categories by lowercase name (or ID), remap item categoryIds cleanly
  const nextCategories = [...existingCategories];
  const catIdRemap = new Map<string, string>();
  let createdCategoriesCount = 0;

  for (const impCat of parsed.categories) {
    const existingMatch = nextCategories.find(
      (c) =>
        c.id.toLowerCase() === impCat.id.toLowerCase() ||
        c.name.trim().toLowerCase() === impCat.name.trim().toLowerCase()
    );
    if (existingMatch) {
      catIdRemap.set(impCat.id, existingMatch.id);
    } else {
      const nextCat: Category = {
        ...impCat,
        sortOrder: nextCategories.length + 1,
      };
      nextCategories.push(nextCat);
      catIdRemap.set(impCat.id, nextCat.id);
      createdCategoriesCount += 1;
    }
  }

  const nextItems = [...existingItems];
  let addedCount = 0;
  let updatedCount = 0;

  for (const impItem of parsed.items) {
    const mappedCatId = catIdRemap.get(impItem.categoryId) || impItem.categoryId;
    const normSku = impItem.sku.trim().toLowerCase();
    const normName = impItem.name.trim().toLowerCase();

    const matchIdx = nextItems.findIndex(
      (m) =>
        (normSku && m.sku.trim().toLowerCase() === normSku) ||
        (m.name.trim().toLowerCase() === normName && m.categoryId === mappedCatId)
    );

    if (matchIdx >= 0) {
      const prev = nextItems[matchIdx];
      nextItems[matchIdx] = {
        ...impItem,
        id: prev.id,
        categoryId: mappedCatId,
        barcode: impItem.barcode || prev.barcode,
      };
      updatedCount += 1;
    } else {
      nextItems.push({
        ...impItem,
        categoryId: mappedCatId,
      });
      addedCount += 1;
    }
  }

  return {
    categories: nextCategories,
    menuItems: nextItems,
    addedCount,
    updatedCount,
    createdCategoriesCount,
  };
}

export function exportMenuAsJson(
  shop: ShopConfig,
  categories: Category[],
  menuItems: MenuItem[]
): string {
  const catMap = new Map(categories.map((c) => [c.id, c.name]));
  const payload = {
    format: 'trivox_menu_v1',
    shopName: shop.name,
    currency: shop.currency,
    exportedAt: new Date().toISOString(),
    categories: [...categories]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((c) => ({
        name: c.name,
        kotStation: c.kotStation,
        sortOrder: c.sortOrder,
      })),
    items: menuItems.map((m) => ({
      name: m.name,
      category: catMap.get(m.categoryId) || 'General Menu',
      price: m.price,
      ...(m.costPrice !== undefined ? { costPrice: m.costPrice } : {}),
      sku: m.sku,
      ...(m.barcode ? { barcode: m.barcode } : {}),
      unit: m.unit || 'pcs',
      trackStock: m.trackStock,
      stockQty: m.stockQty,
      lowStockThreshold: m.lowStockThreshold,
      available: m.available,
      isFavorite: Boolean(m.isFavorite),
      ...(m.iconKey ? { iconKey: m.iconKey } : {}),
      variants: m.variants.map((v) => ({ name: v.name, price: v.priceOverride })),
      modifiers: m.modifiers.map((mod) => ({ name: mod.name, priceDelta: mod.priceDelta })),
    })),
  };
  return JSON.stringify(payload, null, 2);
}

export function buildSampleMenuJsonTemplate(businessType: ShopConfig['businessType']): string {
  if (businessType === 'mart_grocery') {
    return JSON.stringify(
      {
        format: 'trivox_menu_v1',
        categories: [
          { name: 'Dairy & Chiller', kotStation: 'bar_cafe', sortOrder: 1 },
          { name: 'Bakery & Snacks', kotStation: 'dessert', sortOrder: 2 },
        ],
        items: [
          {
            name: 'Full Cream Milk 1L',
            category: 'Dairy & Chiller',
            price: 320,
            costPrice: 280,
            sku: 'DRY-101',
            unit: 'ltr',
            trackStock: true,
            stockQty: 40,
            available: true,
            isFavorite: true,
            iconKey: 'dairy',
            variants: [
              { name: '1 Litre Pack', price: 320 },
              { name: '12-Pack Carton', price: 3720 },
            ],
          },
          {
            name: 'Whole Wheat Bread',
            category: 'Bakery & Snacks',
            price: 180,
            costPrice: 140,
            sku: 'BKR-201',
            unit: 'pack',
            trackStock: true,
            stockQty: 25,
            available: true,
            iconKey: 'bakery',
          },
        ],
      },
      null,
      2
    );
  }

  return JSON.stringify(
    {
      format: 'trivox_menu_v1',
      categories: [
        { name: 'Burgers', kotStation: 'hot_kitchen', sortOrder: 1 },
        { name: 'Drinks & Shakes', kotStation: 'bar_cafe', sortOrder: 2 },
      ],
      items: [
        {
          name: 'Crispy Zinger Burger',
          category: 'Burgers',
          price: 650,
          costPrice: 310,
          sku: 'BRG-101',
          trackStock: false,
          available: true,
          isFavorite: true,
          iconKey: 'burger',
          variants: [
            { name: 'Single Patty', price: 650 },
            { name: 'Double Patty', price: 950 },
          ],
          modifiers: [
            { name: 'Extra Cheese', priceDelta: 100 },
            { name: 'Garlic Mayo Dip', priceDelta: 60 },
          ],
        },
        {
          name: 'Mint Margarita',
          category: 'Drinks & Shakes',
          price: 320,
          sku: 'DRK-201',
          trackStock: false,
          available: true,
          iconKey: 'drink',
        },
      ],
    },
    null,
    2
  );
}

export function buildSampleMenuCsvTemplate(businessType: ShopConfig['businessType']): string {
  if (businessType === 'mart_grocery') {
    return [
      'Name,Category,Price,CostPrice,SKU,Barcode,Unit,TrackStock,StockQty,Available,IsFavorite,Variants',
      'Full Cream Milk 1L,Dairy & Chiller,320,280,DRY-101,,ltr,true,40,true,true,"1L Pack:320|12-Pack Carton:3720"',
      'Whole Wheat Bread,Bakery & Snacks,180,140,BKR-201,,pack,true,25,true,false,',
    ].join('\n');
  }
  return [
    'Name,Category,Price,CostPrice,SKU,TrackStock,Available,IsFavorite,Variants,Modifiers',
    'Crispy Zinger Burger,Burgers,650,310,BRG-101,false,true,true,"Single:650|Double:950","Extra Cheese:+100|Garlic Dip:+60"',
    'Loaded Fries,Sides & Fries,480,200,SID-102,false,true,true,"Regular:480|Large:720","Jalapeno:+50"',
    'Mint Margarita,Drinks & Shakes,320,110,DRK-201,false,true,false,,',
  ].join('\n');
}
