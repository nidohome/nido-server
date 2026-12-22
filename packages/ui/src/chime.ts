/**
 * Der Klang zum Auftritt (entrance.tsx), aus einzelnen Tönen gebaut. Keine Audiodatei, geht also auch ohne Netz.
 * Die Zeiten sind die der Animation: Dach 0 bis 0,7 s, Punkt 0,5 s, Nest 0,75 s, Name gleitet ab 1,35 s heraus, Punkt hüpft ab 2,35 s.
 */
const D3 = 146.83, A3 = 220, D4 = 293.66, FIS4 = 369.99, A4 = 440, D5 = 587.33, E5 = 659.26, FIS5 = 739.99, A5 = 880;
/** So lange klingt es nach */
export const CHIME_SEC = 5;

/** Immer dasselbe Rauschen, damit es jedes Mal gleich klingt */
function noise(ctx: BaseAudioContext, sec: number, channels: number, shape: (x: number) => number) {
  const n = Math.round(sec * ctx.sampleRate), buf = ctx.createBuffer(channels, n, ctx.sampleRate); let seed = 7;
  for (let c = 0; c < channels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < n; i++) { seed = (seed * 16807) % 2147483647; d[i] = (seed / 1073741823.5 - 1) * shape(i / n); } }
  return buf;
}

/** Setzt alle Töne ab dem Zeitpunkt `at`. Zurück kommt der Regler für die Lautstärke. */
export function score(ctx: BaseAudioContext, at: number): GainNode {
  const out = ctx.createGain(), dry = ctx.createGain(), room = ctx.createConvolver(), wet = ctx.createGain(), soft = ctx.createBiquadFilter();
  out.gain.value = 1.15; wet.gain.value = 0.5; soft.type = 'lowpass'; soft.frequency.value = 6500;
  room.buffer = noise(ctx, 2.4, 2, (x) => (1 - x) ** 3.2);
  dry.connect(soft); dry.connect(room).connect(wet).connect(soft); soft.connect(out).connect(ctx.destination);

  const place = (pan: number) => { const p = ctx.createStereoPanner(); p.pan.value = pan; p.connect(dry); return p; };
  /** Gezupft, warm, wie ein Daumenklavier */
  const pluck = (t: number, f: number, vol: number, pan = 0, len = 1.6) => {
    const to = place(pan);
    for (const [ratio, part, decay] of [[1, 1, 1], [2, 0.22, 0.6], [3.98, 0.09, 0.22]]) {
      const o = ctx.createOscillator(), g = ctx.createGain(), s = at + t, e = s + len * decay;
      o.frequency.value = f * ratio; g.gain.setValueAtTime(0, s); g.gain.linearRampToValueAtTime(vol * part, s + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, e);
      o.connect(g).connect(to); o.start(s); o.stop(e + 0.02);
    }
  };
  /** Weicher Teppich unter dem Namen */
  const pad = (t: number, f: number, vol: number, pan: number) => {
    const to = place(pan), g = ctx.createGain(), s = at + t;
    g.gain.setValueAtTime(0, s); g.gain.linearRampToValueAtTime(vol, s + 0.75); g.gain.setValueAtTime(vol, s + 1.1); g.gain.exponentialRampToValueAtTime(0.0001, s + 3.1);
    for (const cents of [-5, 5]) { const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = f; o.detune.value = cents; o.connect(g); o.start(s); o.stop(s + 3.15); }
    g.connect(to);
  };
  /** Luftzug, der mit einer Bewegung von links nach rechts zieht */
  const air = (t: number, len: number, vol: number, low: number, high: number, from: number, to: number) => {
    const n = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain(), p = ctx.createStereoPanner(), s = at + t;
    n.buffer = noise(ctx, len, 1, () => 1); f.type = 'bandpass'; f.Q.value = 0.9;
    f.frequency.setValueAtTime(low, s); f.frequency.exponentialRampToValueAtTime(high, s + len * 0.5); f.frequency.exponentialRampToValueAtTime(low, s + len);
    g.gain.setValueAtTime(0, s); g.gain.linearRampToValueAtTime(vol, s + len * 0.45); g.gain.linearRampToValueAtTime(0, s + len);
    p.pan.setValueAtTime(from, s); p.pan.linearRampToValueAtTime(to, s + len);
    n.connect(f).connect(g).connect(p).connect(dry); n.start(s);
  };

  // Dach: hinauf zum First und wieder hinunter
  air(0, 0.7, 0.05, 500, 1500, -0.5, 0.5); pluck(0.02, D4, 0.2, -0.4); pluck(0.33, A4, 0.24, 0); pluck(0.6, FIS4, 0.16, 0.4);
  // Punkt springt auf, darunter schließt sich das Nest
  pluck(0.68, D5, 0.2, 0, 1.2); pluck(0.95, A3, 0.26, 0, 2); pluck(1.18, D3, 0.3, 0, 2.6);
  // Das Zeichen rückt zur Seite, der Name öffnet den Akkord
  air(1.35, 0.95, 0.09, 380, 1900, -0.6, 0.6);
  pad(1.35, D3, 0.075, 0); pad(1.42, A3, 0.055, -0.4); pad(1.49, FIS4, 0.04, 0.4); pad(1.56, E5, 0.016, 0.1);
  pluck(1.72, A4, 0.1, -0.2); pluck(1.84, D5, 0.1, 0.05); pluck(1.96, E5, 0.1, 0.3); pluck(2.08, FIS5, 0.11, 0.5);
  // Der Punkt hüpft einmal und landet
  pluck(2.52, A5, 0.13, -0.3, 1.1); pluck(2.72, D5, 0.17, -0.3, 2.2); pluck(2.72, D3, 0.2, 0, 2.4);
  return out;
}

/** Ein bereiter Ton: starten, vorzeitig ausblenden */
export interface Chime { start: () => void; stop: () => void }
/**
 * Browser erlauben Ton oft erst, wenn man die Seite angetippt hat. Dann kommt hier null zurück und der Auftritt bleibt still.
 * In den Apps und nach einem Tipp geht es immer.
 */
export async function readyChime(): Promise<Chime | null> {
  if (typeof AudioContext === 'undefined') return null;
  let ctx: AudioContext;
  try { ctx = new AudioContext(); } catch { return null; }
  const close = () => { if (ctx.state !== 'closed') void ctx.close(); };
  if (ctx.state !== 'running') await Promise.race([ctx.resume().catch(() => {}), new Promise((r) => setTimeout(r, 300))]);
  if ((ctx.state as string) !== 'running') { close(); return null; }
  let out: GainNode | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  return {
    start: () => { out = score(ctx, ctx.currentTime + 0.03); timer = setTimeout(close, (CHIME_SEC + 0.5) * 1000); },
    stop: () => { if (timer) clearTimeout(timer); if (out && ctx.state === 'running') out.gain.setTargetAtTime(0, ctx.currentTime, 0.08); setTimeout(close, 500); }
  };
}
