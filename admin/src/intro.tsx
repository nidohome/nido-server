/** Der Auftritt aus `nido-docs/brand/nido-schriftzug-bewegt.svg`, eingebaut statt geladen, damit er sofort läuft und zum Theme passt */
const LETTERS: Array<[string, string]> = [
  ['n', 'M60 40.6L60 14.4L65.65 14.4L74.31 28.25Q74.91 29.2 75.55 30.37Q76.2 31.53 76.88 32.96Q77.56 34.39 78.23 36.15L77.69 36.15Q77.57 34.68 77.47 33.08Q77.37 31.48 77.31 30.02Q77.26 28.57 77.26 27.56L77.26 14.4L82.38 14.4L82.38 40.6L76.72 40.6L68.88 28.09Q68.08 26.79 67.38 25.55Q66.68 24.31 65.91 22.77Q65.13 21.23 64.04 19.08L64.71 19.08Q64.82 20.98 64.92 22.71Q65.02 24.44 65.08 25.82Q65.14 27.21 65.14 28.07L65.14 40.6Z'],
  ['i', 'M86.68 40.6L86.68 20.94L91.6 20.94L91.6 40.6ZM89.14 18.27Q88 18.27 87.18 17.51Q86.37 16.74 86.37 15.67Q86.37 14.58 87.18 13.82Q88 13.07 89.14 13.07Q90.3 13.07 91.12 13.82Q91.94 14.58 91.94 15.67Q91.94 16.74 91.12 17.51Q90.3 18.27 89.14 18.27Z'],
  ['d', 'M102.94 40.94Q100.66 40.94 98.83 39.76Q97 38.58 95.94 36.32Q94.89 34.05 94.89 30.81Q94.89 27.49 95.97 25.24Q97.06 22.98 98.88 21.84Q100.71 20.7 102.92 20.7Q104.63 20.7 105.74 21.27Q106.86 21.84 107.53 22.66Q108.2 23.48 108.54 24.22L108.72 24.22L108.72 14.4L113.64 14.4L113.64 40.6L108.81 40.6L108.81 37.47L108.54 37.47Q108.18 38.22 107.5 39.02Q106.81 39.82 105.71 40.38Q104.6 40.94 102.94 40.94ZM104.37 36.95Q105.8 36.95 106.79 36.17Q107.78 35.4 108.3 34.01Q108.82 32.63 108.82 30.79Q108.82 28.93 108.3 27.57Q107.79 26.2 106.8 25.45Q105.8 24.69 104.37 24.69Q102.91 24.69 101.92 25.48Q100.93 26.26 100.43 27.63Q99.93 29.01 99.93 30.79Q99.93 32.57 100.44 33.96Q100.94 35.35 101.94 36.15Q102.93 36.95 104.37 36.95Z'],
  ['o', 'M126.43 40.99Q123.52 40.99 121.39 39.72Q119.25 38.45 118.09 36.17Q116.93 33.88 116.93 30.86Q116.93 27.81 118.09 25.52Q119.25 23.24 121.39 21.97Q123.52 20.7 126.43 20.7Q129.35 20.7 131.48 21.97Q133.61 23.24 134.77 25.52Q135.94 27.81 135.94 30.86Q135.94 33.88 134.77 36.17Q133.61 38.45 131.48 39.72Q129.35 40.99 126.43 40.99ZM126.43 37.06Q127.93 37.06 128.94 36.23Q129.94 35.41 130.44 34Q130.93 32.6 130.93 30.85Q130.93 29.08 130.44 27.67Q129.94 26.26 128.94 25.45Q127.93 24.63 126.43 24.63Q124.93 24.63 123.93 25.45Q122.94 26.26 122.44 27.67Q121.94 29.07 121.94 30.85Q121.94 32.6 122.44 34Q122.94 35.41 123.93 36.23Q124.93 37.06 126.43 37.06Z']
];
export function Entrance({ still }: { still: boolean }) {
  return <svg className={`entrance${still ? ' still' : ''}`} viewBox="-5 -5 152 65" role="img" aria-label="Nido">
    <defs>
      <linearGradient id="en-fade" gradientUnits="userSpaceOnUse" x1="52" x2="59" y1="0" y2="0"><stop stopColor="#fff" stopOpacity="0" /><stop offset="1" stopColor="#fff" /></linearGradient>
      <mask id="en-mask" maskUnits="userSpaceOnUse" x="52" y="0" width="100" height="56"><path d="M52 0H152V56H52Z" fill="url(#en-fade)" /></mask>
    </defs>
    <g className="en-side">
      <g className="en-size">
        <g fill="none" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round"><path className="en-draw" pathLength="1" d="M8 30 L28 12 L48 30" stroke="#e8a47c" /><path className="en-draw late" pathLength="1" d="M14 34 C18 46, 38 46, 42 34" stroke="currentColor" /></g>
        <circle className="en-dot" cx="28" cy="32" r="3.2" fill="#e8a47c" />
      </g>
      <g mask="url(#en-mask)" fill="currentColor">{LETTERS.map(([c, d]) => <path key={c} className={`en-letter ${c}`} d={d} />)}</g>
    </g>
  </svg>;
}

/** Solange eingerichtet wird, hüpft der Punkt. Danach geht das Licht an. */
export function Lights({ on }: { on: boolean }) {
  return <svg className={`lights${on ? ' on' : ''}`} viewBox="0 0 56 56" aria-hidden="true">
    <defs><radialGradient id="li-glow"><stop stopColor="#e8a47c" /><stop offset=".45" stopColor="#e8a47c" stopOpacity=".4" /><stop offset="1" stopColor="#e8a47c" stopOpacity="0" /></radialGradient></defs>
    <circle className="li-glow" cx="28" cy="32" r="26" fill="url(#li-glow)" />
    <g fill="none" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round"><path className="li-roof" d="M8 30 L28 12 L48 30" /><path className="li-nest" d="M14 34 C18 46, 38 46, 42 34" /></g>
    <circle className="li-dot" cx="28" cy="32" r="3.2" />
  </svg>;
}
