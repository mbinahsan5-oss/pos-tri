import React, { useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import QRCode from 'qrcode';
import {
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Globe,
  KeyRound,
  Link2,
  QrCode,
  RefreshCw,
  Smartphone,
  Store,
  UploadCloud,
  X,
} from 'lucide-react';
import { signInWithGooglePopup } from '../firebase';
import {
  sanitizeWebsiteSlug,
  syncShopToFirestore,
} from '../services/firebaseSyncService';
import {
  deriveShopWebsiteSlug,
  type ShopRegistryEntry,
} from '../services/storageService';
import type { ShopConfig, ShopDatabase, WebsiteAccentColor } from '../types/pos';
import { playPosBeep } from '../services/soundService';
import { buildShopWebsiteUrl, getAppBaseHttpOrigin } from '../services/shopUrlService';
import {
  buildWebsiteOrderSnippets,
  ensureWebsiteApiKey,
  revokeWebsiteApiKey,
  rotateWebsiteApiKey,
} from '../services/websiteOrderApiService';

interface WebsiteSetupModalProps {
  db: ShopDatabase;
  shops: ShopRegistryEntry[];
  cloudUser: User | null;
  onUpdateShop: (nextShop: ShopConfig) => void;
  onSelectShop: (shopId: string) => void;
  onOpenStorefront: (slugOrShopId: string) => void;
  onRecordCloudSync: (direction: 'push' | 'pull', syncedAt: string) => void;
  onClose: () => void;
}

const ACCENT_OPTIONS: Array<{ id: WebsiteAccentColor; label: string; swatchClass: string }> = [
  { id: 'blue', label: 'Cobalt Blue', swatchClass: 'bg-blue-600' },
  { id: 'emerald', label: 'Fresh Emerald', swatchClass: 'bg-emerald-600' },
  { id: 'amber', label: 'Warm Amber', swatchClass: 'bg-amber-600' },
  { id: 'rose', label: 'Crimson Rose', swatchClass: 'bg-rose-600' },
  { id: 'slate', label: 'Charcoal Slate', swatchClass: 'bg-slate-800' },
];

export const WebsiteSetupModal: React.FC<WebsiteSetupModalProps> = ({
  db,
  shops,
  cloudUser,
  onUpdateShop,
  onSelectShop,
  onOpenStorefront,
  onRecordCloudSync,
  onClose,
}) => {
  const [setupTab, setSetupTab] = useState<'identity' | 'connect' | 'devices' | 'api'>('identity');
  const [slug, setSlug] = useState(
    db.shop.websiteSlug || deriveShopWebsiteSlug(db.shop.name, db.shop.shop_id)
  );
  const [headline, setHeadline] = useState(db.shop.websiteHeadline || db.shop.name);
  const [tagline, setTagline] = useState(db.shop.tagline || '');
  const [accent, setAccent] = useState<WebsiteAccentColor>(db.shop.websiteAccent || 'blue');
  const [customDomain, setCustomDomain] = useState(db.shop.websiteCustomDomain || '');
  const [whatsapp, setWhatsapp] = useState(db.shop.websiteWhatsapp || db.shop.phone || '');
  const [deliveryFee, setDeliveryFee] = useState(String(db.shop.deliveryFee ?? 0));
  const [allowTakeaway, setAllowTakeaway] = useState(db.shop.websiteAllowTakeaway !== false);
  const [allowDelivery, setAllowDelivery] = useState(db.shop.websiteAllowDelivery !== false);

  const [busyPublish, setBusyPublish] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [copiedKey, setCopiedKey] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [websiteApiKey, setWebsiteApiKey] = useState<string | null>(null);
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyLoaded, setKeyLoaded] = useState(false);
  const [revealApiKey, setRevealApiKey] = useState(false);

  // Reset form when active shop changes
  useEffect(() => {
    setSlug(db.shop.websiteSlug || deriveShopWebsiteSlug(db.shop.name, db.shop.shop_id));
    setHeadline(db.shop.websiteHeadline || db.shop.name);
    setTagline(db.shop.tagline || '');
    setAccent(db.shop.websiteAccent || 'blue');
    setCustomDomain(db.shop.websiteCustomDomain || '');
    setWhatsapp(db.shop.websiteWhatsapp || db.shop.phone || '');
    setDeliveryFee(String(db.shop.deliveryFee ?? 0));
    setAllowTakeaway(db.shop.websiteAllowTakeaway !== false);
    setAllowDelivery(db.shop.websiteAllowDelivery !== false);
    setStatusMessage('');
    setErrorMessage('');
    setWebsiteApiKey(null);
    setKeyLoaded(false);
    setRevealApiKey(false);
  }, [db.shop]);

  const cleanSlug = useMemo(
    () => sanitizeWebsiteSlug(slug, db.shop.name, db.shop.shop_id),
    [slug, db.shop.name, db.shop.shop_id]
  );

  const origin = getAppBaseHttpOrigin(db.shop);

  const directShopUrl = buildShopWebsiteUrl(
    {
      ...db.shop,
      websiteSlug: cleanSlug,
      websiteCustomDomain: customDomain.trim() || undefined,
    },
    { preferSlugLink: true }
  );
  const embedShopUrl = `${origin}/?website=${encodeURIComponent(cleanSlug)}&embed=1`;
  const analyticsUrl = `${origin}/?mode=analytics`;

  const apiSnippets = useMemo(
    () => (websiteApiKey ? buildWebsiteOrderSnippets(db.shop.shop_id, websiteApiKey, origin) : null),
    [websiteApiKey, db.shop.shop_id, origin]
  );

  // Load (first time only) this shop's website -> POS API key when the API tab opens
  useEffect(() => {
    if (setupTab !== 'api' || keyLoaded) return;
    let alive = true;
    setKeyBusy(true);
    ensureWebsiteApiKey(db.shop.shop_id)
      .then((key) => {
        if (alive) setWebsiteApiKey(key);
      })
      .finally(() => {
        if (alive) {
          setKeyLoaded(true);
          setKeyBusy(false);
        }
      });
    return () => {
      alive = false;
    };
  }, [setupTab, keyLoaded, db.shop.shop_id]);

  const handleRotateApiKey = async () => {
    setKeyBusy(true);
    const next = await rotateWebsiteApiKey(db.shop.shop_id);
    setKeyBusy(false);
    if (next) {
      setWebsiteApiKey(next);
      setRevealApiKey(true);
      playPosBeep('settle');
      setStatusMessage('New API key generated. Update your website code with the new key.');
      setErrorMessage('');
    } else {
      playPosBeep('error');
      setErrorMessage('Could not rotate the key. Start the ButterPOS backend (npm run dev) and retry.');
    }
  };

  const handleRevokeApiKey = async () => {
    setKeyBusy(true);
    const ok = await revokeWebsiteApiKey(db.shop.shop_id);
    setKeyBusy(false);
    if (ok) {
      setWebsiteApiKey(null);
      setKeyLoaded(true);
      playPosBeep('settle');
      setStatusMessage('API key revoked. Website orders are blocked until you generate a new key.');
      setErrorMessage('');
    } else {
      playPosBeep('error');
      setErrorMessage('Could not revoke the key. Start the ButterPOS backend and retry.');
    }
  };

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(directShopUrl, {
      width: 220,
      margin: 2,
      color: { dark: '#0f172a', light: '#ffffff' },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [directShopUrl]);

  const copyText = (key: string, value: string) => {
    if (!navigator.clipboard) return;
    playPosBeep('tap');
    void navigator.clipboard.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(''), 2000);
  };

  const buildUpdatedShopConfig = (publishedOverride?: boolean): ShopConfig => {
    const cleanDomain =
      customDomain
        .trim()
        .replace(/^https?:\/\//i, '')
        .replace(/\/+$/, '') || undefined;
    return {
      ...db.shop,
      tagline: tagline.trim() || undefined,
      deliveryFee: Math.max(0, Number(deliveryFee) || 0),
      websiteSlug: cleanSlug,
      websiteHeadline: headline.trim() || db.shop.name,
      websiteAccent: accent,
      websiteCustomDomain: cleanDomain,
      website: db.shop.website || cleanDomain,
      billPartnerDomain: db.shop.billPartnerDomain || 'trivoxsolutions.online',
      websiteWhatsapp: whatsapp.trim() || undefined,
      websiteAllowTakeaway: allowTakeaway,
      websiteAllowDelivery: allowDelivery,
      websitePublished:
        publishedOverride !== undefined ? publishedOverride : db.shop.websitePublished,
    };
  };

  const handleSaveLocalOnly = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage('');
    if (!allowTakeaway && !allowDelivery) {
      setErrorMessage('Enable at least one online order type (Takeaway or Delivery).');
      return;
    }
    const nextShop = buildUpdatedShopConfig();
    onUpdateShop(nextShop);
    playPosBeep('add');
    setStatusMessage(`Website settings saved for ${nextShop.name} (/?website=${cleanSlug}).`);
  };

  const handlePublishOrSync = async (publishState: boolean) => {
    if (!allowTakeaway && !allowDelivery) {
      setErrorMessage('Enable at least one online order type (Takeaway or Delivery).');
      return;
    }
    playPosBeep('tap');
    setBusyPublish(true);
    setErrorMessage('');
    setStatusMessage('');
    try {
      let activeUser = cloudUser;
      if (!activeUser) {
        activeUser = await signInWithGooglePopup();
      }
      const nextShop: ShopConfig = {
        ...buildUpdatedShopConfig(publishState),
        cloudOwnerEmail: activeUser.email || db.shop.cloudOwnerEmail,
      };
      const updatedDb: ShopDatabase = { ...db, shop: nextShop };
      const res = await syncShopToFirestore(updatedDb, activeUser, {
        websitePublished: publishState,
      });
      onUpdateShop(nextShop);
      onRecordCloudSync('push', res.syncedAt);
      playPosBeep('settle');
      setStatusMessage(
        publishState
          ? `Published ${nextShop.name}'s dedicated website live (${res.catalogSynced} products synced).`
          : `Unpublished ${nextShop.name}'s public website. Local POS remains active.`
      );
    } catch (err) {
      playPosBeep('error');
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to sync storefront website to Firebase.'
      );
    } finally {
      setBusyPublish(false);
    }
  };

  const iframeSnippet = `<iframe
  src="${embedShopUrl}"
  title="${headline || db.shop.name} Online Ordering"
  width="100%"
  height="760"
  style="border: 0; border-radius: 16px;"
  loading="lazy"
></iframe>`;

  const buttonSnippet = `<a href="${directShopUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:12px 24px;background:#2563eb;color:#ffffff;font-weight:700;border-radius:999px;text-decoration:none;">
  Order Online from ${db.shop.name}
</a>`;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Shop Website Connection and Setup"
    >
      <div className="w-full max-w-5xl max-h-[92vh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-[24px] shadow-2xl flex flex-col overflow-hidden">
        {/* Top Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-10 w-10 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0">
              <Globe className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white truncate">
                Per-Shop Website Connection &amp; Setup
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                Each POS shop gets its own separate website URL, branding, catalog &amp; order stream
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              playPosBeep('tap');
              onClose();
            }}
            aria-label="Close Website Setup"
            className="h-9 w-9 rounded-full border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto pos-scroll p-6 space-y-6">
          {/* Multi-Shop Website Directory: Shows every shop has its own separate website */}
          <section className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-bold text-slate-600 dark:text-slate-300">
                Your POS Shops — Each Shop Has Its Own Dedicated Website ({shops.length})
              </h3>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Select any shop below to configure or open its separate website
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {shops.map((entry) => {
                const isCurrent = entry.shop_id === db.shop.shop_id;
                const entrySlug = isCurrent
                  ? cleanSlug
                  : entry.websiteSlug || deriveShopWebsiteSlug(entry.name, entry.shop_id);
                const entryUrl = `${origin}/?website=${encodeURIComponent(entrySlug)}`;
                const isLive = isCurrent ? Boolean(db.shop.websitePublished) : Boolean(entry.websitePublished);

                return (
                  <div
                    key={entry.shop_id}
                    className={`rounded-2xl border p-3.5 flex flex-col justify-between gap-3 transition-colors ${
                      isCurrent
                        ? 'border-blue-500 bg-blue-50/50 dark:bg-blue-950/30 dark:border-blue-500'
                        : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <Store className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                          <span className="text-sm font-bold text-slate-900 dark:text-white truncate">
                            {entry.name}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {entry.shop_id} · {entry.branch}, {entry.city} ·{' '}
                          <span className={isLive ? 'text-emerald-600 dark:text-emerald-400 font-semibold' : ''}>
                            {isLive ? 'Published Live' : 'Draft / Local'}
                          </span>
                        </div>
                      </div>

                      {!isCurrent && (
                        <button
                          type="button"
                          onClick={() => {
                            playPosBeep('tap');
                            onSelectShop(entry.shop_id);
                          }}
                          className="h-7 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-[11px] font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 whitespace-nowrap shrink-0"
                        >
                          Configure This Shop
                        </button>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200/80 dark:border-slate-800">
                      <code className="text-[11px] font-mono text-slate-600 dark:text-slate-300 truncate">
                        /?website={entrySlug}
                      </code>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => copyText(`dir-${entry.shop_id}`, entryUrl)}
                          className="h-7 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1"
                        >
                          {copiedKey === `dir-${entry.shop_id}` ? (
                            <Check className="h-3 w-3 text-emerald-600" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          <span>{copiedKey === `dir-${entry.shop_id}` ? 'Copied' : 'Copy URL'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            playPosBeep('tap');
                            onOpenStorefront(entrySlug);
                          }}
                          className="h-7 px-2.5 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-[11px] font-semibold flex items-center gap-1"
                        >
                          <ExternalLink className="h-3 w-3" />
                          <span>Open</span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {statusMessage && (
            <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 px-4 py-3 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
              {statusMessage}
            </div>
          )}
          {errorMessage && (
            <div className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 px-4 py-3 text-xs font-semibold text-rose-800 dark:text-rose-300">
              {errorMessage}
            </div>
          )}

          {/* Setup Sub-Tabs */}
          <div className="flex flex-wrap items-center gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80 w-fit">
            <button
              type="button"
              onClick={() => setSetupTab('identity')}
              className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-colors whitespace-nowrap ${
                setupTab === 'identity'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              1. Shop Website &amp; Publish
            </button>
            <button
              type="button"
              onClick={() => setSetupTab('connect')}
              className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-colors whitespace-nowrap ${
                setupTab === 'connect'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              2. Connect Existing Site, Domain &amp; QR
            </button>
            <button
              type="button"
              onClick={() => setSetupTab('devices')}
              className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-colors whitespace-nowrap ${
                setupTab === 'devices'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              3. BlissOS / Android &amp; Analytics Setup
            </button>
            <button
              type="button"
              onClick={() => setSetupTab('api')}
              className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-colors whitespace-nowrap ${
                setupTab === 'api'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              4. Website API Key &rarr; POS Orders
            </button>
          </div>

          {setupTab === 'identity' && (
            <form onSubmit={handleSaveLocalOnly} className="space-y-5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <label className="space-y-1.5 text-xs">
                  <span className="font-bold text-slate-700 dark:text-slate-200">
                    Unique Website Slug for {db.shop.name}
                  </span>
                  <div className="flex items-center rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 overflow-hidden">
                    <span className="px-3 py-2.5 text-[11px] font-mono text-slate-500 bg-slate-50 dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 shrink-0">
                      /?website=
                    </span>
                    <input
                      type="text"
                      value={slug}
                      onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, '-'))}
                      placeholder="freshbasket-dha"
                      className="flex-1 min-w-0 px-3 py-2 text-xs font-mono text-slate-900 dark:text-white bg-transparent focus:outline-none"
                    />
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Customers opening this link only see {db.shop.name}&apos;s catalog and send orders to {db.shop.shop_id}.
                  </p>
                </label>

                <label className="space-y-1.5 text-xs">
                  <span className="font-bold text-slate-700 dark:text-slate-200">
                    Storefront Hero Headline
                  </span>
                  <input
                    type="text"
                    value={headline}
                    onChange={(e) => setHeadline(e.target.value)}
                    placeholder={db.shop.name}
                    maxLength={140}
                    className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-xs text-slate-900 dark:text-white"
                  />
                </label>

                <label className="space-y-1.5 text-xs">
                  <span className="font-bold text-slate-700 dark:text-slate-200">
                    Storefront Tagline / Delivery Promise
                  </span>
                  <input
                    type="text"
                    value={tagline}
                    onChange={(e) => setTagline(e.target.value)}
                    placeholder="Freshly prepared & delivered in 30 minutes"
                    maxLength={180}
                    className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-xs text-slate-900 dark:text-white"
                  />
                </label>

                <label className="space-y-1.5 text-xs">
                  <span className="font-bold text-slate-700 dark:text-slate-200">
                    Optional Custom Domain (e.g. order.myshop.com)
                  </span>
                  <input
                    type="text"
                    value={customDomain}
                    onChange={(e) => setCustomDomain(e.target.value)}
                    placeholder="order.butterandember.pk"
                    maxLength={120}
                    className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-xs text-slate-900 dark:text-white"
                  />
                </label>

                <label className="space-y-1.5 text-xs">
                  <span className="font-bold text-slate-700 dark:text-slate-200">
                    Customer Contact / WhatsApp Phone
                  </span>
                  <input
                    type="text"
                    value={whatsapp}
                    onChange={(e) => setWhatsapp(e.target.value)}
                    placeholder="+92 300 1234567"
                    maxLength={32}
                    className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-xs text-slate-900 dark:text-white"
                  />
                </label>

                <label className="space-y-1.5 text-xs">
                  <span className="font-bold text-slate-700 dark:text-slate-200">
                    Online Delivery Fee ({db.shop.currency})
                  </span>
                  <input
                    type="number"
                    min={0}
                    step="1"
                    value={deliveryFee}
                    onChange={(e) => setDeliveryFee(e.target.value)}
                    className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-xs font-mono tabular-nums text-slate-900 dark:text-white"
                  />
                </label>
              </div>

              {/* Theme Accent & Order Channels */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-200/80 dark:border-slate-800">
                <div className="space-y-2">
                  <div className="text-xs font-bold text-slate-700 dark:text-slate-200">
                    Website Brand Accent Color
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {ACCENT_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setAccent(opt.id)}
                        className={`h-9 px-3 rounded-xl border text-xs font-semibold flex items-center gap-2 transition-colors ${
                          accent === opt.id
                            ? 'border-slate-900 dark:border-white bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white'
                            : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        <span className={`h-3 w-3 rounded-full ${opt.swatchClass}`} />
                        <span>{opt.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="text-xs font-bold text-slate-700 dark:text-slate-200">
                    Enabled Online Order Types
                  </div>
                  <div className="flex flex-wrap gap-4 pt-1">
                    <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allowTakeaway}
                        onChange={(e) => setAllowTakeaway(e.target.checked)}
                        className="h-4 w-4 rounded border-slate-300"
                      />
                      <span>Takeaway / Self Pickup</span>
                    </label>
                    <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allowDelivery}
                        onChange={(e) => setAllowDelivery(e.target.checked)}
                        className="h-4 w-4 rounded border-slate-300"
                      />
                      <span>Home Delivery</span>
                    </label>
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-blue-200 dark:border-blue-800/70 bg-blue-50/70 dark:bg-blue-950/30 px-4 py-3 text-xs text-blue-900 dark:text-blue-200 flex flex-wrap items-center justify-between gap-2">
                <span>
                  Once published, adding or updating <strong>items, prices, stock, or categories</strong> in POS automatically uploads live to this shop&apos;s website.
                </span>
                <span className="font-mono font-bold text-[11px]">
                  Partner: {db.shop.billPartnerDomain || 'trivoxsolutions.online'}
                </span>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-slate-200/80 dark:border-slate-800">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="submit"
                    className="h-10 px-4 rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700"
                  >
                    Save Local Settings
                  </button>
                  <button
                    type="button"
                    disabled={busyPublish}
                    onClick={() => void handlePublishOrSync(true)}
                    className="h-10 px-5 rounded-full bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1.5"
                  >
                    {busyPublish ? (
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <UploadCloud className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {busyPublish
                        ? 'Publishing Menu...'
                        : db.shop.websitePublished
                        ? 'Update & Sync Live Website'
                        : 'Publish This Shop Website Live'}
                    </span>
                  </button>
                  {db.shop.websitePublished && (
                    <button
                      type="button"
                      disabled={busyPublish}
                      onClick={() => void handlePublishOrSync(false)}
                      className="h-10 px-4 rounded-full border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-bold"
                    >
                      Unpublish Website
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    onUpdateShop(buildUpdatedShopConfig());
                    onOpenStorefront(cleanSlug);
                  }}
                  className="h-10 px-4 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>Preview {db.shop.name} Website</span>
                </button>
              </div>
            </form>
          )}

          {setupTab === 'connect' && (
            <div className="space-y-5">
              {/* Direct Link + QR Code */}
              <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-start">
                <div className="md:col-span-8 space-y-3 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
                  <div className="flex items-center gap-2 text-xs font-extrabold text-slate-900 dark:text-white">
                    <Link2 className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                    <span>Step 1 · Dedicated Storefront URL for {db.shop.name}</span>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Share this exact link on Instagram, Google Maps, WhatsApp, or QR table stickers. Orders placed here appear only in{' '}
                    <strong className="text-slate-900 dark:text-white">{db.shop.shop_id}</strong>.
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      readOnly
                      value={directShopUrl}
                      className="flex-1 min-w-[220px] h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 text-xs font-mono text-slate-800 dark:text-slate-200"
                    />
                    <button
                      type="button"
                      onClick={() => copyText('direct-url', directShopUrl)}
                      className="h-10 px-4 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-bold flex items-center gap-1.5"
                    >
                      {copiedKey === 'direct-url' ? (
                        <Check className="h-3.5 w-3.5" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      <span>{copiedKey === 'direct-url' ? 'Copied' : 'Copy Link'}</span>
                    </button>
                  </div>
                </div>

                <div className="md:col-span-4 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col items-center text-center gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-white">
                    <QrCode className="h-3.5 w-3.5 text-blue-600" />
                    <span>Scan to Order QR</span>
                  </div>
                  {qrDataUrl && (
                    <img
                      src={qrDataUrl}
                      alt={`QR code for ${db.shop.name} website`}
                      className="h-32 w-32 rounded-xl border border-slate-200 bg-white p-1"
                    />
                  )}
                  {qrDataUrl && (
                    <div className="flex flex-wrap items-center justify-center gap-1.5">
                      <a
                        href={qrDataUrl}
                        download={`${cleanSlug}-qr-menu.png`}
                        className="h-8 px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        <Download className="h-3 w-3" />
                        <span>Download PNG</span>
                      </a>
                      <button
                        type="button"
                        onClick={() => {
                          playPosBeep('tap');
                          onOpenStorefront(cleanSlug);
                        }}
                        className="h-8 px-3 rounded-lg bg-blue-600 text-white text-[11px] font-bold flex items-center gap-1"
                      >
                        <ExternalLink className="h-3 w-3" />
                        <span>Test Link</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Embed into WordPress, Shopify, Wix, Custom HTML */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-extrabold text-slate-900 dark:text-white">
                    <Code2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                    <span>Step 2 · Connect to Your Existing Website (WordPress, Wix, Custom HTML)</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => copyText('iframe-code', iframeSnippet)}
                    className="h-8 px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-bold flex items-center gap-1.5"
                  >
                    {copiedKey === 'iframe-code' ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                    <span>{copiedKey === 'iframe-code' ? 'Embed Copied' : 'Copy Embed Code'}</span>
                  </button>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  Paste this embed block on any page (for example <code>myshop.com/order</code>) to load {db.shop.name}&apos;s live menu directly inside your existing website:
                </p>
                <pre className="rounded-xl bg-slate-950 text-slate-100 p-3 text-[11px] font-mono overflow-x-auto">
                  {iframeSnippet}
                </pre>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    Or add an &quot;Order Online&quot; button anywhere on your homepage:
                  </span>
                  <button
                    type="button"
                    onClick={() => copyText('btn-code', buttonSnippet)}
                    className="h-7 px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-bold flex items-center gap-1"
                  >
                    {copiedKey === 'btn-code' ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                    <span>{copiedKey === 'btn-code' ? 'Button HTML Copied' : 'Copy Order Button HTML'}</span>
                  </button>
                </div>
              </div>

              {/* Custom Domain / Cloudflare setup */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-2">
                <div className="text-xs font-extrabold text-slate-900 dark:text-white">
                  Step 3 · Point Your Own Domain via Cloudflare (Separate Domain Per Shop)
                </div>
                <ol className="text-xs text-slate-600 dark:text-slate-400 space-y-1.5 list-decimal pl-4">
                  <li>
                    In Cloudflare DNS for your domain, create a proxied subdomain (for example{' '}
                    <code className="font-mono text-slate-800 dark:text-slate-200">
                      {customDomain || `order.${cleanSlug}.com`}
                    </code>
                    ).
                  </li>
                  <li>
                    Add a <strong>Cloudflare Redirect Rule</strong> (or Page Rule) forwarding traffic from that subdomain directly to{' '}
                    <code className="font-mono text-slate-800 dark:text-slate-200">{directShopUrl}</code>.
                  </li>
                  <li>
                    For a second branch or grocery mart, switch shops at the top of this dialog and point its subdomain (e.g.{' '}
                    <code className="font-mono text-slate-800 dark:text-slate-200">mart.yourdomain.com</code>) to its own{' '}
                    <code className="font-mono text-slate-800 dark:text-slate-200">/?website=...</code> link.
                  </li>
                </ol>
              </div>
            </div>
          )}

          {setupTab === 'devices' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                <div className="flex items-center gap-2 text-xs font-extrabold text-slate-900 dark:text-white">
                  <Globe className="h-4 w-4 text-blue-600" />
                  <span>Remote Multi-Device Owner Analytics Login</span>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Open this URL on your phone, home laptop, or tablet and sign in with your Owner cloud account to monitor all shops remotely:
                </p>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={analyticsUrl}
                    className="flex-1 h-9 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 text-[11px] font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => copyText('analytics-url', analyticsUrl)}
                    className="h-9 px-3 rounded-lg bg-blue-600 text-white text-xs font-bold"
                  >
                    {copiedKey === 'analytics-url' ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                <div className="flex items-center gap-2 text-xs font-extrabold text-slate-900 dark:text-white">
                  <Smartphone className="h-4 w-4 text-emerald-600" />
                  <span>Android, BlissOS &amp; PrimeOS Terminal Setup</span>
                </div>
                <ul className="text-xs text-slate-600 dark:text-slate-400 space-y-1.5 list-disc pl-4 leading-relaxed">
                  <li>
                    <strong>Fastest Install (BlissOS / PrimeOS / Android):</strong> Open the POS link in Chrome and tap <em>Install App</em> for full-screen kiosk mode.
                  </li>
                  <li>
                    <strong>Universal .APK (ARM64 + x86_64):</strong> Push to GitHub to run the included{' '}
                    <code className="font-mono">build-android-apk</code> workflow or run{' '}
                    <code className="font-mono">npm run android:sync</code> &amp; Gradle{' '}
                    <code className="font-mono">assembleDebug</code>.
                  </li>
                  <li>
                    <strong>Receiving Website Orders:</strong> Keep the POS terminal signed into Google Cloud on the counter to accept incoming online orders with one tap into Kitchen KDS.
                  </li>
                </ul>
              </div>
            </div>
          )}

          {setupTab === 'api' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* API key card */}
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                  <div className="flex items-center gap-2 text-xs font-extrabold text-slate-900 dark:text-white">
                    <KeyRound className="h-4 w-4 text-violet-600" />
                    <span>{db.shop.name} Website Order API Key</span>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                    Each shop has its own key. Your website&apos;s checkout sends orders straight into this
                    POS counter (pending queue + Kitchen KDS) — no plugin or middleware needed.
                  </p>

                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 space-y-2">
                    <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      POST Endpoint
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        readOnly
                        value={`${origin}/api/web-orders/${db.shop.shop_id}`}
                        className="flex-1 h-9 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-[11px] font-mono"
                      />
                      <button
                        type="button"
                        onClick={() => copyText('api-endpoint', `${origin}/api/web-orders/${db.shop.shop_id}`)}
                        className="h-9 px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-bold flex items-center gap-1"
                      >
                        {copiedKey === 'api-endpoint' ? (
                          <Check className="h-3 w-3 text-emerald-600" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        <span>{copiedKey === 'api-endpoint' ? 'Copied' : 'Copy'}</span>
                      </button>
                    </div>

                    <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400 pt-1">
                      Secret API Key (X-API-Key)
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type={revealApiKey ? 'text' : 'password'}
                        readOnly
                        value={websiteApiKey || ''}
                        placeholder={keyBusy ? 'Generating secure key…' : 'Load the key to view it'}
                        className="flex-1 h-9 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-[11px] font-mono"
                      />
                      <button
                        type="button"
                        onClick={() => setRevealApiKey((v) => !v)}
                        className="h-9 px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-bold"
                      >
                        {revealApiKey ? 'Hide' : 'Show'}
                      </button>
                      <button
                        type="button"
                        disabled={!websiteApiKey || keyBusy}
                        onClick={() => copyText('api-key', websiteApiKey || '')}
                        className="h-9 px-3 rounded-lg bg-blue-600 text-white text-[11px] font-bold disabled:opacity-40"
                      >
                        {copiedKey === 'api-key' ? 'Copied' : 'Copy Key'}
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={keyBusy}
                        onClick={() => void handleRotateApiKey()}
                        className="h-8 px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-bold flex items-center gap-1 disabled:opacity-40"
                      >
                        <RefreshCw className={`h-3 w-3 ${keyBusy ? 'animate-spin' : ''}`} />
                        Rotate Key
                      </button>
                      <button
                        type="button"
                        disabled={keyBusy || !websiteApiKey}
                        onClick={() => void handleRevokeApiKey()}
                        className="h-8 px-3 rounded-lg border border-rose-300 text-rose-600 dark:border-rose-900 text-[11px] font-bold disabled:opacity-40"
                      >
                        Revoke Key
                      </button>
                      {websiteApiKey && (
                        <span className="text-[11px] text-emerald-600 font-bold">Key active</span>
                      )}
                    </div>
                  </div>

                  <ol className="text-xs text-slate-600 dark:text-slate-400 space-y-1.5 list-decimal pl-4 leading-relaxed">
                    <li>Copy the endpoint + key into your website&apos;s checkout code (snippet on the right).</li>
                    <li>When a customer orders, your site POSTs the cart with the key in <code className="font-mono">X-API-Key</code>.</li>
                    <li>The POS rings a bell — open <strong>Website Orders</strong> and tap Accept to send it to billing + Kitchen KDS.</li>
                  </ol>
                </div>

                {/* Snippets card */}
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                  <div className="flex items-center gap-2 text-xs font-extrabold text-slate-900 dark:text-white">
                    <Code2 className="h-4 w-4 text-blue-600" />
                    <span>Paste Into Your Website (any framework)</span>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                        JavaScript fetch
                      </span>
                      <button
                        type="button"
                        onClick={() => copyText('api-js', apiSnippets?.fetchSnippet || '')}
                        className="h-7 px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-bold flex items-center gap-1"
                      >
                        {copiedKey === 'api-js' ? (
                          <Check className="h-3 w-3 text-emerald-600" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        <span>{copiedKey === 'api-js' ? 'Copied' : 'Copy'}</span>
                      </button>
                    </div>
                    <pre className="rounded-xl bg-slate-950 text-slate-100 p-3 text-[11px] font-mono overflow-x-auto max-h-52">
                      {apiSnippets?.fetchSnippet || '// Open this tab once the POS backend is running to load your key.'}
                    </pre>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-bold text-slate-700 dark:text-slate-300">curl test</span>
                      <button
                        type="button"
                        onClick={() => copyText('api-curl', apiSnippets?.curlSnippet || '')}
                        className="h-7 px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-bold flex items-center gap-1"
                      >
                        {copiedKey === 'api-curl' ? (
                          <Check className="h-3 w-3 text-emerald-600" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        <span>{copiedKey === 'api-curl' ? 'Copied' : 'Copy'}</span>
                      </button>
                    </div>
                    <pre className="rounded-xl bg-slate-950 text-slate-100 p-3 text-[11px] font-mono overflow-x-auto max-h-40">
                      {apiSnippets?.curlSnippet || '// curl example loads with your key'}
                    </pre>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                        HTML checkout button
                      </span>
                      <button
                        type="button"
                        onClick={() => copyText('api-html', apiSnippets?.htmlSnippet || '')}
                        className="h-7 px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-bold flex items-center gap-1"
                      >
                        {copiedKey === 'api-html' ? (
                          <Check className="h-3 w-3 text-emerald-600" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        <span>{copiedKey === 'api-html' ? 'Copied' : 'Copy'}</span>
                      </button>
                    </div>
                    <pre className="rounded-xl bg-slate-950 text-slate-100 p-3 text-[11px] font-mono overflow-x-auto max-h-40">
                      {apiSnippets?.htmlSnippet || '// HTML snippet loads with your key'}
                    </pre>
                  </div>
                </div>
              </div>

              {/* Payload contract */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-2">
                <div className="text-xs font-extrabold text-slate-900 dark:text-white">
                  Request &amp; Response Contract
                </div>
                <pre className="rounded-xl bg-slate-950 text-slate-100 p-3 text-[11px] font-mono overflow-x-auto">
                  {apiSnippets?.payloadSpec ||
                    `POST ${origin}/api/web-orders/${db.shop.shop_id}\nHeaders: Content-Type: application/json, X-API-Key: <your key>`}
                </pre>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
