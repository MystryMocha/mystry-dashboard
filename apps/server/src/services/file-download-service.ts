import type { FastifyReply } from 'fastify';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { FileDownloadTicketResult } from '@mystry/shared';
import { config } from '../config.js';
import { errorBody, errorMessage, PanelError, panelErrorBody, toPanelMessage } from '../utils/errors.js';
import {
  beginDownloadStream,
  completeDownloadStream,
  failDownloadStream,
  reserveDownloadTicket,
  type DownloadTicketFailure,
  type DownloadTicketTarget,
} from './download-ticket-service.js';
import { acquireFileDownloadSlot, isFileDownloadCapacityError } from './file-service.js';
import { hasAdministratorAccess } from './auth-service.js';

/**
 * The ticket a download request carries, or null when it carries none and must be signed in. The sign-in hook lets a request
 * through on this answer and the download trusts it, so both must ask here.
 */
export function downloadTicketOf(query: unknown): string | null {
  const ticket = (query as { ticket?: unknown } | undefined)?.ticket;
  return typeof ticket === 'string' && ticket.length > 0 ? ticket : null;
}

/** A full panel answers 429 wherever a download slot is taken; any other failure is the route's to report. */
function sendDownloadError(reply: FastifyReply, err: unknown, sendError: (err: unknown) => FastifyReply): FastifyReply {
  if (isFileDownloadCapacityError(err)) return reply.code(429).send(errorBody(err));
  return sendError(err);
}

/**
 * Issues a ticket that holds a download slot until the download ends or the ticket expires. `check` throws when the target cannot
 * be downloaded; a full panel answers 429, and any other failure goes to `sendError`.
 */
export function reserveDownload(
  reply: FastifyReply,
  userId: string,
  target: DownloadTicketTarget & { check: () => void; sendError: (err: unknown) => FastifyReply },
): FileDownloadTicketResult | FastifyReply {
  let releaseDownload: (() => void) | null = null;
  try {
    target.check();
    releaseDownload = acquireFileDownloadSlot();
    return reserveDownloadTicket(userId, target, releaseDownload);
  } catch (err) {
    releaseDownload?.();
    return sendDownloadError(reply, err, target.sendError);
  }
}

/**
 * Route options for a download that a ticket can open. Fastify would answer HEAD by running the GET handler, which starts the
 * stream and uses up the ticket; download managers and link previews send HEAD first, and the browser's download then fails.
 */
export const DOWNLOAD_ROUTE_OPTIONS = { exposeHeadRoute: false, config: { access: 'download' } } as const;

/**
 * Streams a download, signed in or with a ticket. A ticket brings the slot it reserved; a signed-in request takes one here.
 * `open` throws when the file cannot be served; a full panel answers 429, and any other failure goes to `sendError`.
 */
export async function streamDownload(
  reply: FastifyReply,
  query: unknown,
  target: DownloadTicketTarget & {
    open: () => { abs: string; downloadName: string };
    sendError: (err: unknown) => FastifyReply;
  },
): Promise<FastifyReply> {
  const ticket = downloadTicketOf(query);
  const ticketRef = { value: ticket };
  if (ticket !== null) {
    const holder = beginDownloadStream(ticket, target);
    if (!holder) return reply.code(401).send(panelErrorBody('server.files.download.linkExpired'));
    // The ticket is now streaming and no longer expires on its own, so any way out of this check must end it and free its slot.
    let allowed = false;
    try {
      allowed = hasAdministratorAccess(holder.userId);
    } finally {
      if (!allowed) failDownloadStream(ticket, { key: 'server.files.download.linkExpired' });
    }
    if (!allowed) return reply.code(401).send(panelErrorBody('server.files.download.linkExpired'));
  }
  let releaseDownload: (() => void) | null = null;
  try {
    const { abs, downloadName } = target.open();
    if (ticket === null) releaseDownload = acquireFileDownloadSlot();
    return await sendFileStream(reply, abs, downloadName, ticketRef, releaseDownload);
  } catch (err) {
    if (ticketRef.value) {
      failDownloadStream(
        ticketRef.value,
        err instanceof Error
          ? toPanelMessage(err) ?? errorMessage(err)
          : { key: 'server.files.download.openFailed' },
      );
      ticketRef.value = null;
    }
    releaseDownload?.();
    // The client is gone, so there is no one to tell why.
    if (reply.raw.destroyed) return reply;
    return sendDownloadError(reply, err, target.sendError);
  }
}

/** Uses the basename only, with an RFC 5987 filename* attached; path injection is not allowed. */
function contentDispositionAttachment(fileName: string): string {
  const basename = path.basename(fileName);
  const asciiFallback = basename
    .replace(/[^\x20-\x7E]/g, '_')
    .replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(basename).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

export function waitForDownloadStreamOpen(stream: EventEmitter): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      stream.off('open', onOpen);
      stream.off('error', onError);
      stream.off('close', onClose);
    };
    const onOpen = () => {
      cleanup();
      resolve();
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const onClose = () => {
      cleanup();
      reject(new PanelError('server.files.download.aborted'));
    };
    stream.once('open', onOpen);
    stream.once('error', onError);
    stream.once('close', onClose);
  });
}

/**
 * Streams a file: the download slot and ticket state are each settled once on completion, failure, idle timeout or disconnect.
 * activeTicket is set to null after settling, and the caller's catch uses that to tell whether it still needs to mark a failure.
 */
async function sendFileStream(
  reply: FastifyReply,
  abs: string,
  downloadName: string,
  activeTicket: { value: string | null },
  releaseDownload: (() => void) | null,
): Promise<FastifyReply> {
  const stream = fs.createReadStream(abs);
  let responseStarted = false;
  let cleaned = false;
  function releaseResources(): void {
    try {
      reply.raw.setTimeout(0);
    } catch {
      // The response may already be closed.
    }
    reply.raw.off('finish', finishSuccess);
    reply.raw.off('close', onConnectionClosed);
    stream.off('error', onStreamError);
    stream.off('close', onStreamClosed);
    if (!stream.destroyed) stream.destroy();
  }
  function finishSuccess(): void {
    if (cleaned) return;
    cleaned = true;
    releaseDownload?.();
    if (activeTicket.value) {
      completeDownloadStream(activeTicket.value);
      activeTicket.value = null;
    }
    releaseResources();
  }
  function finishFailure(reason: DownloadTicketFailure): void {
    if (cleaned) return;
    cleaned = true;
    releaseDownload?.();
    if (activeTicket.value) {
      failDownloadStream(activeTicket.value, reason);
      activeTicket.value = null;
    }
    releaseResources();
  }
  function onStreamError(error: Error): void {
    // Node.js stream errors keep their original text; a translatable fallback message is used when there is no text.
    finishFailure(error.message || { key: 'server.files.download.readFailed' });
    if (responseStarted && !reply.raw.destroyed) {
      reply.raw.destroy();
    }
  }
  function onStreamClosed(): void {
    if (stream.readableEnded) return;
    finishFailure({ key: 'server.files.download.aborted' });
    if (responseStarted && !reply.raw.destroyed) reply.raw.destroy();
  }
  function onConnectionClosed(): void {
    if (!reply.raw.writableFinished) finishFailure({ key: 'server.files.download.aborted' });
  }
  stream.once('close', onStreamClosed);
  stream.once('error', onStreamError);
  reply.raw.once('finish', finishSuccess);
  reply.raw.once('close', onConnectionClosed);
  reply.raw.setTimeout(config.fileDownloadIdleTimeoutMs, () => {
    if (cleaned) return;
    finishFailure({ key: 'server.files.download.idleTimeout' });
    if (!reply.raw.destroyed) reply.raw.destroy();
  });
  if (reply.raw.destroyed) {
    finishFailure({ key: 'server.files.download.aborted' });
    throw new PanelError('server.files.download.aborted');
  }
  await waitForDownloadStreamOpen(stream);
  responseStarted = true;
  return reply
    .header('Content-Disposition', contentDispositionAttachment(downloadName))
    .type('application/octet-stream')
    .send(stream);
}
