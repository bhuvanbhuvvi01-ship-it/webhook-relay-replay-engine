import { createServer } from 'node:http';

/**
 * Demo downstream service used by docker-compose and the seed data.
 *
 *   POST /ok                  → 200
 *   POST /flaky?fail_rate=0.5 → 503 with the given probability, else 200
 *   POST /slow?ms=3000        → 200 after a delay
 *   POST /fail                → 500
 *   POST /reject              → 422 (permanent failure, no retry)
 */
const port = Number(process.env.RECEIVER_PORT ?? 4100);

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://receiver');
  const chunks: Buffer[] = [];
  req.on('data', (c: Buffer) => chunks.push(c));
  req.on('end', () => {
    const bytes = Buffer.concat(chunks).length;
    const reply = (status: number, body: Record<string, unknown>) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ...body, path: url.pathname, bytes }));
    };
    console.log(
      JSON.stringify({
        time: new Date().toISOString(),
        method: req.method,
        path: url.pathname,
        event: req.headers['x-relay-event-id'],
        attempt: req.headers['x-relay-attempt'],
        bytes,
      }),
    );
    switch (url.pathname) {
      case '/health':
      case '/ok':
        return reply(200, { received: true });
      case '/flaky': {
        const rate = Math.min(1, Math.max(0, Number(url.searchParams.get('fail_rate') ?? 0.5)));
        return Math.random() < rate ? reply(503, { error: 'temporarily unavailable' }) : reply(200, { received: true });
      }
      case '/slow': {
        const ms = Math.min(30000, Number(url.searchParams.get('ms') ?? 3000));
        setTimeout(() => reply(200, { received: true, delayedMs: ms }), ms);
        return;
      }
      case '/fail':
        return reply(500, { error: 'internal error' });
      case '/reject':
        return reply(422, { error: 'payload rejected' });
      default:
        return reply(404, { error: 'not found' });
    }
  });
});

server.listen(port, () => console.log(`demo receiver listening on :${port}`));
