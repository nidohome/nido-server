const hex2 = (v: number) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0');
export const rgbToHex = (r: number, g: number, b: number) => `#${hex2(r)}${hex2(g)}${hex2(b)}`;

export function hexToRgb(hex: string) {
  const c = hex.replace('#', '');
  // Achtung: 0 ist ein gültiger Farbwert, deshalb kein „|| 255“
  const p = (i: number) => { const n = parseInt(c.slice(i, i + 2), 16); return Number.isNaN(n) ? 255 : n; };
  return { r: p(0), g: p(2), b: p(4) };
}

/** h, s: 0–1 bei voller Helligkeit */
export function hexToHs(hex: string) {
  const { r, g, b } = hexToRgb(hex);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }
  return { h, s: max ? d / max : 0 };
}

export function hsToHex(h: number, s: number) {
  const x = (((h % 1) + 1) % 1) * 6, i = Math.floor(x) % 6, f = x - Math.floor(x);
  const p = 1 - s, q = 1 - s * f, t = 1 - s * (1 - f);
  const [r, g, b] = [[1, t, p], [q, 1, p], [p, 1, t], [p, q, 1], [t, p, 1], [1, p, q]][i];
  return rgbToHex(r * 255, g * 255, b * 255);
}

/** Näherung nach Tanner Helland */
export function kelvinToHex(k: number) {
  const t = Math.max(1000, Math.min(12000, k)) / 100;
  const r = t <= 66 ? 255 : 329.7 * Math.pow(t - 60, -0.1332);
  const g = t <= 66 ? 99.47 * Math.log(t) - 161.1 : 288.1 * Math.pow(t - 60, -0.0755);
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5 * Math.log(t - 10) - 305;
  return rgbToHex(r, g, b);
}
