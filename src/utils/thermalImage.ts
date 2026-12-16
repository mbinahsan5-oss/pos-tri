/**
 * Thermal Image & Barcode Raster Helpers
 * - Decodes PNG, JPG, WebP, and SVG (including viewBox-only SVGs lacking width/height)
 * - Normalizes store logos into bold solid dark-fill monochrome thermal images
 * - Normalizes uploaded custom shop QR images into crisp square B&W rasters
 */

function parsePositiveNumber(val: string | null): number | null {
  if (!val) return null;
  const num = Number.parseFloat(val.replace(/[^\d.]/g, ''));
  return Number.isFinite(num) && num > 0 ? num : null;
}

export function ensureSvgHasDimensions(svgText: string, defaultSize = 256): string {
  const trimmed = svgText.trim();
  const svgOpenMatch = trimmed.match(/<svg\b[^>]*>/i);
  if (!svgOpenMatch) return trimmed;

  const openTag = svgOpenMatch[0];
  let widthAttr: number | null = null;
  let heightAttr: number | null = null;

  const wMatch = openTag.match(/\bwidth\s*=\s*["']([^"']+)["']/i);
  const hMatch = openTag.match(/\bheight\s*=\s*["']([^"']+)["']/i);
  if (wMatch && !wMatch[1].includes('%')) widthAttr = parsePositiveNumber(wMatch[1]);
  if (hMatch && !hMatch[1].includes('%')) heightAttr = parsePositiveNumber(hMatch[1]);

  if (widthAttr && heightAttr) {
    return trimmed;
  }

  let vbW = defaultSize;
  let vbH = defaultSize;
  const vbMatch = openTag.match(/\bviewBox\s*=\s*["']([^"']+)["']/i);
  if (vbMatch) {
    const parts = vbMatch[1]
      .trim()
      .split(/[\s,]+/)
      .map((n) => Number.parseFloat(n));
    if (parts.length === 4 && Number.isFinite(parts[2]) && parts[2] > 0 && Number.isFinite(parts[3]) && parts[3] > 0) {
      const ratio = parts[2] / parts[3];
      if (ratio >= 1) {
        vbW = defaultSize;
        vbH = Math.max(32, Math.round(defaultSize / ratio));
      } else {
        vbH = defaultSize;
        vbW = Math.max(32, Math.round(defaultSize * ratio));
      }
    }
  }

  const targetW = widthAttr || vbW;
  const targetH = heightAttr || vbH;

  let patchedOpenTag = openTag.replace(/\s+(?:width|height)\s*=\s*["'][^"']*["']/gi, '');
  patchedOpenTag = patchedOpenTag.replace(
    /^<svg\b/i,
    `<svg width="${targetW}" height="${targetH}"`
  );
  return trimmed.replace(openTag, patchedOpenTag);
}

function decodeSvgDataUrlIfNeeded(dataUrl: string): string {
  if (!dataUrl.startsWith('data:image/svg+xml')) return dataUrl;
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return dataUrl;
  const meta = dataUrl.slice(0, commaIdx);
  const body = dataUrl.slice(commaIdx + 1);
  try {
    const rawSvg = /;base64/i.test(meta) ? atob(body) : decodeURIComponent(body);
    const patched = ensureSvgHasDimensions(rawSvg, 256);
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(patched)}`;
  } catch {
    return dataUrl;
  }
}

export async function fileToNormalizedImageDataUrl(file: File): Promise<string> {
  const isSvg =
    file.type === 'image/svg+xml' ||
    file.name.toLowerCase().endsWith('.svg');
  if (!file.type.startsWith('image/') && !isSvg) {
    throw new Error('Please choose a valid image file (PNG, JPG, WebP, or SVG).');
  }
  if (isSvg) {
    const svgText = await file.text();
    const patched = ensureSvgHasDimensions(svgText, 256);
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(patched)}`;
  }
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });
}

export async function loadHtmlImage(src: string, timeoutMs = 2000): Promise<HTMLImageElement | null> {
  if (typeof window === 'undefined' || !src) return null;
  const normalizedSrc = decodeSvgDataUrlIfNeeded(src);
  return await new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image();
    const timer = window.setTimeout(() => resolve(null), timeoutMs);
    img.onload = () => {
      window.clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      resolve(null);
    };
    img.src = normalizedSrc;
  });
}

function buildInkMaskFromRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  mode: 'logo' | 'qr'
): Uint8Array {
  const total = width * height;
  const mask = new Uint8Array(total);

  // Measure foreground stats on opaque/visible non-white pixels first so bright colored logos still darken cleanly
  let opaqueNonWhiteCount = 0;
  let lumSum = 0;

  for (let i = 0; i < total; i++) {
    const idx = i * 4;
    const r = rgba[idx];
    const g = rgba[idx + 1];
    const b = rgba[idx + 2];
    const a = rgba[idx + 3];
    if (a < 32) continue;
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    if (lum < 244 || chroma > 18) {
      opaqueNonWhiteCount++;
      lumSum += lum;
    }
  }

  const avgLum = opaqueNonWhiteCount > 0 ? lumSum / opaqueNonWhiteCount : 120;
  const lumThreshold =
    mode === 'qr'
      ? 168
      : Math.min(225, Math.max(175, Math.round(avgLum + 28)));

  let inkPixels = 0;
  for (let i = 0; i < total; i++) {
    const idx = i * 4;
    const r = rgba[idx];
    const g = rgba[idx + 1];
    const b = rgba[idx + 2];
    const a = rgba[idx + 3];
    if (a < 45) continue;

    // Composite over white so semi-transparent anti-aliased strokes resolve predictably
    const alpha = a / 255;
    const compR = Math.round(r * alpha + 255 * (1 - alpha));
    const compG = Math.round(g * alpha + 255 * (1 - alpha));
    const compB = Math.round(b * alpha + 255 * (1 - alpha));

    const lum = 0.299 * compR + 0.587 * compG + 0.114 * compB;
    const chroma = Math.max(compR, compG, compB) - Math.min(compR, compG, compB);

    const isDark = lum < lumThreshold;
    const isColoredInk = mode === 'logo' && chroma >= 26 && lum < 236;

    if (isDark || isColoredInk) {
      mask[i] = 1;
      inkPixels++;
    }
  }

  // Fallback for all-white/very-bright logos on dark backgrounds or inverted graphics
  if (mode === 'logo' && inkPixels < Math.max(8, total * 0.004) && opaqueNonWhiteCount > total * 0.02) {
    for (let i = 0; i < total; i++) {
      const idx = i * 4;
      const a = rgba[idx + 3];
      const lum = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
      if (a > 64 && lum < 245) {
        mask[i] = 1;
        inkPixels++;
      }
    }
  }

  // Dark-fill thermal boldness pass: if logo strokes are thin (< 24% ink coverage), thicken by 1px cross
  if (mode === 'logo' && inkPixels > 0 && inkPixels / total < 0.24) {
    const dilated = new Uint8Array(mask);
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const i = y * width + x;
        if (mask[i]) {
          dilated[i - 1] = 1;
          dilated[i + 1] = 1;
          dilated[i - width] = 1;
          dilated[i + width] = 1;
        }
      }
    }
    return dilated;
  }

  return mask;
}

function trimBoundingBox(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): { minX: number; minY: number; boxW: number; boxH: number } | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];
      const a = rgba[idx + 3];
      if (a < 32) continue;
      if (r < 244 || g < 244 || b < 244) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;
  return {
    minX,
    minY,
    boxW: maxX - minX + 1,
    boxH: maxY - minY + 1,
  };
}

/**
 * Converts ANY uploaded PNG / JPG / WebP / SVG into a solid dark-fill B&W PNG
 * optimized for both thermal printers (ESC/POS + browser/PDF) and Firestore sync size.
 */
export async function processLogoToDarkFillDataUrl(file: File, maxDim = 220): Promise<string> {
  const rawUrl = await fileToNormalizedImageDataUrl(file);
  const img = await loadHtmlImage(rawUrl, 3000);
  if (!img || !img.naturalWidth || !img.naturalHeight) {
    throw new Error('Could not decode the selected logo image.');
  }

  const natW = Math.max(16, img.naturalWidth || maxDim);
  const natH = Math.max(16, img.naturalHeight || maxDim);
  const scale = Math.min(1, maxDim / Math.max(natW, natH));
  const w = Math.max(32, Math.round(natW * scale));
  const h = Math.max(32, Math.round(natH * scale));

  const workCanvas = document.createElement('canvas');
  workCanvas.width = w;
  workCanvas.height = h;
  const wCtx = workCanvas.getContext('2d');
  if (!wCtx) return rawUrl;

  wCtx.fillStyle = '#ffffff';
  wCtx.fillRect(0, 0, w, h);
  wCtx.drawImage(img, 0, 0, w, h);

  const imgData = wCtx.getImageData(0, 0, w, h);
  const mask = buildInkMaskFromRgba(imgData.data, w, h, 'logo');

  const outData = wCtx.createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    const idx = i * 4;
    const isInk = mask[i] === 1;
    outData.data[idx] = isInk ? 0 : 255;
    outData.data[idx + 1] = isInk ? 0 : 255;
    outData.data[idx + 2] = isInk ? 0 : 255;
    outData.data[idx + 3] = 255;
  }
  wCtx.putImageData(outData, 0, 0);

  // Tight-crop excessive white border so thermal prints stay bold and large
  const bounds = trimBoundingBox(outData.data, w, h);
  if (bounds && bounds.boxW >= 12 && bounds.boxH >= 12) {
    const pad = 4;
    const outCanvas = document.createElement('canvas');
    outCanvas.width = bounds.boxW + pad * 2;
    outCanvas.height = bounds.boxH + pad * 2;
    const oCtx = outCanvas.getContext('2d');
    if (oCtx) {
      oCtx.fillStyle = '#ffffff';
      oCtx.fillRect(0, 0, outCanvas.width, outCanvas.height);
      oCtx.drawImage(
        workCanvas,
        bounds.minX,
        bounds.minY,
        bounds.boxW,
        bounds.boxH,
        pad,
        pad,
        bounds.boxW,
        bounds.boxH
      );
      return outCanvas.toDataURL('image/png');
    }
  }

  return workCanvas.toDataURL('image/png');
}

/**
 * Normalizes a shop-uploaded custom QR code image (PNG/JPG/WebP/SVG) into a
 * razor-sharp, high-contrast square B&W PNG with clean quiet-zone margin.
 */
export async function processCustomQrToDataUrl(file: File, targetSize = 208): Promise<string> {
  const rawUrl = await fileToNormalizedImageDataUrl(file);
  const img = await loadHtmlImage(rawUrl, 3000);
  if (!img || !img.naturalWidth || !img.naturalHeight) {
    throw new Error('Could not decode the selected QR code image.');
  }

  const sampleSize = 320;
  const workCanvas = document.createElement('canvas');
  workCanvas.width = sampleSize;
  workCanvas.height = sampleSize;
  const wCtx = workCanvas.getContext('2d');
  if (!wCtx) return rawUrl;

  wCtx.fillStyle = '#ffffff';
  wCtx.fillRect(0, 0, sampleSize, sampleSize);

  const fitScale = Math.min(sampleSize / img.naturalWidth, sampleSize / img.naturalHeight);
  const drawW = Math.round(img.naturalWidth * fitScale);
  const drawH = Math.round(img.naturalHeight * fitScale);
  wCtx.drawImage(
    img,
    Math.floor((sampleSize - drawW) / 2),
    Math.floor((sampleSize - drawH) / 2),
    drawW,
    drawH
  );

  const rgba = wCtx.getImageData(0, 0, sampleSize, sampleSize).data;
  const bounds = trimBoundingBox(rgba, sampleSize, sampleSize);

  const outCanvas = document.createElement('canvas');
  outCanvas.width = targetSize;
  outCanvas.height = targetSize;
  const oCtx = outCanvas.getContext('2d');
  if (!oCtx) return rawUrl;

  oCtx.fillStyle = '#ffffff';
  oCtx.fillRect(0, 0, targetSize, targetSize);
  oCtx.imageSmoothingEnabled = false;

  const quiet = 8;
  const inner = targetSize - quiet * 2;
  if (bounds && bounds.boxW >= 16 && bounds.boxH >= 16) {
    const s = Math.min(inner / bounds.boxW, inner / bounds.boxH);
    const dW = Math.round(bounds.boxW * s);
    const dH = Math.round(bounds.boxH * s);
    oCtx.drawImage(
      workCanvas,
      bounds.minX,
      bounds.minY,
      bounds.boxW,
      bounds.boxH,
      Math.floor((targetSize - dW) / 2),
      Math.floor((targetSize - dH) / 2),
      dW,
      dH
    );
  } else {
    oCtx.drawImage(workCanvas, quiet, quiet, inner, inner);
  }

  // Crisp monochrome QR binarization (black #000000 on pure #ffffff)
  const finalImg = oCtx.getImageData(0, 0, targetSize, targetSize);
  const mask = buildInkMaskFromRgba(finalImg.data, targetSize, targetSize, 'qr');
  for (let i = 0; i < targetSize * targetSize; i++) {
    const idx = i * 4;
    const dark = mask[i] === 1;
    finalImg.data[idx] = dark ? 0 : 255;
    finalImg.data[idx + 1] = dark ? 0 : 255;
    finalImg.data[idx + 2] = dark ? 0 : 255;
    finalImg.data[idx + 3] = 255;
  }
  oCtx.putImageData(finalImg, 0, 0);

  return outCanvas.toDataURL('image/png');
}

/**
 * Converts any image Data URL (PNG/JPG/WebP/SVG) directly to centered ESC/POS GS v 0 raster bytes.
 */
export async function convertDataUrlToEscPosRasterBytes(
  imageDataUrl: string | undefined,
  maxWidthDots: number,
  maxHeightDots: number,
  mode: 'logo' | 'qr' = 'logo'
): Promise<Uint8Array | null> {
  if (!imageDataUrl || typeof window === 'undefined' || typeof document === 'undefined') {
    return null;
  }
  try {
    const img = await loadHtmlImage(imageDataUrl, 2000);
    if (!img || !img.naturalWidth || !img.naturalHeight) return null;

    const scale =
      mode === 'qr'
        ? Math.min(maxWidthDots / img.naturalWidth, maxHeightDots / img.naturalHeight)
        : Math.min(maxWidthDots / img.naturalWidth, maxHeightDots / img.naturalHeight, 1.4);

    const rawW = Math.max(16, Math.round(img.naturalWidth * scale));
    const widthDots = Math.min(Math.ceil(maxWidthDots / 8) * 8, Math.ceil(rawW / 8) * 8);
    const heightDots = Math.max(16, Math.min(maxHeightDots, Math.round(img.naturalHeight * scale)));

    const canvas = document.createElement('canvas');
    canvas.width = widthDots;
    canvas.height = heightDots;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, widthDots, heightDots);
    if (mode === 'qr') {
      ctx.imageSmoothingEnabled = false;
    }

    const drawW = Math.min(widthDots, Math.round(img.naturalWidth * scale));
    const offsetX = Math.floor((widthDots - drawW) / 2);
    ctx.drawImage(img, offsetX, 0, drawW, heightDots);

    const imgData = ctx.getImageData(0, 0, widthDots, heightDots).data;
    const mask = buildInkMaskFromRgba(imgData, widthDots, heightDots, mode);

    const bytesPerRow = widthDots / 8;
    const raster = new Uint8Array(bytesPerRow * heightDots);

    for (let y = 0; y < heightDots; y++) {
      for (let xByte = 0; xByte < bytesPerRow; xByte++) {
        let byteVal = 0;
        for (let bit = 0; bit < 8; bit++) {
          const x = xByte * 8 + bit;
          if (mask[y * widthDots + x] === 1) {
            byteVal |= 1 << (7 - bit);
          }
        }
        raster[y * bytesPerRow + xByte] = byteVal;
      }
    }

    const xL = bytesPerRow & 0xff;
    const xH = (bytesPerRow >> 8) & 0xff;
    const yL = heightDots & 0xff;
    const yH = (heightDots >> 8) & 0xff;
    // ESC a 1 (center) + GS v 0 0 xL xH yL yH + raster + LF
    const out = new Uint8Array(3 + 8 + raster.length + 1);
    out.set([0x1b, 0x61, 0x01], 0);
    out.set([0x1d, 0x76, 0x30, 0x00, xL, xH, yL, yH], 3);
    out.set(raster, 11);
    out[out.length - 1] = 0x0a;
    return out;
  } catch {
    return null;
  }
}
