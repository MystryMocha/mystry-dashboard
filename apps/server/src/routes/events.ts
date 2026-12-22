import type { FastifyInstance } from 'fastify';
import {
  listEventsQuerySchema,
  markEventsReadBodySchema,
  type EventCategory,
  type ListEventsResult,
  type MarkEventsReadInput,
  type MarkEventsReadResult,
} from '@mystry/shared';
import { listPanelEvents, markPanelEventsRead } from '../services/event-service.js';

type ListEventsQuery = {
  limit?: number;
  beforeId?: number;
  afterId?: number;
  category?: EventCategory;
};

export async function eventRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: ListEventsQuery }>(
    '/api/events',
    { config: { access: 'signedIn' }, schema: { querystring: listEventsQuerySchema } },
    async (req): Promise<ListEventsResult> => listPanelEvents(req.account!, req.query),
  );

  app.post<{ Body: MarkEventsReadInput }>(
    '/api/events/read',
    { config: { access: 'signedIn' }, schema: { body: markEventsReadBodySchema } },
    async (req): Promise<MarkEventsReadResult> => markPanelEventsRead(req.account!, req.body.lastReadId),
  );
}
