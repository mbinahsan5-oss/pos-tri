import { Capacitor } from '@capacitor/core';
import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithCredential,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import { doc, getDocFromServer, getFirestore, initializeFirestore } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const firebaseProjectId = (firebaseConfig as { projectId?: string }).projectId || '';
const googleWebOAuthClientId = (firebaseConfig as { oAuthClientId?: string }).oAuthClientId || '';

export const MOBILE_AUTH_ORIGIN_STORAGE_KEY = 'butterpos_mobile_auth_origin';
export const AUTH_DOMAIN_BLOCKED_STORAGE_KEY = 'butterpos_auth_domain_blocked';
export const DEFAULT_HOSTED_POS_ORIGIN =
  (typeof import.meta !== 'undefined' &&
    (import.meta as unknown as { env?: Record<string, string | undefined> }).env
      ?.VITE_PUBLIC_APP_URL?.trim()) ||
  '';

export const GMAIL_BACKUP_SCOPES = [
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.readonly',
] as const;

interface TrivoxAndroidAuthBridge {
  openAuthUrl: (url: string) => void;
  consumePendingAuthUrl?: () => string;
  startLocalAuthServer?: () => string;
  stopLocalAuthServer?: () => void;
  checkHttpUrlStatus?: (url: string) => string;
}

declare global {
  interface Window {
    TrivoxAndroidAuth?: TrivoxAndroidAuthBridge;
    __trivoxReceiveNativeAuthUrl?: (callbackUrl: string) => void;
    google?: {
      oauth2?: {
        initTokenClient: (config: Record<string, unknown>) => {
          callback: (resp: {
            access_token?: string;
            error?: string;
            error_description?: string;
            scope?: string;
          }) => void;
          error_callback?: (err: { type?: string; message?: string }) => void;
          requestAccessToken: (overrides?: { prompt?: string }) => void;
        };
      };
    };
  }
}

const app = initializeApp(firebaseConfig);
const firestoreDatabaseId = (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId;
function createFirestoreInstance() {
  const settings = {
    experimentalAutoDetectLongPolling: true,
    ignoreUndefinedProperties: true,
  };
  try {
    return firestoreDatabaseId
      ? initializeFirestore(app, settings, firestoreDatabaseId)
      : initializeFirestore(app, settings);
  } catch {
    return firestoreDatabaseId ? getFirestore(app, firestoreDatabaseId) : getFirestore(app);
  }
}
export const firestoreDb = createFirestoreInstance();
export const firebaseAuth = getAuth(app);

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });
GMAIL_BACKUP_SCOPES.forEach((scope) => {
  googleProvider.addScope(scope);
});

// Strictly kept in memory only (never persisted to localStorage/sessionStorage)
let inMemoryGmailAccessToken: string | null = null;
let inMemoryGmailTokenEmail: string | null = null;

export function getInMemoryGmailToken(): string | null {
  return inMemoryGmailAccessToken;
}

export function getInMemoryGmailTokenEmail(): string | null {
  return inMemoryGmailTokenEmail;
}

export function setInMemoryGmailToken(
  token: string | null | undefined,
  email?: string | null
): void {
  inMemoryGmailAccessToken = token && token.trim() ? token.trim() : null;
  if (!inMemoryGmailAccessToken) {
    inMemoryGmailTokenEmail = null;
  } else if (typeof email === 'string' && email.trim()) {
    inMemoryGmailTokenEmail = email.trim().toLowerCase();
  }
}

firebaseAuth.onAuthStateChanged((user) => {
  if (!user) {
    inMemoryGmailAccessToken = null;
    inMemoryGmailTokenEmail = null;
  } else if (inMemoryGmailAccessToken && !inMemoryGmailTokenEmail && user.email) {
    inMemoryGmailTokenEmail = user.email.trim().toLowerCase();
  }
});

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: Array<{
      providerId?: string | null;
      email?: string | null;
    }>;
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: firebaseAuth.currentUser?.uid,
      email: firebaseAuth.currentUser?.email,
      emailVerified: firebaseAuth.currentUser?.emailVerified,
      isAnonymous: firebaseAuth.currentUser?.isAnonymous,
      tenantId: firebaseAuth.currentUser?.tenantId,
      providerInfo:
        firebaseAuth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(firestoreDb, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
    return false;
  }
}

if (typeof window !== 'undefined') {
  void testConnection();
}

export function isNativeMobileShell(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (Capacitor.isNativePlatform()) return true;
  } catch {
    // Fallback detection below
  }
  return (
    Boolean(window.TrivoxAndroidAuth) ||
    window.location.protocol === 'capacitor:' ||
    (window.location.hostname === 'localhost' && /Android/i.test(navigator.userAgent))
  );
}

export function normalizeWebOrigin(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withProto);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.origin;
  } catch {
    return '';
  }
}

export function getMobileAuthBridgeOrigin(): string {
  if (typeof window !== 'undefined') {
    const custom = window.localStorage.getItem(MOBILE_AUTH_ORIGIN_STORAGE_KEY)?.trim();
    if (custom) {
      const normalized = normalizeWebOrigin(custom);
      if (normalized && !normalized.endsWith('.firebaseapp.com')) {
        return normalized;
      }
    }
    const loc = window.location;
    const isLocalOrigin =
      loc.hostname === 'localhost' ||
      loc.hostname === '127.0.0.1' ||
      loc.protocol === 'capacitor:' ||
      loc.protocol === 'file:';
    if (!isLocalOrigin && loc.protocol === 'https:') {
      return loc.origin;
    }
  }
  return normalizeWebOrigin(DEFAULT_HOSTED_POS_ORIGIN);
}

export function setMobileAuthBridgeOrigin(rawUrl: string): string {
  const normalized = normalizeWebOrigin(rawUrl);
  if (typeof window !== 'undefined') {
    if (normalized) {
      window.localStorage.setItem(MOBILE_AUTH_ORIGIN_STORAGE_KEY, normalized);
    } else {
      window.localStorage.removeItem(MOBILE_AUTH_ORIGIN_STORAGE_KEY);
    }
  }
  return normalized;
}

export async function checkOriginReachable(origin: string, timeoutMs = 2800): Promise<boolean> {
  const cleanOrigin = normalizeWebOrigin(origin);
  if (!cleanOrigin) return false;

  const nativeBridge = typeof window !== 'undefined' ? window.TrivoxAndroidAuth : undefined;
  if (nativeBridge?.checkHttpUrlStatus) {
    try {
      const parsed = JSON.parse(nativeBridge.checkHttpUrlStatus(`${cleanOrigin}/?mobileAuth=1`)) as {
        ok?: boolean;
        status?: number;
      };
      return Boolean(parsed?.ok);
    } catch {
      return false;
    }
  }

  if (typeof fetch !== 'function') return false;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer =
    typeof window !== 'undefined' && controller
      ? window.setTimeout(() => controller.abort(), timeoutMs)
      : undefined;
  try {
    const resp = await fetch(`${cleanOrigin}/?mobileAuth=1`, {
      method: 'GET',
      mode: 'cors',
      cache: 'no-store',
      signal: controller?.signal,
    });
    return Boolean(resp.ok && !resp.url?.includes('__cookie_check'));
  } catch {
    return false;
  } finally {
    if (timer !== undefined) {
      window.clearTimeout(timer);
    }
  }
}

/** Deep link straight to the Authorized domains section of this project's Firebase Console. */
export function getFirebaseConsoleAuthUrl(): string {
  return firebaseProjectId
    ? `https://console.firebase.google.com/project/${firebaseProjectId}/authentication/settings`
    : 'https://console.firebase.google.com/';
}

function getCurrentHostName(): string {
  return typeof window !== 'undefined' ? window.location.hostname : '';
}

/** Remember that this origin failed with auth/unauthorized-domain so the UI can offer the fix proactively. */
export function markAuthDomainBlocked(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      AUTH_DOMAIN_BLOCKED_STORAGE_KEY,
      JSON.stringify({ host: getCurrentHostName(), at: new Date().toISOString() })
    );
  } catch {
    // ignore storage errors (private mode / quota)
  }
}

export function clearAuthDomainBlocked(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(AUTH_DOMAIN_BLOCKED_STORAGE_KEY);
  } catch {
    // ignore
  }
}

/** Returns the flagged host when Google sign-in previously failed with auth/unauthorized-domain on this origin. */
export function getAuthDomainBlockedHost(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(AUTH_DOMAIN_BLOCKED_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { host?: string };
    const host = typeof parsed?.host === 'string' ? parsed.host : '';
    return host && host === getCurrentHostName() ? host : null;
  } catch {
    return null;
  }
}

export function formatCloudAuthError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || 'Google sign-in failed.');
  const code = (err as { code?: string })?.code || '';
  if (code === 'auth/popup-blocked') {
    return 'Browser blocked the Google sign-in popup. Allow popups for this site and try again.';
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'Google sign-in was cancelled before completion.';
  }
  if (code === 'auth/unauthorized-domain') {
    const host = getCurrentHostName() || 'this domain';
    markAuthDomainBlocked();
    return (
      `Google sign-in is blocked: domain "${host}" is not in this Firebase project's Authorized Domains. ` +
      `Fix in 30 seconds → Firebase Console → Authentication → Settings → Authorized Domains → Add domain → enter "${host}" ` +
      `(no https://, no port — "localhost" covers every port, and "127.0.0.1" is a separate entry) → Save, wait ~1 minute, retry. ` +
      `Console: ${getFirebaseConsoleAuthUrl()} — meanwhile Backup Drive / Express LAN Sync keep working offline.`
    );
  }
  if (code === 'auth/network-request-failed') {
    return 'Network error while contacting Google Auth. Check your internet connection or use Backup Drive locally.';
  }
  return raw;
}

export function formatFirestoreUserError(
  err: unknown,
  fallback = 'Unable to complete cloud verification right now.'
): string {
  const raw = err instanceof Error ? err.message : String(err || fallback);
  const trimmed = raw.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed) as Partial<FirestoreErrorInfo>;
      if (parsed && typeof parsed.error === 'string' && parsed.error) {
        const inner = parsed.error.toLowerCase();
        if (inner.includes('client is offline') || inner.includes('offline')) {
          return 'Unable to reach the cloud license server (client is offline). Check your internet connection and try again.';
        }
        if (inner.includes('permission') || inner.includes('insufficient permissions')) {
          return 'Cloud access permission was denied for this shop/license operation. Please check your shop license or sign in again.';
        }
        return parsed.error;
      }
    } catch {
      // Fall through to raw message
    }
  }
  if (trimmed.toLowerCase().includes('the client is offline')) {
    return 'Unable to reach the cloud license server (client is offline). Check your internet connection and try again.';
  }
  return trimmed || fallback;
}

async function completeNativeCallbackUrl(callbackUrl: string): Promise<User> {
  const hashIndex = callbackUrl.indexOf('#');
  const queryIndex = callbackUrl.indexOf('?');
  const rawParams =
    hashIndex >= 0
      ? callbackUrl.slice(hashIndex + 1)
      : queryIndex >= 0
      ? callbackUrl.slice(queryIndex + 1)
      : '';
  const params = new URLSearchParams(rawParams);
  const authError = params.get('error');
  if (authError) {
    throw new Error(authError);
  }
  const idToken = params.get('id_token') || undefined;
  const accessToken = params.get('access_token') || undefined;
  if (!idToken && !accessToken) {
    throw new Error('Google sign-in did not return an authentication credential.');
  }
  if (accessToken) {
    setInMemoryGmailToken(accessToken);
  }
  const credential = GoogleAuthProvider.credential(idToken, accessToken);
  const result = await signInWithCredential(firebaseAuth, credential);
  if (accessToken) {
    setInMemoryGmailToken(accessToken, result.user.email || undefined);
  }
  return result.user;
}

async function signInViaAndroidSystemBrowser(loginHint?: string): Promise<User> {
  const bridge = window.TrivoxAndroidAuth;
  if (!bridge) {
    throw new Error(
      'This Android shell cannot open external Google Sign-In. Use Android Backup Drive or Express LAN Server Sync, or sign in on the live web POS.'
    );
  }

  const configuredOrigin = getMobileAuthBridgeOrigin();
  let targetOrigin = '';
  let usingLocalLoopback = false;

  if (configuredOrigin) {
    const reachable = await checkOriginReachable(configuredOrigin);
    if (reachable) {
      targetOrigin = configuredOrigin;
    }
  }

  if (!targetOrigin && typeof bridge.startLocalAuthServer === 'function') {
    const localOrigin = bridge.startLocalAuthServer();
    if (localOrigin) {
      targetOrigin = localOrigin;
      usingLocalLoopback = true;
    }
  }

  if (!targetOrigin) {
    throw new Error(
      configuredOrigin
        ? `Cloud login server (${configuredOrigin}) is offline or returned Page Not Found (404). Update your live hosted POS Web URL below, or rebuild the APK for the built-in auth bridge.`
        : 'No Live POS Web URL is set for Android Google Sign-In. Enter your hosted POS URL below (or use Backup Drive & Express LAN Sync without Google login).'
    );
  }

  return new Promise<User>((resolve, reject) => {
    let settled = false;
    const stopLoopback = () => {
      if (!usingLocalLoopback) return;
      window.setTimeout(() => {
        bridge.stopLocalAuthServer?.();
      }, 1500);
    };

    const cleanup = () => {
      window.clearTimeout(timeoutId);
      window.clearInterval(pollId);
      window.__trivoxReceiveNativeAuthUrl = undefined;
      window.removeEventListener('focus', checkPending);
      document.removeEventListener('visibilitychange', checkPending);
      stopLoopback();
    };

    const timeoutId = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Google login timed out. Please try again.'));
    }, 180000);

    const handleUrl = (callbackUrl: string) => {
      if (settled || !callbackUrl) return;
      settled = true;
      cleanup();
      void completeNativeCallbackUrl(callbackUrl).then(resolve).catch(reject);
    };

    const checkPending = () => {
      if (settled) return;
      const pending = bridge.consumePendingAuthUrl?.();
      if (pending) {
        handleUrl(pending);
      }
    };

    const pollId = window.setInterval(checkPending, 750);
    window.__trivoxReceiveNativeAuthUrl = handleUrl;
    window.addEventListener('focus', checkPending);
    document.addEventListener('visibilitychange', checkPending);

    const hintQuery =
      loginHint && loginHint.trim()
        ? `&loginHint=${encodeURIComponent(loginHint.trim())}`
        : '';
    const loopbackQuery = usingLocalLoopback ? '&loopback=1' : '';
    const bridgeUrl = `${targetOrigin}/?mobileAuth=1${loopbackQuery}${hintQuery}&t=${Date.now()}`;
    try {
      bridge.openAuthUrl(bridgeUrl);
    } catch (err) {
      settled = true;
      cleanup();
      reject(err instanceof Error ? err : new Error('Unable to launch system browser for login.'));
    }
  });
}

// ---------------------------------------------------------------------------
// Direct Google sign-in (Google Identity Services) fallback.
// Used when signInWithPopup fails with auth/unauthorized-domain (common on
// localhost / LAN IPs, since Firebase projects created after April 2025 no
// longer authorize localhost by default). The token flow signs in through
// signInWithCredential, which does not depend on the popup redirect domain
// check, so Google login keeps working without a console change.
// ---------------------------------------------------------------------------

let gisLoadPromise: Promise<void> | null = null;

function loadGoogleIdentityServices(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Google sign-in requires a browser window.'));
  }
  if (window.google?.oauth2?.initTokenClient) return Promise.resolve();
  if (gisLoadPromise) return gisLoadPromise;
  // Offline: the script can never arrive — fail fast instead of holding the
  // sign-in click hostage for the full timeout.
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return Promise.reject(
      new Error(
        'Google sign-in library cannot load while offline. Check your connection, or use Backup Drive / Express LAN Sync.'
      )
    );
  }

  // A <script> left behind by an earlier failed attempt will never fire
  // onload/onerror again, so every retry would hang until the timeout.
  // Drop stale tags and insert a fresh element for this attempt.
  document
    .querySelectorAll<HTMLScriptElement>('script[data-trivox-gis]')
    .forEach((el) => el.remove());

  gisLoadPromise = new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      gisLoadPromise = null;
      reject(new Error('Google sign-in library failed to load (timeout). Check your internet connection.'));
    }, 12000);
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.setAttribute('data-trivox-gis', '1');
    script.onload = () => {
      window.clearTimeout(timer);
      if (window.google?.oauth2?.initTokenClient) resolve();
      else {
        gisLoadPromise = null;
        reject(new Error('Google sign-in library is unavailable in this browser.'));
      }
    };
    script.onerror = () => {
      window.clearTimeout(timer);
      gisLoadPromise = null;
      reject(
        new Error(
          'Google sign-in library failed to load. Check your internet connection or use Backup Drive / Express LAN Sync offline.'
        )
      );
    };
    document.head.appendChild(script);
  });
  return gisLoadPromise;
}

async function signInViaGoogleIdentityServices(loginHint?: string): Promise<User> {
  if (!googleWebOAuthClientId) {
    throw new Error(
      'This Firebase project has no web OAuth client configured for direct Google sign-in. Add this domain under Firebase Console → Authentication → Settings → Authorized Domains.'
    );
  }
  await loadGoogleIdentityServices();
  const oauth2 = window.google?.oauth2;
  if (!oauth2?.initTokenClient) {
    throw new Error('Google sign-in library is unavailable. Use Backup Drive / Express LAN Sync offline.');
  }

  const scope = ['openid', 'email', 'profile', ...GMAIL_BACKUP_SCOPES].join(' ');
  const hint = loginHint && loginHint.trim() ? loginHint.trim() : '';

  const resp = await new Promise<{
    access_token?: string;
    error?: string;
    error_description?: string;
  }>((resolve, reject) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('Google sign-in timed out. Please try again.'));
    }, 180000);

    const client = oauth2.initTokenClient({
      client_id: googleWebOAuthClientId,
      scope,
      prompt: 'select_account',
      ...(hint ? { login_hint: hint } : {}),
      callback: (result: { access_token?: string; error?: string; error_description?: string }) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(result);
      },
      error_callback: (error: { type?: string; message?: string }) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        if (error?.type === 'popup_failed_to_open') {
          reject(new Error('Browser blocked the Google sign-in popup. Allow popups for this site and try again.'));
        } else if (error?.type === 'popup_closed') {
          reject(new Error('Google sign-in was cancelled before completion.'));
        } else {
          reject(new Error(error?.message || 'Google sign-in failed to start. Please try again.'));
        }
      },
    });

    try {
      client.requestAccessToken();
    } catch (err) {
      if (!settled) {
        settled = true;
        window.clearTimeout(timer);
        reject(err instanceof Error ? err : new Error('Google sign-in failed to start.'));
      }
    }
  });

  if (!resp.access_token) {
    throw new Error(
      resp.error_description ||
        (resp.error ? `Google sign-in failed (${resp.error}).` : 'Google did not return a sign-in token.')
    );
  }

  const credential = GoogleAuthProvider.credential(null, resp.access_token);
  const result = await signInWithCredential(firebaseAuth, credential);
  setInMemoryGmailToken(resp.access_token, result.user.email || undefined);
  return result.user;
}

export async function signInWithGooglePopup(loginHint?: string): Promise<User> {
  if (isNativeMobileShell()) {
    return signInViaAndroidSystemBrowser(loginHint);
  }
  try {
    const provider = new GoogleAuthProvider();
    const params: Record<string, string> = { prompt: 'select_account' };
    if (loginHint && loginHint.trim()) {
      params.login_hint = loginHint.trim();
    }
    provider.setCustomParameters(params);
    GMAIL_BACKUP_SCOPES.forEach((scope) => {
      provider.addScope(scope);
    });
    const result = await signInWithPopup(firebaseAuth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (credential?.accessToken) {
      setInMemoryGmailToken(credential.accessToken, result.user.email || undefined);
    }
    clearAuthDomainBlocked();
    return result.user;
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === 'auth/unauthorized-domain') {
      markAuthDomainBlocked();
      // Fall back to the direct token flow, which does not use the popup
      // redirect that triggers the domain authorization check.
      try {
        return await signInViaGoogleIdentityServices(loginHint);
      } catch (fallbackErr) {
        console.warn('Direct Google sign-in fallback failed:', fallbackErr);
        throw err; // Surface the original error — formatCloudAuthError carries the guided fix.
      }
    }
    throw err;
  }
}

export async function ensureGmailAccessToken(
  forcePrompt = false,
  loginHint?: string
): Promise<{ user: User; accessToken: string }> {
  const currentEmail =
    (inMemoryGmailTokenEmail || firebaseAuth.currentUser?.email || '').trim().toLowerCase();
  const hintEmail = (loginHint || '').trim().toLowerCase();
  const hintMismatch = Boolean(hintEmail && currentEmail && currentEmail !== hintEmail);

  if (!forcePrompt && !hintMismatch && inMemoryGmailAccessToken && firebaseAuth.currentUser) {
    return {
      user: firebaseAuth.currentUser,
      accessToken: inMemoryGmailAccessToken,
    };
  }
  const user = await signInWithGooglePopup(loginHint);
  if (!inMemoryGmailAccessToken) {
    throw new Error(
      'Gmail access token was not returned by Google. Please complete Google Sign-In again and allow Gmail access.'
    );
  }
  return {
    user,
    accessToken: inMemoryGmailAccessToken,
  };
}

export async function signOutCloud(): Promise<void> {
  inMemoryGmailAccessToken = null;
  inMemoryGmailTokenEmail = null;
  await signOut(firebaseAuth);
}

