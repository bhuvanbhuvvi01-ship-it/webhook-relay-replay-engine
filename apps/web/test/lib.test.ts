import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api, UNAUTHORIZED_EVENT } from '@/lib/api';
import { formatNumber, prettyBody, timeAgo } from '@/lib/format';

describe('format helpers', () => {
  it('renders relative times in both directions', () => {
    const now = Date.now();
    expect(timeAgo(new Date(now - 5_000).toISOString())).toBe('5s ago');
    expect(timeAgo(new Date(now - 3 * 3_600_000).toISOString())).toBe('3h ago');
    expect(timeAgo(new Date(now + 2 * 60_000 + 500).toISOString())).toBe('in 2m');
    expect(timeAgo(null)).toBe('—');
  });

  it('pretty-prints JSON and leaves other payloads untouched', () => {
    expect(prettyBody('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(prettyBody('a=1&b=2')).toBe('a=1&b=2');
  });

  it('formats missing numbers as a dash', () => {
    expect(formatNumber(undefined)).toBe('—');
    expect(formatNumber(1234)).toMatch(/1.?234/);
  });
});

describe('api client', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends JSON bodies to the same-origin proxy', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(api('/sources', { method: 'POST', json: { name: 'x' } })).resolves.toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/sources');
    expect(init.body).toBe('{"name":"x"}');
    expect(init.headers['content-type']).toBe('application/json');
  });

  it('surfaces the first validation issue as the error message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ error: { code: 'VALIDATION_ERROR', message: 'Request validation failed', details: [{ path: 'slug', message: 'Too short' }] } }),
          { status: 400 },
        ),
      ),
    );
    const err = await api('/sources').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).message).toBe('slug: Too short');
    expect((err as ApiError).status).toBe(400);
  });

  it('announces expired sessions so the app can redirect to login', async () => {
    const listener = vi.fn();
    const target = new EventTarget();
    target.addEventListener(UNAUTHORIZED_EVENT, listener);
    vi.stubGlobal('window', target);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 401 })));
    await expect(api('/events')).rejects.toMatchObject({ status: 401 });
    expect(listener).toHaveBeenCalledOnce();
  });

  it('returns undefined for 204 responses', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    await expect(api('/sources/x', { method: 'DELETE' })).resolves.toBeUndefined();
  });
});
