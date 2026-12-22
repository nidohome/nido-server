import { type Clock, type DateLook, type DateStyle, type Format, formatDate, formatTime, is12h, isClock, isDateStyle } from '@nido/shared/format';
import { lang, locale } from './lang';

/**
 * Uhrzeit und Datum so, wie es eingestellt ist.
 * Reihenfolge wie bei der Sprache: eigene Wahl auf diesem Gerät → Wahl des Zuhauses → passend zur Sprache.
 */
const OWN = 'nido.format', HOME = 'nido.format.home';
const read = (k: string): Format => {
  try { const v = JSON.parse(localStorage.getItem(k) || '{}') as Partial<Format>; return { clock: isClock(v.clock) ? v.clock : '', date: isDateStyle(v.date) ? v.date : '' }; }
  catch { return { clock: '', date: '' }; }
};
const write = (k: string, f: Format) => { try { localStorage.setItem(k, JSON.stringify(f)); } catch {} };
let own = read(OWN), home = read(HOME);

const subs = new Set<() => void>();
export const onFormat = (f: () => void) => { subs.add(f); };
export const deviceFormat = () => own;
export const homeFormat = () => home;
/** '' = wie das Zuhause */
export function setDeviceFormat(p: Partial<Format>) { own = { ...own, ...p }; write(OWN, own); subs.forEach((f) => f()); }
/** Was im Zuhause eingestellt ist. Kommt mit jedem Stand vom Server. */
export function setHomeFormat(clock: unknown, date: unknown) {
  const f: Format = { clock: isClock(clock) ? clock : '', date: isDateStyle(date) ? date : '' };
  if (f.clock === home.clock && f.date === home.date) return;
  home = f; write(HOME, f); subs.forEach((x) => x());
}

const clock = (): Clock => own.clock || home.clock;
const style = (): DateStyle => own.date || home.date;
type When = Date | number;

/** 14:05 oder 2:05 PM */
export const time = (d: When, seconds = false) => formatTime(new Date(d), locale, clock(), seconds);
/** Datum, siehe DateLook */
export const day = (d: When, look: DateLook = 'num', year = false) => formatDate(new Date(d), locale, style(), look, year);
/** Datum und Uhrzeit */
export const stamp = (d: When, look: DateLook = 'num') => `${day(d, look)}, ${time(d)}`;
/** Gespeicherte Uhrzeit wie "18:00" anzeigen. Alles andere bleibt, wie es ist. */
export const clockText = (hhmm: string) => { const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm); return m ? time(new Date(2026, 0, 1, Number(m[1]), Number(m[2]))) : hhmm; };
/** Volle Stunde: "3 Uhr", "03:00" oder "3:00 AM" */
export const hourText = (h: number) => (lang === 'de' && !is12h(locale, clock()) ? `${h} Uhr` : clockText(`${h}:00`));
/** Für die große Uhr: Stunde, Minute und AM/PM einzeln */
export function clockParts(d: Date) {
  const h12 = is12h(locale, clock()), h = d.getHours(), p2 = (n: number) => String(n).padStart(2, '0');
  return { h: h12 ? String(h % 12 || 12) : p2(h), m: p2(d.getMinutes()), s: p2(d.getSeconds()), half: h12 ? (h < 12 ? 'AM' : 'PM') : '' };
}

/** Auswahl mit Beispielen. `like` ist der Text für „nichts gewählt“. */
export const clockChoices = (now = new Date()) => (['24', '12'] as const).map((id) => ({ id, name: formatTime(new Date(now.getFullYear(), 0, 1, 14, 5), locale, id) }));
export const dateChoices = (now = new Date()) => (['punkt', 'strich', 'us', 'iso'] as const).map((id) => ({ id, name: formatDate(now, locale, id) }));
/** Beispiel für die Wahl des Zuhauses oder, ohne Wahl, für die Schreibweise der Sprache */
export const clockExample = (c: Clock) => formatTime(new Date(2026, 0, 1, 14, 5), locale, c);
export const dateExample = (s: DateStyle) => formatDate(new Date(), locale, s, s ? 'num' : 'date');
