import type { Category, KotStation, MenuItem, ProductUnit, ShopConfig } from '../types/pos';

/**
 * AI / spreadsheet menu file importer.
 *
 * Accepts the three shapes an AI assistant (or Excel/Sheets export) usually
 * produces and turns them into POS menu rows:
 *   · JSON  — array of items, { items: [...] }, { menu: { Category: [...] } }
 *   · CSV / TSV / semicolon / pipe delimited tables (header auto-detected)
 *   · Markdown / plain text menus — "## Category" headings + "- Item … 500" lines
 */

export interface ParsedMenuRow {
  name: string;
  price: number;
  category?: string;
  description?: string;
  costPrice?: number;
  stockQty?: number;
  unit?: string;
  barcode?: string;
}

export type MenuFileFormat = 'json' | 'csv' | 'markdown' | 'text';

export interface MenuFileParseResult {
  format: MenuFileFormat;
  rows: ParsedMenuRow[];
  skipped: number;
  warnings: string[];
}

const CURRENCY_WORDS = /\b(?:PKR|RS|INR|USD|EUR|GBP|AED|SAR|TRY)\b/gi;

const GENERIC_HEADINGS = new Set([
  'menu',
  'contents',
  'table of contents',
  'opening hours',
  'hours',
  'contact',
  'about',
  'about us',
  'welcome',
  'price list',
  'prices',
  'allergens',
  'notes',
]);

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

function normalizeKey(text: string): string {
  return (text || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function toNumber(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.replace(/[^0-9.\-]/g, '');
  if (!cleaned || cleaned === '.' || cleaned === '-') return undefined;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : undefined;
}

// ---------------------------------------------------------------------------
// Delimited (CSV / TSV) parsing
// ---------------------------------------------------------------------------

function splitDelimitedLine(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function detectDelimiter(lines: string[]): string {
  const candidates = [',', '\t', ';', '|'];
  const sample = lines.slice(0, 12);
  let best = ',';
  let bestScore = -1;
  for (const delim of candidates) {
    const counts = sample.map((l) => splitDelimitedLine(l, delim).length);
    const min = Math.min(...counts);
    const avg = counts.reduce((a, b) => a + b, 0) / counts.length;
    if (min < 2) continue;
    const consistent = counts.filter((c) => c === counts[0]).length / counts.length;
    const score = consistent * 10 + Math.min(avg, 8);
    if (score > bestScore) {
      bestScore = score;
      best = delim;
    }
  }
  return best;
}

const HEADER_ALIASES: Record<string, keyof ParsedMenuRow> = {};
const registerAliases = (field: keyof ParsedMenuRow, aliases: string[]) => {
  for (const a of aliases) HEADER_ALIASES[normalizeKey(a)] = field;
};
registerAliases('name', [
  'name',
  'item',
  'itemname',
  'product',
  'productname',
  'title',
  'dish',
  'menuitem',
  'itemdescription',
]);
registerAliases('price', [
  'price',
  'amount',
  'rate',
  'saleprice',
  'unitprice',
  'mrp',
  'listprice',
  'pricepkr',
  'sellingprice',
  'value',
]);
registerAliases('category', [
  'category',
  'section',
  'type',
  'group',
  'aisle',
  'department',
  'dept',
  'menu',
  'collection',
]);
registerAliases('description', ['description', 'desc', 'details', 'detail', 'notes', 'about']);
registerAliases('costPrice', ['cost', 'costprice', 'cogs', 'buyprice', 'purchaseprice', 'landedcost']);
registerAliases('stockQty', ['stock', 'stockqty', 'qty', 'quantity', 'inventory', 'units', 'onhand']);
registerAliases('unit', ['unit', 'uom', 'size', 'packsize']);
registerAliases('barcode', ['barcode', 'ean', 'upc', 'code', 'sku']);

function parseDelimited(text: string): { rows: ParsedMenuRow[]; skipped: number } | null {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 1) return null;
  const delim = detectDelimiter(lines);
  const first = splitDelimitedLine(lines[0], delim);
  if (first.length < 2) return null;

  const headerMap = first.map((h) => HEADER_ALIASES[normalizeKey(h)]);
  const hasHeader = headerMap.some((f) => f !== undefined);
  const bodyLines = hasHeader ? lines.slice(1) : lines;

  const rows: ParsedMenuRow[] = [];
  let skipped = 0;
  for (const line of bodyLines) {
    const cells = splitDelimitedLine(line, delim);
    if (cells.every((c) => !c)) continue;
    const row: ParsedMenuRow = { name: '', price: 0 };
    if (hasHeader) {
      headerMap.forEach((field, idx) => {
        if (!field) return;
        const raw = cells[idx] ?? '';
        if (field === 'name') row.name = raw;
        else if (field === 'price') row.price = toNumber(raw) ?? row.price;
        else if (field === 'costPrice') row.costPrice = toNumber(raw);
        else if (field === 'stockQty') row.stockQty = toNumber(raw);
        else if (field === 'category') row.category = raw || undefined;
        else if (field === 'description') row.description = raw || undefined;
        else if (field === 'unit') row.unit = raw || undefined;
        else if (field === 'barcode') row.barcode = raw || undefined;
      });
    } else {
      row.name = cells[0] ?? '';
      row.price = toNumber(cells[1]) ?? 0;
      row.category = cells[2] || undefined;
      row.description = cells[3] || undefined;
      row.costPrice = cells[4] ? toNumber(cells[4]) : undefined;
      row.stockQty = cells[5] ? toNumber(cells[5]) : undefined;
    }
    if (!row.name.trim() || !(row.price > 0)) {
      skipped += 1;
      continue;
    }
    rows.push(row);
  }
  return { rows, skipped };
}

// ---------------------------------------------------------------------------
// JSON parsing
// ---------------------------------------------------------------------------

function looksLikeRow(node: Record<string, unknown>): boolean {
  const keys = Object.keys(node).map(normalizeKey);
  const hasName = keys.some((k) => ['name', 'item', 'product', 'title', 'dish'].includes(k));
  const hasPrice = keys.some((k) =>
    ['price', 'amount', 'rate', 'unitprice', 'saleprice', 'mrp', 'value'].includes(k)
  );
  return hasName && hasPrice;
}

function rowFromJson(node: Record<string, unknown>): ParsedMenuRow {
  const get = (...aliases: string[]) => {
    for (const key of Object.keys(node)) {
      if (aliases.includes(normalizeKey(key))) return node[key];
    }
    return undefined;
  };
  const name = String(get('name', 'item', 'product', 'title', 'dish') ?? '').trim();
  const price = toNumber(get('price', 'amount', 'rate', 'unitprice', 'saleprice', 'mrp', 'value')) ?? 0;
  const category = get('category', 'section', 'type', 'group', 'aisle', 'department');
  const description = get('description', 'desc', 'details', 'notes');
  const costPrice = toNumber(get('cost', 'costprice', 'cogs', 'buyprice'));
  const stockQty = toNumber(get('stock', 'stockqty', 'qty', 'quantity', 'inventory'));
  const unit = get('unit', 'uom', 'size');
  const barcode = get('barcode', 'ean', 'upc', 'code', 'sku');
  return {
    name,
    price,
    category: category ? String(category).trim() : undefined,
    description: description ? String(description).trim() : undefined,
    costPrice,
    stockQty,
    unit: unit ? String(unit).trim() : undefined,
    barcode: barcode ? String(barcode).trim() : undefined,
  };
}

function parseJsonMenu(text: string): { rows: ParsedMenuRow[]; skipped: number } {
  const rows: ParsedMenuRow[] = [];
  let skipped = 0;

  const pushRow = (row: ParsedMenuRow) => {
    if (row.name.trim() && row.price > 0) rows.push(row);
    else skipped += 1;
  };

  const walk = (node: unknown, inheritedCategory?: string) => {
    if (Array.isArray(node)) {
      node.forEach((child) => walk(child, inheritedCategory));
      return;
    }
    if (node && typeof node === 'object') {
      const obj = node as Record<string, unknown>;
      if (looksLikeRow(obj)) {
        const row = rowFromJson(obj);
        pushRow({ ...row, category: row.category || inheritedCategory });
        return;
      }
      for (const [key, value] of Object.entries(obj)) {
        if (value === null || value === undefined) continue;
        const keyLooksLikeCategory =
          !HEADER_ALIASES[normalizeKey(key)] &&
          key.length <= 60 &&
          !['items', 'menu', 'data', 'catalog', 'products', 'categories'].includes(normalizeKey(key));
        if (typeof value === 'number' || typeof value === 'string') {
          // { "Cheese Burger": 550 } style maps
          const price = toNumber(value);
          if (keyLooksLikeCategory && price !== undefined && price > 0 && !HEADER_ALIASES[normalizeKey(key)]) {
            pushRow({ name: key, price, category: inheritedCategory });
          }
          continue;
        }
        walk(value, keyLooksLikeCategory ? key : inheritedCategory);
      }
    }
  };

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { rows: [], skipped: 0 };
  }
  walk(parsed);
  return { rows, skipped };
}

// ---------------------------------------------------------------------------
// Markdown / plain-text menu parsing
// ---------------------------------------------------------------------------

function extractNameAndPrice(line: string): { name: string; price: number } | null {
  let text = line.trim();
  if (!text) return null;

  const stripBullet = (s: string) =>
    s.replace(/^\s*(?:[-*•–—]|\d{1,2}[.)])\s+/, '').trim();

  text = stripBullet(text);

  // 1) Currency-prefixed price: "Burger  PKR 550", "Fries Rs. 250", "$12.50"
  const currencyMatch = text.match(
    /\b(?:PKR|RS\.?|INR|USD|EUR|GBP|AED|SAR)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)|\$\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i
  );
  if (currencyMatch) {
    const price = toNumber(currencyMatch[1] ?? currencyMatch[2]);
    if (price !== undefined && price > 0) {
      const name = text
        .slice(0, currencyMatch.index ?? 0)
        .replace(/[\s:,\-–—|]+$/, '')
        .replace(CURRENCY_WORDS, '')
        .replace(/[\s:,\-–—|]+$/, '')
        .trim();
      if (name) return { name, price };
    }
  }

  // 2) Trailing price: "Club Sandwich ........ 450", "Latte — 620", "Pizza (750)", "Shake 350/-"
  const trailing = text.match(
    /(?:^|[\s:,\-–—|()[])([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*(?:\/-|\/=|only|PKR|RS\.?)?\s*\)?\s*$/i
  );
  if (trailing && trailing[1] !== undefined) {
    const price = toNumber(trailing[1]);
    if (price !== undefined && price > 0) {
      let name = text.slice(0, trailing.index ?? 0);
      // drop a trailing separator or an opening bracket left behind
      name = name.replace(/[\s:,\-–—|(\[]+$/, '').trim();
      // remove "(Rs" style leftovers
      name = name.replace(CURRENCY_WORDS, '').replace(/[\s:,\-–—|(\[]+$/, '').trim();
      if (name && name.length >= 2) return { name, price };
    }
  }

  return null;
}

function parseTextMenu(text: string): {
  rows: ParsedMenuRow[];
  skipped: number;
  format: MenuFileFormat;
} {
  const rawLines = text.split(/\r?\n/);
  const rows: ParsedMenuRow[] = [];
  let skipped = 0;
  let sawHeading = false;
  let currentCategory: string | undefined;
  let format: MenuFileFormat = 'text';

  const isHeading = (line: string): string | null => {
    const md = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (md) {
      const title = md[2].replace(/[*_`]/g, '').trim();
      return GENERIC_HEADINGS.has(title.toLowerCase()) ? null : title;
    }
    const bold = line.match(/^\s*(?:\*\*|__|__)(.+?)(?:\*\*|__)\s*$/);
    if (bold) {
      const title = bold[1].replace(/[*_`]/g, '').trim();
      if (title.length <= 60 && !extractNameAndPrice(title)) return title;
    }
    // ALL-CAPS short line without a price reads as a section banner
    const caps = line.trim();
    if (
      caps.length >= 3 &&
      caps.length <= 32 &&
      caps === caps.toUpperCase() &&
      /[A-Z]/.test(caps) &&
      !extractNameAndPrice(caps) &&
      !/^[-=*_.\s]+$/.test(caps)
    ) {
      return caps.replace(/[*_`#]/g, '').trim();
    }
    return null;
  };

  for (const raw of rawLines) {
    const line = raw.trim();
    if (!line) continue;

    const heading = isHeading(line);
    if (heading) {
      sawHeading = true;
      currentCategory = heading;
      continue;
    }

    const parsed = extractNameAndPrice(line);
    if (parsed) {
      rows.push({
        name: parsed.name.replace(/\s+/g, ' ').trim(),
        price: parsed.price,
        category: currentCategory,
      });
      continue;
    }

    // bullet lines with no price are menu entries the AI forgot to price
    if (/^\s*(?:[-*•]|\d{1,2}[.)])\s+/.test(line)) skipped += 1;
  }

  format = sawHeading ? 'markdown' : 'text';
  return { rows, skipped, format };
}

// ---------------------------------------------------------------------------
// Public parse entry
// ---------------------------------------------------------------------------

export function parseMenuFile(fileName: string, content: string): MenuFileParseResult {
  const text = (content || '').replace(/^\uFEFF/, '');
  const warnings: string[] = [];
  const ext = (fileName.split('.').pop() || '').toLowerCase();

  // JSON first — extension or shape
  if (ext === 'json' || /^\s*[\[{]/.test(text)) {
    const { rows, skipped } = parseJsonMenu(text);
    if (rows.length > 0) {
      if (skipped > 0) warnings.push(`${skipped} JSON entr${skipped === 1 ? 'y' : 'ies'} had no name or price and were skipped.`);
      return { format: 'json', rows, skipped, warnings };
    }
    if (ext === 'json') {
      warnings.push('JSON file parsed but no items with a name and price were found.');
      return { format: 'json', rows: [], skipped, warnings };
    }
  }

  // Delimited table (CSV / TSV / …)
  const nonEmpty = text.split(/\r?\n/).filter((l) => l.trim());
  if (nonEmpty.length > 0) {
    const delim = detectDelimiter(nonEmpty);
    const cols = splitDelimitedLine(nonEmpty[0], delim).length;
    const looksTabular =
      (ext === 'csv' || ext === 'tsv') ||
      (cols >= 2 && nonEmpty.slice(0, 8).filter((l) => splitDelimitedLine(l, delim).length >= 2).length >= Math.min(3, nonEmpty.length));
    if (looksTabular && cols >= 2) {
      const parsed = parseDelimited(text);
      if (parsed && parsed.rows.length > 0) {
        if (parsed.skipped > 0) warnings.push(`${parsed.skipped} row(s) without a valid name/price were skipped.`);
        return { format: 'csv', rows: parsed.rows, skipped: parsed.skipped, warnings };
      }
    }
  }

  // Markdown / plain text menu
  const parsedText = parseTextMenu(text);
  if (parsedText.rows.length > 0) {
    if (parsedText.skipped > 0) {
      warnings.push(`${parsedText.skipped} menu line(s) had no price and were skipped.`);
    }
    return {
      format: parsedText.format,
      rows: parsedText.rows,
      skipped: parsedText.skipped,
      warnings,
    };
  }

  warnings.push(
    'No priced menu items found. Use JSON, CSV (Name, Price, Category), or a text menu like "- Club Sandwich  450".'
  );
  return { format: 'text', rows: [], skipped: 0, warnings };
}

// ---------------------------------------------------------------------------
// Build POS records
// ---------------------------------------------------------------------------

export interface MenuBuildResult {
  items: MenuItem[];
  newCategories: Category[];
  duplicates: number;
  invalid: number;
}

const ICON_KEYWORDS: Array<{ icon: NonNullable<MenuItem['iconKey']>; words: string[] }> = [
  { icon: 'burger', words: ['burger', 'smash', 'patty'] },
  { icon: 'pizza', words: ['pizza', 'slice', 'margherita', 'pepperoni'] },
  { icon: 'chicken', words: ['chicken', 'wing', 'fillet', 'tender', 'kabab', 'karahi'] },
  { icon: 'fries', words: ['fries', 'fry', 'wedges', 'nugget', 'side'] },
  { icon: 'coffee', words: ['coffee', 'latte', 'cappuccino', 'espresso', 'flat white', 'mocha', 'tea'] },
  { icon: 'drink', words: ['drink', 'juice', 'soda', 'shake', 'cola', 'sparkler', 'lasso', 'lassi', 'water'] },
  { icon: 'dessert', words: ['dessert', 'cake', 'brownie', 'ice cream', 'gelato', 'sweet', 'pastry', 'donut'] },
  { icon: 'wrap', words: ['wrap', 'roll', 'shawarma', 'burrito'] },
  { icon: 'dairy', words: ['milk', 'yogurt', 'cheese', 'butter', 'cream', 'dahi'] },
  { icon: 'produce', words: ['fresh', 'fruit', 'vegetable', 'salad', 'apple', 'banana', 'tomato'] },
  { icon: 'bakery', words: ['bread', 'bakery', 'bun', 'rusk', 'biscuit', 'cookie'] },
  { icon: 'pantry', words: ['rice', 'flour', 'sugar', 'oil', 'pasta', 'lentil', 'dal', 'spice', 'masala'] },
  { icon: 'grocery', words: ['grocery', 'market', 'store'] },
  { icon: 'household', words: ['detergent', 'soap', 'shampoo', 'tissue', 'cleaner'] },
];

const UNIT_KEYWORDS: Array<{ unit: ProductUnit; words: string[] }> = [
  { unit: 'kg', words: ['kg', 'kilo'] },
  { unit: 'g', words: ['gram'] },
  { unit: 'ltr', words: ['ltr', 'litre', 'liter', 'bottle'] },
  { unit: 'pack', words: ['pack', 'packet'] },
  { unit: 'box', words: ['box', 'carton'] },
];

export function inferIconKey(haystack: string): NonNullable<MenuItem['iconKey']> {
  const text = haystack.toLowerCase();
  for (const entry of ICON_KEYWORDS) {
    if (entry.words.some((w) => text.includes(w))) return entry.icon;
  }
  return 'burger';
}

export function inferKotStation(haystack: string): KotStation {
  const text = haystack.toLowerCase();
  if (/(cake|dessert|ice cream|brownie|sweet|pastry|gelato|donut|pudding)/.test(text)) return 'dessert';
  if (/(coffee|latte|cappuccino|espresso|tea|juice|shake|smoothie|drink|beverage|cola|soda|water|lassi|sparkler)/.test(text)) {
    return 'bar_cafe';
  }
  return 'hot_kitchen';
}

function inferUnit(haystack: string): ProductUnit | undefined {
  const text = haystack.toLowerCase();
  for (const entry of UNIT_KEYWORDS) {
    if (entry.words.some((w) => new RegExp(`\\b${w}\\b`).test(text))) return entry.unit;
  }
  return undefined;
}

export function buildMenuItemsFromRows(
  rows: ParsedMenuRow[],
  opts: {
    categories: Category[];
    menuItems: MenuItem[];
    shop: ShopConfig;
  }
): MenuBuildResult {
  const items: MenuItem[] = [];
  const newCategories: Category[] = [];
  const existingCatByName = new Map<string, string>();
  for (const c of opts.categories) existingCatByName.set(c.name.trim().toLowerCase(), c.id);

  const existingNames = new Set(opts.menuItems.map((m) => m.name.trim().toLowerCase()));
  const isMart = opts.shop.businessType === 'mart_grocery';
  let duplicates = 0;
  let invalid = 0;
  let created = 0;

  const resolveCategory = (raw?: string): string => {
    const name = (raw || '').trim();
    if (!name) {
      const fallback = opts.categories[0];
      if (fallback) return fallback.id;
      const generalName = isMart ? 'General' : 'Main Menu';
      const generalId = `cat-${slugify(generalName)}-${Date.now().toString(36)}`;
      const general: Category = {
        id: generalId,
        name: generalName,
        kotStation: 'hot_kitchen',
        sortOrder: opts.categories.length,
      };
      newCategories.push(general);
      existingCatByName.set(generalName.toLowerCase(), generalId);
      return generalId;
    }
    const key = name.toLowerCase();
    const existing = existingCatByName.get(key);
    if (existing) return existing;
    const id = `cat-${slugify(name) || 'cat'}-${Date.now().toString(36)}-${newCategories.length}`;
    const category: Category = {
      id,
      name,
      kotStation: inferKotStation(name),
      sortOrder: opts.categories.length + newCategories.length,
    };
    newCategories.push(category);
    existingCatByName.set(key, id);
    return id;
  };

  for (const row of rows) {
    const name = row.name.replace(/\s+/g, ' ').trim();
    if (!name || !(row.price > 0)) {
      invalid += 1;
      continue;
    }
    if (existingNames.has(name.toLowerCase())) {
      duplicates += 1;
      continue;
    }
    existingNames.add(name.toLowerCase());

    const categoryId = resolveCategory(row.category);
    const categoryName =
      row.category?.trim() ||
      opts.categories.find((c) => c.id === categoryId)?.name ||
      'Menu';
    const haystack = `${name} ${categoryName}`;
    const unit = (row.unit && (Object.values(['pcs', 'kg', 'g', 'ltr', 'pack', 'box'] as ProductUnit[]).find((u) => u === row.unit!.toLowerCase()) as ProductUnit | undefined)) || inferUnit(haystack);
    const hasStock = typeof row.stockQty === 'number' && row.stockQty >= 0;

    created += 1;
    items.push({
      id: `item-${Date.now().toString(36)}-${created}`,
      categoryId,
      name,
      description: row.description?.trim() || undefined,
      sku: `${isMart ? 'RET' : 'IMP'}-${String(10000 + created).slice(1)}`,
      barcode: row.barcode?.trim() || undefined,
      price: Math.round(row.price * 100) / 100,
      costPrice:
        typeof row.costPrice === 'number' && row.costPrice > 0
          ? Math.round(row.costPrice * 100) / 100
          : undefined,
      unit: unit || 'pcs',
      allowDecimalQty: unit === 'kg' || unit === 'g' || unit === 'ltr',
      expiryDate: '',
      iconKey: inferIconKey(haystack),
      trackStock: hasStock,
      stockQty: hasStock ? (row.stockQty as number) : 0,
      lowStockThreshold: hasStock ? 5 : 0,
      available: true,
      isFavorite: false,
      variants: [],
      modifiers: [],
    });
  }

  return { items, newCategories, duplicates, invalid };
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

export const MENU_TEMPLATE_CSV = [
  'Name,Price,Category,Description,CostPrice,StockQty,Unit,Barcode',
  '"Double Wagyu Smash",1290,"Smash Burgers","Double patty, aged cheddar",620,38,piece,',
  '"Single-Origin Flat White",450,"Specialty Coffee","Ethiopian beans, silky milk",180,60,piece,',
  '"Honey Sriracha Wings",690,"Loaded Sides","8 pcs, honey sriracha glaze",310,25,piece,',
].join('\n');

export const MENU_TEMPLATE_JSON = JSON.stringify(
  {
    items: [
      {
        name: 'Wood-Fired Margherita',
        price: 1450,
        category: 'Artisan Pizza',
        description: 'San Marzano tomato, fior di latte, basil',
        costPrice: 640,
        stockQty: 20,
      },
      {
        name: 'Mint Lime Sparkler',
        price: 390,
        category: 'Specialty Coffee',
        description: 'Fresh mint, lime, soda',
        costPrice: 120,
        stockQty: 45,
      },
    ],
  },
  null,
  2
);

export const MENU_TEMPLATE_MD = [
  '# Café Menu',
  '',
  '## Smash Burgers',
  '- Double Wagyu Smash — 1290',
  '- Truffle Swiss Melt … 1150',
  '',
  '## Specialty Coffee',
  '- Single-Origin Flat White  450',
  '- Iced Caramel Spanish Latte  520',
  '',
  '## Desserts & Shakes',
  '- Hazelnut Fudge Brownie (PKR 480)',
].join('\n');

export function downloadTextFile(fileName: string, content: string, mime = 'text/plain') {
  const blob = new Blob([content], { type: `${mime};charset=utf-8;` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}
