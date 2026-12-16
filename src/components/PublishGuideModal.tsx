import React, { useState } from 'react';
import {
  Check,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Rocket,
  Smartphone,
  Volume2,
  X,
} from 'lucide-react';
import type { ShopConfig } from '../types/pos';
import { buildShopWebsiteUrl } from '../services/shopUrlService';
import {
  getPosSoundProfile,
  getPosSoundVolume,
  playPosBeep,
  setPosSoundProfile,
  setPosSoundVolume,
  type PosSoundKind,
  type PosSoundProfile,
} from '../services/soundService';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PublishGuideModalProps {
  shop: ShopConfig;
  isProvider?: boolean;
  onOpenWebsiteSetup: () => void;
  onOpenStorefront: () => void;
  onClose: () => void;
}

const SOUND_TESTS: Array<{ id: PosSoundKind; label: string }> = [
  { id: 'scan', label: 'Barcode Scan' },
  { id: 'add', label: 'Add Item' },
  { id: 'kot', label: 'Kitchen KOT Bell' },
  { id: 'settle', label: 'Cash Drawer Settle' },
  { id: 'print', label: 'Thermal Print Cut' },
  { id: 'web_order', label: 'Web Order Alert' },
];

export const PublishGuideModal: React.FC<PublishGuideModalProps> = ({
  shop,
  isProvider = false,
  onOpenWebsiteSetup,
  onOpenStorefront,
  onClose,
}) => {
  const [tab, setTab] = useState<'apk' | 'publish' | 'website' | 'audio'>('apk');
  const [copiedId, setCopiedId] = useState('');
  const [soundProfile, setSoundProfileState] = useState<PosSoundProfile>(() => getPosSoundProfile());
  const [volume, setVolumeState] = useState<number>(() => getPosSoundVolume());
  const { isInstallable, isInstalled, install } = usePWAInstall();

  const shopUrl = buildShopWebsiteUrl(shop, { preferSlugLink: true });

  const copyCommand = (id: string, text: string) => {
    if (!navigator.clipboard) return;
    playPosBeep('add');
    void navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(''), 2000);
  };

  const apkBuildCmd =
    'npm run build && npm run android:sync && cd android && ./gradlew assembleRelease';
  const cloudflareCmd = 'npm run build && npx wrangler pages deploy dist --project-name=trivox-pos';

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-md flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Publish, Android APK and Audio Effects Center"
        className="glass-bubble-panel animate-modal-pop rounded-[28px] w-full max-w-3xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-slate-200/70 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-full btn-3d-primary flex items-center justify-center">
              <Rocket className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                Publish Guide, Android APK &amp; Sound Studio
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Deploy your POS to Cloudflare, build your BlissOS / Android APK, and customize audio effects
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close publish guide"
            className="h-9 w-9 rounded-full btn-3d-surface flex items-center justify-center"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="px-6 pt-3 pb-2 border-b border-slate-200/60 dark:border-slate-800 flex flex-wrap gap-2 bg-slate-50/60 dark:bg-slate-900/50">
          {[
            { id: 'apk' as const, label: 'Android & BlissOS APK', Icon: Smartphone },
            { id: 'publish' as const, label: 'Publish POS Online', Icon: Cloud },
            ...(isProvider
              ? [{ id: 'website' as const, label: 'Shop Website & Domain', Icon: Globe }]
              : []),
            { id: 'audio' as const, label: 'Sound & Effects', Icon: Volume2 },
          ].map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                playPosBeep('tap');
                setTab(id);
              }}
              className={`h-9 px-4 rounded-full text-xs font-bold flex items-center gap-1.5 whitespace-nowrap ${
                tab === id ? 'btn-3d-primary' : 'btn-3d-surface'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto pos-scroll p-6 space-y-5 text-xs">
          {tab === 'apk' && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/75 dark:bg-emerald-950/35 p-4 space-y-2">
                <div className="text-sm font-extrabold text-emerald-900 dark:text-emerald-200">
                  Signed Universal Android, BlissOS &amp; PrimeOS APK Ready
                </div>
                <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
                  The Android Capacitor project in this workspace is configured for{' '}
                  <strong>ARM64, ARMv7, x86, and x86_64</strong> with v1+v2+v3 APK signing so the same APK installs cleanly on Android 7–15 phones, POS tablets, BlissOS, and PrimeOS. Note: Never install an unextracted GitHub Actions <code className="font-mono">.zip</code> artifact directly on Android — either extract it first or download the direct <code className="font-mono">.apk</code> from <strong>Releases</strong>.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5 bg-white/80 dark:bg-slate-900/75">
                  <div className="text-xs font-extrabold text-slate-900 dark:text-white">
                    Method 1 · Direct Signed APK (GitHub Actions + Releases)
                  </div>
                  <ol className="list-decimal pl-4 space-y-1.5 text-slate-600 dark:text-slate-300 leading-relaxed">
                    <li>Export or push this project to your GitHub repository.</li>
                    <li>
                      Open <strong>Actions → Build Signed Android &amp; BlissOS/PrimeOS APK</strong> and click <strong>Run workflow</strong>.
                    </li>
                    <li>
                      GitHub automatically runs <code className="font-mono">zipalign</code>, <code className="font-mono">apksigner</code> (v1+v2+v3), and publishes a direct <code className="font-mono">.apk</code> under your repository <strong>Releases</strong> tab.
                    </li>
                    <li>
                      If downloading from workflow Artifacts instead of Releases, unzip <code className="font-mono">TrivoxPOS-*-signed-apk.zip</code> first before installing <code className="font-mono">TrivoxPOS-v1.1.0-universal-signed.apk</code>.
                    </li>
                  </ol>
                </div>

                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5 bg-white/80 dark:bg-slate-900/75">
                  <div className="text-xs font-extrabold text-slate-900 dark:text-white">
                    Method 2 · Build Signed Release APK Locally
                  </div>
                  <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                    With Java 21 &amp; Android SDK installed, run this single command to build the web bundle, sync Capacitor assets, and compile the signed APK at <code className="font-mono">android/app/build/outputs/apk/release/app-release.apk</code>:
                  </p>
                  <div className="rounded-xl bg-slate-950 text-slate-100 p-2.5 font-mono text-[11px] break-all">
                    {apkBuildCmd}
                  </div>
                  <button
                    type="button"
                    onClick={() => copyCommand('apk-cmd', apkBuildCmd)}
                    className="h-8 px-3.5 rounded-full btn-3d-surface text-[11px] font-bold flex items-center gap-1.5"
                  >
                    {copiedId === 'apk-cmd' ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                    <span>{copiedId === 'apk-cmd' ? 'Command Copied' : 'Copy Build Command'}</span>
                  </button>
                </div>
              </div>

              {!isInstalled && isInstallable && (
                <div className="rounded-2xl border border-blue-200 dark:border-blue-800 bg-blue-50/75 dark:bg-blue-950/35 p-4 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="font-extrabold text-slate-900 dark:text-white">
                      Instant Offline App Install (Available Now)
                    </div>
                    <p className="text-slate-600 dark:text-slate-300 mt-0.5">
                      Install immediately on Android, BlissOS, PrimeOS, or Windows Chrome without waiting for Gradle.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void install()}
                    className="h-10 px-4 rounded-full btn-3d-primary text-xs font-bold flex items-center gap-1.5"
                  >
                    <Download className="h-4 w-4" />
                    <span>Install POS App Now</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {tab === 'publish' && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/35 p-4 space-y-2.5">
                <div className="text-sm font-extrabold text-blue-950 dark:text-blue-200">
                  Step-by-Step · Publish Trivox POS Online for All Shops
                </div>
                <ol className="list-decimal pl-4 space-y-1.5 text-slate-700 dark:text-slate-300 leading-relaxed">
                  <li>
                    <strong>Build Production Bundle:</strong> Run <code className="font-mono">npm run build</code> (creates the ready-to-host <code className="font-mono">dist/</code> folder).
                  </li>
                  <li>
                    <strong>Deploy to Free Global Hosting (Cloudflare Pages, Vercel, or Netlify):</strong> Upload the <code className="font-mono">dist/</code> folder or link your GitHub repository with Build Command <code className="font-mono">npm run build</code> and Output Directory <code className="font-mono">dist</code>.
                  </li>
                  <li>
                    <strong>Authorize Your Domain in Firebase Console:</strong> Go to{' '}
                    <strong>Firebase Console → Authentication → Settings → Authorized domains</strong> and add your live URL (e.g. <code className="font-mono">pos.trivoxsolutions.online</code> or <code className="font-mono">*.pages.dev</code>) so Master Provider Login &amp; Google Cloud Backup work.
                  </li>
                  <li>
                    <strong>Add Client Shops Safely:</strong> Open <strong>Provider Admin</strong>, sign in with your Master Provider email, enter the client&apos;s <strong>Shop Name</strong>, generate a <strong>License Key</strong>, and send both to the shop owner. They log in cleanly to their isolated shop without seeing other tenants.
                  </li>
                </ol>
              </div>

              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-white/80 dark:bg-slate-900/75">
                <div className="text-sm font-extrabold text-slate-900 dark:text-white">
                  Option A · Deploy via Cloudflare Pages CLI
                </div>
                <div className="rounded-xl bg-slate-950 text-slate-100 p-2.5 font-mono text-[11px] break-all">
                  {cloudflareCmd}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => copyCommand('cf-cmd', cloudflareCmd)}
                    className="h-8 px-3.5 rounded-full btn-3d-surface text-[11px] font-bold flex items-center gap-1.5"
                  >
                    {copiedId === 'cf-cmd' ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                    <span>{copiedId === 'cf-cmd' ? 'Copied' : 'Copy Cloudflare Deploy Command'}</span>
                  </button>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-2 bg-white/80 dark:bg-slate-900/75">
                <div className="text-sm font-extrabold text-slate-900 dark:text-white">
                  Option B · Run on Your Own PC / Local Server (Cloudflare Tunnel)
                </div>
                <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                  To make the POS accessible only when your shop computer is powered ON, run{' '}
                  <code className="font-mono">npm run build &amp;&amp; npm start</code> on port 3000 and expose it securely with{' '}
                  <code className="font-mono">cloudflared tunnel --url http://localhost:3000</code>. When the PC shuts down, access stops automatically.
                </p>
              </div>
            </div>
          )}

          {isProvider && tab === 'website' && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-white/80 dark:bg-slate-900/75">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-extrabold text-slate-900 dark:text-white">
                      {shop.name} · Online Storefront
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Status: {shop.websitePublished ? 'Published Live & Auto-Syncing' : 'Ready to Publish'}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenStorefront();
                      }}
                      className="h-9 px-3.5 rounded-full btn-3d-emerald text-xs font-bold flex items-center gap-1.5"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      <span>Preview Site</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenWebsiteSetup();
                      }}
                      className="h-9 px-3.5 rounded-full btn-3d-primary text-xs font-bold"
                    >
                      Open Website &amp; Domain Setup
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <input
                    type="text"
                    readOnly
                    value={shopUrl}
                    className="flex-1 min-w-[220px] h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 font-mono text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => copyCommand('shop-url', shopUrl)}
                    className="h-10 px-4 rounded-full btn-3d-dark text-xs font-bold flex items-center gap-1.5"
                  >
                    {copiedId === 'shop-url' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    <span>{copiedId === 'shop-url' ? 'Copied' : 'Copy Store URL'}</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {tab === 'audio' && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-4 bg-white/80 dark:bg-slate-900/75">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-extrabold text-slate-900 dark:text-white">
                      Hardware Audio Profile
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Choose sound tone style &amp; test tactile POS feedback effects
                    </p>
                  </div>
                  <div className="flex items-center gap-1 p-1 bubble-dock rounded-full">
                    {(['modern', 'classic', 'chime'] as const).map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => {
                          setPosSoundProfile(p);
                          setSoundProfileState(p);
                          playPosBeep('add');
                        }}
                        className={`h-8 px-3.5 rounded-full text-xs font-bold capitalize ${
                          soundProfile === p ? 'btn-3d-primary' : 'text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {p}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="font-bold text-slate-700 dark:text-slate-300">Effect Volume</span>
                    <span className="font-mono font-bold text-blue-600 dark:text-blue-400">
                      {Math.round(volume * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min="0.1"
                    max="1"
                    step="0.05"
                    value={volume}
                    onChange={(e) => {
                      const next = Number(e.target.value);
                      setVolumeState(next);
                      setPosSoundVolume(next);
                    }}
                    onMouseUp={() => playPosBeep('tap')}
                    onTouchEnd={() => playPosBeep('tap')}
                    className="w-full accent-blue-600"
                  />
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pt-1">
                  {SOUND_TESTS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => playPosBeep(item.id)}
                      className="h-11 px-3 rounded-2xl btn-3d-surface text-xs font-bold flex items-center justify-center gap-2"
                    >
                      <Volume2 className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                      <span>{item.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
