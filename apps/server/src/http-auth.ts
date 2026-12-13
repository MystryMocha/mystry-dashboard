import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthUser } from '@mystry/shared';
import { accessDenial, getSignedInAccount, type AccountAccess } from './services/auth-service.js';
import { downloadTicketOf } from './services/file-download-service.js';
import { errorBody, PanelError, panelErrorBody } from './utils/errors.js';

declare module 'fastify' {
  interface FastifyContextConfig {
    /**
     * Unset means 'admin'. 'public' needs no sign-in. 'launcher' routes check the loopback origin and LAUNCHER_TOKEN
     * themselves. 'download' also accepts a one-time ticket in place of a sign-in.
     */
    access?: AccountAccess | 'public' | 'launcher' | 'download';
  }
  interface FastifyRequest {
    account: AuthUser | null;
  }
}

/**
 * Route options for a download that a ticket can open. Fastify would answer HEAD by running the GET handler, which starts the
 * stream and uses up the ticket; download managers and link previews send HEAD first, and the browser's download then fails.
 */
export const DOWNLOAD_ROUTE_OPTIONS = { exposeHeadRoute: false, config: { access: 'download' } } as const;

/** A body read inside the handler arrives after both hooks, so call this again right before its change takes effect. */
export function assertRequestAccess(req: FastifyRequest): AuthUser {
  const account = getSignedInAccount(req.user);
  if (!account) throw new PanelError('server.common.unauthorized', undefined, { statusCode: 401 });
  const { access } = req.routeOptions.config;
  const denial = accessDenial(account, access === 'signedIn' || access === 'self' ? access : 'admin');
  if (denial) throw new PanelError(denial, undefined, { statusCode: 403 });
  return account;
}

export function registerAuthHooks(app: FastifyInstance): void {
  app.decorateRequest('account', null);
  const check = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.routeOptions.url?.startsWith('/api/')) return;
    const access = req.routeOptions.config.access;
    if (access === 'public' || access === 'launcher') return;
    // Browser navigation cannot send Authorization, so a download may carry a one-time ticket instead; streamDownload validates it.
    if (access === 'download' && downloadTicketOf(req.query) !== null) return;
    if (!req.account) {
      try {
        await req.jwtVerify();
      } catch {
        return reply.code(401).send(panelErrorBody('server.common.unauthorized'));
      }
    }
    try {
      req.account = assertRequestAccess(req);
    } catch (error) {
      if (!(error instanceof PanelError) || !error.statusCode) throw error;
      return reply.code(error.statusCode).send(errorBody(error));
    }
  };
  // onRequest refuses before Fastify parses any body; preHandler checks again because the account may change while the body arrives.
  app.addHook('onRequest', check);
  app.addHook('preHandler', check);
}
