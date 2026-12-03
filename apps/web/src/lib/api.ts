export type Role = 'ADMIN' | 'DEVELOPER' | 'VIEWER';
export type EventStatus = 'RECEIVED' | 'DELIVERED' | 'PARTIAL' | 'FAILED';
export type DeliveryStatus = 'PENDING' | 'IN_FLIGHT' | 'SUCCEEDED' | 'DEAD';

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  createdAt: string;
}

export interface Source {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  signingSecret: string;
  signatureHeader: string;
  verifySignature: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  ingestUrl: string;
  destinationCount?: number;
  eventCount?: number;
  lastEventAt?: string | null;
}

export interface Destination {
  id: string;
  sourceId: string;
  name: string;
  url: string;
  signingSecret: string;
  maxAttempts: number;
  timeoutMs: number;
  isActive: boolean;
  createdAt: string;
}

export interface EventSummary {
  id: string;
  sourceId: string;
  sourceName: string;
  sourceSlug: string;
  method: string;
  contentType: string | null;
  signatureVerified: boolean;
  status: EventStatus;
  receivedAt: string;
}

export interface Attempt {
  id: string;
  attemptNumber: number;
  responseStatus: number | null;
  responseBody: string | null;
  error: string | null;
  durationMs: number;
  createdAt: string;
}

export interface DeliveryDetail {
  id: string;
  destinationId: string;
  destinationName: string;
  destinationUrl: string;
  status: DeliveryStatus;
  attemptCount: number;
  maxAttempts: number;
  nextAttemptAt: string | null;
  lastError: string | null;
  isReplay: boolean;
  createdAt: string;
  completedAt: string | null;
  attempts: Attempt[];
}

export interface EventDetail {
  event: {
    id: string;
    method: string;
    headers: Record<string, string>;
    body: string;
    contentType: string | null;
    signatureVerified: boolean;
    idempotencyKey: string | null;
    status: EventStatus;
    receivedAt: string;
    source: { id: string; name: string; slug: string };
  };
  deliveries: DeliveryDetail[];
}

export interface DeliveryRow {
  id: string;
  eventId: string;
  status: DeliveryStatus;
  attemptCount: number;
  maxAttempts: number;
  lastError: string | null;
  isReplay: boolean;
  createdAt: string;
  completedAt: string | null;
  destinationName: string;
  destinationUrl: string;
  sourceName: string;
}

export interface Paged<T> {
  data: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface Stats {
  totals: {
    events24h: number;
    delivered24h: number;
    failed24h: number;
    pending: number;
    dead: number;
    sources: number;
    destinations: number;
    avgLatencyMs: number | null;
    successRate: number | null;
    queueDepth: number;
  };
  series: { hour: string; received: number; succeeded: number; dead: number }[];
}

/** Dispatched on window whenever an API call reports an expired or missing session. */
export const UNAUTHORIZED_EVENT = 'relay:unauthorized';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: { path: string; message: string }[],
  ) {
    super(message);
  }
}

/** Fetch wrapper for the same-origin /api proxy; the session rides in an httpOnly cookie. */
export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  const res = await fetch(`/api${path}`, {
    ...rest,
    credentials: 'same-origin',
    headers: { ...(json !== undefined ? { 'content-type': 'application/json' } : {}), ...rest.headers },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => ({}))) as {
    error?: { code: string; message: string; details?: { path: string; message: string }[] };
  };
  if (!res.ok) {
    const err = data.error ?? { code: 'HTTP_ERROR', message: `Request failed (${res.status})` };
    const detail = 'details' in err ? err.details?.[0] : undefined;
    const message = detail ? `${detail.path ? `${detail.path}: ` : ''}${detail.message}` : err.message;
    if (res.status === 401 && typeof window !== 'undefined' && !path.startsWith('/auth/')) {
      // AuthProvider listens for this and sends the user to the login page.
      window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    }
    throw new ApiError(res.status, err.code, message, 'details' in err ? err.details : undefined);
  }
  return data as T;
}
