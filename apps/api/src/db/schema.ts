import { relations } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { newId } from '../lib/ids.js';

export const roleEnum = pgEnum('role', ['ADMIN', 'DEVELOPER', 'VIEWER']);
export const eventStatusEnum = pgEnum('event_status', ['RECEIVED', 'DELIVERED', 'PARTIAL', 'FAILED']);
export const deliveryStatusEnum = pgEnum('delivery_status', ['PENDING', 'IN_FLIGHT', 'SUCCEEDED', 'DEAD']);

export type Role = (typeof roleEnum.enumValues)[number];
export type EventStatus = (typeof eventStatusEnum.enumValues)[number];
export type DeliveryStatus = (typeof deliveryStatusEnum.enumValues)[number];

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const users = pgTable('users', {
  id: text('id').primaryKey().$defaultFn(() => newId('usr')),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  role: roleEnum('role').notNull().default('DEVELOPER'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

/** An inbound endpoint that third-party providers send webhooks to. */
export const sources = pgTable('sources', {
  id: text('id').primaryKey().$defaultFn(() => newId('src')),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  description: text('description'),
  /** Shared secret used to verify the provider's HMAC-SHA256 signature. */
  signingSecret: text('signing_secret').notNull(),
  /** Header carrying the provider signature. */
  signatureHeader: text('signature_header').notNull().default('x-webhook-signature'),
  /** When false, unsigned requests are accepted. */
  verifySignature: boolean('verify_signature').notNull().default(true),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** A downstream URL that every event received by a source is fanned out to. */
export const destinations = pgTable(
  'destinations',
  {
    id: text('id').primaryKey().$defaultFn(() => newId('dst')),
    sourceId: text('source_id')
      .notNull()
      .references(() => sources.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    url: text('url').notNull(),
    /** Secret used to sign outbound deliveries (x-relay-signature header). */
    signingSecret: text('signing_secret').notNull(),
    maxAttempts: integer('max_attempts').notNull().default(6),
    timeoutMs: integer('timeout_ms').notNull().default(10000),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('destinations_source_idx').on(t.sourceId)],
);

/** A single webhook request received on a source's ingest URL. */
export const events = pgTable(
  'events',
  {
    id: text('id').primaryKey().$defaultFn(() => newId('evt')),
    sourceId: text('source_id')
      .notNull()
      .references(() => sources.id, { onDelete: 'cascade' }),
    method: text('method').notNull(),
    headers: jsonb('headers').$type<Record<string, string>>().notNull(),
    body: text('body').notNull(),
    contentType: text('content_type'),
    signatureVerified: boolean('signature_verified').notNull(),
    /** Provider-supplied idempotency key, used to drop duplicate sends. */
    idempotencyKey: text('idempotency_key'),
    status: eventStatusEnum('status').notNull().default('RECEIVED'),
    receivedAt: ts('received_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('events_source_idempotency_uq').on(t.sourceId, t.idempotencyKey),
    index('events_source_received_idx').on(t.sourceId, t.receivedAt),
    index('events_status_idx').on(t.status),
  ],
);

/** Delivery of one event to one destination. Replays create new deliveries. */
export const deliveries = pgTable(
  'deliveries',
  {
    id: text('id').primaryKey().$defaultFn(() => newId('dlv')),
    eventId: text('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    destinationId: text('destination_id')
      .notNull()
      .references(() => destinations.id, { onDelete: 'cascade' }),
    status: deliveryStatusEnum('status').notNull().default('PENDING'),
    attemptCount: integer('attempt_count').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull(),
    nextAttemptAt: ts('next_attempt_at').defaultNow(),
    lastError: text('last_error'),
    isReplay: boolean('is_replay').notNull().default(false),
    createdAt: ts('created_at').notNull().defaultNow(),
    completedAt: ts('completed_at'),
  },
  (t) => [
    index('deliveries_status_next_idx').on(t.status, t.nextAttemptAt),
    index('deliveries_event_idx').on(t.eventId),
  ],
);

/** One HTTP request made by the worker for a delivery. */
export const attempts = pgTable(
  'attempts',
  {
    id: text('id').primaryKey().$defaultFn(() => newId('att')),
    deliveryId: text('delivery_id')
      .notNull()
      .references(() => deliveries.id, { onDelete: 'cascade' }),
    attemptNumber: integer('attempt_number').notNull(),
    responseStatus: integer('response_status'),
    responseBody: text('response_body'),
    error: text('error'),
    durationMs: integer('duration_ms').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('attempts_delivery_idx').on(t.deliveryId)],
);

export const sourcesRelations = relations(sources, ({ many }) => ({
  destinations: many(destinations),
  events: many(events),
}));
export const destinationsRelations = relations(destinations, ({ one, many }) => ({
  source: one(sources, { fields: [destinations.sourceId], references: [sources.id] }),
  deliveries: many(deliveries),
}));
export const eventsRelations = relations(events, ({ one, many }) => ({
  source: one(sources, { fields: [events.sourceId], references: [sources.id] }),
  deliveries: many(deliveries),
}));
export const deliveriesRelations = relations(deliveries, ({ one, many }) => ({
  event: one(events, { fields: [deliveries.eventId], references: [events.id] }),
  destination: one(destinations, { fields: [deliveries.destinationId], references: [destinations.id] }),
  attempts: many(attempts),
}));
export const attemptsRelations = relations(attempts, ({ one }) => ({
  delivery: one(deliveries, { fields: [attempts.deliveryId], references: [deliveries.id] }),
}));

export type User = typeof users.$inferSelect;
export type Source = typeof sources.$inferSelect;
export type Destination = typeof destinations.$inferSelect;
export type Event = typeof events.$inferSelect;
export type Delivery = typeof deliveries.$inferSelect;
export type Attempt = typeof attempts.$inferSelect;
