import React, { useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FileJson,
  FileSpreadsheet,
  FileText,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import type { Category, MenuItem, ShopConfig } from '../types/pos';
import {
  buildMenuItemsFromRows,
  downloadTextFile,
  MENU_TEMPLATE_CSV,
  MENU_TEMPLATE_JSON,
  MENU_TEMPLATE_MD,
  parseMenuFile,
  type MenuBuildResult,
  type MenuFileParseResult,
} from '../services/menuFileImportService';
import { formatMoney } from '../core/posEngine';
import { playPosBeep } from '../services/soundService';

interface MenuImportModalProps {
  shop: ShopConfig;
  currency: string;
  categories: Category[];
  menuItems: MenuItem[];
  onImport: (items: MenuItem[], newCategories: Category[]) => void;
  onClose: () => void;
}

const FORMAT_META: Record<string, { label: string; hint: string }> = {
  json: { label: 'JSON', hint: 'AI-generated structured menu' },
  csv: { label: 'CSV / Table', hint: 'Excel or Google Sheets export' },
  markdown: { label: 'Markdown', hint: 'Heading sections + priced list items' },
  text: { label: 'Text menu', hint: 'Plain lines like "Latte  450"' },
};

export const MenuImportModal: React.FC<MenuImportModalProps> = ({
  shop,
  currency,
  categories,
  menuItems,
  onImport,
  onClose,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [fileName, setFileName] = useState('');
  const [parseResult, setParseResult] = useState<MenuFileParseResult | null>(null);
  const [build, setBuild] = useState<MenuBuildResult | null>(null);
  const [error, setError] = useState('');

  const runParse = (name: string, content: string) => {
    playPosBeep('tap');
    setError('');
    setFileName(name);
    const result = parseMenuFile(name, content);
    setParseResult(result);
    if (result.rows.length === 0) {
      setBuild(null);
      setError(result.warnings[0] || 'No priced menu items were found in this file.');
      return;
    }
    setBuild(
      buildMenuItemsFromRows(result.rows, { categories, menuItems, shop })
    );
  };

  const handleFile = async (file: File) => {
    try {
      const content = await file.text();
      runParse(file.name, content);
    } catch {
      setError('Could not read that file. Try CSV, JSON, Markdown or TXT.');
    }
  };

  const handleImport = () => {
    if (!build || build.items.length === 0) return;
    playPosBeep('add');
    onImport(build.items, build.newCategories);
  };

  const meta = parseResult ? FORMAT_META[parseResult.format] : null;
  const canImport = Boolean(build && build.items.length > 0);

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-md flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Import AI menu file"
        className="glass-bubble-panel animate-modal-pop rounded-[28px] w-full max-w-3xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200/70 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="h-10 w-10 rounded-full btn-3d-primary flex items-center justify-center shrink-0">
              <Sparkles className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                Import Menu File
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                AI menu, CSV sheet or text list → every item added to your POS
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close import dialog"
            className="h-10 w-10 rounded-full btn-3d-surface flex items-center justify-center shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto pos-scroll p-6 space-y-4">
          {/* Drop zone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              const file = e.dataTransfer.files?.[0];
              if (file) void handleFile(file);
            }}
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click();
            }}
            className={`rounded-2xl border-2 border-dashed px-5 py-7 text-center cursor-pointer transition-all ${
              dragOver
                ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/40'
                : 'border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/50 hover:border-slate-400'
            }`}
          >
            <Upload
              className={`h-7 w-7 mx-auto mb-2 ${dragOver ? 'text-blue-600' : 'text-slate-400'}`}
            />
            <div className="text-sm font-extrabold text-slate-800 dark:text-slate-200">
              Drop your menu file here, or click to browse
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
              Accepts .json · .csv · .tsv · .md · .txt — AI-generated menus work best
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,.csv,.tsv,.md,.txt,text/plain,text/csv,application/json"
              className="hidden"
              aria-label="Choose menu file"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleFile(file);
                e.target.value = '';
              }}
            />
          </div>

          {/* Template loaders */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              No file handy? Load a template
            </span>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => runParse('menu-template.csv', MENU_TEMPLATE_CSV)}
                className="h-8 px-3 rounded-full btn-3d-surface text-[11px] font-bold flex items-center gap-1.5"
              >
                <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600" />
                CSV sample
              </button>
              <button
                type="button"
                onClick={() => runParse('menu-template.json', MENU_TEMPLATE_JSON)}
                className="h-8 px-3 rounded-full btn-3d-surface text-[11px] font-bold flex items-center gap-1.5"
              >
                <FileJson className="h-3.5 w-3.5 text-amber-600" />
                JSON sample
              </button>
              <button
                type="button"
                onClick={() => runParse('menu-template.md', MENU_TEMPLATE_MD)}
                className="h-8 px-3 rounded-full btn-3d-surface text-[11px] font-bold flex items-center gap-1.5"
              >
                <FileText className="h-3.5 w-3.5 text-blue-600" />
                Text sample
              </button>
              <button
                type="button"
                onClick={() =>
                  downloadTextFile(
                    'TrivoxPOS_Menu_Template.csv',
                    MENU_TEMPLATE_CSV,
                    'text/csv'
                  )
                }
                className="h-8 px-3 rounded-full btn-3d-emerald text-[11px] font-bold flex items-center gap-1.5"
              >
                Download template
              </button>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-2xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 px-4 py-3 text-xs font-semibold text-rose-700 dark:text-rose-300 flex items-center gap-2"
            >
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Parsed preview */}
          {parseResult && parseResult.rows.length > 0 && build && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="h-8 px-3 rounded-full btn-3d-dark text-[11px] font-bold flex items-center gap-1.5">
                  <FileText className="h-3.5 w-3.5" />
                  {fileName || 'Pasted menu'}
                </span>
                <span className="h-8 px-3 rounded-full bg-blue-100 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 text-[11px] font-extrabold px-3 flex items-center">
                  {meta?.label || parseResult.format.toUpperCase()}
                </span>
                <span className="h-8 px-3 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[11px] font-extrabold flex items-center gap-1">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {build.items.length} item{build.items.length === 1 ? '' : 's'} ready
                </span>
                {build.newCategories.length > 0 && (
                  <span className="h-8 px-3 rounded-full bg-violet-100 dark:bg-violet-950/60 text-violet-700 dark:text-violet-300 text-[11px] font-extrabold flex items-center">
                    +{build.newCategories.length} categor
                    {build.newCategories.length === 1 ? 'y' : 'ies'} created
                  </span>
                )}
                {build.duplicates > 0 && (
                  <span className="h-8 px-3 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 text-[11px] font-extrabold flex items-center">
                    {build.duplicates} already in menu (skipped)
                  </span>
                )}
                {(build.invalid > 0 || parseResult.skipped > 0) && (
                  <span className="h-8 px-3 rounded-full bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[11px] font-extrabold flex items-center">
                    {build.invalid || parseResult.skipped} unreadable row
                    {(build.invalid || parseResult.skipped) === 1 ? '' : 's'} skipped
                  </span>
                )}
              </div>

              {parseResult.warnings.map((w) => (
                <div
                  key={w}
                  className="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-3.5 py-2 text-[11px] font-semibold text-amber-800 dark:text-amber-200"
                >
                  {w}
                </div>
              ))}

              {/* Preview table */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                <div className="max-h-72 overflow-auto pos-scroll bg-white dark:bg-slate-950/40">
                  <table className="w-full text-left border-collapse">
                    <thead className="bg-slate-50/95 dark:bg-slate-900/95 sticky top-0 z-10 border-b border-slate-200 dark:border-slate-800">
                      <tr className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                        <th className="py-2.5 px-3">#</th>
                        <th className="py-2.5 px-3">Item</th>
                        <th className="py-2.5 px-3">Category</th>
                        <th className="py-2.5 px-3 text-right">Price</th>
                        <th className="py-2.5 px-3 text-right">Cost</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                      {build.items.slice(0, 100).map((item, idx) => (
                        <tr key={item.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-900/40">
                          <td className="py-2 px-3 font-mono text-slate-400 tabular-nums">
                            {idx + 1}
                          </td>
                          <td className="py-2 px-3">
                            <div className="font-bold text-slate-900 dark:text-white">
                              {item.name}
                            </div>
                            {item.description && (
                              <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate max-w-[260px]">
                                {item.description}
                              </div>
                            )}
                          </td>
                          <td className="py-2 px-3">
                            <span className="inline-flex items-center rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-bold text-slate-600 dark:text-slate-300">
                              {categories.find((c) => c.id === item.categoryId)?.name ||
                                build.newCategories.find((c) => c.id === item.categoryId)?.name ||
                                'New'}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-right font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                            {formatMoney(item.price, currency)}
                          </td>
                          <td className="py-2 px-3 text-right font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                            {item.costPrice !== undefined
                              ? formatMoney(item.costPrice, currency)
                              : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {build.items.length > 100 && (
                  <div className="px-3 py-2 text-[11px] font-semibold text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-900/60 border-t border-slate-200 dark:border-slate-800">
                    Showing first 100 of {build.items.length} items — all of them will be imported.
                  </div>
                )}
              </div>

              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {meta?.hint}. Duplicates are skipped automatically — edit any item afterwards from
                the Menu Items tab.
              </p>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 border-t border-slate-200/70 dark:border-slate-800 bg-white/75 dark:bg-[#111827]/85 flex items-center justify-between gap-3 shrink-0">
          <span className="text-xs text-slate-600 dark:text-slate-400">
            {shop.name} · {menuItems.length} existing item{menuItems.length === 1 ? '' : 's'}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-10 px-5 rounded-full btn-3d-surface text-xs font-bold"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleImport}
              disabled={!canImport}
              className="h-10 px-6 rounded-full btn-3d-primary text-xs font-bold flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <CheckCircle2 className="h-4 w-4" />
              {canImport
                ? `Import ${build?.items.length ?? 0} Item${build?.items.length === 1 ? '' : 's'}`
                : 'Choose a file first'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
