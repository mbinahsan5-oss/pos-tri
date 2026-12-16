export interface ApkUrlValidationResult {
  valid: boolean;
  normalizedUrl: string;
  error?: string;
  warning?: string;
}

export interface RemoteApkVerificationResult {
  ok: boolean;
  reachable: boolean;
  normalizedUrl: string;
  isValidApkZip?: boolean;
  isHtmlPage?: boolean;
  contentType?: string;
  contentLength?: number;
  warning?: string;
  error?: string;
}

/**
 * Validates and normalizes APK download URLs before publishing or launching installation.
 * Prevents common causes of Android "Corrupt package / App not installed" errors such as:
 * - Linking GitHub Actions run webpages instead of direct .apk downloads
 * - Linking .zip archives (e.g. GitHub Actions artifact zip wrappers) directly as .apk
 * - Linking Google Drive /view HTML preview pages instead of direct file downloads
 * - Using unencrypted http:// URLs for public distribution
 */
export function validateAndNormalizeApkUrl(rawUrl: string): ApkUrlValidationResult {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    return {
      valid: false,
      normalizedUrl: '',
      error: 'Enter a direct HTTPS download URL ending in .apk.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      normalizedUrl: '',
      error: 'APK URL is not a valid URL. Use https://... ending with .apk.',
    };
  }

  const host = parsed.hostname.toLowerCase();
  const isLocalHost =
    host === 'localhost' ||
    host === '127.0.0.1' ||
    /^192\.168\.\d{1,3}\.\d{1,3}$/.test(host) ||
    /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);

  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocalHost)) {
    return {
      valid: false,
      normalizedUrl: '',
      error:
        'APK download URL must use HTTPS (Android blocks insecure HTTP installs and rejects corrupted redirects).',
    };
  }

  // Block GitHub Actions webpage URLs (they download HTML login/page instead of an APK)
  if (host === 'github.com' && /\/actions(\/|$)/i.test(parsed.pathname)) {
    return {
      valid: false,
      normalizedUrl: '',
      error:
        'GitHub Actions run/artifact URLs download an HTML webpage or .zip wrapper, which causes Android "Corrupt file". Publish the extracted .apk in GitHub Releases and paste the direct /releases/download/.../*.apk link.',
    };
  }

  // Convert GitHub blob HTML page to raw binary if pointing directly at an .apk
  if (host === 'github.com' && /\/blob\//i.test(parsed.pathname)) {
    const rawPath = parsed.pathname.replace('/blob/', '/');
    const candidate = `https://raw.githubusercontent.com${rawPath}`;
    if (!/\.apk($|\?)/i.test(candidate)) {
      return {
        valid: false,
        normalizedUrl: '',
        error: 'GitHub link must point directly to a signed .apk file.',
      };
    }
    return {
      valid: true,
      normalizedUrl: candidate,
      warning: 'Converted GitHub file page URL to direct raw .apk URL.',
    };
  }

  // Convert Google Drive preview/view webpage URL to direct download URL
  if (host === 'drive.google.com' || host === 'docs.google.com') {
    const fileIdMatch =
      parsed.pathname.match(/\/file\/d\/([a-zA-Z0-9_-]+)/) ||
      parsed.search.match(/[?&]id=([a-zA-Z0-9_-]+)/);
    if (fileIdMatch?.[1]) {
      return {
        valid: true,
        normalizedUrl: `https://drive.google.com/uc?export=download&confirm=t&id=${fileIdMatch[1]}`,
        warning:
          'Converted Google Drive preview page to direct download URL. Verify Google Drive file size & sharing ("Anyone with the link") so Android receives the .apk instead of an HTML page.',
      };
    }
  }

  // Convert Dropbox share page ?dl=0 -> ?dl=1
  if (host.endsWith('dropbox.com')) {
    const nextUrl = new URL(parsed.toString());
    nextUrl.searchParams.set('dl', '1');
    return {
      valid: true,
      normalizedUrl: nextUrl.toString(),
      warning: 'Adjusted Dropbox link (?dl=1) so it downloads the raw .apk binary directly.',
    };
  }

  const lowerPath = parsed.pathname.toLowerCase();
  if (
    lowerPath.endsWith('.zip') ||
    lowerPath.endsWith('.rar') ||
    lowerPath.endsWith('.7z') ||
    lowerPath.endsWith('.tar.gz') ||
    lowerPath.endsWith('.html') ||
    lowerPath.endsWith('.htm')
  ) {
    return {
      valid: false,
      normalizedUrl: '',
      error:
        'This URL points to a compressed archive (.zip) or webpage (.html), not an Android .apk installer. Extract the signed .apk file first or upload it directly to GitHub Releases / CDN.',
    };
  }

  if (!lowerPath.endsWith('.apk')) {
    return {
      valid: true,
      normalizedUrl: parsed.toString(),
      warning:
        'URL does not end in .apk. Make sure the server returns the binary APK package directly rather than a download webpage.',
    };
  }

  return {
    valid: true,
    normalizedUrl: parsed.toString(),
  };
}

/**
 * Calls the local POS Express server (when running in Node/dev mode) to verify
 * that the remote APK URL responds with a genuine ZIP/APK binary header (`PK\x03\x04`)
 * rather than an HTML page or truncated/corrupt file.
 * Gracefully skips check when running inside static hosting without `/api/*`.
 */
export async function verifyRemoteApkBinary(url: string): Promise<RemoteApkVerificationResult> {
  const localCheck = validateAndNormalizeApkUrl(url);
  if (!localCheck.valid) {
    return {
      ok: false,
      reachable: false,
      normalizedUrl: url,
      error: localCheck.error,
    };
  }

  try {
    const resp = await fetch('/api/apk/verify-url', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: localCheck.normalizedUrl }),
    });
    if (!resp.ok && resp.status === 404) {
      // Static hosting without Express backend
      return {
        ok: true,
        reachable: true,
        normalizedUrl: localCheck.normalizedUrl,
        warning: localCheck.warning,
      };
    }
    const data = (await resp.json()) as RemoteApkVerificationResult;
    return {
      ...data,
      normalizedUrl: data.normalizedUrl || localCheck.normalizedUrl,
      warning: data.warning || localCheck.warning,
    };
  } catch {
    // Offline or static Capacitor shell
    return {
      ok: true,
      reachable: false,
      normalizedUrl: localCheck.normalizedUrl,
      warning: localCheck.warning,
    };
  }
}
