import type { IncomingMessage, Server } from 'node:http';
import { type WebSocket, WebSocketServer } from 'ws';
import type { ClientMessage, NidoUser, ServerEvent } from '@nido/shared';
import type { Auth, Who } from '../core/auth.ts';
import { cookieName, cookieOf, isRemote, isSecure } from './http.ts';
import type { Hub } from '../home/hub.ts';
import type { Link } from '../network/link.ts';
import { HttpError, cleanIp, errText } from '../core/util.ts';

interface Client { ws: WebSocket; sessionId: string; remote: boolean; ip: string; alive: boolean; refresh?: NodeJS.Timeout; count: number; since: number }

/** Live-Verbindung: jede Änderung ist sofort auf allen Geräten, und jeder bekommt nur, was er sehen darf */
export class Live {
  private clients = new Set<Client>(); private hub: Hub; private auth: Auth; private timer: NodeJS.Timeout;
  private wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

  private link: Link;
  constructor(hub: Hub, link: Link) {
    this.link = link;
    this.hub = hub; this.auth = hub.auth;
    hub.subscribe((ev, device) => {
      for (const c of this.clients) {
        const u = this.auth.bySessionId(c.sessionId);
        if (!u) continue;
        if (ev.type === 'device') { if (device && hub.canSee(u, device)) this.send(c, { type: 'device', data: hub.view(u, device) }); }
        else if (ev.type === 'device-removed') { if (device && hub.canSee(u, device)) this.send(c, ev); }
        else if (ev.type === 'notification' || ev.type === 'photo-progress') { if (u.role === 'admin' || u.role === 'member') this.send(c, ev); }
        else if (ev.type === 'changed') {
          if (['plugins', 'storage', 'backup', 'ai'].includes(ev.what)) { if (u.role === 'admin') this.send(c, ev); }
          else if (['photos', 'albums'].includes(ev.what)) { if (u.role !== 'guest') this.send(c, ev); }
          // Räume, Szenen, Benutzer …: frischer Gesamtstand, gebündelt
          else c.refresh ??= setTimeout(() => { c.refresh = undefined; const now = this.auth.bySessionId(c.sessionId); if (now) this.send(c, { type: 'snapshot', data: hub.snapshot(now) }); }, 60);
        }
      }
    });
    this.auth.onRevoke = (ids) => { for (const c of this.clients) if (ids.includes(c.sessionId)) this.bye(c, 'Dieses Gerät wurde abgemeldet'); };
    this.timer = setInterval(() => {
      for (const c of this.clients) {
        if (!this.auth.bySessionId(c.sessionId)) { this.bye(c, 'Der Zugang ist abgelaufen'); continue; }
        if (!c.alive) { c.ws.terminate(); continue; }
        c.alive = false; c.ws.ping();
      }
    }, 30000);
  }
  attach(server: Server) {
    server.on('upgrade', (req, socket, head) => {
      socket.on('error', () => {});
      if (new URL(req.url || '/', 'http://nido').pathname !== '/ws') { socket.destroy(); return; }
      if (req.headers.authorization) { if (this.link.trusted(req)) this.wss.handleUpgrade(req, socket, head, (ws) => this.link.feed(ws)); else socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); return; }
      this.wss.handleUpgrade(req, socket, head, (ws) => this.open(ws, req));
    });
  }
  private send(c: Client, ev: ServerEvent) { if (c.ws.readyState === c.ws.OPEN) c.ws.send(JSON.stringify(ev)); }
  private bye(c: Client, reason: string) { this.send(c, { type: 'bye', reason }); this.clients.delete(c); c.ws.close(4001); }

  private open(ws: WebSocket, req: IncomingMessage) {
    let c: Client | null = null;
    const late = setTimeout(() => ws.close(4000), 8000);
    ws.on('error', () => {});
    ws.on('close', () => { clearTimeout(late); if (c) { clearTimeout(c.refresh); this.clients.delete(c); } });
    ws.on('pong', () => { if (c) c.alive = true; });
    ws.on('message', async (raw) => {
      let m: ClientMessage;
      try { m = JSON.parse(String(raw)) as ClientMessage; } catch { ws.close(4000); return; }
      if (!c) {
        if (m?.type !== 'auth') { ws.close(4000); return; }
        // Cookie-Anmeldung nur von der eigenen Seite, sonst könnte jede Webseite mitlesen
        const own = (req.headers.origin || '').replace(/^https?:\/\//, '') === req.headers.host;
        const token = typeof m.token === 'string' ? m.token : own ? cookieOf(req, cookieName(isSecure(req))) : '', s = token ? this.auth.byToken(token) : null;
        if (!s) { ws.send(JSON.stringify({ type: 'bye', reason: 'Bitte neu anmelden' } satisfies ServerEvent)); ws.close(4001); return; }
        clearTimeout(late);
        c = { ws, sessionId: s.sessionId, remote: isRemote(req), ip: cleanIp(req.socket.remoteAddress), alive: true, count: 0, since: Date.now() };
        this.clients.add(c);
        this.send(c, { type: 'snapshot', data: this.hub.snapshot(s.user) });
        return;
      }
      if (m.type !== 'command' && m.type !== 'scene') return;
      const me = c, id = String(m.id).slice(0, 40);
      const result = (ok: boolean, error?: string, needsPin?: boolean) => this.send(me, { type: 'result', id, ok, error, needsPin });
      if (Date.now() - me.since > 10000) { me.since = Date.now(); me.count = 0; }
      if (++me.count > 200) { result(false, 'Zu viele Befehle auf einmal'); return; }
      const user: NidoUser | null = this.auth.bySessionId(me.sessionId);
      if (!user) { this.bye(me, 'Bitte neu anmelden'); return; }
      const who: Who = { user, sessionId: me.sessionId, remote: me.remote, ip: me.ip };
      try {
        if (m.type === 'scene') await this.hub.runScene(String(m.sceneId), who);
        else await this.hub.command(who, String(m.deviceId), m.command, typeof m.pin === 'string' ? m.pin : undefined);
        result(true);
      } catch (e) {
        const known = e instanceof HttpError;
        if (!known) console.error('Befehl:', e);
        result(false, known ? errText(e) : 'Da ist im Server etwas schiefgelaufen', known && e.needsPin);
      }
    });
  }
  close() { clearInterval(this.timer); for (const c of this.clients) c.ws.terminate(); this.wss.close(); }
}
