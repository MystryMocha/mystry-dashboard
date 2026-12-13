import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthUser } from '@mystry/shared';
import { getSignedInAccount } from './services/auth-service.js';
import { downloadTicketOf } from './services/file-download-service.js';
import { errorBody, PanelError, panelErrorBody } from './utils/errors.js';

declare module 'fastify' {
  interface FastifyContextConfig {
    access?: 'admin' | 'public' | 'launcher' | 'download' | 'signedIn' | 'self';
  }
  interface FastifyRequest {
    account: AuthUser | null;
  }
}

/** Also called immediately before committing multipart uploads, whose bodies arrive after the hooks. */
export function assertRequestAccess(req: FastifyRequest): void {
  const account = getSignedInAccount(req.user);
  if (!account) throw new PanelError('server.common.unauthorized', undefined, { statusCode: 401 });
  const access = req.routeOptions.config.access;
  if (access !== 'self') {
    if (account.mustChangePassword) throw new PanelError('server.auth.passwordChangeRequired', undefined, { statusCode: 403 });
    if (access !== 'signedIn' && account.role !== 'admin') {
      throw new PanelError('server.common.forbidden', undefined, { statusCode: 403 });
    }
  }
  req.account = account;
}

export function registerAuthHooks(app: FastifyInstance): void {
  app.decorateRequest('account', null);
  const check = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.routeOptions.url?.startsWith('/api/')) return;
    const access = req.routeOptions.config.access;
    if (access === 'public' || access === 'launcher') return;
    // Native browser downloads present a one-time ticket, which the download handler validates.
    if (access === 'download' && downloadTicketOf(req.query) !== null) return;
    if (!req.account) {
      try {
        await req.jwtVerify();
      } catch {
        return reply.code(401).send(panelErrorBody('server.common.unauthorized'));
      }
    }
    try {
      assertRequestAccess(req);
    } catch (error) {
      if (!(error instanceof PanelError) || !error.statusCode) throw error;
      return reply.code(error.statusCode).send(errorBody(error));
    }
  };
  app.addHook('onRequest', check);
  // The account may have been disabled or demoted while Fastify was reading the body.
  app.addHook('preHandler', check);
}
