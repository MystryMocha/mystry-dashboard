import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { isSignInCurrent } from './services/auth-service.js';
import { downloadTicketOf } from './services/file-download-service.js';
import { PanelError } from './utils/errors.js';

/**
 * Requires sign-in for a group of routes with one download route. That route may use a one-time ticket instead of the JWT,
 * because native browser navigation cannot send Authorization; the download itself then checks the ticket.
 *
 * Sign-in is checked twice. Before the body is read, so a request that is not signed in gets no body parsed for it. Again before
 * the handler runs, because a body that Fastify parses can take minutes to arrive and the session may have been revoked meanwhile.
 * A multipart upload is read inside the handler, after both checks, so neither covers the time its file takes to arrive; such a
 * handler calls `assertStillSignedIn` right before the upload takes effect.
 */
export function requireSignInOrDownloadTicket(app: FastifyInstance, downloadRouteUrl: string): void {
  const check = async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.routeOptions.url === downloadRouteUrl && downloadTicketOf(req.query) !== null) return;
    return app.authenticate(req, reply);
  };
  app.addHook('onRequest', check);
  app.addHook('preHandler', check);
}

/**
 * For an upload, which is read inside the handler after every sign-in hook: refuses the change if the session ended while the file
 * arrived. Call it right before the upload takes effect.
 */
export function assertStillSignedIn(req: FastifyRequest): void {
  if (!isSignInCurrent(req.user)) throw new PanelError('server.common.unauthorized', undefined, { statusCode: 401 });
}
