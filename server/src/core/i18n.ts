import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { IncomingHttpHeaders } from 'node:http';
import { type Dict, type Lang, LANGS, Words, isLang, pickLang } from '@nido/shared/i18n';

/**
 * Sprachdateien des Servers und der Erweiterungen.
 * - nido-server/lang/<sprache>.json: Server und Verwaltung
 * - <erweiterung>/lang/<sprache>.json: Name, Beschreibung, Felder und Meldungen der Erweiterung
 * Deutsch braucht keine Datei, der deutsche Text ist der Schlüssel.
 */
export class Texts {
  private cache = new Map<Lang, { dict: Dict; words: Words }>();
  private root: string; private pluginDirs: () => string[];
  constructor(root: string, pluginDirs: () => string[]) { this.root = root; this.pluginDirs = pluginDirs; }

  private read(file: string): Dict {
    if (!existsSync(file)) return {};
    try {
      const d = JSON.parse(readFileSync(file, 'utf8')) as unknown;
      if (!d || typeof d !== 'object' || Array.isArray(d)) return {};
      return Object.fromEntries(Object.entries(d).filter((e): e is [string, string] => typeof e[1] === 'string'));
    } catch { return {}; }
  }
  /** Alles für eine Sprache, Erweiterungen zuerst: der Server hat das letzte Wort bei gleichen Texten */
  private load(lang: Lang) {
    let c = this.cache.get(lang);
    if (c) return c;
    const dict: Dict = {};
    if (lang !== 'de') {
      for (const d of this.pluginDirs()) Object.assign(dict, this.read(join(d, 'lang', `${lang}.json`)));
      Object.assign(dict, this.read(join(this.root, 'lang', `${lang}.json`)));
    }
    c = { dict, words: new Words(lang, dict) };
    this.cache.set(lang, c);
    return c;
  }
  /** Nach dem Installieren oder Entfernen einer Erweiterung neu lesen */
  reset() { this.cache.clear(); }
  dict(lang: Lang) { return this.load(lang).dict; }
  words(lang: Lang) { return this.load(lang).words; }
  /** Fertigen Text übersetzen, etwa eine Meldung oder einen Fehler */
  tr(lang: Lang, text: string) { return this.load(lang).words.tr(text); }
  available() { return LANGS.filter((l) => l.id === 'de' || existsSync(join(this.root, 'lang', `${l.id}.json`))); }
}

/** Sprache einer Anfrage: erst X-Nido-Lang von den Apps, dann die Sprache des Browsers */
export const langOf = (h: IncomingHttpHeaders, fallback: Lang): Lang => {
  const own = h['x-nido-lang'];
  if (isLang(own)) return own;
  const accept = String(h['accept-language'] || '').split(',').map((x) => x.trim().split(';')[0]).filter(Boolean);
  return accept.length ? pickLang(...accept, fallback) : fallback;
};

/** Ordner mit lang/ aller Erweiterungen */
export const langDirs = (...roots: string[]) => roots.filter(existsSync).flatMap((r) => readdirSync(r, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => join(r, d.name)));
