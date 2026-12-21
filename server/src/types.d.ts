declare module 'multicast-dns' {
  interface Question { name: string; type: string }
  interface Answer { name: string; type: string; ttl?: number; data: unknown }
  interface Mdns {
    on(ev: 'query', fn: (q: { questions: Question[] }) => void): void;
    on(ev: 'error', fn: (e: Error) => void): void;
    on(ev: 'response', fn: (r: { answers: Answer[]; additionals?: Answer[] }) => void): void;
    query(q: { questions: Question[] }): void;
    respond(r: { answers: Answer[]; additionals?: Answer[] }): void;
    destroy(): void;
  }
  export default function mdns(opts?: { reuseAddr?: boolean }): Mdns;
}
declare module 'heic-convert' {
  export default function convert(o: { buffer: Uint8Array; format: 'JPEG' | 'PNG'; quality?: number }): Promise<ArrayBuffer>;
}
