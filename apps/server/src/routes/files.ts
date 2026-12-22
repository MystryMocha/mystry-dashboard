import type { FastifyInstance } from 'fastify';
import path from 'node:path';
import {
  createTextFileSaveSchema,
  fileDownloadQuerySchema,
  fileDownloadTicketBodySchema,
  maxInstanceRelativePathLength as maxPathLength,
  type ApiErrorBody,
  type ServerMessageKey,
  type TextFileSaveRequest,
} from '@mystry/shared';
import { config } from '../config.js';
import {
  assertTextFileWithinLimit,
  getAbsoluteFilePath,
  listFiles,
  mkdirPath,
  readTextFile,
  renamePath,
  saveUploadedFile,
  writeTextFile,
} from '../services/file-service.js';
import { cancelReservedDownloadTicket, getDownloadTicketStatus } from '../services/download-ticket-service.js';
import { reserveDownload, streamDownload } from '../services/file-download-service.js';
import { changeInstanceFiles, deleteInstancePath } from '../services/instance-file-changes.js';
import { recordPanelEvent } from '../services/event-service.js';
import { getInstance } from '../services/instance-service.js';
import { processManager } from '../services/process-manager.js';
import {
  previewServerPropertiesWrite,
  writeServerProperties,
  readServerProperties,
} from '../services/config-service.js';
import { assertRequestAccess, downloadRouteOptions } from '../http-auth.js';
import { sendRouteError } from '../http-errors.js';
import { errorBody, isPanelError, PanelError, panelErrorBody } from '../utils/errors.js';
import { switchToStreamingUploadTimeout } from '../utils/request-timeout.js';

const { maxTextFileBytes } = config;
const maxPropertyKeys = 256;
const maxPropertyKeyLength = 256;

const optionalPathQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: { path: { type: 'string', maxLength: maxPathLength } },
} as const;

const requiredPathQuerySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['path'],
  properties: { path: { type: 'string', maxLength: maxPathLength } },
} as const;

const textContentBodySchema = createTextFileSaveSchema(maxTextFileBytes);

/**
 * Body limit of the text save endpoint. The content travels as a JSON string, where one UTF-8 byte can take up to six bytes
 * (a control character becomes `\u00XX`), so under the general JSON limit a file within the text limit could be opened but not
 * saved. Sized for the worst case of both fields plus the JSON punctuation around them, and never below the general limit.
 */
const JSON_STRING_MAX_BYTES_PER_UTF8_BYTE = 6;
const textContentBodyLimit = Math.max(
  config.maxJsonBodyBytes,
  // The path limit counts characters, and no character takes more than six bytes in JSON either.
  (maxTextFileBytes + maxPathLength) * JSON_STRING_MAX_BYTES_PER_UTF8_BYTE + 64,
);

const pathBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['path'],
  properties: { path: { type: 'string', maxLength: maxPathLength } },
} as const;

const renameBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['from', 'to'],
  properties: {
    from: { type: 'string', maxLength: maxPathLength },
    to: { type: 'string', maxLength: maxPathLength },
  },
} as const;

const serverPropertiesBodySchema = {
  type: 'object',
  maxProperties: maxPropertyKeys,
  propertyNames: { type: 'string', minLength: 1, maxLength: maxPropertyKeyLength },
  additionalProperties: { type: 'string', maxLength: maxTextFileBytes },
} as const;

/** The instance's server process: the one the panel started, or one still running from before the panel restarted. */
function serverPids(instanceId: string): number[] {
  const started = processManager.getMetricTargets().find((target) => target.id === instanceId)?.pid;
  const detached = processManager.getOrphanProcess(instanceId)?.pid;
  return [started, detached].filter((pid): pid is number => typeof pid === 'number');
}

function validationMessage(reply: { code: (statusCode: number) => { send: (payload: unknown) => unknown } }, key: ServerMessageKey) {
  return reply.code(400).send(panelErrorBody(key));
}

/** A failure to open the stream only exposes "file does not exist / not a regular file"; all other causes (including path validation) are reported as "failed to open file". */
function fileOpenErrorBody(err: unknown): ApiErrorBody {
  if (isPanelError(err)
    && (err.messageKey === 'server.files.fileNotFound' || err.messageKey === 'server.files.notRegularFile')) {
    return errorBody(err);
  }
  return panelErrorBody('server.files.download.openFailed');
}

type DownloadTicketCancelRouteResult =
  | { statusCode: 204 }
  | { statusCode: 409; error: ApiErrorBody }
  | { statusCode: 404; error: ApiErrorBody };

export function cancelDownloadTicketRoute(
  ticket: string,
  userId: string,
  instanceId: string,
): DownloadTicketCancelRouteResult {
  const result = cancelReservedDownloadTicket(ticket, userId, instanceId);
  if (result === 'cancelled') return { statusCode: 204 };
  if (result === 'streaming') return { statusCode: 409, error: panelErrorBody('server.files.download.ticketStreaming') };
  return { statusCode: 404, error: panelErrorBody('server.files.download.ticketNotFoundCancel') };
}

/** Every route here is the file manager's, which can change what the server runs. */
const filesAccess = { access: { instance: 'files' } } as const;

/** Normalizes a validated relative path so events match for admins and members without leading slashes. */
function canonicalRelativePath(raw: string): string {
  const normalized = path.posix.normalize(raw.replace(/\\/g, '/').replace(/^\/+/, ''));
  return normalized === '.' ? '' : normalized;
}

export async function fileRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { id: string }; Querystring: { path?: string } }>(
    '/api/instances/:id/files',
    { attachValidation: true, schema: { querystring: optionalPathQuerySchema }, config: filesAccess },
    async (req, reply) => {
      if (req.validationError) return validationMessage(reply, 'server.files.validation.path');
      if (!getInstance(req.params.id)) return reply.code(404).send(panelErrorBody('server.files.instanceNotFound'));
      try {
        return listFiles(req.params.id, req.query.path || '');
      } catch (err) {
        return sendRouteError(reply, err);
      }
    },
  );

  app.get<{ Params: { id: string }; Querystring: { path: string } }>(
    '/api/instances/:id/files/content',
    { attachValidation: true, schema: { querystring: requiredPathQuerySchema }, config: filesAccess },
    async (req, reply) => {
      if (req.validationError) return validationMessage(reply, 'server.files.validation.path');
      if (!getInstance(req.params.id)) return reply.code(404).send(panelErrorBody('server.files.instanceNotFound'));
      try {
        const { content, binary } = readTextFile(req.params.id, req.query.path);
        return { path: req.query.path, content, binary };
      } catch (err) {
        return sendRouteError(reply, err);
      }
    },
  );

  app.put<{ Params: { id: string }; Body: TextFileSaveRequest }>(
    '/api/instances/:id/files/content',
    { attachValidation: true, bodyLimit: textContentBodyLimit, schema: { body: textContentBodySchema }, config: filesAccess },
    async (req, reply) => {
      if (req.validationError) return validationMessage(reply, 'server.files.validation.textBody');
      const instance = getInstance(req.params.id);
      if (!instance) return reply.code(404).send(panelErrorBody('server.files.instanceNotFound'));
      try {
        await changeInstanceFiles(req.params.id, () =>
          writeTextFile(req.params.id, req.body.path, req.body.content, {
            onConflict: req.body.onConflict,
            serverPids: serverPids(req.params.id),
          }));
        const created = req.body.onConflict === 'fail';
        recordPanelEvent({
          category: 'action',
          tone: 'success',
          eventType: created ? 'file.createdFile' : 'file.saved',
          actor: req.account!,
          instance: { id: instance.id, name: instance.name },
          minAccess: 'manage',
          message: {
            key: created ? 'server.events.file.createdFile' : 'server.events.file.saved',
            params: { path: canonicalRelativePath(req.body.path) },
          },
        });
        return { ok: true };
      } catch (err) {
        return sendRouteError(reply, err);
      }
    },
  );

  app.delete<{ Params: { id: string }; Querystring: { path: string } }>(
    '/api/instances/:id/files',
    { attachValidation: true, schema: { querystring: requiredPathQuerySchema }, config: filesAccess },
    async (req, reply) => {
      if (req.validationError) return validationMessage(reply, 'server.files.validation.path');
      try {
        await deleteInstancePath(req.params.id, req.query.path);
        recordPanelEvent({
          category: 'action',
          tone: 'info',
          eventType: 'file.deleted',
          actor: req.account!,
          instance: { id: req.params.id },
          minAccess: 'manage',
          message: { key: 'server.events.file.deleted', params: { path: canonicalRelativePath(req.query.path) } },
        });
        return { ok: true };
      } catch (err) {
        return sendRouteError(reply, err);
      }
    },
  );

  app.post<{ Params: { id: string }; Body: { path: string } }>(
    '/api/instances/:id/files/mkdir',
    { attachValidation: true, schema: { body: pathBodySchema }, config: filesAccess },
    async (req, reply) => {
      if (req.validationError) return validationMessage(reply, 'server.files.validation.dirBody');
      try {
        await changeInstanceFiles(req.params.id, () => mkdirPath(req.params.id, req.body.path));
        recordPanelEvent({
          category: 'action',
          tone: 'success',
          eventType: 'file.createdFolder',
          actor: req.account!,
          instance: { id: req.params.id },
          minAccess: 'manage',
          message: { key: 'server.events.file.createdFolder', params: { path: canonicalRelativePath(req.body.path) } },
        });
        return { ok: true };
      } catch (err) {
        return sendRouteError(reply, err);
      }
    },
  );

  app.post<{ Params: { id: string }; Body: { from: string; to: string } }>(
    '/api/instances/:id/files/rename',
    { attachValidation: true, schema: { body: renameBodySchema }, config: filesAccess },
    async (req, reply) => {
      if (req.validationError) return validationMessage(reply, 'server.files.validation.renameBody');
      try {
        await changeInstanceFiles(req.params.id, () => renamePath(req.params.id, req.body.from, req.body.to));
        recordPanelEvent({
          category: 'action',
          tone: 'success',
          eventType: 'file.renamed',
          actor: req.account!,
          instance: { id: req.params.id },
          minAccess: 'manage',
          message: {
            key: 'server.events.file.renamed',
            params: { from: canonicalRelativePath(req.body.from), to: canonicalRelativePath(req.body.to) },
          },
        });
        return { ok: true };
      } catch (err) {
        return sendRouteError(reply, err);
      }
    },
  );

  app.post<{ Params: { id: string }; Body: { path: string } }>(
    '/api/instances/:id/files/download-ticket',
    { attachValidation: true, schema: { body: fileDownloadTicketBodySchema }, config: filesAccess },
    async (req, reply) => {
      if (req.validationError) return validationMessage(reply, 'server.files.validation.pathBody');
      if (!getInstance(req.params.id)) return reply.code(404).send(panelErrorBody('server.files.instanceNotFound'));
      return reserveDownload(reply, req.user.id, {
        instanceId: req.params.id,
        kind: 'file',
        name: req.body.path,
        check: () => getAbsoluteFilePath(req.params.id, req.body.path),
        sendError: (err) => reply.code(400).send(fileOpenErrorBody(err)),
      });
    },
  );

  app.get<{ Params: { id: string; ticket: string } }>(
    '/api/instances/:id/files/download-ticket/:ticket/status',
    { config: filesAccess },
    async (req, reply) => {
      if (!getInstance(req.params.id)) return reply.code(404).send(panelErrorBody('server.files.instanceNotFound'));
      const status = getDownloadTicketStatus(req.params.ticket, req.user.id);
      if (!status) return reply.code(404).send(panelErrorBody('server.files.download.ticketNotFoundView'));
      return status;
    },
  );

  app.delete<{ Params: { id: string; ticket: string } }>(
    '/api/instances/:id/files/download-ticket/:ticket',
    { config: filesAccess },
    async (req, reply) => {
      const result = cancelDownloadTicketRoute(req.params.ticket, req.user.id, req.params.id);
      if (result.statusCode === 204) return reply.code(204).send();
      return reply.code(result.statusCode).send(result.error);
    },
  );

  app.get<{ Params: { id: string }; Querystring: { path: string; ticket?: string } }>(
    '/api/instances/:id/files/download',
    { ...downloadRouteOptions(filesAccess.access.instance), attachValidation: true, schema: { querystring: fileDownloadQuerySchema } },
    async (req, reply) => {
      if (req.validationError) return validationMessage(reply, 'server.files.validation.path');
      return streamDownload(reply, req.query, {
        permission: filesAccess.access.instance,
        instanceId: req.params.id,
        kind: 'file',
        name: req.query.path,
        open: () => {
          const abs = getAbsoluteFilePath(req.params.id, req.query.path);
          return { abs, downloadName: path.basename(abs) };
        },
        sendError: (err) => reply.code(400).send(fileOpenErrorBody(err)),
      });
    },
  );

  app.post<{ Params: { id: string }; Querystring: { path?: string } }>(
    '/api/instances/:id/files/upload',
    { attachValidation: true, schema: { querystring: optionalPathQuerySchema }, config: filesAccess },
    async (req, reply) => {
      if (req.validationError) return validationMessage(reply, 'server.files.validation.dirPath');
      const instance = getInstance(req.params.id);
      if (!instance) return reply.code(404).send(panelErrorBody('server.files.instanceNotFound'));
      try {
        const saved = await changeInstanceFiles(req.params.id, async (assertNotRestoring) => {
          switchToStreamingUploadTimeout(req, reply);
          const file = await req.file();
          if (!file) throw new PanelError('server.files.upload.missing');
          return saveUploadedFile(
            req.params.id,
            req.query.path || '',
            file.filename,
            file.file,
            {
              beforeCommit: () => {
                assertRequestAccess(req);
                assertNotRestoring();
              },
            },
          );
        });
        recordPanelEvent({
          category: 'action',
          tone: 'success',
          eventType: 'file.uploaded',
          actor: req.account!,
          instance: { id: instance.id, name: instance.name },
          minAccess: 'manage',
          message: { key: 'server.events.file.uploaded', params: { path: saved } },
        });
        return { path: saved };
      } catch (err) {
        return sendRouteError(reply, err);
      }
    },
  );

  app.get<{ Params: { id: string } }>('/api/instances/:id/config/server.properties', {
    config: { ...filesAccess, fileContent: true },
  }, async (req, reply) => {
    if (!getInstance(req.params.id)) return reply.code(404).send(panelErrorBody('server.files.instanceNotFound'));
    try {
      assertTextFileWithinLimit(req.params.id, 'server.properties');
      return readServerProperties(req.params.id);
    } catch (err) {
      return sendRouteError(reply, err);
    }
  });

  app.put<{ Params: { id: string }; Body: Record<string, string> }>(
    '/api/instances/:id/config/server.properties',
    { attachValidation: true, schema: { body: serverPropertiesBodySchema }, config: filesAccess },
    async (req, reply) => {
      const instance = getInstance(req.params.id);
      if (!instance) return reply.code(404).send(panelErrorBody('server.files.instanceNotFound'));
      if (req.validationError) return validationMessage(reply, 'server.files.validation.serverProperties');
      try {
        await changeInstanceFiles(req.params.id, () => {
          assertTextFileWithinLimit(req.params.id, 'server.properties');
          const preview = previewServerPropertiesWrite(req.params.id, req.body, instance.mcVersion);
          if (Buffer.byteLength(preview, 'utf8') > maxTextFileBytes) {
            throw new PanelError('server.files.serverProperties.tooLarge', { limit: maxTextFileBytes });
          }
          writeServerProperties(req.params.id, req.body, instance.mcVersion);
        });
        recordPanelEvent({
          category: 'action',
          tone: 'success',
          eventType: 'config.saved',
          actor: req.account!,
          instance: { id: instance.id, name: instance.name },
          minAccess: 'manage',
          message: { key: 'server.events.config.saved' },
        });
        return { ok: true };
      } catch (err) {
        return sendRouteError(reply, err);
      }
    },
  );
}
