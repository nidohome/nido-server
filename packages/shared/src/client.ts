import type { ClientMessage, DeviceCommand, HomeInfo, NidoUser, ServerEvent } from './index.ts';

/**
 * Verbindung zum eigenen Nido Server.
 * - Im Browser (vom Server ausgeliefert): Anmeldung steckt in einem HttpOnly-Cookie, das JavaScript nie sieht.
 * - In der installierten App (Capacitor/Electron) oder bei fremder Adresse: eigener Zugangsschlüssel.
 */
export class NidoError extends Error {
  status: number; needsPin: boolean;
  constructor(message: string, status = 0, needsPin = false) { super(message); this.status = status; this.needsPin = needsPin; }
}

const KEY = 'nido.connection';
interface Saved { base: string; token: string }

type Listener = (ev: ServerEvent) => void;

export class NidoClient {
  base = '';
  token = '';
  online = false;
  /** Sprache dieses Geräts, der Server antwortet dann mit Fehlern in dieser Sprache */
  lang = '';
  private ws: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private stateListeners = new Set<(online: boolean) => void>();
  private waiting = new Map<string, { ok: () => void; fail: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private retry = 1000;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;
  private seq = 0;

  constructor() {
    try {
      const s = JSON.parse(localStorage.getItem(KEY) || 'null') as Saved | null;
      if (s) { this.base = s.base; this.token = s.token; }
    } catch {}
  }

  /** Gleiche Adresse wie die Seite → Cookie-Anmeldung */
  get sameOrigin() { return !this.base || this.base === location.origin; }

  setServer(base: string) { this.base = base.replace(/\/+$/, ''); this.save(); }
  private save() {
    try { localStorage.setItem(KEY, JSON.stringify({ base: this.base, token: this.sameOrigin ? '' : this.token })); } catch {}
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    const h: Record<string, string> = { 'X-Nido': '1', ...(this.lang ? { 'X-Nido-Lang': this.lang } : {}), ...extra };
    if (!this.sameOrigin && this.token) h.Authorization = `Bearer ${this.token}`;
    return h;
  }

  /** Große Datei schicken und dabei den Fortschritt melden, das kann fetch nicht */
  upload(path: string, file: Blob, onProgress: (sent: number) => void, signal?: AbortSignal): Promise<void> {
    return new Promise((ok, fail) => {
      const x = new XMLHttpRequest(); x.open('PUT', this.base + path); x.withCredentials = this.sameOrigin;
      for (const [k, v] of Object.entries(this.headers({ 'Content-Type': 'application/octet-stream' }))) x.setRequestHeader(k, v);
      x.upload.onprogress = (e) => onProgress(e.loaded);
      x.onload = () => { let error = ''; try { error = JSON.parse(x.responseText).error; } catch {} if (x.status === 200) ok(); else fail(new NidoError(error || 'Das hat nicht geklappt', x.status)); };
      x.onerror = () => fail(new NidoError('Die Verbindung ist abgebrochen', 0)); x.onabort = () => fail(new NidoError('Angehalten', 0));
      signal?.addEventListener('abort', () => x.abort()); x.send(file);
    });
  }
  async raw(path: string, init: RequestInit = {}): Promise<Response> {
    let res: Response;
    try {
      res = await fetch(this.base + path, {
        ...init,
        headers: this.headers(init.headers as Record<string, string>),
        credentials: this.sameOrigin ? 'same-origin' : 'omit'
      });
    } catch { throw new NidoError('Nido Server nicht erreichbar'); }
    if (!res.ok) {
      let msg = `Fehler ${res.status}`, pin = false;
      try { const j = await res.json(); msg = j.error || msg; pin = Boolean(j.needsPin); } catch {}
      throw new NidoError(msg, res.status, pin);
    }
    return res;
  }

  async call<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.raw(path, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return (await res.json()) as T;
  }
  get<T>(p: string) { return this.call<T>('GET', p); }
  post<T = { ok: boolean }>(p: string, b: unknown = {}) { return this.call<T>('POST', p, b); }
  patch<T = { ok: boolean }>(p: string, b: unknown) { return this.call<T>('PATCH', p, b); }
  del<T = { ok: boolean }>(p: string, b?: unknown) { return this.call<T>('DELETE', p, b); }

  info() { return this.get<HomeInfo>('/api/info'); }

  private deviceName() {
    const ua = navigator.userAgent;
    const sys = /iPad/.test(ua) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows-PC' : 'Gerät';
    const br = /Electron/.test(ua) ? 'Nido Desktop' : /Edg/.test(ua) ? 'Edge' : /OPR/.test(ua) ? 'Opera' : /Chrome/.test(ua) ? 'Chrome' : /Firefox/.test(ua) ? 'Firefox' : 'Safari';
    return `${sys} · ${br}`;
  }
  private adopt(r: { token?: string; user: NidoUser }) { this.token = r.token || ''; this.save(); return r.user; }
  private authBody(extra: object) { return { ...extra, deviceName: this.deviceName(), wantToken: !this.sameOrigin }; }

  async setup(b: { name: string; password: string; pin?: string; homeName: string; city?: string; lat?: number; lon?: number }) {
    return this.adopt(await this.post('/api/setup', this.authBody(b)));
  }
  async login(name: string, password: string) { return this.adopt(await this.post('/api/login', this.authBody({ name, password }))); }
  async claim(code: string) { return this.adopt(await this.post('/api/pair/claim', this.authBody({ code }))); }
  async logout() { try { await this.post('/api/logout'); } finally { this.token = ''; this.save(); this.disconnect(); } }

  // ---- Live-Verbindung ----
  on(fn: Listener) { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  onState(fn: (online: boolean) => void) { this.stateListeners.add(fn); return () => { this.stateListeners.delete(fn); }; }
  private setOnline(v: boolean) { if (this.online !== v) { this.online = v; this.stateListeners.forEach((f) => f(v)); } }

  connect() { this.stopped = false; if (!this.ws) this.open(); }
  disconnect() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const ws = this.ws; this.ws = null; ws?.close();
    this.setOnline(false);
  }
  private open() {
    const ws = new WebSocket((this.base || location.origin).replace(/^http/, 'ws') + '/ws');
    this.ws = ws;
    // Der Schlüssel geht in der ersten Nachricht raus, nie in der Adresse (Adressen landen in Protokollen)
    ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token: this.sameOrigin ? undefined : this.token } satisfies ClientMessage));
    ws.onmessage = (e) => {
      let ev: ServerEvent;
      try { ev = JSON.parse(String(e.data)); } catch { return; }
      if (ev.type === 'snapshot') { this.retry = 1000; this.setOnline(true); }
      if (ev.type === 'result') {
        const w = this.waiting.get(ev.id);
        if (w) { this.waiting.delete(ev.id); clearTimeout(w.timer); if (ev.ok) w.ok(); else w.fail(new NidoError(ev.error || 'Fehlgeschlagen', 0, ev.needsPin)); }
        return;
      }
      if (ev.type === 'bye') this.stopped = true;
      this.listeners.forEach((f) => f(ev));
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null; this.setOnline(false);
      for (const w of this.waiting.values()) { clearTimeout(w.timer); w.fail(new NidoError('Verbindung getrennt')); }
      this.waiting.clear();
      if (!this.stopped) { this.timer = setTimeout(() => this.open(), this.retry); this.retry = Math.min(this.retry * 1.8, 20000); }
    };
  }
  private ask(msg: { type: 'command'; deviceId: string; command: DeviceCommand; pin?: string } | { type: 'scene'; sceneId: string }) {
    return new Promise<void>((ok, fail) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.online) return fail(new NidoError('Keine Verbindung zum Nido Server'));
      const id = String(++this.seq);
      const timer = setTimeout(() => { this.waiting.delete(id); fail(new NidoError('Keine Antwort vom Server')); }, 20000);
      this.waiting.set(id, { ok, fail, timer });
      this.ws.send(JSON.stringify({ ...msg, id }));
    });
  }
  command(deviceId: string, command: DeviceCommand, pin?: string) { return this.ask({ type: 'command', deviceId, command, pin }); }
  scene(sceneId: string) { return this.ask({ type: 'scene', sceneId }); }

  /** Adresse für <img>/<video>. Fremde Adresse: kurzlebiger, nur lesender Medien-Schlüssel statt Zugangsschlüssel. */
  private mediaKey = ''; private mediaKeyUntil = 0;
  async ensureMediaKey() {
    if (this.sameOrigin || Date.now() < this.mediaKeyUntil - 600000) return;
    const r = await this.post<{ key: string; until: number }>('/api/media-key');
    this.mediaKey = r.key; this.mediaKeyUntil = r.until;
  }
  url(path: string) {
    if (this.sameOrigin) return path;
    return `${this.base}${path}${path.includes('?') ? '&' : '?'}mk=${encodeURIComponent(this.mediaKey)}`;
  }
}

export const nido = new NidoClient();
