import { Languages } from 'lucide-react';
import { LANGS, isLang, type Lang } from '@nido/shared/i18n';
import { nido } from '@nido/shared/client';
import { Field } from './index';
import { attempt, useNido } from './store';
import { deviceLang, lang, setDeviceLang, t } from './lang';

const name = (l: string) => LANGS.find((x) => x.id === l)?.name || l;

/** Sprache wählen: für dieses Gerät, und als Admin auch für das ganze Zuhause */
export function LanguageCard({ home = false }: { home?: boolean }) {
  const { info, snap } = useNido(), homeLang = snap?.settings.language ?? info?.lang ?? '', own = deviceLang();
  return <section className="card stack" style={{ marginTop: 0 }}>
    <h2 className="row" style={{ gap: 8 }}><Languages size={20} />{t('Sprache')}</h2>
    <Field label={t('Auf diesem Gerät')}><select className="input" value={own || ''} onChange={(e) => setDeviceLang(isLang(e.target.value) ? e.target.value : null)}>
      <option value="">{isLang(homeLang) ? t('Wie das Zuhause ({0})', name(homeLang)) : t('Wie der Browser ({0})', name(lang))}</option>
      {LANGS.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
    </select></Field>
    {home && <Field label={t('Für alle im Zuhause')} hint={t('Gilt auf jedem Gerät, das keine eigene Sprache gewählt hat, und für Mitteilungen.')}><select className="input" value={homeLang} onChange={(e) => void attempt(() => nido.patch('/api/settings', { language: e.target.value as Lang | '' }))}>
      <option value="">{t('Jedes Gerät wie sein Browser')}</option>
      {LANGS.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
    </select></Field>}
  </section>;
}
