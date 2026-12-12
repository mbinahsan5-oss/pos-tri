// Standard ISO/IEC 15417 Code 128B encoder for hardware-scannable receipts and stickers

const CODE128_PATTERNS: readonly string[] = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

export interface BarcodeBar {
  x: number;
  width: number;
}

export interface EncodedCode128 {
  text: string;
  totalWidth: number;
  bars: BarcodeBar[];
}

export function encodeCode128B(rawText: string): EncodedCode128 {
  const sanitized = (rawText || '000000')
    .trim()
    .split('')
    .map((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 32 && code <= 126 ? ch : '-';
    })
    .join('') || '000000';

  const codes: number[] = [104]; // Start B
  let checksum = 104;

  for (let i = 0; i < sanitized.length; i++) {
    const val = sanitized.charCodeAt(i) - 32;
    codes.push(val);
    checksum += (i + 1) * val;
  }

  codes.push(checksum % 103);
  codes.push(106); // Stop

  const quietModules = 8;
  let cursor = quietModules;
  const bars: BarcodeBar[] = [];

  for (const symbolCode of codes) {
    const pattern = CODE128_PATTERNS[symbolCode] || CODE128_PATTERNS[0];
    for (let j = 0; j < pattern.length; j++) {
      const w = Number(pattern[j]);
      if (j % 2 === 0) {
        bars.push({ x: cursor, width: w });
      }
      cursor += w;
    }
  }

  return {
    text: sanitized,
    totalWidth: cursor + quietModules,
    bars,
  };
}

export function buildCode128SvgMarkup(rawText: string, height = 46): string {
  const encoded = encodeCode128B(rawText);
  const barHeight = Math.max(20, height - 13);
  const rects = encoded.bars
    .map((b) => `<rect x="${b.x}" y="2" width="${b.width}" height="${barHeight}" fill="#000000" />`)
    .join('');

  const safeText = encoded.text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${encoded.totalWidth} ${height}" style="width:100%;max-width:240px;height:${height}px;display:block;margin:0 auto;background:#ffffff;" shape-rendering="crispEdges">${rects}<text x="${encoded.totalWidth / 2}" y="${height - 2}" text-anchor="middle" font-size="8.5" font-family="monospace" font-weight="700" fill="#000000" letter-spacing="0.9">${safeText}</text></svg>`;
}
