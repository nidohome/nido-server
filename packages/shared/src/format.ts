/**
 * Uhrzeit und Datum in Nido.
 * '' heißt immer: so, wie es zur Sprache passt.
 */
export const CLOCKS = ['24', '12'] as const;
/** punkt = 22.12.2026, strich = 22/12/2026, us = 12/22/2026, iso = 2026-12-22 */
export const DATE_STYLES = ['punkt', 'strich', 'us', 'iso'] as const;
export type Clock = '' | (typeof CLOCKS)[number];
export type DateStyle = '' | (typeof DATE_STYLES)[number];
export interface Format { clock: Clock; date: DateStyle }
export const isClock = (x: unknown): x is Clock => x === '' || CLOCKS.some((c) => c === x);
export const isDateStyle = (x: unknown): x is DateStyle => x === '' || DATE_STYLES.some((d) => d === x);

const p2 = (n: number) => String(n).padStart(2, '0');

export const is12h = (locale: string, clock: Clock) => (clock ? clock === '12' : Boolean(new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions().hour12));

export function formatTime(d: Date, locale: string, clock: Clock, seconds = false) {
  const h12 = is12h(locale, clock);
  return d.toLocaleTimeString(locale, { hour: h12 ? 'numeric' : '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}), ...(h12 ? { hour12: true } : { hourCycle: 'h23' }) });
}

/**
 * long = Dienstag, 22. Dezember · short = Di., 22. Dez. · date = 22. Dezember 2026 · num = 22.12.2026.
 * Mit gewählter Schreibweise steht überall das Datum in Zahlen, bei long und short mit Wochentag davor.
 */
export type DateLook = 'long' | 'short' | 'date' | 'num';
const LOOKS: Record<DateLook, Intl.DateTimeFormatOptions> = {
  long: { weekday: 'long', day: 'numeric', month: 'long' }, short: { weekday: 'short', day: '2-digit', month: 'short' },
  date: { day: 'numeric', month: 'long', year: 'numeric' }, num: { day: '2-digit', month: '2-digit', year: 'numeric' }
};
export function formatDate(d: Date, locale: string, style: DateStyle, look: DateLook = 'num', year = false) {
  if (!style) return d.toLocaleDateString(locale, { ...LOOKS[look], ...(year ? { year: 'numeric' } : {}) });
  const y = d.getFullYear(), m = p2(d.getMonth() + 1), t = p2(d.getDate());
  const num = { punkt: `${t}.${m}.${y}`, strich: `${t}/${m}/${y}`, us: `${m}/${t}/${y}`, iso: `${y}-${m}-${t}` }[style];
  return look === 'long' || look === 'short' ? `${d.toLocaleDateString(locale, { weekday: look })}, ${num}` : num;
}
