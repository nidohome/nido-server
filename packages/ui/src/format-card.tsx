import { Clock3 } from 'lucide-react';
import type { Clock, DateStyle } from '@nido/shared/format';
import { nido } from '@nido/shared/client';
import { Field } from './index';
import { attempt, useNido } from './store';
import { clockChoices, clockExample, dateChoices, dateExample, deviceFormat, homeFormat, setDeviceFormat } from './format';
import { t } from './lang';

/** Uhrzeit und Datum wählen: für alle im Zuhause und für dieses Gerät */
export function FormatCard() {
  useNido();
  const own = deviceFormat(), home = homeFormat(), save = (p: { clock?: Clock; dateStyle?: DateStyle }) => void attempt(() => nido.patch('/api/settings', p));
  const clocks = clockChoices().map((c) => <option key={c.id} value={c.id}>{c.name}</option>), dates = dateChoices().map((d) => <option key={d.id} value={d.id}>{d.name}</option>);
  return <section className="card stack" style={{ marginTop: 0 }}>
    <h2 className="row" style={{ gap: 8 }}><Clock3 size={20} />{t('Uhrzeit und Datum')}</h2>
    <h3>{t('Für alle im Zuhause')}</h3>
    <div className="pair">
      <Field label={t('Uhrzeit')}><select className="input num" value={home.clock} onChange={(e) => save({ clock: e.target.value as Clock })}><option value="">{t('Passend zur Sprache ({0})', clockExample(''))}</option>{clocks}</select></Field>
      <Field label={t('Datum')}><select className="input num" value={home.date} onChange={(e) => save({ dateStyle: e.target.value as DateStyle })}><option value="">{t('Passend zur Sprache ({0})', dateExample(''))}</option>{dates}</select></Field>
    </div>
    <h3>{t('Auf diesem Gerät')}</h3>
    <div className="pair">
      <Field label={t('Uhrzeit')}><select className="input num" value={own.clock} onChange={(e) => setDeviceFormat({ clock: e.target.value as Clock })}><option value="">{t('Wie das Zuhause ({0})', clockExample(home.clock))}</option>{clocks}</select></Field>
      <Field label={t('Datum')}><select className="input num" value={own.date} onChange={(e) => setDeviceFormat({ date: e.target.value as DateStyle })}><option value="">{t('Wie das Zuhause ({0})', dateExample(home.date))}</option>{dates}</select></Field>
    </div>
  </section>;
}
