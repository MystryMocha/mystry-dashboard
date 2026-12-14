import type { FastifyInstance } from 'fastify';
import {
  createUserBodySchema,
  resetPasswordBodySchema,
  updateUserBodySchema,
  type CreateUserInput,
  type ResetPasswordInput,
  type UpdateUserInput,
  type UserSummary,
} from '@mystry/shared';
import { assertRequestAccess } from '../http-auth.js';
import { createUser, deleteUser, listUsers, resetUserPassword, updateUser } from '../services/auth-service.js';

/** Account management, administrators only. Every PanelError the service throws carries its status for the global handler. */
export async function userRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/users', async (): Promise<UserSummary[]> => listUsers());

  app.post<{ Body: CreateUserInput }>(
    '/api/users',
    { schema: { body: createUserBodySchema } },
    async (req): Promise<UserSummary> => createUser(req.body, { beforeCommit: () => assertRequestAccess(req) }),
  );

  app.patch<{ Params: { id: string }; Body: UpdateUserInput }>(
    '/api/users/:id',
    { schema: { body: updateUserBodySchema } },
    async (req): Promise<UserSummary> => updateUser(req.user.id, req.params.id, req.body),
  );

  app.post<{ Params: { id: string }; Body: ResetPasswordInput }>(
    '/api/users/:id/password',
    { schema: { body: resetPasswordBodySchema } },
    async (req) => {
      await resetUserPassword(req.user.id, req.params.id, req.body.password, { beforeCommit: () => assertRequestAccess(req) });
      return { ok: true } as const;
    },
  );

  app.delete<{ Params: { id: string } }>('/api/users/:id', async (req) => {
    deleteUser(req.user.id, req.params.id);
    return { ok: true } as const;
  });
}
