import type { HomeInfo } from '@nido/shared';
import { nido } from '@nido/shared/client';

/** Ein gewähltes Theme, so viel braucht der Browser zum Laden */
export type ThemeRef = NonNullable<HomeInfo['theme']>;
const KEY = 'nido.theme';
let home: ThemeRef | null = null;

/** Was dieses Gerät gewählt hat: undefined = wie das Zuhause, null = normales Nido-Aussehen */
export function deviceTheme(): ThemeRef | null | undefined {
  const raw = localStorage.getItem(KEY);
  if (raw === null) return undefined;
  try { return JSON.parse(raw) as ThemeRef | null; } catch { return undefined; }
}
export function setDeviceTheme(t: ThemeRef | null | undefined) {
  if (t === undefined) localStorage.removeItem(KEY); else localStorage.setItem(KEY, JSON.stringify(t));
  applyTheme();
}
/** Lädt das Theme als letzte CSS-Datei, damit es alles überschreiben kann. Ohne Theme bleibt Nido, wie es ist. */
export function applyTheme(fromHome: ThemeRef | null | undefined = home) {
  home = fromHome ?? null;
  const own = deviceTheme(), t = own === undefined ? home : own, root = document.documentElement;
  let link = document.getElementById('nido-theme') as HTMLLinkElement | null;
  if (!t) { link?.remove(); delete root.dataset.theme; root.dataset.appearance = 'dark'; root.style.colorScheme = ''; return; }
  const href = nido.url(`/api/themes/${encodeURIComponent(t.id)}/files/${encodeURIComponent(t.css)}?v=${encodeURIComponent(t.version)}`);
  if (!link) { link = document.createElement('link'); link.id = 'nido-theme'; link.rel = 'stylesheet'; }
  if (link.getAttribute('href') !== href) link.href = href;
  document.head.append(link);
  root.dataset.theme = t.id; root.dataset.appearance = t.appearance; root.style.colorScheme = t.appearance;
}
/** Welche App gerade läuft. Themes können damit jede App einzeln gestalten: html[data-app="photos"] … */
export function markApp() {
  const p = location.pathname.split('/').filter(Boolean)[0] || 'dashboard';
  document.documentElement.dataset.app = ['admin', 'photos', 'files', 'media', 'control', 'tv', 's', 'l'].includes(p) ? (p === 's' || p === 'l' ? 'guest' : p) : 'dashboard';
}
