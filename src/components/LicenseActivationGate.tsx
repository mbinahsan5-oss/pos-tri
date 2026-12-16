import React, { useState } from 'react';
import type { User } from 'firebase/auth';
import {
  ArrowLeft,
  CheckCircle2,
  KeyRound,
  Lock,
  ShieldCheck,
  Store,
} from 'lucide-react';
import { activateShopLicense, isShopLicenseValid } from '../services/licenseService';
import { formatFirestoreUserError } from '../firebase';
import type { ShopConfig, ShopLicenseState } from '../types/pos';
import { playPosBeep } from '../services/soundService';

interface LicenseActivationGateProps {
  shop: ShopConfig;
  cloudUser: User | null;
  onActivated: (license: ShopLicenseState) => void;
  onOpenProviderPortal: () => void;
  onSwitchOrLogout: () => void;
}

export const LicenseActivationGate: React.FC<LicenseActivationGateProps> = ({
  shop,
  cloudUser,
  onActivated,
  onOpenProviderPortal,
  onSwitchOrLogout,
}) => {
  const [licenseInput, setLicenseInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const licenseCheck = isShopLicenseValid(shop);

  const handleActivate = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    if (!licenseInput.trim()) {
      setErrorMsg('Enter the License Key provided by your software provider.');
      return;
    }

    setBusy(true);
    try {
      const activated = await activateShopLicense({
        rawKey: licenseInput,
        shopId: shop.shop_id,
        user: cloudUser,
      });
      playPosBeep('settle');
      onActivated(activated);
    } catch (err) {
      playPosBeep('error');
      setErrorMsg(
        formatFirestoreUserError(err, 'Unable to verify and activate this License Key.')
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-dvh w-full flex items-center justify-center p-4 sm:p-5">
      <div className="w-full max-w-lg glass-bubble-panel rounded-[30px] p-6 sm:p-8 shadow-2xl space-y-6">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3.5">
            <div className="h-12 w-12 rounded-2xl btn-3d-primary flex items-center justify-center shrink-0">
              <Lock className="h-6 w-6" />
            </div>
            <div>
              <div className="text-[11px] font-extrabold uppercase tracking-wider text-blue-600 dark:text-blue-400">
                Shop License Required
              </div>
              <h1 className="text-xl font-extrabold text-slate-900 dark:text-white tracking-tight">
                Activate {shop.name}
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                Shop ID: {shop.shop_id} · {shop.branch}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              playPosBeep('tap');
              onSwitchOrLogout();
            }}
            className="h-9 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5 shrink-0"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back</span>
          </button>
        </div>

        <div className="rounded-2xl border border-amber-200 dark:border-amber-800/80 bg-amber-50/80 dark:bg-amber-950/35 px-4 py-3 text-xs text-amber-900 dark:text-amber-200 space-y-1">
          <div className="font-extrabold flex items-center gap-1.5">
            <Store className="h-3.5 w-3.5" />
            <span>Unlicensed Shop Blocked</span>
          </div>
          <p>
            {licenseCheck.reason ||
              'Every POS shop requires an active License Key created and provided by the platform owner.'}
          </p>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="rounded-2xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 px-4 py-3 text-xs font-semibold text-rose-700 dark:text-rose-300"
          >
            {errorMsg}
          </div>
        )}

        <form onSubmit={handleActivate} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="shop-license-key-input"
              className="block text-xs font-bold text-slate-700 dark:text-slate-200"
            >
              Enter Provider License Key *
            </label>
            <input
              id="shop-license-key-input"
              type="text"
              required
              autoFocus
              value={licenseInput}
              onChange={(e) => setLicenseInput(e.target.value.toUpperCase())}
              placeholder="TRVX-XXXXX-XXXXX-XXXXX"
              className="w-full h-12 rounded-2xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-4 font-mono text-sm font-bold tracking-wider text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              One-time activation: key verifies online once, binds permanently to {shop.shop_id}, and continues working offline across restarts.
            </p>
          </div>

          <button
            type="submit"
            disabled={busy}
            className="h-12 w-full rounded-full btn-3d-primary text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-60"
          >
            <CheckCircle2 className="h-4 w-4" />
            <span>
              {busy ? 'Verifying License Key...' : 'Verify & Activate Shop License'}
            </span>
          </button>
        </form>

        <div className="pt-4 border-t border-slate-200/70 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
            <span>Licensed by {shop.billPartnerDomain || 'trivoxsolutions.online'}</span>
          </span>
          <button
            type="button"
            onClick={() => {
              playPosBeep('tap');
              onOpenProviderPortal();
            }}
            className="h-8 px-3 rounded-full btn-3d-surface text-[11px] font-bold flex items-center gap-1"
          >
            <KeyRound className="h-3 w-3 text-blue-600 dark:text-blue-400" />
            <span>Master Provider Admin</span>
          </button>
        </div>
      </div>
    </div>
  );
};
