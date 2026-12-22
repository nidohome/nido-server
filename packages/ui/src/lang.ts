import { useSyncExternalStore } from 'react';
import { type Dict, type Lang, Words, isLang, pickLang } from '@nido/shared/i18n';
import { nido } from '@nido/shared/client';
import uiEn from '../lang/en.json';

/**
 * Sprache dieses Geräts.
 * Reihenfolge: eigene Wahl auf diesem Gerät → Sprache des Zuhauses → Sprache des Browsers.
 * Beim Wechsel lädt die Seite neu, dann stimmen auch Texte, die beim Start feststehen.
 */
const OWN = 'nido.lang', HOME = 'nido.lang.home';
const read = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
export const deviceLang = (): Lang | null => { const v = read(OWN); return isLang(v) ? v : null; };
export const lang: Lang = deviceLang() ?? pickLang(read(HOME), typeof navigator === 'undefined' ? null : navigator.language);

const BUNDLED: Record<string, Dict[]> = { en: [uiEn] };
export const words = new Words(lang, ...(BUNDLED[lang] || []));
nido.lang = lang;
// Für Vorleseprogramme und für Themes mit eigenen Worten: html[lang="en"]
if (typeof document !== 'undefined') document.documentElement.lang = lang;
/** Für Datum und Zahlen: die Schreibweise des Browsers, wenn sie zur Sprache passt */
export const locale = typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith(lang) ? navigator.language : lang === 'en' ? 'en-US' : 'de-DE';
/** Text übersetzen: t('Gerät entfernen'), t('{0} Geräte', n) */
export const t = words.t;
/** Fertigen Text vom Server übersetzen, etwa Meldungen */
export const tr = words.tr;

/** Eine App gibt ihre eigene Sprachdatei dazu, bevor sie etwas anzeigt */
export function addWords(all: Partial<Record<Lang, Dict>>) { words.add(all[lang]); }

let version = 0;
const subs = new Set<() => void>();
/** Neu zeichnen, sobald die Texte vom Server und von den Erweiterungen da sind */
export const useLang = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => version);

/** Texte vom Server und von den Erweiterungen holen. Ohne Server bleibt es bei den eingebauten. */
export async function loadServerWords() {
  if (lang === 'de') return;
  try { words.add(await nido.get<Dict>(`/api/i18n/${lang}`)); version++; subs.forEach((f) => f()); } catch {}
}

/** Das Zuhause hat eine Sprache. Hat dieses Gerät keine eigene, gilt sie: einmal merken und neu laden. */
export function homeLang(l: string | undefined) {
  if (!isLang(l) || read(HOME) === l) return;
  try { localStorage.setItem(HOME, l); } catch { return; }
  if (!deviceLang() && l !== lang) location.reload();
}
/** null = wie das Zuhause */
export function setDeviceLang(l: Lang | null) {
  try { if (l) localStorage.setItem(OWN, l); else localStorage.removeItem(OWN); } catch {}
  location.reload();
}
