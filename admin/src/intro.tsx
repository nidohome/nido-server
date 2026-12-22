/** Solange eingerichtet wird, hüpft der Punkt. Danach geht das Licht an. */
export function Lights({ on }: { on: boolean }) {
  return <svg className={`lights${on ? ' on' : ''}`} viewBox="0 0 56 56" aria-hidden="true">
    <defs><radialGradient id="li-glow"><stop stopColor="#e8a47c" /><stop offset=".45" stopColor="#e8a47c" stopOpacity=".4" /><stop offset="1" stopColor="#e8a47c" stopOpacity="0" /></radialGradient></defs>
    <circle className="li-glow" cx="28" cy="32" r="26" fill="url(#li-glow)" />
    <g fill="none" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round"><path className="li-roof" d="M8 30 L28 12 L48 30" /><path className="li-nest" d="M14 34 C18 46, 38 46, 42 34" /></g>
    <circle className="li-dot" cx="28" cy="32" r="3.2" />
  </svg>;
}
