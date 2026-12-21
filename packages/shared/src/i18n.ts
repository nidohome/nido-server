/**
 * Sprachen in Nido.
 *
 * Geschrieben wird überall auf Deutsch. Der deutsche Text ist zugleich der Schlüssel:
 * `t('Gerät entfernen')` sucht in der Sprachdatei nach genau diesem Text.
 * Platzhalter heißen {0}, {1} …: `t('{0} Geräte', n)`.
 *
 * Eine Sprachdatei (z. B. lang/en.json) ist ein einfaches Objekt: deutscher Text → übersetzter Text.
 * Fehlt ein Eintrag, bleibt der deutsche Text stehen. So geht nie etwas kaputt.
 */
export type Dict = Record<string, string>;
export const LANGS = [{ id: 'de', name: 'Deutsch' }, { id: 'en', name: 'English' }] as const;
export type Lang = (typeof LANGS)[number]['id'];
export const isLang = (x: unknown): x is Lang => LANGS.some((l) => l.id === x);
/** Aus einer Browser- oder Systemsprache wie "de-AT" oder "en-US" die passende Nido-Sprache */
export const pickLang = (...wishes: Array<string | null | undefined>): Lang => {
  for (const w of wishes) { const id = w?.slice(0, 2).toLowerCase(); if (isLang(id)) return id; }
  return 'de';
};

const fill = (s: string, args: unknown[]) => args.length ? s.replace(/\{(\d+)\}/g, (m, i: string) => (Number(i) < args.length ? String(args[Number(i)]) : m)) : s;

type Pattern = { re: RegExp; to: string; order: number[] };
const patterns = new WeakMap<Dict, Pattern[]>();
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Ein Wörterbuch mit Übersetzen-Funktionen */
export class Words {
  dict: Dict = {};
  lang: Lang;
  constructor(lang: Lang = 'de', ...dicts: Array<Dict | undefined>) { this.lang = lang; this.add(...dicts); }
  add(...dicts: Array<Dict | undefined>) { for (const d of dicts) if (d) Object.assign(this.dict, d); patterns.delete(this.dict); return this; }

  /** Text aus dem Programm übersetzen, Platzhalter {0} … füllen */
  t = (de: string, ...args: unknown[]): string => fill(this.lang === 'de' ? de : this.dict[de] ?? de, args);

  /**
   * Fertig zusammengesetzten Text übersetzen, etwa eine Meldung vom Server: "Platte 2 ist 61 °C warm".
   * Erst genau, dann über die Einträge mit Platzhaltern. Eingesetzte Werte werden selbst auch übersetzt.
   */
  tr: { (text: string): string; (text: string | undefined): string | undefined } = ((text: string | undefined) => (this.lang === 'de' || !text ? text : this.trans(text, 0))) as Words['tr'];

  private trans(text: string, depth: number): string {
    const hit = this.dict[text];
    if (hit !== undefined) return hit;
    if (depth > 2) return text;
    for (const p of this.compiled()) {
      const m = p.re.exec(text);
      if (!m) continue;
      const vals = m.slice(1).map((v) => this.trans(v, depth + 1));
      return p.to.replace(/\{(\d+)\}/g, (x, i: string) => vals[p.order.indexOf(Number(i))] ?? x);
    }
    return text;
  }

  private compiled(): Pattern[] {
    let list = patterns.get(this.dict);
    if (list) return list;
    list = [];
    for (const [de, to] of Object.entries(this.dict)) {
      if (!de.includes('{')) continue;
      const order: number[] = [];
      const src = de.split(/(\{\d+\})/).map((part) => { const m = /^\{(\d+)\}$/.exec(part); if (!m) return esc(part); order.push(Number(m[1])); return '(.+?)'; }).join('');
      if (order.length) list.push({ re: new RegExp(`^${src}$`, 's'), to, order });
    }
    // Längere Muster zuerst: sie sind genauer
    list.sort((a, b) => b.re.source.length - a.re.source.length);
    patterns.set(this.dict, list);
    return list;
  }
}
