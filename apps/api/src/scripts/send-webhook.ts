/**
 * Sends a correctly signed webhook to a source, like a real provider would.
 *
 *   npm run send-webhook -- <source-slug> <signing-secret> [json-payload]
 *   (set SIGNATURE_HEADER if the source uses a custom signature header)
 */
import { signPayload } from '../lib/signature.js';

const [slug, secret, payloadArg] = process.argv.slice(2);
if (!slug || !secret) {
  console.error('Usage: npm run send-webhook -- <source-slug> <signing-secret> [json-payload]');
  process.exit(1);
}

const base = process.env.PUBLIC_INGEST_BASE_URL ?? 'http://localhost:4000';
const body =
  payloadArg ??
  JSON.stringify({ type: 'invoice.paid', id: `evt_${Date.now()}`, data: { amount: 4200, currency: 'usd' } });

const res = await fetch(`${base.replace(/\/$/, '')}/in/${slug}`, {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    [process.env.SIGNATURE_HEADER ?? 'x-webhook-signature']: signPayload(secret, body),
    'idempotency-key': `cli-${Date.now()}`,
  },
  body,
});
console.log(res.status, await res.text());
