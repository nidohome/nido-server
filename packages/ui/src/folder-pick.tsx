import { t } from './lang';
import { useEffect, useState } from 'react';
import { ChevronLeft, Folder } from 'lucide-react';
import { useFetch } from './index';

/** Ordner auf dem Server aussuchen */
export function FolderPick({ value, onPick }: { value: string; onPick: (p: string) => void }) {
  const [p, setP] = useState(value), { data, error } = useFetch<{ path: string; parent: string | null; dirs: Array<{ name: string; path: string }> }>(`/api/storage/browse?path=${encodeURIComponent(p)}`);
  useEffect(() => { if (data) onPick(data.path); }, [data]);
  return <div className="card" style={{ maxHeight: 290, overflowY: 'auto', padding: 8 }}>{error && <p className="err small">{error}</p>}{data && <><p className="small num" style={{ padding: '4px 12px', wordBreak: 'break-all' }}>{data.path || t('Laufwerke')}</p>{data.parent !== null && <button type="button" className="pick" style={{ width: '100%' }} onClick={() => setP(data.parent!)}><ChevronLeft size={17} />{t('Zurück')}</button>}{data.dirs.map((d) => <button type="button" key={d.path} className="pick" style={{ width: '100%' }} onClick={() => setP(d.path)}><Folder size={17} /><span className="clip">{d.name}</span></button>)}{!data.dirs.length && <p className="small dim" style={{ padding: '4px 12px' }}>{t('Keine Unterordner')}</p>}</>}</div>;
}
