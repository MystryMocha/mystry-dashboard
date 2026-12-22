import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  backupDownloadQuerySchema,
  restoreBackupBodySchema,
  updateBackupScheduleBodySchema,
  type BackupScheduleInput,
  type RestoreBackupInput,
} from '@mystry/shared';
import { config } from '../config.js';
import {
  deleteBackup,
  getBackup,
  getBackupWithArchive,
  listBackups,
  saveUploadedBackup,
  startBackupTask,
  startRestoreTask,
} from '../services/backup-service.js';
import { getBackupSchedule, noteInstanceFilesChanged, saveBackupSchedule } from '../services/backup-schedule-service.js';
import { reserveDownload, streamDownload } from '../services/file-download-service.js';
import { recordPanelEvent } from '../services/event-service.js';
import { getInstance } from '../services/instance-service.js';
import { assertRequestAccess, downloadRouteOptions } from '../http-auth.js';
import { sendRouteError } from '../http-errors.js';
import { panelErrorBody } from '../utils/errors.js';
import { switchToStreamingUploadTimeout } from '../utils/request-timeout.js';

function requireInstance(reply: FastifyReply, id: string): boolean {
  if (getInstance(id)) return true;
  void reply.code(404).send(panelErrorBody('server.files.instanceNotFound'));
  return false;
}

const read = { access: { instance: 'backup.read' } } as const;
const manage = { access: { instance: 'backup.manage' } } as const;

export async function backupRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { id: string } }>('/api/instances/:id/backups', { config: read }, async (req, reply) => {
    if (!requireInstance(reply, req.params.id)) return reply;
    try {
      return { backups: listBackups(req.params.id) };
    } catch (err) {
      return sendRouteError(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/instances/:id/backups', {
    config: { access: { instance: 'backup.create' } },
  }, async (req, reply) => {
    if (!requireInstance(reply, req.params.id)) return reply;
    try {
      return await startBackupTask(req.params.id);
    } catch (err) {
      return sendRouteError(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/instances/:id/backups/upload', { config: manage }, async (req, reply) => {
    if (!requireInstance(reply, req.params.id)) return reply;
    try {
      switchToStreamingUploadTimeout(req, reply);
      const file = await req.file({ limits: { fileSize: config.maxBackupUploadBytes } });
      if (!file) return reply.code(400).send(panelErrorBody('server.backups.upload.missing'));
      const uploaded = await saveUploadedBackup(req.params.id, file.file, { beforeCommit: () => assertRequestAccess(req) });
      recordPanelEvent({
        category: 'action',
        tone: 'success',
        eventType: 'backup.uploaded',
        actor: req.account!,
        instance: { id: req.params.id },
        minAccess: 'manage',
        message: { key: 'server.events.backup.uploaded' },
      });
      return uploaded;
    } catch (err) {
      return sendRouteError(reply, err);
    }
  });

  app.post<{ Params: { id: string; backupId: string }; Body: RestoreBackupInput }>(
    '/api/instances/:id/backups/:backupId/restore',
    { attachValidation: true, schema: { body: restoreBackupBodySchema }, config: manage },
    async (req, reply) => {
      if (req.validationError) return reply.code(400).send(panelErrorBody('server.backups.invalidParams'));
      if (!requireInstance(reply, req.params.id)) return reply;
      try {
        const task = await startRestoreTask(req.params.id, req.params.backupId, {
          backupCurrent: req.body?.backupCurrent ?? true,
        });
        // A restore replaces the files without the server running. It is noted now rather than when the task ends:
        // the instance stays in maintenance until then, so no scheduled backup can clear the note in between.
        noteInstanceFilesChanged(req.params.id);
        return task;
      } catch (err) {
        return sendRouteError(reply, err);
      }
    },
  );

  app.delete<{ Params: { id: string; backupId: string } }>(
    '/api/instances/:id/backups/:backupId',
    { config: manage },
    async (req, reply) => {
      if (!requireInstance(reply, req.params.id)) return reply;
      try {
        deleteBackup(req.params.id, req.params.backupId);
        recordPanelEvent({
          category: 'action',
          tone: 'info',
          eventType: 'backup.deleted',
          actor: req.account!,
          instance: { id: req.params.id },
          minAccess: 'manage',
          message: { key: 'server.events.backup.deleted' },
        });
        return reply.code(204).send();
      } catch (err) {
        return sendRouteError(reply, err);
      }
    },
  );

  app.get<{ Params: { id: string } }>('/api/instances/:id/backup-schedule', { config: read }, async (req, reply) => {
    if (!requireInstance(reply, req.params.id)) return reply;
    try {
      return getBackupSchedule(req.params.id);
    } catch (err) {
      return sendRouteError(reply, err);
    }
  });

  app.put<{ Params: { id: string }; Body: BackupScheduleInput }>(
    '/api/instances/:id/backup-schedule',
    { attachValidation: true, schema: { body: updateBackupScheduleBodySchema }, config: manage },
    async (req, reply) => {
      if (req.validationError) return reply.code(400).send(panelErrorBody('server.backups.schedule.invalidParams'));
      if (!requireInstance(reply, req.params.id)) return reply;
      try {
        const saved = saveBackupSchedule(req.params.id, req.body);
        recordPanelEvent({
          category: 'action',
          tone: 'success',
          eventType: 'backup.scheduleUpdated',
          actor: req.account!,
          instance: { id: req.params.id },
          minAccess: 'manage',
          message: { key: 'server.events.backup.scheduleUpdated' },
        });
        return saved;
      } catch (err) {
        return sendRouteError(reply, err);
      }
    },
  );

  app.post<{ Params: { id: string; backupId: string } }>(
    '/api/instances/:id/backups/:backupId/download-ticket',
    { config: manage },
    async (req, reply) => {
      if (!requireInstance(reply, req.params.id)) return reply;
      return reserveDownload(reply, req.user.id, {
        instanceId: req.params.id,
        kind: 'backup',
        name: req.params.backupId,
        check: () => getBackup(req.params.id, req.params.backupId),
        sendError: (err) => sendRouteError(reply, err),
      });
    },
  );

  app.get<{ Params: { id: string; backupId: string }; Querystring: { ticket?: string } }>(
    '/api/instances/:id/backups/:backupId/download',
    { ...downloadRouteOptions(manage.access.instance), attachValidation: true, schema: { querystring: backupDownloadQuerySchema } },
    async (req, reply) => {
      if (req.validationError) return reply.code(400).send(panelErrorBody('server.backups.invalidParams'));
      return streamDownload(reply, req.query, {
        permission: manage.access.instance,
        instanceId: req.params.id,
        kind: 'backup',
        name: req.params.backupId,
        open: () => {
          const { info, archive: abs } = getBackupWithArchive(req.params.id, req.params.backupId);
          // The file name keeps the instance name (including Chinese characters), replacing only characters the OS does not allow; Content-Disposition has a separate ASCII fallback.
          const safeName = info.instanceName.replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').trim();
          return { abs, downloadName: `${safeName || info.instanceId}-${info.id}.tar.gz` };
        },
        sendError: (err) => sendRouteError(reply, err),
      });
    },
  );
}
