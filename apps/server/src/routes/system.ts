import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  installJavaBodySchema,
  updateAccessModeBodySchema,
  updateAutoRestartBodySchema,
  updateDownloadSourceBodySchema,
  updatePanelNetworkBodySchema,
  updatePublicHostBodySchema,
  type AutoRestartSettings,
  type DashboardMetrics,
  type DownloadSourceSetting,
  type InstallJavaRequest,
  type JavaRuntimeListResult,
  type PanelInfo,
  type PublicHostSetting,
  type UpdateDirectAccessRequest,
  type UpdatePanelNetworkRequest,
  type UpdatePublicHostRequest,
} from '@mystry/shared';
import { getDownloadSource, setDownloadSource } from '../services/download-sources.js';
import { autoRestartService } from '../services/auto-restart-service.js';
import { getAutoRestartSettings, setAutoRestartSettings } from '../services/auto-restart-settings.js';
import { detectJava } from '../services/java-detect.js';
import { cancelJavaInstall, installableJavaMajors, startJavaInstall } from '../services/java-install-service.js';
import { scanJavaRuntimes } from '../services/java-runtime-service.js';
import { getSharedMetricsService } from '../services/stats-service.js';
import {
  getPanelNetworkJoinInfo,
  refreshPanelNetworkDevices,
  resetPanelNetworkSecret,
  updatePanelNetwork,
} from '../services/panel-network.js';
import { getPublicHost, setPublicHost } from '../services/public-host.js';
import {
  getRemoteAccessStatus,
  renewPanelCertificate,
  setAccessMode,
  type AccessMode,
} from '../services/remote-access-service.js';
import { config } from '../config.js';
import { assertAdministrator } from '../http-auth.js';
import { sendRouteError } from '../http-errors.js';
import { instanceScope } from '../services/access-service.js';
import { recordPanelEvent } from '../services/event-service.js';
import { panelErrorBody } from '../utils/errors.js';

export async function systemRoutes(app: FastifyInstance): Promise<void> {
  const metrics = getSharedMetricsService();
  app.get('/api/system/metrics', { config: { access: 'signedIn' } }, async (req): Promise<DashboardMetrics> => {
    const sample = await metrics.get();
    const shown = instanceScope(req.account!).instancesWith('instance.view');
    // The sample is cached and shared between requests, so the instances a member may not see are left out of a copy.
    const instances = Object.entries(sample.instances).filter(([id]) => shown === null || shown.includes(id));
    return { ...sample, instances: Object.fromEntries(instances) };
  });

  // Panel runtime info: the listen address and directories shown on the "Panel Settings" page, and the limits the web UI follows.
  // Read-only, returning only non-secret items from the config file.
  app.get('/api/system/panel-info', (): PanelInfo => ({
    host: config.host,
    port: config.port,
    dataDir: path.resolve(config.dataDir),
    backupDir: path.resolve(config.backupDir),
    configPath: path.resolve(config.configPath),
    maxTextFileBytes: config.maxTextFileBytes,
  }));

  app.get('/api/system/download-source', (): DownloadSourceSetting => ({ source: getDownloadSource() }));

  app.put<{ Body: DownloadSourceSetting }>(
    '/api/system/download-source',
    { attachValidation: true, schema: { body: updateDownloadSourceBodySchema } },
    async (req, reply) => {
      if (req.validationError) {
        return reply.code(400).send(panelErrorBody('server.system.downloadSourceInvalid'));
      }
      try {
        setDownloadSource(req.body.source);
        recordPanelEvent({
          category: 'action',
          tone: 'success',
          eventType: 'settings.downloadSourceUpdated',
          actor: req.account!,
          minAccess: 'admin',
          message: { key: 'server.events.settings.downloadSourceUpdated' },
        });
        return { source: getDownloadSource() } satisfies DownloadSourceSetting;
      } catch (err) {
        return sendRouteError(reply, err, 500);
      }
    },
  );

  app.get('/api/system/auto-restart', (): AutoRestartSettings => getAutoRestartSettings());

  app.put<{ Body: AutoRestartSettings }>(
    '/api/system/auto-restart',
    { attachValidation: true, schema: { body: updateAutoRestartBodySchema } },
    async (req, reply) => {
      if (req.validationError) {
        return reply.code(400).send(panelErrorBody('server.system.autoRestartInvalid'));
      }
      try {
        setAutoRestartSettings(req.body);
        if (!req.body.enabled) autoRestartService.cancelAll();
        recordPanelEvent({
          category: 'action',
          tone: 'success',
          eventType: 'settings.autoRestartUpdated',
          actor: req.account!,
          minAccess: 'admin',
          message: { key: 'server.events.settings.autoRestartUpdated' },
        });
        return getAutoRestartSettings();
      } catch (err) {
        return sendRouteError(reply, err, 500);
      }
    },
  );

  // ---- Access the panel from other devices: any signed-in user can toggle it, not limited to this machine ----

  app.get('/api/system/remote-access', async (_req, reply) => {
    try {
      await refreshPanelNetworkDevices();
      return await getRemoteAccessStatus();
    } catch (err) {
      return sendRouteError(reply, err, 500);
    }
  });

  for (const mode of ['direct', 'overlay'] as const satisfies readonly AccessMode[]) {
    app.put<{ Body: UpdateDirectAccessRequest }>(
      `/api/system/remote-access/${mode}`,
      { attachValidation: true, schema: { body: updateAccessModeBodySchema } },
      async (req, reply) => {
        if (req.validationError) {
          return reply.code(400).send(panelErrorBody('server.remoteAccess.invalidRequest'));
        }
        try {
          const status = await setAccessMode(mode, req.body, req.ip);
          recordPanelEvent({
            category: 'action',
            tone: 'success',
            eventType: 'settings.remoteAccessUpdated',
            actor: req.account!,
            minAccess: 'admin',
            message: { key: 'server.events.settings.remoteAccessUpdated' },
          });
          return status;
        } catch (err) {
          return sendRouteError(reply, err, 500);
        }
      },
    );
  }

  app.post('/api/system/remote-access/certificate', async (req, reply) => {
    try {
      const status = await renewPanelCertificate(req.ip);
      recordPanelEvent({
        category: 'action',
        tone: 'success',
        eventType: 'settings.certificateRenewed',
        actor: req.account!,
        minAccess: 'admin',
        message: { key: 'server.events.settings.certificateRenewed' },
      });
      return status;
    } catch (err) {
      return sendRouteError(reply, err, 500);
    }
  });

  app.put<{ Body: UpdatePanelNetworkRequest }>(
    '/api/system/remote-access/panel-network',
    { attachValidation: true, schema: { body: updatePanelNetworkBodySchema } },
    async (req, reply) => {
      if (req.validationError) {
        return reply.code(400).send(panelErrorBody('server.panelNetwork.invalidRequest'));
      }
      try {
        const status = updatePanelNetwork(req.body, req.ip);
        recordPanelEvent({
          category: 'action',
          tone: 'success',
          eventType: 'settings.panelNetworkUpdated',
          actor: req.account!,
          minAccess: 'admin',
          message: { key: 'server.events.settings.panelNetworkUpdated' },
        });
        return status;
      } catch (err) {
        return sendRouteError(reply, err, 400);
      }
    },
  );

  // Contains the network secret: requested only when the user reaches the "join from a phone" step, and the response is not cached.
  app.get('/api/system/remote-access/panel-network/join', async (_req, reply) => {
    try {
      reply.header('Cache-Control', 'no-store');
      return getPanelNetworkJoinInfo();
    } catch (err) {
      return sendRouteError(reply, err, 400);
    }
  });

  app.post('/api/system/remote-access/panel-network/reset-secret', async (req, reply) => {
    try {
      const status = resetPanelNetworkSecret(req.ip);
      recordPanelEvent({
        category: 'action',
        tone: 'info',
        eventType: 'settings.panelNetworkSecretReset',
        actor: req.account!,
        minAccess: 'admin',
        message: { key: 'server.events.settings.panelNetworkSecretReset' },
      });
      return status;
    } catch (err) {
      return sendRouteError(reply, err, 400);
    }
  });

  app.get('/api/system/public-host', (): PublicHostSetting => ({ publicHost: getPublicHost() }));

  app.put<{ Body: UpdatePublicHostRequest }>(
    '/api/system/public-host',
    { attachValidation: true, schema: { body: updatePublicHostBodySchema } },
    async (req, reply) => {
      if (req.validationError) {
        return reply.code(400).send(panelErrorBody('server.publicHost.invalid'));
      }
      try {
        const result = { publicHost: setPublicHost(req.body.host) } satisfies PublicHostSetting;
        recordPanelEvent({
          category: 'action',
          tone: 'success',
          eventType: 'settings.publicHostUpdated',
          actor: req.account!,
          minAccess: 'admin',
          message: { key: 'server.events.settings.publicHostUpdated' },
        });
        return result;
      } catch (err) {
        return sendRouteError(reply, err, 400);
      }
    },
  );

  // Members choose a Java runtime in the settings of an instance they manage.
  const javaChoice = { config: { access: { anyInstance: 'settings' } } } as const;

  app.get('/api/system/java', javaChoice, async (_req, reply) => {
    try {
      return await detectJava();
    } catch (err) {
      return sendRouteError(reply, err, 500);
    }
  });

  app.get<{ Querystring: { refresh?: string } }>(
    '/api/system/java-runtimes',
    javaChoice,
    async (req, reply) => {
      try {
        // A forced rescan runs every java it finds and skips the cache, so only administrators may ask for one.
        if (req.query.refresh === '1') assertAdministrator(req);
        const runtimes = await scanJavaRuntimes(req.query.refresh === '1');
        const shown = req.account!.role === 'admin' ? runtimes : runtimes.map((runtime) => ({ ...runtime, path: null }));
        return { runtimes: shown, installable: installableJavaMajors() } satisfies JavaRuntimeListResult;
      } catch (err) {
        return sendRouteError(reply, err, 500);
      }
    },
  );

  // One-click Java install: only accepts major versions whose installer the panel has pinned, and returns a background task;
  // when the same major version is already being installed, that task is returned.
  app.post<{ Body: InstallJavaRequest }>(
    '/api/system/java-runtimes/install',
    { attachValidation: true, schema: { body: installJavaBodySchema } },
    async (req, reply) => {
      if (req.validationError) {
        const major = (req.body as { major?: unknown } | undefined)?.major;
        return reply.code(400).send(panelErrorBody('server.jvm.javaInstall.unsupportedMajor', { major: String(major ?? '') }));
      }
      try {
        return await startJavaInstall(req.body.major);
      } catch (err) {
        return sendRouteError(reply, err);
      }
    },
  );

  // Cancel a one-click install: only accepts a Java install task still in progress (any other task ID gets 409) and returns the task's current state;
  // a running task becomes cancelled only after the download stops and the temp directory is cleaned up, so the frontend keeps polling until it ends.
  app.post<{ Params: { taskId: string } }>(
    '/api/system/java-runtimes/install/:taskId/cancel',
    async (req, reply) => {
      try {
        return cancelJavaInstall(req.params.taskId);
      } catch (err) {
        return sendRouteError(reply, err);
      }
    },
  );
}
