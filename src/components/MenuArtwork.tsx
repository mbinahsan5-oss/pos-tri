import React, { useState } from 'react';
import QRCode from 'qrcode';
import {
  Apple,
  Coffee,
  Cookie,
  Croissant,
  Flame,
  Milk,
  Package,
  Pizza,
  Sandwich,
  ShoppingBasket,
  Soup,
  Sparkles,
  UtensilsCrossed,
} from 'lucide-react';
import type { MenuItem } from '../types/pos';
import { encodeCode128B } from '../utils/barcode128';

export const MenuItemArtwork: React.FC<{ item: MenuItem; className?: string }> = ({
  item,
  className = 'h-24 w-full',
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  if (item.imageUrl && !imgFailed) {
    return (
      <div className={`relative overflow-hidden rounded-[14px] bg-slate-100 dark:bg-slate-800 ${className}`}>
        <img
          src={item.imageUrl}
          alt={item.name}
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-t from-slate-950/25 via-transparent to-slate-950/15"
        />
      </div>
    );
  }

  const iconPalette: Record<
    string,
    {
      backdrop: string;
      glow: string;
      fg: string;
      Icon: React.ComponentType<{ className?: string }>;
    }
  > = {
    burger: {
      backdrop: 'from-amber-100/90 via-orange-50 to-amber-50/70 dark:from-amber-950/70 dark:via-slate-900 dark:to-orange-950/40',
      glow: 'bg-amber-400/20 dark:bg-amber-500/15',
      fg: 'text-amber-600 dark:text-amber-400',
      Icon: Sandwich,
    },
    chicken: {
      backdrop: 'from-orange-100/90 via-rose-50/70 to-amber-50/70 dark:from-orange-950/70 dark:via-slate-900 dark:to-rose-950/40',
      glow: 'bg-orange-400/20 dark:bg-orange-500/15',
      fg: 'text-orange-600 dark:text-orange-400',
      Icon: Flame,
    },
    pizza: {
      backdrop: 'from-rose-100/90 via-orange-50/60 to-rose-50/80 dark:from-rose-950/70 dark:via-slate-900 dark:to-orange-950/40',
      glow: 'bg-rose-400/20 dark:bg-rose-500/15',
      fg: 'text-rose-600 dark:text-rose-400',
      Icon: Pizza,
    },
    fries: {
      backdrop: 'from-yellow-100/90 via-amber-50 to-yellow-50/70 dark:from-yellow-950/60 dark:via-slate-900 dark:to-amber-950/40',
      glow: 'bg-yellow-400/25 dark:bg-yellow-500/15',
      fg: 'text-amber-700 dark:text-amber-400',
      Icon: Soup,
    },
    coffee: {
      backdrop: 'from-stone-200/80 via-slate-100 to-amber-50/50 dark:from-stone-900/80 dark:via-slate-900 dark:to-slate-800',
      glow: 'bg-stone-400/20 dark:bg-stone-500/15',
      fg: 'text-stone-700 dark:text-stone-300',
      Icon: Coffee,
    },
    drink: {
      backdrop: 'from-emerald-100/90 via-teal-50/70 to-cyan-50/70 dark:from-emerald-950/70 dark:via-slate-900 dark:to-teal-950/40',
      glow: 'bg-emerald-400/20 dark:bg-emerald-500/15',
      fg: 'text-emerald-600 dark:text-emerald-400',
      Icon: Coffee,
    },
    dessert: {
      backdrop: 'from-violet-100/90 via-fuchsia-50/70 to-purple-50/70 dark:from-violet-950/70 dark:via-slate-900 dark:to-fuchsia-950/40',
      glow: 'bg-violet-400/20 dark:bg-violet-500/15',
      fg: 'text-violet-600 dark:text-violet-400',
      Icon: Cookie,
    },
    dairy: {
      backdrop: 'from-sky-100/95 via-blue-50/75 to-cyan-50/70 dark:from-sky-950/75 dark:via-slate-900 dark:to-blue-950/45',
      glow: 'bg-sky-400/20 dark:bg-sky-500/15',
      fg: 'text-sky-600 dark:text-sky-400',
      Icon: Milk,
    },
    produce: {
      backdrop: 'from-emerald-100/95 via-lime-50/75 to-green-50/75 dark:from-emerald-950/75 dark:via-slate-900 dark:to-lime-950/40',
      glow: 'bg-emerald-400/22 dark:bg-emerald-500/15',
      fg: 'text-emerald-600 dark:text-emerald-400',
      Icon: Apple,
    },
    bakery: {
      backdrop: 'from-amber-100/95 via-yellow-50/75 to-orange-50/70 dark:from-amber-950/75 dark:via-slate-900 dark:to-orange-950/40',
      glow: 'bg-amber-400/22 dark:bg-amber-500/15',
      fg: 'text-amber-600 dark:text-amber-400',
      Icon: Croissant,
    },
    pantry: {
      backdrop: 'from-orange-100/90 via-amber-50/75 to-stone-100/70 dark:from-orange-950/70 dark:via-slate-900 dark:to-stone-900',
      glow: 'bg-orange-400/20 dark:bg-orange-500/15',
      fg: 'text-orange-600 dark:text-orange-400',
      Icon: Package,
    },
    household: {
      backdrop: 'from-indigo-100/95 via-blue-50/75 to-slate-100/70 dark:from-indigo-950/75 dark:via-slate-900 dark:to-blue-950/45',
      glow: 'bg-indigo-400/20 dark:bg-indigo-500/15',
      fg: 'text-indigo-600 dark:text-indigo-400',
      Icon: Sparkles,
    },
    grocery: {
      backdrop: 'from-teal-100/90 via-cyan-50/75 to-emerald-50/70 dark:from-teal-950/70 dark:via-slate-900 dark:to-cyan-950/45',
      glow: 'bg-teal-400/20 dark:bg-teal-500/15',
      fg: 'text-teal-600 dark:text-teal-400',
      Icon: ShoppingBasket,
    },
  };

  const entry = iconPalette[item.iconKey || 'burger'] || {
    backdrop: 'from-blue-100/90 via-slate-50 to-indigo-50/70 dark:from-blue-950/70 dark:via-slate-900 dark:to-slate-800',
    glow: 'bg-blue-400/20 dark:bg-blue-500/15',
    fg: 'text-blue-600 dark:text-blue-400',
    Icon: UtensilsCrossed,
  };
  const IconComp = entry.Icon;

  return (
    <div
      className={`relative overflow-hidden flex flex-col items-center justify-center rounded-[14px] border border-slate-200/70 dark:border-slate-700/60 bg-gradient-to-br ${entry.backdrop} ${className}`}
    >
      {/* Subtle geometric shelf spotlight accents */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute -top-6 -right-6 h-20 w-20 rounded-full blur-xl ${entry.glow}`}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-7 -left-6 h-20 w-20 rounded-full bg-white/45 dark:bg-white/5"
      />

      {/* Frosted icon emblem */}
      <div className="relative h-11 w-11 rounded-2xl bg-white/90 dark:bg-slate-900/80 border border-white/90 dark:border-slate-700/75 shadow-sm flex items-center justify-center transition-transform duration-200 group-hover:scale-105">
        <IconComp className={`h-6 w-6 ${entry.fg}`} />
      </div>

      {/* Crisp bottom code strip */}
      <span className="relative mt-1.5 font-mono text-[10px] font-semibold tracking-tight text-slate-600/90 dark:text-slate-300/85">
        {item.barcode ? item.barcode : item.sku}
      </span>
    </div>
  );
};

export const ProductBarcodeSvg: React.FC<{
  code: string;
  height?: number;
  showLabel?: boolean;
  className?: string;
}> = ({ code, height = 44, showLabel = true, className = '' }) => {
  const encoded = encodeCode128B(code);
  const barH = showLabel ? Math.max(20, height - 13) : Math.max(20, height - 4);

  return (
    <svg
      viewBox={`0 0 ${encoded.totalWidth} ${height}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label={`Code 128 Barcode ${encoded.text}`}
      className={`bg-white rounded-md px-1.5 py-1 border border-slate-200 select-none ${className}`}
      style={{ height }}
    >
      <rect x={0} y={0} width={encoded.totalWidth} height={height} fill="#FFFFFF" />
      {encoded.bars.map((b, idx) => (
        <rect
          key={idx}
          x={b.x}
          y={2}
          width={b.width}
          height={barH}
          fill="#0F172A"
        />
      ))}
      {showLabel && (
        <text
          x={encoded.totalWidth / 2}
          y={height - 2}
          textAnchor="middle"
          fontSize="8.5"
          fontFamily="JetBrains Mono, monospace"
          fontWeight="700"
          fill="#0F172A"
          letterSpacing="0.8"
        >
          {encoded.text}
        </text>
      )}
    </svg>
  );
};

export const ReceiptQrSvg: React.FC<{
  value: string;
  size?: number;
  className?: string;
}> = ({ value, size = 84, className = '' }) => {
  const safeValue = (value || 'https://trivoxsolutions.online').trim();

  try {
    const qr = QRCode.create(safeValue, { errorCorrectionLevel: 'M' });
    const count = qr.modules.size;
    const margin = 2;
    const total = count + margin * 2;
    const cells: Array<{ x: number; y: number }> = [];

    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qr.modules.get(r, c)) {
          cells.push({ x: c + margin, y: r + margin });
        }
      }
    }

    return (
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${total} ${total}`}
        shapeRendering="crispEdges"
        role="img"
        aria-label={`Scannable QR code for ${safeValue}`}
        className={`mx-auto bg-white border border-slate-200 rounded-md ${className}`}
      >
        <rect x={0} y={0} width={total} height={total} fill="#FFFFFF" />
        {cells.map((cell, idx) => (
          <rect
            key={idx}
            x={cell.x}
            y={cell.y}
            width={1}
            height={1}
            fill="#0F172A"
          />
        ))}
      </svg>
    );
  } catch {
    return (
      <div
        style={{ width: size, height: size }}
        className={`mx-auto bg-white border border-slate-300 rounded-md flex items-center justify-center text-[9px] font-mono text-slate-500 p-1 text-center ${className}`}
      >
        QR Unavailable
      </div>
    );
  }
};
