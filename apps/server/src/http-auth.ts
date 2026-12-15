import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  accessAllows,
  type AuthUser,
  type InstanceAccess,
  type InstancePermission,
} from '@mystry/shared';
import { instanceScope } from './services/access-service.js';
import { accessDenial, getSignedInAccount, type AccountAccess } from './services/auth-service.js';
import { downloadTicketOf } from './services/file-download-service.js';
import { errorBody, PanelError, panelErrorBody } from './utils/errors.js';
import { redactPaths } from './utils/path-redaction.js';

/**
 * Unset means 'admin'. 'public' needs no sign-in. 'launcher' routes check the loopback origin and LAUNCHER_TOKEN themselves.
 * `instance` lets administrators through, and members who hold the permission's level on the instance in `:id`; with `ticket`
 * a download ticket can stand in for the sign-in. `anyInstance` lets administrators through, and members who hold the
 * permission's level on at least one instance.
 */
export type RouteAccess =
  | AccountAccess
  | 'public'
  | 'launcher'
  | { instance: InstancePermission; ticket?: true }
  | { anyInstance: InstancePermission };

declare module 'fastify' {
  interface FastifyContextConfig {
    access?: RouteAccess;
    /** The route answers with an object built from a file's own keys, which goes to members as written; its errors are still messages. */
    fileContent?: true;
  }
  interface FastifyRequest {
    account: AuthUser | null;
    /** What the account may do with the instance in `:id`, on routes that declare an `instance` permission. */
    instanceAccess: InstanceAccess | null;
  }
}

/**
 * Route options for a download that a ticket can open. Fastify would answer HEAD by running the GET handler, which starts the
 * stream and uses up the ticket; download managers and link previews send HEAD first, and the browser's download then fails.
 */
export function downloadRouteOptions(permission: InstancePermission) {
  return { exposeHeadRoute: false, config: { access: { instance: permission, ticket: true } } } as const;
}

/** Whether the route is a download that a ticket can open; its handler checks the ticket against the permission it declares. */
function opensWithTicket(req: FastifyRequest): boolean {
  const { access } = req.routeOptions.config;
  return typeof access === 'object' && 'ticket' in access;
}

function refuse(key: 'server.common.forbidden' | 'server.auth.passwordChangeRequired' | 'server.instance.notFound'): never {
  throw new PanelError(key, undefined, { statusCode: key === 'server.instance.notFound' ? 404 : 403 });
}

/**
 * The account and what it may do with the route's instance. A body read inside the handler arrives after both hooks, so call
 * this again right before its change takes effect. A member without a grant on the instance gets exactly the 404 of an
 * instance that does not exist, without the instance being looked up.
 */
export function assertRequestAccess(req: FastifyRequest): { account: AuthUser; instance: InstanceAccess | null } {
  const account = getSignedInAccount(req.user);
  if (!account) throw new PanelError('server.common.unauthorized', undefined, { statusCode: 401 });
  const { access } = req.routeOptions.config;
  if (typeof access !== 'object') {
    const denial = accessDenial(account, access === 'signedIn' || access === 'self' ? access : 'admin');
    if (denial) refuse(denial);
    return { account, instance: null };
  }
  const denial = accessDenial(account, 'signedIn');
  if (denial) refuse(denial);
  const scope = instanceScope(account);
  if ('anyInstance' in access) {
    const holders = scope.instancesWith(access.anyInstance);
    if (holders?.length === 0) refuse('server.common.forbidden');
    return { account, instance: null };
  }
  const instance = scope.accessTo((req.params as { id: string }).id);
  if (instance === null) refuse('server.instance.notFound');
  if (!accessAllows(instance, access.instance)) refuse('server.common.forbidden');
  return { account, instance };
}

/** For a route that serves members, the parts of a request only administrators may make. */
export function assertAdministrator(req: FastifyRequest): void {
  if (!req.account || accessDenial(req.account, 'admin')) refuse('server.common.forbidden');
}

export function registerAuthHooks(app: FastifyInstance): void {
  app.decorateRequest('account', null);
  app.decorateRequest('instanceAccess', null);
  const check = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.routeOptions.url?.startsWith('/api/')) return;
    const access = req.routeOptions.config.access;
    if (access === 'public' || access === 'launcher') return;
    // Browser navigation cannot send Authorization, so a download may carry a one-time ticket instead; streamDownload validates it.
    if (opensWithTicket(req) && downloadTicketOf(req.query) !== null) return;
    if (!req.account) {
      try {
        await req.jwtVerify();
      } catch {
        return reply.code(401).send(panelErrorBody('server.common.unauthorized'));
      }
    }
    try {
      ({ account: req.account, instance: req.instanceAccess } = assertRequestAccess(req));
    } catch (error) {
      if (!(error instanceof PanelError) || !error.statusCode) throw error;
      return reply.code(error.statusCode).send(errorBody(error));
    }
  };
  // onRequest refuses before Fastify parses any body; preHandler checks again because the account may change while the body arrives.
  app.addHook('onRequest', check);
  app.addHook('preHandler', check);
  // Only administrators read the panel's absolute paths in messages. A request with a ticket has no account here, so it counts
  // as a member's; the launcher's requests come from this computer, and a route outside /api sends no message of the panel.
  app.addHook('preSerialization', async (req: FastifyRequest, reply: FastifyReply, payload: unknown) => {
    if (!req.routeOptions.url?.startsWith('/api/') || req.account?.role === 'admin') return payload;
    const { access, fileContent } = req.routeOptions.config;
    if (access === 'launcher' || (fileContent && reply.statusCode < 400)) return payload;
    return redactPaths(payload);
  });
}
