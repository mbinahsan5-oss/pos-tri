import React, { useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  Globe,
  LogIn,
  MessageCircle,
  Minus,
  Phone,
  Plus,
  QrCode,
  Search,
  Settings2,
  ShoppingBag,
  ShoppingCart,
  Store,
  UploadCloud,
  Utensils,
} from 'lucide-react';
import { formatCloudAuthError, signInWithGooglePopup } from '../firebase';
import { AuthDomainFixHint } from './AuthDomainFixHint';
import {
  fetchPublicCatalog,
  listPublishedStorefronts,
  placeWebsiteOrder,
  resolvePublicStorefront,
  subscribeToLiveStorefront,
  syncShopToFirestore,
  type PublicCatalogItemRecord,
  type PublicStorefrontRecord,
} from '../services/firebaseSyncService';
import {
  deriveShopWebsiteSlug,
  getRegisteredShops,
  loadShopDatabase,
} from '../services/storageService';
import { isShopLicenseValid } from '../services/licenseService';
import { formatMoney, roundMoney } from '../core/posEngine';
import type {
  MenuItem,
  ProductUnit,
  ShopConfig,
  ShopDatabase,
  WebsiteAccentColor,
} from '../types/pos';
import { playPosBeep } from '../services/soundService';
import { MenuItemArtwork } from './MenuArtwork';
import { ShopWebsiteQrModal } from './ShopWebsiteQrModal';

interface StorefrontWebsiteViewProps {
  cloudUser: User | null;
  localDb?: ShopDatabase;
  initialShopId?: string;
  lockedToSingleShop?: boolean;
  embedMode?: boolean;
  isProvider?: boolean;
  onWebsitePublished?: (shopId: string) => void;
  onOpenSetup?: () => void;
  onClose: () => void;
}

interface BasketLine {
  lineKey: string;
  itemId: string;
  name: string;
  unitPrice: number;
  unit?: string;
  quantity: number;
}

const ACCENT_STYLES: Record<
  WebsiteAccentColor,
  {
    primaryBtn: string;
    eyebrowText: string;
    priceText: string;
    iconBg: string;
  }
> = {
  blue: {
    primaryBtn: 'bg-blue-600 hover:bg-blue-700 text-white shadow-sm',
    eyebrowText: 'text-blue-600 dark:text-blue-400',
    priceText: 'text-blue-600 dark:text-blue-400',
    iconBg: 'bg-blue-600 text-white',
  },
  emerald: {
    primaryBtn: 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm',
    eyebrowText: 'text-emerald-600 dark:text-emerald-400',
    priceText: 'text-emerald-600 dark:text-emerald-400',
    iconBg: 'bg-emerald-600 text-white',
  },
  amber: {
    primaryBtn: 'bg-amber-600 hover:bg-amber-700 text-white shadow-sm',
    eyebrowText: 'text-amber-700 dark:text-amber-400',
    priceText: 'text-amber-700 dark:text-amber-400',
    iconBg: 'bg-amber-600 text-white',
  },
  rose: {
    primaryBtn: 'bg-rose-600 hover:bg-rose-700 text-white shadow-sm',
    eyebrowText: 'text-rose-600 dark:text-rose-400',
    priceText: 'text-rose-600 dark:text-rose-400',
    iconBg: 'bg-rose-600 text-white',
  },
  slate: {
    primaryBtn: 'bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:hover:bg-white text-white dark:text-slate-900 shadow-sm',
    eyebrowText: 'text-slate-700 dark:text-slate-300',
    priceText: 'text-slate-900 dark:text-white',
    iconBg: 'bg-slate-900 text-white',
  },
};

function findLocalShopBySlugOrId(slugOrId?: string): ShopDatabase | null {
  if (!slugOrId) return null;
  const target = slugOrId.trim().toLowerCase();
  const entries = getRegisteredShops();
  for (const entry of entries) {
    const entrySlug = (
      entry.websiteSlug || deriveShopWebsiteSlug(entry.name, entry.shop_id)
    ).toLowerCase();
    if (entry.shop_id.toLowerCase() === target || entrySlug === target) {
      try {
        return loadShopDatabase(entry.shop_id);
      } catch {
        return null;
      }
    }
  }
  return null;
}

export const StorefrontWebsiteView: React.FC<StorefrontWebsiteViewProps> = ({
  cloudUser,
  localDb,
  initialShopId,
  lockedToSingleShop = false,
  embedMode = false,
  isProvider = false,
  onWebsitePublished,
  onOpenSetup,
  onClose,
}) => {
  const [stores, setStores] = useState<PublicStorefrontRecord[]>([]);
  const [selectedStoreId, setSelectedStoreId] = useState<string>(initialShopId || '');
  const [resolvedRemoteStore, setResolvedRemoteStore] = useState<PublicStorefrontRecord | null>(null);
  const [catalog, setCatalog] = useState<PublicCatalogItemRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [publishing, setPublishing] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('ALL');
  const [selectedVariantByItem, setSelectedVariantByItem] = useState<Record<string, string>>({});
  const [basket, setBasket] = useState<BasketLine[]>([]);
  const [orderType, setOrderType] = useState<'takeaway' | 'delivery'>('takeaway');
  const [customerName, setCustomerName] = useState(cloudUser?.displayName || '');
  const [customerPhone, setCustomerPhone] = useState('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [orderNote, setOrderNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [orderSuccessId, setOrderSuccessId] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);
  const [showQrModal, setShowQrModal] = useState(false);
  const [scannedTable] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      return new URLSearchParams(window.location.search).get('table')?.trim() || '';
    }
    return '';
  });

  useEffect(() => {
    if (cloudUser?.displayName && !customerName) {
      setCustomerName(cloudUser.displayName);
    }
  }, [cloudUser?.displayName]);

  const matchedLocalShop = useMemo(() => {
    if (selectedStoreId) {
      const found = findLocalShopBySlugOrId(selectedStoreId);
      if (found) return found;
    }
    if (initialShopId) {
      const found = findLocalShopBySlugOrId(initialShopId);
      if (found) return found;
    }
    return localDb || null;
  }, [selectedStoreId, initialShopId, localDb]);

  const loadStores = async (preferSlugOrId?: string) => {
    setLoading(true);
    setErrorMsg('');
    try {
      if (lockedToSingleShop && preferSlugOrId) {
        const single = await resolvePublicStorefront(preferSlugOrId);
        if (single) {
          setResolvedRemoteStore(single);
          setStores([single]);
          setSelectedStoreId(single.shopId);
          const items = await fetchPublicCatalog(single.shopId);
          setCatalog(items);
        } else {
          setResolvedRemoteStore(null);
          setStores([]);
          setSelectedStoreId(preferSlugOrId);
          setCatalog([]);
        }
        return;
      }

      const published = await listPublishedStorefronts();
      setStores(published);

      let targetStore: PublicStorefrontRecord | undefined;
      if (preferSlugOrId) {
        const lower = preferSlugOrId.toLowerCase();
        targetStore = published.find(
          (s) =>
            s.shopId.toLowerCase() === lower ||
            (s.websiteSlug && s.websiteSlug.toLowerCase() === lower)
        );
        if (!targetStore) {
          const resolved = await resolvePublicStorefront(preferSlugOrId);
          if (resolved) {
            targetStore = resolved;
            setStores((prev) =>
              prev.some((p) => p.shopId === resolved.shopId) ? prev : [resolved, ...prev]
            );
          }
        }
      }

      if (!targetStore && !preferSlugOrId) {
        targetStore = published[0];
      }

      if (targetStore) {
        setResolvedRemoteStore(targetStore);
        setSelectedStoreId(targetStore.shopId);
        const items = await fetchPublicCatalog(targetStore.shopId);
        setCatalog(items);
      } else {
        setResolvedRemoteStore(null);
        setSelectedStoreId(preferSlugOrId || localDb?.shop.shop_id || '');
        setCatalog([]);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to load published website storefronts.'
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadStores(initialShopId || localDb?.shop.websiteSlug || localDb?.shop.shop_id);
  }, [initialShopId, localDb?.shop.shop_id, localDb?.shop.websiteSlug, lockedToSingleShop]);

  const handleSelectStore = async (shopIdOrSlug: string) => {
    setSelectedStoreId(shopIdOrSlug);
    setBasket([]);
    setSelectedCategory('ALL');
    setOrderSuccessId('');
    setLoading(true);
    try {
      const remoteMatch = stores.find(
        (s) => s.shopId === shopIdOrSlug || s.websiteSlug === shopIdOrSlug
      );
      if (remoteMatch) {
        setResolvedRemoteStore(remoteMatch);
        const items = await fetchPublicCatalog(remoteMatch.shopId);
        setCatalog(items);
      } else {
        setResolvedRemoteStore(null);
        setCatalog([]);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed loading store catalog.');
    } finally {
      setLoading(false);
    }
  };

  // Merge published + local registered shops for the owner preview switcher (only when NOT locked to a single store link)
  const localPreviewOptions = useMemo(() => {
    if (lockedToSingleShop) return [];
    return getRegisteredShops();
  }, [lockedToSingleShop]);

  const activeStore = useMemo<PublicStorefrontRecord | null>(() => {
    const remote =
      resolvedRemoteStore ||
      stores.find(
        (s) =>
          s.shopId === selectedStoreId ||
          (s.websiteSlug && s.websiteSlug === selectedStoreId)
      );
    if (remote) return remote;
    if (matchedLocalShop) {
      const s = matchedLocalShop.shop;
      return {
        shopId: s.shop_id,
        ownerUid: 'local-preview',
        name: s.name,
        tagline: s.tagline,
        branch: s.branch,
        city: s.city,
        currency: s.currency,
        taxRate: s.taxRate,
        taxMode: s.taxMode,
        deliveryFee: s.deliveryFee || 0,
        businessType: s.businessType || 'restaurant',
        websiteSlug: s.websiteSlug || deriveShopWebsiteSlug(s.name, s.shop_id),
        headline: s.websiteHeadline || s.name,
        accentColor: s.websiteAccent || 'blue',
        customDomain: s.websiteCustomDomain,
        websiteDomain:
          s.websiteCustomDomain ||
          s.website ||
          `pos-web/${s.websiteSlug || deriveShopWebsiteSlug(s.name, s.shop_id)}`,
        billPartner: s.billPartnerDomain || 'trivoxsolutions.online',
        categories: [...matchedLocalShop.categories]
          .sort((a, b) => a.sortOrder - b.sortOrder)
          .map((c) => ({ id: c.id, name: c.name, sortOrder: c.sortOrder })),
        whatsappPhone: s.websiteWhatsapp || s.phone,
        allowTakeaway: s.websiteAllowTakeaway !== false,
        allowDelivery: s.websiteAllowDelivery !== false,
        isPublished: false,
      };
    }
    return null;
  }, [resolvedRemoteStore, stores, selectedStoreId, matchedLocalShop]);

  // Real-time live storefront menu/price/category updates when store is published in cloud
  const remoteShopIdForLive = resolvedRemoteStore?.isPublished ? resolvedRemoteStore.shopId : '';
  useEffect(() => {
    if (!remoteShopIdForLive) return;
    const unsub = subscribeToLiveStorefront(
      remoteShopIdForLive,
      (liveStore) => {
        if (liveStore) {
          setResolvedRemoteStore(liveStore);
          setStores((prev) =>
            prev.map((s) => (s.shopId === liveStore.shopId ? liveStore : s))
          );
        }
      },
      (liveItems) => {
        setCatalog(liveItems);
      }
    );
    return unsub;
  }, [remoteShopIdForLive]);

  const allowTakeaway = activeStore?.allowTakeaway !== false;
  const allowDelivery = activeStore?.allowDelivery !== false;

  useEffect(() => {
    if (orderType === 'takeaway' && !allowTakeaway && allowDelivery) {
      setOrderType('delivery');
    } else if (orderType === 'delivery' && !allowDelivery && allowTakeaway) {
      setOrderType('takeaway');
    }
  }, [allowTakeaway, allowDelivery, orderType]);

  const accentTheme = ACCENT_STYLES[activeStore?.accentColor || 'blue'] || ACCENT_STYLES.blue;

  const effectiveCatalog = useMemo(() => {
    if (resolvedRemoteStore && catalog.length > 0) {
      return catalog
        .filter((c) => c.available)
        .sort(
          (a, b) =>
            (a.categorySortOrder ?? 999) - (b.categorySortOrder ?? 999) ||
            a.name.localeCompare(b.name)
        );
    }
    if (!matchedLocalShop) return [];
    const catMap = new Map(
      matchedLocalShop.categories.map((c) => [c.id, { name: c.name, sortOrder: c.sortOrder }])
    );
    return matchedLocalShop.menuItems
      .filter((m) => m.available)
      .map((m) => {
        const catInfo = catMap.get(m.categoryId) || { name: 'Menu', sortOrder: 999 };
        return {
          itemId: m.id,
          shopId: matchedLocalShop.shop.shop_id,
          ownerUid: 'local-preview',
          name: m.name,
          categoryId: m.categoryId,
          categoryName: catInfo.name,
          categorySortOrder: catInfo.sortOrder,
          sku: m.sku,
          barcode: m.barcode,
          price: m.price,
          unit: m.unit || 'pcs',
          variants: m.variants,
          available: m.available,
        };
      })
      .sort(
        (a, b) =>
          (a.categorySortOrder ?? 999) - (b.categorySortOrder ?? 999) ||
          a.name.localeCompare(b.name)
      );
  }, [resolvedRemoteStore, catalog, matchedLocalShop]);

  const categories = useMemo(() => {
    const orderByName = new Map<string, number>();
    if (activeStore?.categories) {
      for (const c of activeStore.categories) {
        orderByName.set(c.name, c.sortOrder);
      }
    }
    for (const item of effectiveCatalog) {
      if (!orderByName.has(item.categoryName)) {
        orderByName.set(item.categoryName, item.categorySortOrder ?? 999);
      }
    }
    const availableNames = Array.from(new Set(effectiveCatalog.map((c) => c.categoryName))).sort(
      (a, b) => (orderByName.get(a) ?? 999) - (orderByName.get(b) ?? 999) || a.localeCompare(b)
    );
    return ['ALL', ...availableNames];
  }, [effectiveCatalog, activeStore?.categories]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return effectiveCatalog.filter((item) => {
      if (selectedCategory !== 'ALL' && item.categoryName !== selectedCategory) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.categoryName.toLowerCase().includes(q) ||
        (item.sku && item.sku.toLowerCase().includes(q)) ||
        (item.barcode && item.barcode.toLowerCase().includes(q))
      );
    });
  }, [effectiveCatalog, selectedCategory, search]);

  const addToBasket = (item: PublicCatalogItemRecord) => {
    playPosBeep('add');
    setOrderSuccessId('');
    const selectedVarId = selectedVariantByItem[item.itemId];
    const selectedVar = item.variants?.find((v) => v.id === selectedVarId);
    const finalName = selectedVar ? `${item.name} (${selectedVar.name})` : item.name;
    const finalPrice = selectedVar ? selectedVar.priceOverride : item.price;
    const lineKey = selectedVar ? `${item.itemId}::${selectedVar.id}` : item.itemId;

    setBasket((prev) => {
      const idx = prev.findIndex((b) => b.lineKey === lineKey);
      if (idx >= 0) {
        return prev.map((b, i) => (i === idx ? { ...b, quantity: b.quantity + 1 } : b));
      }
      return [
        ...prev,
        {
          lineKey,
          itemId: item.itemId,
          name: finalName,
          unitPrice: finalPrice,
          unit: item.unit,
          quantity: 1,
        },
      ];
    });
  };

  const adjustBasketQty = (lineKey: string, delta: number) => {
    playPosBeep('tap');
    setBasket((prev) =>
      prev
        .map((b) => (b.lineKey === lineKey ? { ...b, quantity: b.quantity + delta } : b))
        .filter((b) => b.quantity > 0)
    );
  };

  const subtotal = useMemo(
    () => roundMoney(basket.reduce((s, b) => s + b.unitPrice * b.quantity, 0)),
    [basket]
  );

  const deliveryFee =
    orderType === 'delivery' && subtotal > 0 ? Number(activeStore?.deliveryFee || 0) : 0;

  const taxAmount = useMemo(() => {
    if (!activeStore || subtotal <= 0) return 0;
    if (activeStore.taxMode === 'exclusive') {
      return roundMoney((subtotal * activeStore.taxRate) / 100);
    }
    return 0;
  }, [activeStore, subtotal]);

  const grandTotal = roundMoney(subtotal + deliveryFee + taxAmount);

  const handlePublishCurrentStore = async () => {
    const targetDb = matchedLocalShop || localDb;
    if (!targetDb) return;
    const licenseCheck = isShopLicenseValid(targetDb.shop);
    if (!licenseCheck.valid) {
      playPosBeep('error');
      setErrorMsg(
        licenseCheck.reason ||
          'A valid provider License Key is required before publishing this shop website.'
      );
      return;
    }
    playPosBeep('tap');
    setErrorMsg('');
    setPublishing(true);
    try {
      let user = cloudUser;
      if (!user) {
        user = await signInWithGooglePopup();
      }
      await syncShopToFirestore(targetDb, user, { websitePublished: true });
      onWebsitePublished?.(targetDb.shop.shop_id);
      await loadStores(targetDb.shop.websiteSlug || targetDb.shop.shop_id);
      playPosBeep('settle');
    } catch (err) {
      setErrorMsg(formatCloudAuthError(err));
    } finally {
      setPublishing(false);
    }
  };

  const handlePlaceOnlineOrder = async () => {
    if (!activeStore || basket.length === 0) return;
    setSubmitting(true);
    setErrorMsg('');
    try {
      let oid = '';
      if (cloudUser && activeStore.isPublished) {
        oid = await placeWebsiteOrder({
          shopId: activeStore.shopId,
          customer: cloudUser,
          customerName: customerName.trim() || undefined,
          customerPhone: customerPhone.trim() || undefined,
          deliveryAddress: orderType === 'delivery' ? deliveryAddress.trim() || undefined : undefined,
          orderType,
          items: basket.map((b) => ({
            itemId: b.itemId,
            name: b.name,
            unitPrice: b.unitPrice,
            quantity: b.quantity,
          })),
          grandTotal,
          note: [scannedTable ? `Dine-In ${scannedTable}` : '', orderNote.trim()]
            .filter(Boolean)
            .join(' · '),
        });
      } else {
        const res = await fetch('/api/orders/website', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            shopId: activeStore.shopId,
            slug: activeStore.websiteSlug,
            orderType,
            customerName: customerName.trim() || 'Online Guest',
            customerPhone: customerPhone.trim(),
            deliveryAddress: orderType === 'delivery' ? deliveryAddress.trim() : undefined,
            tableName: scannedTable || undefined,
            orderNote: orderNote.trim() || undefined,
            items: basket.map((b) => ({
              menuItemId: b.itemId,
              name: b.name,
              unitPrice: b.unitPrice,
              quantity: b.quantity,
            })),
          }),
        });
        const data = await res.json();
        if (!res.ok || !data?.ok) {
          throw new Error(data?.error || 'Unable to submit online order to POS.');
        }
        oid = String(data.orderId || `WEB-${Date.now()}`);
      }
      playPosBeep('settle');
      setOrderSuccessId(oid);
      setBasket([]);
      setOrderNote('');
    } catch (err) {
      playPosBeep('error');
      setErrorMsg(err instanceof Error ? err.message : 'Unable to submit online order.');
    } finally {
      setSubmitting(false);
    }
  };

  const activeSlug =
    activeStore?.websiteSlug ||
    (activeStore ? deriveShopWebsiteSlug(activeStore.name, activeStore.shopId) : '');

  const shareUrl =
    typeof window !== 'undefined' && activeSlug
      ? `${window.location.origin}/?website=${encodeURIComponent(activeSlug)}`
      : '';

  const handleCopyShareUrl = () => {
    if (!shareUrl || !navigator.clipboard) return;
    void navigator.clipboard.writeText(shareUrl);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2200);
  };

  return (
    <div className="min-h-dvh w-full flex flex-col">
      {/* Dedicated Storefront Header */}
      <header className="h-16 glass-bubble-panel border-x-0 border-t-0 px-5 flex items-center justify-between gap-4 shrink-0 z-10">
        <div className="flex items-center gap-3 min-w-0">
          {!embedMode && (
            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                onClose();
              }}
              className="h-9 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5 shrink-0 whitespace-nowrap"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>POS Login</span>
            </button>
          )}

          {matchedLocalShop?.shop.logoDataUrl && activeStore?.shopId === matchedLocalShop.shop.shop_id ? (
            <img
              src={matchedLocalShop.shop.logoDataUrl}
              alt={activeStore.name}
              className="h-9 w-9 rounded-[12px] object-cover border border-slate-200 dark:border-slate-700 bg-white shrink-0"
            />
          ) : (
            <div className={`h-9 w-9 rounded-[12px] flex items-center justify-center shrink-0 ${accentTheme.iconBg}`}>
              <Globe className="h-4 w-4" />
            </div>
          )}

          <div className="min-w-0">
            <div className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white truncate">
              {activeStore ? activeStore.name : 'Storefront Not Found'}
            </div>
            {activeStore && (
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {activeStore.branch} · {activeStore.city}
                {activeStore.customDomain || activeStore.websiteDomain
                  ? ` · ${activeStore.customDomain || activeStore.websiteDomain}`
                  : activeStore.isPublished
                  ? ' · Live Online Store'
                  : ' · Local Preview'}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Show multi-shop preview switcher ONLY when not locked to a dedicated single-shop ?website= URL */}
          {!lockedToSingleShop && !embedMode && localPreviewOptions.length > 1 && (
            <select
              aria-label="Preview Shop Website"
              value={activeStore?.shopId || selectedStoreId}
              onChange={(e) => void handleSelectStore(e.target.value)}
              className="h-9 rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-bold text-slate-900 dark:text-white"
            >
              {localPreviewOptions.map((s) => (
                <option key={s.shop_id} value={s.shop_id}>
                  {s.name} ({s.branch})
                </option>
              ))}
              {stores
                .filter((rs) => !localPreviewOptions.some((ls) => ls.shop_id === rs.shopId))
                .map((rs) => (
                  <option key={rs.shopId} value={rs.shopId}>
                    {rs.name} ({rs.branch})
                  </option>
                ))}
            </select>
          )}

          {!embedMode && isProvider && onOpenSetup && (
            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                onOpenSetup();
              }}
              className="h-9 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
            >
              <Settings2 className="h-3.5 w-3.5" />
              <span>Website Setup</span>
            </button>
          )}

          {!embedMode && isProvider && matchedLocalShop && !activeStore?.isPublished && (
            <button
              type="button"
              disabled={publishing}
              onClick={handlePublishCurrentStore}
              className="h-9 px-4 rounded-full btn-3d-emerald text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
            >
              <UploadCloud className="h-3.5 w-3.5" />
              <span>{publishing ? 'Publishing...' : 'Publish Website Live'}</span>
            </button>
          )}

          {!embedMode && shareUrl && activeStore && (
            <>
              <button
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  setShowQrModal(true);
                }}
                className="h-9 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
              >
                <QrCode className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                <span>Shop QR</span>
              </button>
              <button
                type="button"
                onClick={handleCopyShareUrl}
                className="h-9 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
              >
                {copiedLink ? (
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>{copiedLink ? 'Link Copied' : 'Share URL'}</span>
              </button>
            </>
          )}
        </div>
      </header>

      {/* Main Split Storefront Grid */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
        {/* Left: Storefront Menu / Catalog */}
        <section className="flex-1 min-h-0 overflow-y-auto pos-scroll p-5 sm:p-6 space-y-5">
          {errorMsg && (
            <div className="rounded-2xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 px-4 py-3 text-xs font-semibold text-rose-700 dark:text-rose-300">
              {errorMsg}
              <AuthDomainFixHint message={errorMsg} />
            </div>
          )}

          {scannedTable && (
            <div className="rounded-2xl border border-blue-200 dark:border-blue-800 bg-blue-50/90 dark:bg-blue-950/50 px-4 py-3 text-xs font-semibold text-blue-900 dark:text-blue-200 flex items-center gap-2">
              <Utensils className="h-4 w-4 shrink-0" />
              <span>
                Seated QR Scan Detected: Ordering for <strong>{scannedTable}</strong>. Your table number will be sent straight to the kitchen &amp; counter POS.
              </span>
            </div>
          )}

          {orderSuccessId && (
            <div className="rounded-2xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/60 px-4 py-3.5 text-xs font-semibold text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>
                Order <strong className="font-mono">{orderSuccessId}</strong> sent directly to{' '}
                {activeStore?.name}&apos;s POS terminal!
              </span>
            </div>
          )}

          {activeStore ? (
            <div className="glass-bubble-panel rounded-[26px] p-5 sm:p-6 flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1 max-w-2xl">
                <div className={`text-xs font-bold flex items-center gap-1.5 ${accentTheme.eyebrowText}`}>
                  <Store className="h-3.5 w-3.5" />
                  <span>
                    {activeStore.businessType === 'mart_grocery'
                      ? 'Online Grocery & Express Delivery'
                      : 'Fresh Kitchen Online Ordering'}
                  </span>
                  {activeStore.whatsappPhone && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300">
                        <Phone className="h-3 w-3" />
                        {activeStore.whatsappPhone}
                      </span>
                    </>
                  )}
                </div>
                <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight text-balance">
                  {activeStore.headline || activeStore.name}
                </h1>
                <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400">
                  {activeStore.tagline ||
                    `${activeStore.branch}, ${activeStore.city} · Orders sync straight to counter POS`}
                </p>
              </div>

              <div className="relative w-full sm:w-64">
                <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search menu or products..."
                  className="w-full h-10 rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 pl-9 pr-4 text-xs text-slate-900 dark:text-white"
                />
              </div>
            </div>
          ) : (
            !loading && (
              <div className="glass-bubble-panel rounded-[26px] p-8 text-center space-y-2">
                <h1 className="text-lg font-extrabold text-slate-900 dark:text-white">
                  Storefront Website Not Published Yet
                </h1>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                  The requested store link ({initialShopId}) is not active yet. Please contact the shop or Trivox provider admin.
                </p>
              </div>
            )
          )}

          {/* Category Strip */}
          {activeStore && (
            <div className="flex items-center gap-2 overflow-x-auto pb-1">
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  className={`h-9 px-4 rounded-full text-xs font-bold whitespace-nowrap shrink-0 transition-all ${
                    selectedCategory === cat ? accentTheme.primaryBtn : 'btn-3d-surface'
                  }`}
                >
                  {cat === 'ALL' ? `All Items (${effectiveCatalog.length})` : cat}
                </button>
              ))}
            </div>
          )}

          {loading ? (
            <div className="py-12 text-center text-xs text-slate-500">
              Loading live storefront catalog...
            </div>
          ) : (
            activeStore && (
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
                {filteredItems.map((item) => {
                  const activeVarId = selectedVariantByItem[item.itemId];
                  const activeVar = item.variants?.find((v) => v.id === activeVarId);
                  const displayPrice = activeVar ? activeVar.priceOverride : item.price;
                  const lineKey = `${item.itemId}::${activeVar?.id || 'std'}`;
                  const basketEntry = basket.find((b) => b.lineKey === lineKey);
                  const localMatch = matchedLocalShop?.menuItems.find((m) => m.id === item.itemId);
                  const artworkItem: MenuItem = localMatch || {
                    id: item.itemId,
                    categoryId: item.categoryId || 'cat',
                    name: item.name,
                    sku: item.sku || item.itemId.slice(0, 8).toUpperCase(),
                    barcode: item.barcode,
                    price: item.price,
                    unit: item.unit as ProductUnit | undefined,
                    iconKey:
                      activeStore?.businessType === 'mart_grocery' ? 'grocery' : 'burger',
                    trackStock: false,
                    stockQty: 99,
                    lowStockThreshold: 5,
                    available: item.available,
                    variants: item.variants || [],
                    modifiers: [],
                  };

                  return (
                    <div
                      key={item.itemId}
                      className="group glass-bubble-panel rounded-[22px] p-4 flex flex-col justify-between gap-3 transition-transform duration-150 hover:-translate-y-0.5"
                    >
                      <div className="space-y-2.5">
                        <MenuItemArtwork item={artworkItem} className="h-28 w-full" />
                        <div className={`text-[11px] font-bold ${accentTheme.eyebrowText}`}>
                          {item.categoryName}
                        </div>
                        <h3 className="text-sm font-extrabold text-slate-900 dark:text-white leading-snug">
                          {item.name}
                        </h3>
                        {item.variants && item.variants.length > 0 && (
                          <div className="flex flex-wrap gap-1 pt-0.5">
                            <button
                              type="button"
                              onClick={() =>
                                setSelectedVariantByItem((prev) => ({ ...prev, [item.itemId]: '' }))
                              }
                              className={`h-6 px-2 rounded-md text-[10px] font-bold border ${
                                !activeVar
                                  ? 'border-slate-900 dark:border-white bg-slate-900 dark:bg-white text-white dark:text-slate-900'
                                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              Regular
                            </button>
                            {item.variants.map((v) => (
                              <button
                                key={v.id}
                                type="button"
                                onClick={() =>
                                  setSelectedVariantByItem((prev) => ({
                                    ...prev,
                                    [item.itemId]: v.id,
                                  }))
                                }
                                className={`h-6 px-2 rounded-md text-[10px] font-bold border ${
                                  activeVar?.id === v.id
                                    ? 'border-slate-900 dark:border-white bg-slate-900 dark:bg-white text-white dark:text-slate-900'
                                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                                }`}
                              >
                                {v.name}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center justify-between pt-2 border-t border-slate-200/70 dark:border-slate-800">
                        <div>
                          <span className="font-mono text-sm font-extrabold text-slate-900 dark:text-white tabular-nums">
                            {formatMoney(displayPrice, activeStore?.currency || 'PKR')}
                          </span>
                          {item.unit && item.unit !== 'pcs' && !activeVar && (
                            <span className="text-[11px] text-slate-500 ml-1">/ {item.unit}</span>
                          )}
                        </div>
                        {basketEntry ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              aria-label={`Remove one ${item.name}`}
                              onClick={() => adjustBasketQty(basketEntry.lineKey, -1)}
                              className="h-8 w-8 rounded-full btn-3d-surface flex items-center justify-center"
                            >
                              <Minus className="h-3.5 w-3.5" />
                            </button>
                            <span className="font-mono text-xs font-extrabold w-5 text-center tabular-nums text-slate-900 dark:text-white">
                              {basketEntry.quantity}
                            </span>
                            <button
                              type="button"
                              aria-label={`Add one more ${item.name}`}
                              onClick={() => adjustBasketQty(basketEntry.lineKey, 1)}
                              className={`h-8 w-8 rounded-full flex items-center justify-center ${accentTheme.primaryBtn}`}
                            >
                              <Plus className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => addToBasket(item)}
                            className={`h-9 px-4 rounded-full text-xs font-bold flex items-center gap-1 whitespace-nowrap shrink-0 ${accentTheme.primaryBtn}`}
                          >
                            <Plus className="h-3.5 w-3.5" />
                            <span>Add</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
                {filteredItems.length === 0 && (
                  <div className="col-span-full py-10 text-center text-xs text-slate-500">
                    No catalog items match your search.
                  </div>
                )}
              </div>
            )
          )}

          {activeStore && (
            <footer className="pt-4 pb-2 border-t border-slate-200/60 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
              <span>
                {activeStore.name} ·{' '}
                {activeStore.customDomain || activeStore.websiteDomain || shareUrl}
              </span>
              <span className="font-semibold text-slate-700 dark:text-slate-300">
                Partner: {activeStore.billPartner || 'trivoxsolutions.online'}
              </span>
            </footer>
          )}
        </section>

        {/* Right: Online Order Basket */}
        <aside className="w-full lg:w-[360px] glass-bubble-panel border-y-0 border-r-0 p-5 flex flex-col justify-between shrink-0">
          <div className="space-y-4 flex-1 min-h-0 flex flex-col">
            <div className="flex items-center justify-between border-b border-slate-200/70 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <ShoppingCart className={`h-4 w-4 ${accentTheme.eyebrowText}`} />
                <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  Your Online Order
                </h2>
              </div>
              <div className="flex items-center gap-1 p-0.5 bubble-dock rounded-full">
                {(['takeaway', 'delivery'] as const)
                  .filter((t) => (t === 'takeaway' ? allowTakeaway : allowDelivery))
                  .map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setOrderType(t)}
                      className={`h-7 px-3 rounded-full text-[11px] font-bold capitalize whitespace-nowrap ${
                        orderType === t ? accentTheme.primaryBtn : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {t}
                    </button>
                  ))}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto pos-scroll space-y-2.5">
              {basket.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-500 space-y-2">
                  <ShoppingBag className="h-8 w-8 mx-auto text-slate-400" />
                  <p>
                    Add items from {activeStore?.name || 'the menu'} to place an online order directly to the shop POS.
                  </p>
                </div>
              ) : (
                basket.map((line) => (
                  <div
                    key={line.lineKey}
                    className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white/70 dark:bg-slate-900/60 p-3 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                        {line.name}
                      </div>
                      <div className="font-mono text-[11px] text-slate-500 tabular-nums">
                        {formatMoney(line.unitPrice * line.quantity, activeStore?.currency || 'PKR')}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        aria-label={`Decrease ${line.name}`}
                        onClick={() => adjustBasketQty(line.lineKey, -1)}
                        className="h-7 w-7 rounded-full btn-3d-surface flex items-center justify-center"
                      >
                        <Minus className="h-3 w-3" />
                      </button>
                      <span className="font-mono text-xs font-extrabold w-5 text-center tabular-nums">
                        {line.quantity}
                      </span>
                      <button
                        type="button"
                        aria-label={`Increase ${line.name}`}
                        onClick={() => adjustBasketQty(line.lineKey, 1)}
                        className="h-7 w-7 rounded-full btn-3d-surface flex items-center justify-center"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="pt-4 border-t border-slate-200/70 dark:border-slate-800 space-y-2.5">
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                placeholder="Your name"
                className="h-9 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs text-slate-900 dark:text-white"
              />
              <input
                type="tel"
                value={customerPhone}
                onChange={(e) => setCustomerPhone(e.target.value)}
                placeholder="Phone / WhatsApp"
                className="h-9 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs text-slate-900 dark:text-white"
              />
            </div>
            {orderType === 'delivery' && (
              <input
                type="text"
                value={deliveryAddress}
                onChange={(e) => setDeliveryAddress(e.target.value)}
                placeholder="Delivery street address..."
                className="w-full h-9 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs text-slate-900 dark:text-white"
              />
            )}
            <input
              type="text"
              value={orderNote}
              onChange={(e) => setOrderNote(e.target.value)}
              placeholder={
                orderType === 'delivery'
                  ? 'Rider / gate instructions...'
                  : 'Pickup time / special instructions...'
              }
              className="w-full h-9 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs text-slate-900 dark:text-white"
            />
            <div className="space-y-1 text-xs">
              <div className="flex justify-between text-slate-500">
                <span>Subtotal</span>
                <span className="font-mono tabular-nums">
                  {formatMoney(subtotal, activeStore?.currency || 'PKR')}
                </span>
              </div>
              {deliveryFee > 0 && (
                <div className="flex justify-between text-slate-500">
                  <span>Delivery Fee</span>
                  <span className="font-mono tabular-nums">
                    {formatMoney(deliveryFee, activeStore?.currency || 'PKR')}
                  </span>
                </div>
              )}
              {taxAmount > 0 && (
                <div className="flex justify-between text-slate-500">
                  <span>Tax ({activeStore?.taxRate}%)</span>
                  <span className="font-mono tabular-nums">
                    {formatMoney(taxAmount, activeStore?.currency || 'PKR')}
                  </span>
                </div>
              )}
              <div className="flex justify-between text-sm font-extrabold text-slate-900 dark:text-white pt-1">
                <span>Total</span>
                <span className={`font-mono tabular-nums ${accentTheme.priceText}`}>
                  {formatMoney(grandTotal, activeStore?.currency || 'PKR')}
                </span>
              </div>
            </div>

            <button
              type="button"
              disabled={basket.length === 0 || submitting || !activeStore}
              onClick={handlePlaceOnlineOrder}
              className={`h-11 w-full rounded-full text-xs font-extrabold flex items-center justify-center gap-2 disabled:opacity-50 ${accentTheme.primaryBtn}`}
            >
              <CheckCircle2 className="h-4 w-4" />
              <span>
                {submitting
                  ? 'Sending Order to POS...'
                  : `Place Online Order (${formatMoney(grandTotal, activeStore?.currency || 'PKR')})`}
              </span>
            </button>

            {activeStore?.whatsappPhone && basket.length > 0 && (
              <a
                href={`https://wa.me/${activeStore.whatsappPhone.replace(/\D/g, '')}?text=${encodeURIComponent(
                  [
                    ...basket.map((b) => `${b.quantity}x ${b.name}`),
                    `Type: ${orderType}`,
                    scannedTable ? `Table: ${scannedTable}` : '',
                    `Name: ${customerName || 'Guest'}`,
                    `Phone: ${customerPhone || '-'}`,
                    orderType === 'delivery' && deliveryAddress ? `Address: ${deliveryAddress}` : '',
                    orderNote ? `Note: ${orderNote}` : '',
                  ]
                    .filter(Boolean)
                    .join('\n')
                )}`}
                target="_blank"
                rel="noopener noreferrer"
                className="h-10 w-full rounded-full btn-3d-emerald text-xs font-bold flex items-center justify-center gap-2"
              >
                <MessageCircle className="h-4 w-4" />
                <span>Send Order via WhatsApp</span>
              </a>
            )}
          </div>
        </aside>
      </div>

      {showQrModal && activeStore && (
        <ShopWebsiteQrModal
          shop={
            matchedLocalShop?.shop ||
            ({
              shop_id: activeStore.shopId,
              name: activeStore.name,
              tagline: activeStore.tagline,
              branch: activeStore.branch,
              city: activeStore.city,
              address: '',
              phone: activeStore.whatsappPhone || '',
              ntnTaxId: '',
              currency: activeStore.currency,
              taxRate: activeStore.taxRate,
              taxMode: activeStore.taxMode,
              receiptHeader: '',
              receiptFooter: '',
              autoLockMinutes: 15,
              loyaltyEarnRate: 5,
              loyaltyPointValue: 1,
              businessType: activeStore.businessType || 'restaurant',
              websiteSlug: activeStore.websiteSlug,
              websiteCustomDomain: activeStore.customDomain,
              website: activeStore.websiteDomain,
              billPartnerDomain: activeStore.billPartner,
              websitePublished: activeStore.isPublished,
              createdAt: '',
            } as ShopConfig)
          }
          initialTableName={scannedTable}
          onClose={() => setShowQrModal(false)}
        />
      )}
    </div>
  );
};
