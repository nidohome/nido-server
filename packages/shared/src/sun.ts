const RAD = Math.PI / 180;
const DAY = 86400000;

/** Sonnenhöhe in Grad */
export function sunAltitude(date: Date, lat: number, lon: number): number {
  const d = date.getTime() / DAY - 10957.5; // Tage seit J2000
  const M = (357.5291 + 0.98560028 * d) * RAD;
  const C = (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M)) * RAD;
  const L = M + C + (102.9372 + 180) * RAD;
  const dec = Math.asin(Math.sin(L) * Math.sin(23.4397 * RAD));
  const ra = Math.atan2(Math.sin(L) * Math.cos(23.4397 * RAD), Math.cos(L));
  const H = (280.16 + 360.9856235 * d) * RAD + lon * RAD - ra;
  return Math.asin(Math.sin(lat * RAD) * Math.sin(dec) + Math.cos(lat * RAD) * Math.cos(dec) * Math.cos(H)) / RAD;
}

/** Auf- und Untergang am Kalendertag von `date` (Ortszeit des Servers). null = Polartag/-nacht */
export function sunTimes(date: Date, lat: number, lon: number): { sunrise: Date | null; sunset: Date | null } {
  const start = new Date(date); start.setHours(0, 0, 0, 0);
  const end = new Date(start); end.setDate(end.getDate() + 1);
  let sunrise: Date | null = null, sunset: Date | null = null;
  const f = (t: number) => sunAltitude(new Date(t), lat, lon) + 0.833;
  const step = 10 * 60000;
  for (let t = start.getTime(); t < end.getTime(); t += step) {
    const a = f(t), b = f(t + step);
    if ((a < 0) === (b < 0)) continue;
    let lo = t, hi = t + step;
    for (let i = 0; i < 16; i++) { const mid = (lo + hi) / 2; if ((f(mid) < 0) === (a < 0)) lo = mid; else hi = mid; }
    if (a < 0) sunrise ??= new Date(hi); else sunset = new Date(hi);
  }
  return { sunrise, sunset };
}
