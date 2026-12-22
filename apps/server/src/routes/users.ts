import type { FastifyInstance } from 'fastify';
import {
  createUserBodySchema,
  resetPasswordBodySchema,
  setUserGrantsBodySchema,
  updateUserBodySchema,
  type CreateUserInput,
  type InstanceGrant,
  type ResetPasswordInput,
  type SetUserGrantsInput,
  type UpdateUserInput,
  type UserSummary,
} from '@mystry/shared';
import { assertRequestAccess } from '../http-auth.js';
import { listUserGrants, replaceUserGrants } from '../services/access-service.js';
import {
  assertAccountExists,
  assertOtherAccount,
  createUser,
  deleteUser,
  getUserSummary,
  listUsers,
  resetUserPassword,
  updateUser,
} from '../services/auth-service.js';
import { recordPanelEvent } from '../services/event-service.js';
import { PanelError } from '../utils/errors.js';

/** Account management, administrators only. Every PanelError the service throws carries its status for the global handler. */
export async function userRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/users', async (): Promise<UserSummary[]> => listUsers());

  app.post<{ Body: CreateUserInput }>(
    '/api/users',
    { schema: { body: createUserBodySchema } },
    async (req): Promise<UserSummary> => {
      const created = await createUser(req.body, { beforeCommit: () => assertRequestAccess(req) });
      recordPanelEvent({
        category: 'action',
        tone: 'success',
        eventType: 'user.created',
        actor: req.account!,
        minAccess: 'admin',
        message: { key: 'server.events.user.created', params: { username: created.username } },
      });
      return created;
    },
  );

  app.patch<{ Params: { id: string }; Body: UpdateUserInput }>(
    '/api/users/:id',
    { schema: { body: updateUserBodySchema } },
    async (req): Promise<UserSummary> => {
      const before = getUserSummary(req.params.id);
      const updated = updateUser(req.user.id, req.params.id, req.body);
      if (before && updated.role !== before.role) {
        recordPanelEvent({
          category: 'action',
          tone: 'info',
          eventType: 'user.roleChanged',
          actor: req.account!,
          minAccess: 'admin',
          message: {
            key: updated.role === 'admin' ? 'server.events.user.promotedAdmin' : 'server.events.user.demotedMember',
            params: { username: updated.username },
          },
        });
      }
      if (before && updated.disabled !== before.disabled) {
        recordPanelEvent({
          category: 'action',
          tone: updated.disabled ? 'info' : 'success',
          eventType: updated.disabled ? 'user.disabled' : 'user.enabled',
          actor: req.account!,
          minAccess: 'admin',
          message: {
            key: updated.disabled ? 'server.events.user.disabled' : 'server.events.user.enabled',
            params: { username: updated.username },
          },
        });
      }
      return updated;
    },
  );

  app.post<{ Params: { id: string }; Body: ResetPasswordInput }>(
    '/api/users/:id/password',
    { schema: { body: resetPasswordBodySchema } },
    async (req) => {
      const target = getUserSummary(req.params.id);
      await resetUserPassword(req.user.id, req.params.id, req.body.password, { beforeCommit: () => assertRequestAccess(req) });
      recordPanelEvent({
        category: 'action',
        tone: 'info',
        eventType: 'user.passwordReset',
        actor: req.account!,
        minAccess: 'admin',
        message: { key: 'server.events.user.passwordReset', params: { username: target?.username ?? req.params.id } },
      });
      return { ok: true } as const;
    },
  );

  app.delete<{ Params: { id: string } }>('/api/users/:id', async (req) => {
    const target = getUserSummary(req.params.id);
    deleteUser(req.user.id, req.params.id);
    recordPanelEvent({
      category: 'action',
      tone: 'info',
      eventType: 'user.deleted',
      actor: req.account!,
      minAccess: 'admin',
      message: { key: 'server.events.user.deleted', params: { username: target?.username ?? req.params.id } },
    });
    return { ok: true } as const;
  });

  app.get<{ Params: { id: string } }>('/api/users/:id/grants', async (req): Promise<InstanceGrant[]> => {
    assertAccountExists(req.params.id);
    return listUserGrants(req.params.id);
  });

  // Nothing awaits between the account checks and the write, so the account cannot be deleted in between.
  app.put<{ Params: { id: string }; Body: SetUserGrantsInput }>(
    '/api/users/:id/grants',
    { schema: { body: setUserGrantsBodySchema } },
    async (req): Promise<InstanceGrant[]> => {
      assertOtherAccount(req.user.id, req.params.id);
      const target = getUserSummary(req.params.id);
      if (!target) throw new PanelError('server.users.notFound', undefined, { statusCode: 404 });
      const before = listUserGrants(req.params.id);
      const grants = replaceUserGrants(req.params.id, req.body.grants);
      const changed = before.length !== grants.length
        || before.some((grant, index) => grant.instanceId !== grants[index]?.instanceId || grant.level !== grants[index]?.level);
      if (changed) {
        recordPanelEvent({
          category: 'action',
          tone: 'info',
          eventType: 'user.grantsUpdated',
          actor: req.account!,
          minAccess: 'admin',
          message: { key: 'server.events.user.grantsUpdated', params: { username: target.username } },
        });
      }
      return grants;
    },
  );
}
