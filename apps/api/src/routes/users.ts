import { and, asc, count, eq, ne } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { users } from '../db/schema.js';
import { badRequest, notFound } from '../lib/errors.js';
import { publicUser } from './auth.js';

const IdParams = z.object({ id: z.string().min(1).max(64) });
const RoleBody = z.object({ role: z.enum(['ADMIN', 'DEVELOPER', 'VIEWER']) });

const routes: FastifyPluginAsync = async (app) => {
  const { db } = app.ctx;
  const adminOnly = { preHandler: app.requireRole('ADMIN') };

  app.get('/', adminOnly, async () => {
    const rows = await db.select().from(users).orderBy(asc(users.createdAt));
    return { data: rows.map(publicUser) };
  });

  app.patch('/:id/role', adminOnly, async (req) => {
    const { id } = IdParams.parse(req.params);
    const { role } = RoleBody.parse(req.body);
    const target = await db.query.users.findFirst({ where: eq(users.id, id) });
    if (!target) throw notFound('User');
    if (target.role === 'ADMIN' && role !== 'ADMIN') {
      const [{ admins }] = (await db
        .select({ admins: count() })
        .from(users)
        .where(and(eq(users.role, 'ADMIN'), ne(users.id, id)))) as [{ admins: number }];
      if (admins === 0) throw badRequest('Cannot demote the last remaining admin');
    }
    const [updated] = await db.update(users).set({ role }).where(eq(users.id, id)).returning();
    return { user: publicUser(updated!) };
  });
};

export default routes;
