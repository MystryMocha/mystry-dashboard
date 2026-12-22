import type { FastifyInstance, FastifyReply } from 'fastify';
import type { CreateInstanceInput, InstanceAccess, InstanceInfo, UpdateInstanceInput } from '@mystry/shared';
import { accessAllows, createInstanceBodySchema, updateInstanceBodySchema } from '@mystry/shared';
import { config } from '../config.js';
import {
  adoptManagedDirectory,
  createInstance,
  deleteInstance,
  getInstance,
  getInstanceRow,
  listInstances,
  updateInstanceSettings,
  type InstanceDetails,
} from '../services/instance-service.js';
import { instanceScope } from '../services/access-service.js';
import { deleteInstanceBackups } from '../services/backup-service.js';
import { noteInstanceFilesChanged } from '../services/backup-schedule-service.js';
import { removeInstanceFrp } from '../services/frp-manager.js';
import { removeInstanceLan } from '../services/lan-manager.js';
import { describeLocalNetwork } from '../services/local-network-service.js';
import {
  isInstanceOperationConflictError,
  isInstanceStopPendingError,
  processManager,
} from '../services/process-manager.js';
import { autoRestartService } from '../services/auto-restart-service.js';
import { recordPanelEvent } from '../services/event-service.js';
import { sendRouteError } from '../http-errors.js';
import { errorBody, errorParam, panelErrorBody, PanelError, toPanelMessage } from '../utils/errors.js';

const commandBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['command'],
  properties: {
    command: { type: 'string', minLength: 1, maxLength: config.maxCommandBytes },
  },
} as const;

/** An instance as the signed-in account sees it: what it may do there, and the absolute directory only for administrators. */
function shownTo(info: InstanceDetails | null, access: InstanceAccess | null): InstanceInfo | null {
  if (!info || !access || !accessAllows(access, 'instance.view')) return null;
  return { ...info, access, installPath: access === 'admin' ? info.installPath : null };
}

function replyProcessManagerError(reply: FastifyReply, err: unknown) {
  if (isInstanceStopPendingError(err)) {
    // `code` is the stable identifier for a stop still in progress (the frontend checks stillStopping); the translatable message goes in errorI18n.
    return reply.code(202).send({
      code: 'INSTANCE_STOP_PENDING',
      error: err.message,
      errorI18n: toPanelMessage(err),
      status: 'stopping',
      stillStopping: true as const,
    });
  }
  if (isInstanceOperationConflictError(err)) {
    // Conflict errors are returned in the common error body, with `code` as the message key for the frontend to translate.
    return reply.code(409).send(errorBody(err));
  }
  return sendRouteError(reply, err);
}

export async function instanceRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/instances', { config: { access: 'signedIn' } }, async (req) => {
    const scope = instanceScope(req.account!);
    return listInstances().flatMap((info) => shownTo(info, scope.accessTo(info.id)) ?? []);
  });

  app.get<{ Params: { id: string } }>('/api/instances/:id', { config: { access: { instance: 'instance.view' } } }, async (req, reply) => {
    const inst = shownTo(getInstance(req.params.id), req.instanceAccess);
    if (!inst) return reply.code(404).send(panelErrorBody('server.instance.notFound'));
    return inst;
  });

  // Direct connection on the same network: read-only, returns this machine's LAN addresses and the game port without opening ports or changing config.
  app.get<{ Params: { id: string } }>('/api/instances/:id/local-network', {
    config: { access: { instance: 'instance.view' } },
  }, async (req, reply) => {
    if (!getInstanceRow(req.params.id)) return reply.code(404).send(panelErrorBody('server.instance.notFound'));
    try {
      return describeLocalNetwork(req.params.id);
    } catch (err) {
      return sendRouteError(reply, err);
    }
  });

  app.post<{
    Body: CreateInstanceInput;
  }>('/api/instances', { attachValidation: true, schema: { body: createInstanceBodySchema } }, async (req, reply) => {
    if (req.validationError) {
      return reply.code(400).send(panelErrorBody('server.instance.invalidParams'));
    }
    try {
      const created = createInstance(req.body);
      recordPanelEvent({
        category: 'action',
        tone: 'success',
        eventType: 'instance.created',
        actor: req.account!,
        instance: { id: created.id, name: created.name },
        minAccess: 'admin',
        message: { key: 'server.events.instance.created', params: { name: created.name } },
      });
      return shownTo(created, 'admin');
    } catch (err) {
      return sendRouteError(reply, err);
    }
  });

  app.patch<{
    Params: { id: string };
    Body: UpdateInstanceInput;
  }>('/api/instances/:id', {
    attachValidation: true,
    schema: { body: updateInstanceBodySchema },
    config: { access: { instance: 'settings' } },
  }, async (req, reply) => {
    if (req.validationError) {
      return reply.code(400).send(panelErrorBody('server.instance.invalidParams'));
    }
    const row = getInstanceRow(req.params.id);
    if (!row) {
      return reply.code(404).send(panelErrorBody('server.instance.notFound'));
    }
    // Withdrawing EULA acceptance rewrites eula.txt. It is noted here rather than in instance-service, which the backup
    // schedule service already depends on through backup-service.
    const withdrawsEula = req.body?.acceptEula === false && Boolean(row.accept_eula);
    try {
      const updated = await updateInstanceSettings(req.params.id, req.body);
      recordPanelEvent({
        category: 'action',
        tone: 'success',
        eventType: 'instance.settingsUpdated',
        actor: req.account!,
        instance: { id: updated.id, name: updated.name },
        minAccess: 'manage',
        message: { key: 'server.events.instance.settingsUpdated' },
      });
      return shownTo(updated, req.instanceAccess);
    } catch (err) {
      // Withdrawing EULA acceptance while a backup is being restored gets a 409 conflict; everything else is returned as a common error.
      return replyProcessManagerError(reply, err);
    } finally {
      // Also when it failed: a write that fails may already have emptied the file.
      if (withdrawsEula) noteInstanceFilesChanged(req.params.id);
    }
  });

  app.post<{ Params: { id: string } }>(
    '/api/instances/:id/adopt-managed-directory',
    async (req, reply) => {
      try {
        return shownTo(await adoptManagedDirectory(req.params.id), 'admin');
      } catch (err) {
        return sendRouteError(reply, err);
      }
    },
  );

  app.delete<{ Params: { id: string }; Querystring: { keepBackups?: string } }>('/api/instances/:id', async (req, reply) => {
    const existing = getInstanceRow(req.params.id);
    try {
      await deleteInstance(req.params.id);
    } catch (err) {
      return sendRouteError(reply, err);
    }
    recordPanelEvent({
      category: 'action',
      tone: 'info',
      eventType: 'instance.deleted',
      actor: req.account!,
      instance: existing ? { id: existing.id, name: existing.name } : { id: req.params.id },
      minAccess: 'admin',
      message: { key: 'server.events.instance.deleted', params: { name: existing?.name ?? req.params.id } },
    });
    try {
      await removeInstanceFrp(req.params.id);
      await removeInstanceLan(req.params.id);
    } catch (err) {
      return sendRouteError(reply, err);
    }
    // Once an instance is deleted its backups can no longer be found in the UI, so they are deleted with it by default; with keepBackups=1 they stay in BACKUP_DIR for the user to handle.
    if (req.query.keepBackups !== '1') {
      try {
        deleteInstanceBackups(req.params.id);
      } catch (err) {
        return sendRouteError(
          reply,
          new PanelError('server.backups.deleteWithInstanceFailed', { reason: errorParam(err) }, { statusCode: 500, cause: err }),
        );
      }
    }
    return { ok: true };
  });

  const power = { config: { access: { instance: 'power' } } } as const;

  app.post<{ Params: { id: string } }>('/api/instances/:id/start', power, async (req, reply) => {
    const row = getInstanceRow(req.params.id);
    if (!row) return reply.code(404).send(panelErrorBody('server.instance.notFound'));
    try {
      await processManager.start(row);
      recordPanelEvent({
        category: 'action',
        tone: 'success',
        eventType: 'instance.started',
        actor: req.account!,
        instance: { id: row.id, name: row.name },
        minAccess: 'view',
        message: { key: 'server.events.instance.started' },
      });
      return shownTo(getInstance(row.id), req.instanceAccess);
    } catch (err) {
      return replyProcessManagerError(reply, err);
    }
  });

  app.post<{ Params: { id: string }; Querystring: { force?: string } }>(
    '/api/instances/:id/stop',
    power,
    async (req, reply) => {
      const row = getInstanceRow(req.params.id);
      if (!row) {
        return reply.code(404).send(panelErrorBody('server.instance.notFound'));
      }
      const force = req.query.force === '1';
      try {
        await processManager.stop(req.params.id, force);
        recordPanelEvent({
          category: 'action',
          tone: 'info',
          eventType: force ? 'instance.forceStopped' : 'instance.stopped',
          actor: req.account!,
          instance: { id: row.id, name: row.name },
          minAccess: 'view',
          message: { key: force ? 'server.events.instance.forceStopped' : 'server.events.instance.stopped' },
        });
        return shownTo(getInstance(req.params.id), req.instanceAccess);
      } catch (err) {
        return replyProcessManagerError(reply, err);
      }
    },
  );

  // Clears a detached process the panel cannot inspect, after the user has checked its PID is not this server.
  app.post<{ Params: { id: string } }>('/api/instances/:id/detached-process/dismiss', power, async (req, reply) => {
    if (!getInstanceRow(req.params.id)) return reply.code(404).send(panelErrorBody('server.instance.notFound'));
    try {
      await processManager.dismissOrphan(req.params.id);
      return shownTo(getInstance(req.params.id), req.instanceAccess);
    } catch (err) {
      return replyProcessManagerError(reply, err);
    }
  });

  // Cancels the restart the panel scheduled after a crash; succeeds when none is waiting, so a late click is not an error.
  app.delete<{ Params: { id: string } }>('/api/instances/:id/pending-restart', power, async (req, reply) => {
    if (!getInstanceRow(req.params.id)) return reply.code(404).send(panelErrorBody('server.instance.notFound'));
    autoRestartService.cancel(req.params.id);
    return shownTo(getInstance(req.params.id), req.instanceAccess);
  });

  app.post<{ Params: { id: string } }>('/api/instances/:id/restart', power, async (req, reply) => {
    const row = getInstanceRow(req.params.id);
    if (!row) return reply.code(404).send(panelErrorBody('server.instance.notFound'));
    try {
      await processManager.restart(row);
      recordPanelEvent({
        category: 'action',
        tone: 'success',
        eventType: 'instance.restarted',
        actor: req.account!,
        instance: { id: row.id, name: row.name },
        minAccess: 'view',
        message: { key: 'server.events.instance.restarted' },
      });
      return shownTo(getInstance(row.id), req.instanceAccess);
    } catch (err) {
      return replyProcessManagerError(reply, err);
    }
  });

  app.post<{ Params: { id: string }; Body: { command: string } }>(
    '/api/instances/:id/command',
    { attachValidation: true, schema: { body: commandBodySchema }, config: { access: { instance: 'console.command' } } },
    async (req, reply) => {
      if (req.validationError) {
        return reply.code(400).send(panelErrorBody('server.instance.commandInvalid'));
      }
      try {
        processManager.sendCommand(req.params.id, req.body.command);
        return { ok: true };
      } catch (err) {
        return sendRouteError(reply, err);
      }
    },
  );
}
