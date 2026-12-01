import { describe, expect, it } from 'vitest';
import { handleRequest, type Env } from '../../workers/src/index';
import { chromeChunks, concat, fixture } from '../helpers';
import { FakeGemini } from './fakes';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

class MemoryR2 {
  objects = new Map<string, { bytes: Uint8Array; contentType?: string; custom?: Record<string, string> }>();
  async put(key: string, bytes: Uint8Array, opts?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> }) {
    this.objects.set(key, { bytes, contentType: opts?.httpMetadata?.contentType, custom: opts?.customMetadata });
  }
  async get(key: string) {
    const o = this.objects.get(key);
    if (!o) return null;
    return {
      body: new Blob([o.bytes as Uint8Array<ArrayBuffer>]).stream(),
      httpEtag: '"etag"',
      arrayBuffer: async () => o.bytes.slice().buffer,
      writeHttpMetadata: (h: Headers) => o.contentType && h.set('content-type', o.contentType),
    };
  }
}

function setup(gemini = new FakeGemini({ accepts: ['audio/webm', 'audio/ogg'] })) {
  const r2 = new MemoryR2();
  const env = { MEDIA: r2, GEMINI_API_KEY: 'k', GEMINI_MODEL: 'test-model', SPIKE_TOKEN: 'secret' } as unknown as Env;
  let id = 0;
  const deps = { gemini: () => gemini, uuid: () => `id${++id}` };
  const call = (path: string, init: RequestInit = {}, token: string | null = 'secret') =>
    handleRequest(
      new Request(`https://w.test${path}`, { ...init, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.headers as object) } }),
      env,
      deps,
    );
  return { r2, gemini, call };
}

describe('spike Worker routes', () => {
  it('rejects requests without the spike token', async () => {
    const { call } = setup();
    expect((await call('/spike/upload', { method: 'POST', body: 'x' }, null)).status).toBe(401);
    const res = await call('/spike/upload', { method: 'POST', body: 'x' }, 'wrong');
    expect(res.status).toBe(401);
    expect((await json(res)).error.code).toBe('UNAUTHORIZED');
  });

  it('sniffs the container instead of trusting Content-Type', async () => {
    const { call, r2 } = setup();
    const res = await call('/spike/upload?source=whatsapp', {
      method: 'POST',
      body: fixture('whatsapp-like.ogg'),
      headers: { 'content-type': 'application/octet-stream' },
    });
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json).toMatchObject({ key: 'spike/id1.ogg', container: 'ogg', mimeType: 'audio/ogg', clientMime: 'application/octet-stream' });
    expect(r2.objects.get('spike/id1.ogg')!.custom).toMatchObject({ source: 'whatsapp' });
  });

  it('refuses non-audio bodies with 415', async () => {
    const { call } = setup();
    const res = await call('/spike/upload', { method: 'POST', body: 'hello' });
    expect(res.status).toBe(415);
    expect((await json(res)).error.code).toBe('UNSUPPORTED_MEDIA');
  });

  it('runs upload -> extract -> media playback end to end', async () => {
    const { call, gemini } = setup();
    const up = await await json(call('/spike/upload', { method: 'POST', body: concat(chromeChunks()) }));
    const ex = await call('/spike/extract', { method: 'POST', body: JSON.stringify({ key: up.key }) });
    expect(ex.status).toBe(200);
    const body = await json(ex);
    expect(body.attempts[0]).toMatchObject({ mimeType: 'audio/webm', outcome: 'ok', geminiFileDeleted: true });
    expect(gemini.files.size).toBe(0);

    const media = await handleRequestWithQueryToken(call, `/spike/media/${encodeURIComponent(up.key)}?token=secret`);
    expect(media.status).toBe(200);
    expect(media.headers.get('content-type')).toBe('audio/webm');
    expect((await media.arrayBuffer()).byteLength).toBe(up.bytes);

    const list = await await json(call('/spike/gemini-files'));
    expect(list.count).toBe(0);
  });

  it('wraps pipeline failures in the error envelope with the attempt log', async () => {
    const { call } = setup(new FakeGemini({ accepts: [] }));
    const up = await await json(call('/spike/upload', { method: 'POST', body: concat(chromeChunks()) }));
    const ex = await call('/spike/extract', { method: 'POST', body: JSON.stringify({ key: up.key }) });
    expect(ex.status).toBe(415);
    const body = await json(ex);
    expect(body.error.code).toBe('UNSUPPORTED_MEDIA');
    expect(body.error.details.spike.attempts).toHaveLength(2);
  });

  it('validates extract input', async () => {
    const { call } = setup();
    expect((await call('/spike/extract', { method: 'POST', body: '{' })).status).toBe(400);
    expect((await call('/spike/extract', { method: 'POST', body: JSON.stringify({ key: '../etc' }) })).status).toBe(400);
    expect((await call('/spike/extract', { method: 'POST', body: JSON.stringify({ key: 'spike/missing' }) })).status).toBe(404);
  });
});

/** <audio> tags cannot send headers, so media GET also takes ?token=. */
function handleRequestWithQueryToken(call: ReturnType<typeof setup>['call'], path: string) {
  return call(path, {}, null);
}
