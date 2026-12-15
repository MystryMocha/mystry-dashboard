import type { FastifyInstance } from 'fastify';
import { statsOverviewQuerySchema, type StatsOverview, type StatsRange } from '@mystry/shared';
import { sendRouteError } from '../http-errors.js';
import { instanceScope } from '../services/access-service.js';
import { getStatsOverview } from '../services/stats-service.js';
import { panelErrorBody } from '../utils/errors.js';

export async function statsRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { range?: StatsRange } }>(
    '/api/stats/overview',
    { attachValidation: true, schema: { querystring: statsOverviewQuerySchema }, config: { access: 'signedIn' } },
    async (req, reply) => {
      if (req.validationError) {
        return reply.code(400).send(panelErrorBody('server.system.statsRangeInvalid'));
      }
      try {
        const instanceIds = instanceScope(req.account!).instancesWith('instance.view');
        return getStatsOverview(req.query.range ?? '7d', { instanceIds }) satisfies StatsOverview;
      } catch (err) {
        return sendRouteError(reply, err, 500);
      }
    },
  );
}
