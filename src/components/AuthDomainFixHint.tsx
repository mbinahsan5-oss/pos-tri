import { getFirebaseConsoleAuthUrl } from '../firebase';

/**
 * Actionable 30-second fix card for Firebase `auth/unauthorized-domain`
 * ("domain localhost is not authorized"). Renders only when the message
 * indicates a domain authorization problem.
 */
export function AuthDomainFixHint({
  message,
  host,
  forced = false,
}: {
  message: string | null | undefined;
  /** Optional override; defaults to the current browser hostname. */
  host?: string;
  /** Render even without an error message (e.g. a previous failure was remembered). */
  forced?: boolean;
}) {
  if (!forced && (!message || !/authorized domain|unauthorized-domain|Authorized Domains/i.test(message))) {
    return null;
  }
  let currentHost = host || '';
  if (!currentHost && typeof window !== 'undefined') {
    currentHost = window.location.hostname;
  }
  const domainToEnter = currentHost || 'localhost';
  const consoleUrl = getFirebaseConsoleAuthUrl();

  return (
    <div className="mt-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 text-[11px] leading-relaxed text-amber-900 dark:border-amber-700 dark:bg-amber-950/50 dark:text-amber-100">
      <p className="font-bold">⚠ Fix Google Login “Domain Not Authorized” Error (30 seconds)</p>
      <ol className="mt-1.5 list-decimal space-y-1 pl-4">
        <li>
          Open{' '}
          <a
            href={consoleUrl}
            target="_blank"
            rel="noreferrer"
            className="font-bold underline decoration-amber-500 underline-offset-2"
          >
            Firebase Console → Authentication → Settings → Authorized domains ↗
          </a>
        </li>
        <li>
          Click <strong>Add domain</strong> and enter{' '}
          <code className="rounded bg-amber-100 px-1 font-mono font-bold dark:bg-amber-900/70">
            {domainToEnter}
          </code>{' '}
          — no <code className="font-mono">https://</code>, no port number.
        </li>
        <li>
          Press <strong>Save</strong>, wait about a minute, then tap Google sign-in again.
        </li>
      </ol>
      <p className="mt-1.5 opacity-80">
        Note: “localhost” and “127.0.0.1” are separate entries (any port works once the host is
        added). Until then, Backup Drive &amp; Express LAN Sync keep working fully offline.
      </p>
    </div>
  );
}

export default AuthDomainFixHint;
