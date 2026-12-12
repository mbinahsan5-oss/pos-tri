import React, { useEffect, useState } from 'react';
import {
  getRedirectResult,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
} from 'firebase/auth';
import { ArrowUpRight, CheckCircle2, LogIn, ShieldCheck } from 'lucide-react';
import { firebaseAuth, googleProvider } from '../firebase';

export const MobileAuthBridgeView: React.FC = () => {
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [returnUri, setReturnUri] = useState('');

  const buildAppReturnUri = (idToken?: string | null, accessToken?: string | null): string => {
    const hashParams = new URLSearchParams();
    if (idToken) hashParams.set('id_token', idToken);
    if (accessToken) hashParams.set('access_token', accessToken);
    return `trivoxpos://auth#${hashParams.toString()}`;
  };

  const finishWithTokens = (idToken?: string | null, accessToken?: string | null) => {
    if (!idToken && !accessToken) {
      setErrorMsg('Google did not return an OAuth credential. Please try again.');
      return;
    }
    const uri = buildAppReturnUri(idToken, accessToken);
    setReturnUri(uri);
    window.location.href = uri;
  };

  useEffect(() => {
    let active = true;
    void getRedirectResult(firebaseAuth)
      .then((res) => {
        if (!active || !res) return;
        const cred = GoogleAuthProvider.credentialFromResult(res);
        if (cred) {
          finishWithTokens(cred.idToken, cred.accessToken);
        }
      })
      .catch((err) => {
        if (active) {
          setErrorMsg(err instanceof Error ? err.message : 'Unable to complete sign-in.');
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const handleContinueGoogle = async () => {
    setBusy(true);
    setErrorMsg('');
    try {
      const result = await signInWithPopup(firebaseAuth, googleProvider);
      const cred = GoogleAuthProvider.credentialFromResult(result);
      finishWithTokens(cred?.idToken, cred?.accessToken);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'auth/popup-blocked') {
        try {
          await signInWithRedirect(firebaseAuth, googleProvider);
          return;
        } catch (redirectErr) {
          setErrorMsg(
            redirectErr instanceof Error ? redirectErr.message : 'Sign-in redirect failed.'
          );
        }
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Google sign-in failed.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen w-full flex items-center justify-center p-5 bg-slate-50 dark:bg-slate-950">
      <div className="w-full max-w-md glass-bubble-panel rounded-[28px] p-7 shadow-2xl space-y-5 text-center">
        <div className="h-14 w-14 rounded-2xl btn-3d-primary flex items-center justify-center mx-auto">
          <ShieldCheck className="h-7 w-7" />
        </div>

        <div className="space-y-1.5">
          <h1 className="text-xl font-extrabold text-slate-900 dark:text-white">
            Trivox POS · App Authorization
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
            Sign in safely in your browser, then return directly to the Trivox POS Android app.
          </p>
        </div>

        {errorMsg && (
          <div className="rounded-2xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 px-4 py-3 text-xs font-semibold text-rose-700 dark:text-rose-300">
            {errorMsg}
          </div>
        )}

        {returnUri ? (
          <div className="space-y-3">
            <div className="rounded-2xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 px-4 py-3 text-xs font-semibold text-emerald-800 dark:text-emerald-300 flex items-center justify-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>Authorized! Returning to Trivox POS...</span>
            </div>
            <a
              href={returnUri}
              className="h-12 w-full rounded-full btn-3d-primary text-sm font-bold flex items-center justify-center gap-2"
            >
              <span>Return to Trivox POS App</span>
              <ArrowUpRight className="h-4 w-4" />
            </a>
          </div>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleContinueGoogle()}
            className="h-12 w-full rounded-full btn-3d-primary text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-60"
          >
            <LogIn className="h-4 w-4" />
            <span>{busy ? 'Opening Google Sign-In...' : 'Continue with Google'}</span>
          </button>
        )}
      </div>
    </div>
  );
};
