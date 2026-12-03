import fp from 'fastify-plugin';
import cookie from '@fastify/cookie';
import jwt from '@fastify/jwt';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Role } from '../db/schema.js';
import { forbidden, unauthorized } from '../lib/errors.js';

export const SESSION_COOKIE = 'relay_session';

export interface SessionUser {
  sub: string;
  email: string;
  name: string;
  role: Role;
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: SessionUser;
    user: SessionUser;
  }
}

declare module 'fastify' {
  interface FastifyInstance {
    authenticate: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    requireRole: (...roles: Role[]) => (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

/** Role hierarchy: ADMIN ⊇ DEVELOPER ⊇ VIEWER. */
const RANK: Record<Role, number> = { VIEWER: 1, DEVELOPER: 2, ADMIN: 3 };

export function hasAtLeast(role: Role, required: Role): boolean {
  return RANK[role] >= RANK[required];
}

export default fp<{ secret: string; secureCookies: boolean }>(async (app, opts) => {
  await app.register(cookie);
  await app.register(jwt, {
    secret: opts.secret,
    sign: { expiresIn: '12h' },
    cookie: { cookieName: SESSION_COOKIE, signed: false },
  });

  app.decorate('authenticate', async (req: FastifyRequest) => {
    try {
      // Accepts `Authorization: Bearer <jwt>` or the httpOnly session cookie.
      await req.jwtVerify();
    } catch {
      throw unauthorized();
    }
  });

  app.decorate('requireRole', (...roles: Role[]) => {
    const minimum = roles.reduce((min, r) => (RANK[r] < RANK[min] ? r : min), roles[0] ?? 'ADMIN');
    return async (req: FastifyRequest, reply: FastifyReply) => {
      await app.authenticate(req, reply);
      if (!hasAtLeast(req.user.role, minimum)) throw forbidden();
    };
  });
}, { name: 'auth' });
