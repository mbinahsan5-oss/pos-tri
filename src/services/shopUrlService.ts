import type { ShopConfig } from '../types/pos';
import { deriveShopWebsiteSlug } from './storageService';

export interface ShopWebsiteUrlOptions {
  tableName?: string;
  orderNumber?: string;
  preferSlugLink?: boolean;
}

function sanitizeHttpDomain(raw?: string): string | null {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/[\s<>"'`]/g, '')
    .replace(/\/+$/, '');
  if (!cleaned || !/^[a-zA-Z0-9.-]+(:\d+)?(\/[a-zA-Z0-9._~:/?#[\]@!$&'()*+,;=-]*)?$/.test(cleaned)) {
    return null;
  }
  return cleaned;
}

export function getAppBaseHttpOrigin(shop?: ShopConfig): string {
  if (typeof window !== 'undefined' && window.location) {
    const { origin, protocol } = window.location;
    if ((protocol === 'https:' || protocol === 'http:') && origin && origin !== 'null') {
      return origin.replace(/\/+$/, '');
    }
  }
  const fallbackDomain =
    sanitizeHttpDomain(shop?.websiteCustomDomain) ||
    sanitizeHttpDomain(shop?.website) ||
    sanitizeHttpDomain(shop?.billPartnerDomain) ||
    'trivoxsolutions.online';
  return `https://${fallbackDomain}`;
}

export function getShopWebsiteSlug(shop: Pick<ShopConfig, 'shop_id' | 'name' | 'websiteSlug'>): string {
  return (shop.websiteSlug || deriveShopWebsiteSlug(shop.name, shop.shop_id)).trim();
}

export function getShopWebsiteDisplayDomain(shop: ShopConfig): string {
  const custom = sanitizeHttpDomain(shop.websiteCustomDomain);
  if (custom) return custom;
  const configured = sanitizeHttpDomain(shop.website);
  if (configured) return configured;
  const slug = getShopWebsiteSlug(shop);
  if (typeof window !== 'undefined' && window.location?.host) {
    return `${window.location.host}/?website=${slug}`;
  }
  return `/?website=${slug}`;
}

/**
 * Builds a guaranteed valid http/https redirect URL for a shop's website
 * so scanning any QR code on a phone camera opens the shop website directly.
 */
export function buildShopWebsiteUrl(
  shop: ShopConfig,
  options?: ShopWebsiteUrlOptions
): string {
  const slug = getShopWebsiteSlug(shop);
  const customDomain = !options?.preferSlugLink
    ? sanitizeHttpDomain(shop.websiteCustomDomain)
    : null;

  let url: URL;
  if (customDomain) {
    url = new URL(`https://${customDomain}`);
  } else {
    const baseOrigin = getAppBaseHttpOrigin(shop);
    url = new URL(baseOrigin);
    url.searchParams.set('website', slug);
  }

  if (options?.tableName?.trim()) {
    url.searchParams.set('table', options.tableName.trim());
  }
  if (options?.orderNumber?.trim()) {
    url.searchParams.set('order', options.orderNumber.trim());
  }

  return url.toString();
}
