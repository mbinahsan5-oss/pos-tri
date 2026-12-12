import React, { useState } from 'react';
import { Minus, Plus, X } from 'lucide-react';
import type { MenuItem, MenuModifier, MenuVariant } from '../types/pos';
import { formatMoney } from '../core/posEngine';
import { playPosBeep } from '../services/soundService';

interface VariantModifierModalProps {
  item: MenuItem;
  currency: string;
  onClose: () => void;
  onConfirm: (payload: {
    variant?: MenuVariant;
    modifiers: MenuModifier[];
    kitchenNote: string;
    quantity: number;
  }) => void;
}

export const VariantModifierModal: React.FC<VariantModifierModalProps> = ({
  item,
  currency,
  onClose,
  onConfirm,
}) => {
  const [selectedVariant, setSelectedVariant] = useState<MenuVariant | undefined>(
    item.variants[0]
  );
  const [selectedModifiers, setSelectedModifiers] = useState<MenuModifier[]>([]);
  const [kitchenNote, setKitchenNote] = useState('');
  const [quantity, setQuantity] = useState(1);

  const toggleModifier = (mod: MenuModifier) => {
    playPosBeep('tap');
    setSelectedModifiers((prev) =>
      prev.some((m) => m.id === mod.id) ? prev.filter((m) => m.id !== mod.id) : [...prev, mod]
    );
  };

  const basePrice = selectedVariant ? selectedVariant.priceOverride : item.price;
  const modsTotal = selectedModifiers.reduce((sum, m) => sum + m.priceDelta, 0);
  const unitTotal = basePrice + modsTotal;
  const lineTotal = unitTotal * quantity;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-md flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Customize ${item.name}`}
        className="glass-bubble-panel rounded-[28px] w-full max-w-lg max-h-[90vh] flex flex-col shadow-2xl overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-slate-200/70 dark:border-slate-800 flex items-center justify-between">
          <div>
            <h2 className="text-base font-extrabold text-slate-900 dark:text-white">{item.name}</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {item.sku} · Base {formatMoney(item.price, currency)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close customization modal"
            className="h-10 w-10 rounded-full btn-3d-surface flex items-center justify-center"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto pos-scroll space-y-5">
          {item.variants.length > 0 && (
            <div>
              <h3 className="text-xs font-bold text-slate-700 dark:text-slate-300 mb-2.5">
                Size / Portion Variant
              </h3>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {item.variants.map((variant) => {
                  const active = selectedVariant?.id === variant.id;
                  return (
                    <button
                      key={variant.id}
                      type="button"
                      onClick={() => {
                        playPosBeep('tap');
                        setSelectedVariant(variant);
                      }}
                      className={`min-h-14 px-3.5 py-2.5 rounded-[18px] flex flex-col items-start justify-center text-left whitespace-normal ${
                        active ? 'btn-3d-primary' : 'btn-3d-surface'
                      }`}
                    >
                      <div className="text-xs font-bold">{variant.name}</div>
                      <div className="font-mono text-xs font-extrabold mt-0.5">
                        {formatMoney(variant.priceOverride, currency)}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {item.modifiers.length > 0 && (
            <div>
              <h3 className="text-xs font-bold text-slate-700 dark:text-slate-300 mb-2.5">
                Kitchen Modifiers
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {item.modifiers.map((mod) => {
                  const active = selectedModifiers.some((m) => m.id === mod.id);
                  return (
                    <button
                      key={mod.id}
                      type="button"
                      onClick={() => toggleModifier(mod)}
                      className={`min-h-11 px-4 py-2 rounded-full flex items-center !justify-between text-left ${
                        active ? 'btn-3d-dark' : 'btn-3d-surface'
                      }`}
                    >
                      <span className="text-xs font-bold truncate">{mod.name}</span>
                      <span className="font-mono text-xs font-bold shrink-0">
                        {mod.priceDelta > 0 ? `+${formatMoney(mod.priceDelta, currency)}` : 'Free'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div>
            <label
              htmlFor="item-kitchen-note"
              className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5"
            >
              Custom Kitchen Note
            </label>
            <div className="flex flex-wrap gap-1.5 mb-2">
              {['Extra Spicy', 'No Onion/Garlic', 'Less Salt', 'Well Done', 'Sauce Separate'].map(
                (chip) => {
                  const selected = kitchenNote
                    .toLowerCase()
                    .includes(chip.toLowerCase());
                  return (
                    <button
                      key={chip}
                      type="button"
                      onClick={() => {
                        playPosBeep('tap');
                        setKitchenNote((prev) => {
                          if (!prev.trim()) return chip;
                          if (prev.toLowerCase().includes(chip.toLowerCase())) return prev;
                          return `${prev.trim()}, ${chip}`;
                        });
                      }}
                      className={`h-7 px-2.5 rounded-full text-[11px] font-bold ${
                        selected ? 'btn-3d-primary' : 'btn-3d-surface'
                      }`}
                    >
                      + {chip}
                    </button>
                  );
                }
              )}
            </div>
            <input
              id="item-kitchen-note"
              type="text"
              value={kitchenNote}
              onChange={(e) => setKitchenNote(e.target.value)}
              placeholder="e.g. No pickles, sauce on the side, extra hot..."
              className="w-full h-11 rounded-2xl border border-slate-300/80 dark:border-slate-700 bg-white/90 dark:bg-slate-900/90 px-4 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
        </div>

        <div className="px-6 py-4 border-t border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              aria-label="Decrease quantity"
              onClick={() => {
                playPosBeep('tap');
                setQuantity((q) => Math.max(1, q - 1));
              }}
              className="h-11 w-11 rounded-full btn-3d-surface flex items-center justify-center"
            >
              <Minus className="h-4 w-4" />
            </button>
            <span className="w-8 text-center font-mono text-base font-extrabold text-slate-900 dark:text-white">
              {quantity}
            </span>
            <button
              type="button"
              aria-label="Increase quantity"
              onClick={() => {
                playPosBeep('tap');
                setQuantity((q) => q + 1);
              }}
              className="h-11 w-11 rounded-full btn-3d-surface flex items-center justify-center"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              playPosBeep('add');
              onConfirm({
                variant: selectedVariant,
                modifiers: selectedModifiers,
                kitchenNote: kitchenNote.trim(),
                quantity,
              });
            }}
            className="flex-1 h-12 px-5 rounded-full btn-3d-primary text-sm font-extrabold flex items-center !justify-between"
          >
            <span>Add to Order</span>
            <span className="font-mono">{formatMoney(lineTotal, currency)}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
