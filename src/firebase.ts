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
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

export const DEFAULT_MOBILE_AUTH_ORIGIN =
  'https://ais-pre-35fztrblxxpjthbcx4tjc7-965458964391.asia-southeast1.run.app';

interface TrivoxAndroidAuthBridge {
  openAuthUrl: (url: string) => void;
  consumePendingAuthUrl?: () => string;
}

declare global {
  interface Window {
    TrivoxAndroidAuth?: TrivoxAndroidAuthBridge;
    __trivoxReceiveNativeAuthUrl?: (callbackUrl: string) => void;
  }
}

const app = initializeApp(firebaseConfig);
export const firestoreDb = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const firebaseAuth = getAuth(app);

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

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

void testConnection();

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

function getMobileAuthBridgeOrigin(): string {
  if (typeof window !== 'undefined') {
    const custom = window.localStorage.getItem('butterpos_mobile_auth_origin')?.trim();
    if (custom && /^https?:\/\//i.test(custom)) {
      return custom.replace(/\/+$/, '');
    }
  }
  return DEFAULT_MOBILE_AUTH_ORIGIN;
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
  const credential = GoogleAuthProvider.credential(idToken, accessToken);
  const result = await signInWithCredential(firebaseAuth, credential);
  return result.user;
}

async function signInViaAndroidSystemBrowser(): Promise<User> {
  const bridge = window.TrivoxAndroidAuth;
  if (!bridge) {
    throw new Error(
      'This APK build cannot open Google Sign-In in WebView. Re-sync & rebuild the latest Android APK or sign in via the web dashboard.'
    );
  }

  return new Promise<User>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      window.clearTimeout(timeoutId);
      window.__trivoxReceiveNativeAuthUrl = undefined;
      window.removeEventListener('focus', checkPending);
      document.removeEventListener('visibilitychange', checkPending);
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
      if (settled || document.visibilityState === 'hidden') return;
      const pending = bridge.consumePendingAuthUrl?.();
      if (pending) {
        handleUrl(pending);
      }
    };

    window.__trivoxReceiveNativeAuthUrl = handleUrl;
    window.addEventListener('focus', checkPending);
    document.addEventListener('visibilitychange', checkPending);

    const bridgeUrl = `${getMobileAuthBridgeOrigin()}/?mobileAuth=1&t=${Date.now()}`;
    try {
      bridge.openAuthUrl(bridgeUrl);
    } catch (err) {
      settled = true;
      cleanup();
      reject(err instanceof Error ? err : new Error('Unable to launch system browser for login.'));
    }
  });
}

export async function signInWithGooglePopup(): Promise<User> {
  if (isNativeMobileShell()) {
    return signInViaAndroidSystemBrowser();
  }
  const result = await signInWithPopup(firebaseAuth, googleProvider);
  return result.user;
}

export async function signOutCloud(): Promise<void> {
  await signOut(firebaseAuth);
}
