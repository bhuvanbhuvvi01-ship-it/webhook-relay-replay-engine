import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { signPayload } from '../src/lib/signature.js';
import { bearer, createTestContext, register, resetState, type TestContext } from './helpers.js';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext({ INGEST_RATE_LIMIT_PER_MINUTE: '5' });
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await resetState(ctx);
});

async function createSource(token: string, slug = 'stripe') {
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/sources',
    headers: bearer(token),
    payload: { name: 'Stripe', slug },
  });
  expect(res.statusCode).toBe(201);
  return res.json().source as { id: string; slug: string; signingSecret: string; ingestUrl: string };
}

async function addDestination(token: string, sourceId: string, url = 'http://127.0.0.1:9/hook') {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/sources/${sourceId}/destinations`,
    headers: bearer(token),
    payload: { name: 'Billing', url },
  });
  expect(res.statusCode).toBe(201);
  return res.json().destination as { id: string };
}

function ingest(slug: string, body: string, headers: Record<string, string> = {}) {
  return ctx.app.inject({
    method: 'POST',
    url: `/in/${slug}`,
    headers: { 'content-type': 'application/json', ...headers },
    payload: body,
  });
}

describe('health', () => {
  it('reports database and redis connectivity', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('ok');
  });
});

describe('auth', () => {
  it('makes the first user ADMIN and later users VIEWER', async () => {
    expect((await register(ctx.app, 'first@acme.io')).role).toBe('ADMIN');
    expect((await register(ctx.app, 'second@acme.io')).role).toBe('VIEWER');
  });

  it('rejects duplicate emails and weak passwords', async () => {
    await register(ctx.app, 'a@acme.io');
    const dup = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'A@acme.io', name: 'A', password: 'Passw0rd!' },
    });
    expect(dup.statusCode).toBe(409);
    const weak = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'b@acme.io', name: 'B', password: 'short' },
    });
    expect(weak.statusCode).toBe(400);
    expect(weak.json().error.code).toBe('VALIDATION_ERROR');
  });

  it('logs in, sets an httpOnly cookie, and resolves /me from it', async () => {
    await register(ctx.app, 'a@acme.io');
    const login = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'a@acme.io', password: 'Passw0rd!' },
    });
    expect(login.statusCode).toBe(200);
    const cookie = login.cookies.find((c) => c.name === 'relay_session');
    expect(cookie?.httpOnly).toBe(true);
    const me = await ctx.app.inject({ method: 'GET', url: '/api/auth/me', cookies: { relay_session: cookie!.value } });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.email).toBe('a@acme.io');
  });

  it('rejects bad credentials and missing tokens', async () => {
    await register(ctx.app, 'a@acme.io');
    const bad = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'a@acme.io', password: 'wrong-password1' },
    });
    expect(bad.statusCode).toBe(401);
    const anon = await ctx.app.inject({ method: 'GET', url: '/api/sources' });
    expect(anon.statusCode).toBe(401);
    const forged = await ctx.app.inject({ method: 'GET', url: '/api/sources', headers: bearer('not.a.jwt') });
    expect(forged.statusCode).toBe(401);
  });
});

describe('RBAC', () => {
  it('lets viewers read but not write, and masks secrets for them', async () => {
    const admin = await register(ctx.app, 'admin@acme.io');
    const viewer = await register(ctx.app, 'viewer@acme.io');
    const source = await createSource(admin.token);
    expect(source.signingSecret).toMatch(/^whsec_[0-9a-f]{48}$/);

    const create = await ctx.app.inject({
      method: 'POST',
      url: '/api/sources',
      headers: bearer(viewer.token),
      payload: { name: 'X', slug: 'xxx' },
    });
    expect(create.statusCode).toBe(403);

    const list = await ctx.app.inject({ method: 'GET', url: '/api/sources', headers: bearer(viewer.token) });
    expect(list.statusCode).toBe(200);
    expect(list.json().data[0].signingSecret).toContain('•');
  });

  it('restricts user management to admins and protects the last admin', async () => {
    const admin = await register(ctx.app, 'admin@acme.io');
    const viewer = await register(ctx.app, 'viewer@acme.io');
    const denied = await ctx.app.inject({ method: 'GET', url: '/api/users', headers: bearer(viewer.token) });
    expect(denied.statusCode).toBe(403);

    const promote = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/users/${viewer.userId}/role`,
      headers: bearer(admin.token),
      payload: { role: 'DEVELOPER' },
    });
    expect(promote.json().user.role).toBe('DEVELOPER');

    const demoteSelf = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/users/${admin.userId}/role`,
      headers: bearer(admin.token),
      payload: { role: 'VIEWER' },
    });
    expect(demoteSelf.statusCode).toBe(400);
  });
});

describe('sources & destinations', () => {
  it('validates slugs and rejects duplicates', async () => {
    const admin = await register(ctx.app, 'admin@acme.io');
    const bad = await ctx.app.inject({
      method: 'POST',
      url: '/api/sources',
      headers: bearer(admin.token),
      payload: { name: 'Bad', slug: 'Not Valid!' },
    });
    expect(bad.statusCode).toBe(400);
    await createSource(admin.token, 'dup-slug');
    const dup = await ctx.app.inject({
      method: 'POST',
      url: '/api/sources',
      headers: bearer(admin.token),
      payload: { name: 'Dup', slug: 'dup-slug' },
    });
    expect(dup.statusCode).toBe(409);
  });

  it('returns source detail with destinations and ingest URL; rotates secrets', async () => {
    const admin = await register(ctx.app, 'admin@acme.io');
    const source = await createSource(admin.token);
    await addDestination(admin.token, source.id);
    const detail = await ctx.app.inject({ method: 'GET', url: `/api/sources/${source.id}`, headers: bearer(admin.token) });
    expect(detail.json().source.ingestUrl).toBe('http://relay.test/in/stripe');
    expect(detail.json().destinations).toHaveLength(1);

    const rotated = await ctx.app.inject({
      method: 'POST',
      url: `/api/sources/${source.id}/rotate-secret`,
      headers: bearer(admin.token),
    });
    expect(rotated.json().source.signingSecret).not.toBe(source.signingSecret);
  });

  it('lists sources with accurate destination and event counts', async () => {
    const admin = await register(ctx.app, 'admin@acme.io');
    const source = await createSource(admin.token);
    await createSource(admin.token, 'other-src');
    await addDestination(admin.token, source.id);
    await addDestination(admin.token, source.id, 'http://127.0.0.1:9/two');
    await ctx.app.inject({ method: 'POST', url: `/api/sources/${source.id}/test-event`, headers: bearer(admin.token) });
    const list = await ctx.app.inject({ method: 'GET', url: '/api/sources', headers: bearer(admin.token) });
    const bySlug = Object.fromEntries(
      (list.json().data as { slug: string; destinationCount: number; eventCount: number; lastEventAt: string | null }[]).map((s) => [s.slug, s]),
    );
    expect(bySlug.stripe).toMatchObject({ destinationCount: 2, eventCount: 1 });
    expect(bySlug.stripe!.lastEventAt).not.toBeNull();
    expect(bySlug['other-src']).toMatchObject({ destinationCount: 0, eventCount: 0, lastEventAt: null });
  });

  it('rejects private destination URLs when SSRF protection is on', async () => {
    const strict = await createTestContext({ ALLOW_PRIVATE_DESTINATIONS: 'false' });
    try {
      const admin = await register(strict.app, 'admin@acme.io');
      const src = await strict.app.inject({
        method: 'POST',
        url: '/api/sources',
        headers: bearer(admin.token),
        payload: { name: 'S', slug: 'strict-src' },
      });
      const res = await strict.app.inject({
        method: 'POST',
        url: `/api/sources/${src.json().source.id}/destinations`,
        headers: bearer(admin.token),
        payload: { name: 'Metadata', url: 'http://169.254.169.254/latest' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.message).toMatch(/private/);
    } finally {
      await strict.close();
    }
  });
});

describe('ingest', () => {
  it('rejects unsigned and badly signed requests', async () => {
    const admin = await register(ctx.app, 'admin@acme.io');
    const source = await createSource(admin.token);
    expect((await ingest(source.slug, '{}')).statusCode).toBe(401);
    const forged = await ingest(source.slug, '{}', { 'x-webhook-signature': signPayload('whsec_wrong', '{}') });
    expect(forged.statusCode).toBe(401);
    expect(forged.json().error.code).toBe('INVALID_SIGNATURE');
  });

  it('accepts signed events, stores the raw body and fans out to every destination', async () => {
    const admin = await register(ctx.app, 'admin@acme.io');
    const source = await createSource(admin.token);
    await addDestination(admin.token, source.id);
    await addDestination(admin.token, source.id, 'http://127.0.0.1:9/second');
    const body = '{ "type": "invoice.paid",  "amount": 4200 }';
    const res = await ingest(source.slug, body, {
      'x-webhook-signature': signPayload(source.signingSecret, body),
      authorization: 'Bearer provider-token',
    });
    expect(res.statusCode).toBe(202);
    expect(res.json().deliveries).toBe(2);
    expect(await ctx.queue.size()).toBe(2);

    const detail = await ctx.app.inject({ method: 'GET', url: `/api/events/${res.json().id}`, headers: bearer(admin.token) });
    expect(detail.json().event.body).toBe(body);
    expect(detail.json().event.signatureVerified).toBe(true);
    expect(detail.json().event.headers.authorization).toBeUndefined();
    expect(detail.json().deliveries).toHaveLength(2);
  });

  it('deduplicates on idempotency-key', async () => {
    const admin = await register(ctx.app, 'admin@acme.io');
    const source = await createSource(admin.token);
    const body = '{"n":1}';
    const headers = { 'x-webhook-signature': signPayload(source.signingSecret, body), 'idempotency-key': 'abc-123' };
    const first = await ingest(source.slug, body, headers);
    const second = await ingest(source.slug, body, headers);
    expect(first.statusCode).toBe(202);
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({ id: first.json().id, duplicate: true });
  });

  it('returns 404 for unknown or paused sources', async () => {
    const admin = await register(ctx.app, 'admin@acme.io');
    const source = await createSource(admin.token);
    expect((await ingest('nope', '{}')).statusCode).toBe(404);
    await ctx.app.inject({
      method: 'PATCH',
      url: `/api/sources/${source.id}`,
      headers: bearer(admin.token),
      payload: { isActive: false },
    });
    expect((await ingest(source.slug, '{}')).statusCode).toBe(404);
  });

  it('rate limits each source independently', async () => {
    const admin = await register(ctx.app, 'admin@acme.io');
    const source = await createSource(admin.token, 'limited');
    await ctx.app.inject({ method: 'PATCH', url: `/api/sources/${source.id}`, headers: bearer(admin.token), payload: { verifySignature: false } });
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) statuses.push((await ingest('limited', `{"i":${i}}`)).statusCode);
    expect(statuses.slice(0, 5).every((s) => s === 202)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
  });
});

describe('events & replay', () => {
  it('lists events with filters and pagination', async () => {
    const admin = await register(ctx.app, 'admin@acme.io');
    const source = await createSource(admin.token);
    await ctx.app.inject({ method: 'PATCH', url: `/api/sources/${source.id}`, headers: bearer(admin.token), payload: { verifySignature: false } });
    for (let i = 0; i < 3; i++) await ingest(source.slug, JSON.stringify({ order: `ord_${i}` }));
    const page = await ctx.app.inject({ method: 'GET', url: '/api/events?pageSize=2', headers: bearer(admin.token) });
    expect(page.json()).toMatchObject({ total: 3, totalPages: 2 });
    expect(page.json().data).toHaveLength(2);
    const search = await ctx.app.inject({ method: 'GET', url: '/api/events?q=ord_1', headers: bearer(admin.token) });
    expect(search.json().total).toBe(1);
    const bad = await ctx.app.inject({ method: 'GET', url: '/api/events?status=WRONG', headers: bearer(admin.token) });
    expect(bad.statusCode).toBe(400);
  });

  it('replays an event to all or selected destinations', async () => {
    const admin = await register(ctx.app, 'admin@acme.io');
    const source = await createSource(admin.token);
    const d1 = await addDestination(admin.token, source.id);
    await addDestination(admin.token, source.id, 'http://127.0.0.1:9/b');
    const sent = await ctx.app.inject({ method: 'POST', url: `/api/sources/${source.id}/test-event`, headers: bearer(admin.token) });
    expect(sent.statusCode).toBe(202);
    const eventId = sent.json().id as string;

    const all = await ctx.app.inject({ method: 'POST', url: `/api/events/${eventId}/replay`, headers: bearer(admin.token) });
    expect(all.json().replayed).toBe(2);
    const one = await ctx.app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/replay`,
      headers: bearer(admin.token),
      payload: { destinationIds: [d1.id] },
    });
    expect(one.json().replayed).toBe(1);

    const detail = await ctx.app.inject({ method: 'GET', url: `/api/events/${eventId}`, headers: bearer(admin.token) });
    const deliveries = detail.json().deliveries as { isReplay: boolean }[];
    expect(deliveries).toHaveLength(5);
    expect(deliveries.filter((d) => d.isReplay)).toHaveLength(3);
  });

  it('does not let viewers replay', async () => {
    const admin = await register(ctx.app, 'admin@acme.io');
    const viewer = await register(ctx.app, 'viewer@acme.io');
    const source = await createSource(admin.token);
    await addDestination(admin.token, source.id);
    const sent = await ctx.app.inject({ method: 'POST', url: `/api/sources/${source.id}/test-event`, headers: bearer(admin.token) });
    const res = await ctx.app.inject({ method: 'POST', url: `/api/events/${sent.json().id}/replay`, headers: bearer(viewer.token) });
    expect(res.statusCode).toBe(403);
  });
});

describe('management API rate limit', () => {
  it('returns 429 once a client exceeds RATE_LIMIT_PER_MINUTE', async () => {
    const limited = await createTestContext({ RATE_LIMIT_PER_MINUTE: '3' });
    try {
      const admin = await register(limited.app, 'admin@acme.io');
      const codes: number[] = [];
      for (let i = 0; i < 5; i++) {
        codes.push((await limited.app.inject({ method: 'GET', url: '/api/sources', headers: bearer(admin.token) })).statusCode);
      }
      expect(codes.at(-1)).toBe(429);
    } finally {
      await limited.close();
    }
  });
});

describe('stats', () => {
  it('returns totals and a 24-point hourly series', async () => {
    const admin = await register(ctx.app, 'admin@acme.io');
    const res = await ctx.app.inject({ method: 'GET', url: '/api/stats', headers: bearer(admin.token) });
    expect(res.statusCode).toBe(200);
    expect(res.json().series).toHaveLength(24);
    expect(res.json().totals).toHaveProperty('queueDepth', 0);
  });
});
