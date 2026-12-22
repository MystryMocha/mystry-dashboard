/**
 * Persistent panel events backing the Activity drawer history and toast notifications.
 * Every write is isolated in try/catch so a storage error never breaks a primary request or process listener.
 */
import type { EventEmitter } from 'node:events';
import {
  isPanelMessage,
  renderPanelMessage,
  type AuthUser,
  type EventCategory,
  type EventMinAccess,
  type EventTone,
  type InstanceStatus,
  type ListEventsResult,
  type MarkEventsReadResult,
  type PanelEvent,
  type PanelMessage,
  type ServerMessageKey,
  type TaskInfo,
} from '@mystry/shared';
import { getDb, isDbReady, type PanelEventRow, type UserEventCursorRow } from '../db.js';
import { nowIso } from '../utils/path.js';
import { listUserGrants } from './access-service.js';
import { processManager } from './process-manager.js';

export const EVENT_RETENTION_LIMIT = 1000;
const PRUNE_EVERY_WRITES = 25;
const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;

export type EventActor = Pick<AuthUser, 'id' | 'username'> | null;
export type EventInstanceRef = { id: string; name?: string | null } | null;
export type EventText = PanelMessage | string;

export type RecordPanelEventInput = {
  category: EventCategory;
  tone: EventTone;
  eventType: string;
  actor?: EventActor;
  instance?: EventInstanceRef;
  minAccess: EventMinAccess;
  message: EventText;
  error?: EventText | null;
};

export type ListPanelEventsOptions = {
  limit?: number;
  beforeId?: number;
  afterId?: number;
  category?: EventCategory;
};

type AccountRef = Pick<AuthUser, 'id' | 'role'>;

type ProcessEventSource = Pick<EventEmitter, 'on' | 'off'> & {
  exitedAfterReady: (instanceId: string) => boolean;
};

let writesSincePrune = 0;

function textColumns(value: EventText): [text: string, i18n: string | null] {
  return typeof value === 'string'
    ? [value, null]
    : [renderPanelMessage(value), JSON.stringify(value)];
}

function parseMessageColumn(value: string | null): PanelMessage | undefined {
  if (!value) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return isPanelMessage(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function rowToEvent(row: PanelEventRow): PanelEvent {
  const messageI18n = parseMessageColumn(row.message_i18n);
  const errorI18n = parseMessageColumn(row.error_i18n);
  return {
    id: Number(row.id),
    createdAt: row.created_at,
    category: row.category,
    tone: row.tone,
    eventType: row.event_type,
    actorUsername: row.actor_username,
    instanceId: row.instance_id,
    instanceName: row.instance_name,
    message: row.message,
    ...(messageI18n ? { messageI18n } : {}),
    ...(row.error !== null ? { error: row.error } : {}),
    ...(errorI18n ? { errorI18n } : {}),
  };
}

function resolveInstanceName(instance: EventInstanceRef): string | null {
  if (!instance?.id) return null;
  if (typeof instance.name === 'string') return instance.name;
  const row = getDb().prepare('SELECT name FROM instances WHERE id = ?').get(instance.id) as { name: string } | undefined;
  return row?.name ?? null;
}

/** Keeps only the newest `maxRows` events while leaving the AUTOINCREMENT sequence monotonic. */
export function prunePanelEvents(maxRows = EVENT_RETENTION_LIMIT): number {
  if (!isDbReady()) return 0;
  try {
    const safeMax = Math.max(0, Math.floor(maxRows));
    if (safeMax === 0) {
      return Number(getDb().prepare('DELETE FROM panel_events').run().changes ?? 0);
    }
    const cutoff = getDb()
      .prepare('SELECT id FROM panel_events ORDER BY id DESC LIMIT 1 OFFSET ?')
      .get(safeMax) as { id: number } | undefined;
    if (!cutoff) return 0;
    return Number(getDb().prepare('DELETE FROM panel_events WHERE id <= ?').run(cutoff.id).changes ?? 0);
  } catch (error) {
    console.warn('Failed to prune panel events', error);
    return 0;
  }
}

export function recordPanelEvent(input: RecordPanelEventInput): number | null {
  if (!isDbReady()) return null;
  try {
    const [messageText, messageI18n] = textColumns(input.message);
    const [errorText, errorI18n] = input.error != null ? textColumns(input.error) : [null, null];
    const instanceId = input.instance?.id ?? null;
    const instanceName = resolveInstanceName(input.instance ?? null);
    const result = getDb()
      .prepare(
        `INSERT INTO panel_events (
          created_at, category, tone, event_type,
          actor_user_id, actor_username, instance_id, instance_name,
          min_access, message, message_i18n, error, error_i18n
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        nowIso(),
        input.category,
        input.tone,
        input.eventType,
        input.actor?.id ?? null,
        input.actor?.username ?? null,
        instanceId,
        instanceName,
        input.minAccess,
        messageText,
        messageI18n,
        errorText,
        errorI18n,
      );
    writesSincePrune += 1;
    if (writesSincePrune >= PRUNE_EVERY_WRITES) {
      writesSincePrune = 0;
      prunePanelEvents(EVENT_RETENTION_LIMIT);
    }
    return Number(result.lastInsertRowid);
  } catch (error) {
    console.warn('Failed to record panel event', error);
    return null;
  }
}

function visibilityClause(account: AccountRef): { sql: string; params: Array<string> } {
  if (account.role === 'admin') return { sql: '1 = 1', params: [] };
  const grants = listUserGrants(account.id);
  const viewIds: string[] = [];
  const operateIds: string[] = [];
  const manageIds: string[] = [];
  for (const grant of grants) {
    viewIds.push(grant.instanceId);
    if (grant.level === 'operate' || grant.level === 'manage') operateIds.push(grant.instanceId);
    if (grant.level === 'manage') manageIds.push(grant.instanceId);
  }
  return {
    sql: `(
      (min_access = 'self' AND actor_user_id = ?)
      OR (min_access = 'view' AND instance_id IN (SELECT value FROM json_each(?)))
      OR (min_access = 'operate' AND instance_id IN (SELECT value FROM json_each(?)))
      OR (min_access = 'manage' AND instance_id IN (SELECT value FROM json_each(?)))
    )`,
    params: [
      account.id,
      JSON.stringify(viewIds),
      JSON.stringify(operateIds),
      JSON.stringify(manageIds),
    ],
  };
}

function readCursor(userId: string): number {
  const row = getDb()
    .prepare('SELECT last_read_event_id FROM user_event_cursors WHERE user_id = ?')
    .get(userId) as Pick<UserEventCursorRow, 'last_read_event_id'> | undefined;
  return row ? Number(row.last_read_event_id) : 0;
}

function visibleSummary(account: AccountRef, cursor: number): { latestId: number; unreadCount: number } {
  const scope = visibilityClause(account);
  const row = getDb()
    .prepare(
      `SELECT
        COALESCE(MAX(id), 0) AS latest_id,
        COALESCE(SUM(CASE WHEN id > ? THEN 1 ELSE 0 END), 0) AS unread_count
      FROM panel_events
      WHERE ${scope.sql}`,
    )
    .get(cursor, ...scope.params) as { latest_id: number; unread_count: number };
  return { latestId: Number(row.latest_id), unreadCount: Number(row.unread_count) };
}

export function listPanelEvents(account: AccountRef, options: ListPanelEventsOptions = {}): ListEventsResult {
  const limit = Math.min(Math.max(1, Math.floor(options.limit ?? DEFAULT_LIMIT)), MAX_LIMIT);
  const scope = visibilityClause(account);
  const conditions = [scope.sql];
  const params: Array<string | number> = [...scope.params];
  if (options.beforeId !== undefined) {
    conditions.push('id < ?');
    params.push(options.beforeId);
  }
  if (options.afterId !== undefined) {
    conditions.push('id > ?');
    params.push(options.afterId);
  }
  if (options.category !== undefined) {
    conditions.push('category = ?');
    params.push(options.category);
  }
  // Incremental afterId-only polling walks forward (ASC) so a full page never skips older unseen events.
  const order = options.afterId !== undefined && options.beforeId === undefined ? 'ASC' : 'DESC';
  const rows = getDb()
    .prepare(`SELECT * FROM panel_events WHERE ${conditions.join(' AND ')} ORDER BY id ${order} LIMIT ?`)
    .all(...params, limit + 1) as PanelEventRow[];
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const cursor = readCursor(account.id);
  const { latestId, unreadCount } = visibleSummary(account, cursor);
  return {
    events: pageRows.map(rowToEvent),
    unreadCount,
    latestId,
    hasMore,
  };
}

export function markPanelEventsRead(account: AccountRef, lastReadId: number): MarkEventsReadResult {
  // Clamp to the newest event visible to this account so a bad or future cursor can never hide later events.
  const { latestId } = visibleSummary(account, 0);
  const safeId = Math.min(Math.max(0, Math.floor(lastReadId)), latestId);
  const now = nowIso();
  const stored = getDb()
    .prepare(
      `INSERT INTO user_event_cursors (user_id, last_read_event_id, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET
         last_read_event_id = MAX(user_event_cursors.last_read_event_id, excluded.last_read_event_id),
         updated_at = excluded.updated_at
       RETURNING last_read_event_id`,
    )
    .get(account.id, safeId, now) as Pick<UserEventCursorRow, 'last_read_event_id'>;
  const cursor = Number(stored.last_read_event_id);
  const { unreadCount } = visibleSummary(account, cursor);
  return { lastReadId: cursor, unreadCount };
}

const TASK_EVENT_KEYS: Record<TaskInfo['type'], Record<'completed' | 'cancelled' | 'failed', ServerMessageKey>> = {
  download: {
    completed: 'server.events.task.download.completed',
    cancelled: 'server.events.task.download.cancelled',
    failed: 'server.events.task.download.failed',
  },
  extract: {
    completed: 'server.events.task.extract.completed',
    cancelled: 'server.events.task.extract.cancelled',
    failed: 'server.events.task.extract.failed',
  },
  deploy: {
    completed: 'server.events.task.deploy.completed',
    cancelled: 'server.events.task.deploy.cancelled',
    failed: 'server.events.task.deploy.failed',
  },
  import: {
    completed: 'server.events.task.import.completed',
    cancelled: 'server.events.task.import.cancelled',
    failed: 'server.events.task.import.failed',
  },
  backup: {
    completed: 'server.events.task.backup.completed',
    cancelled: 'server.events.task.backup.cancelled',
    failed: 'server.events.task.backup.failed',
  },
  restore: {
    completed: 'server.events.task.restore.completed',
    cancelled: 'server.events.task.restore.cancelled',
    failed: 'server.events.task.restore.failed',
  },
};

export function recordTaskSettledEvent(
  taskType: TaskInfo['type'],
  outcome: 'completed' | 'cancelled' | 'failed',
  taskInstanceId: string | null,
  resultInstanceId: string | null = null,
  error?: EventText | null,
): number | null {
  const tone: EventTone = outcome === 'completed' ? 'success' : outcome === 'cancelled' ? 'info' : 'danger';
  const instanceId = taskInstanceId ?? resultInstanceId;
  return recordPanelEvent({
    category: 'task',
    tone,
    eventType: `task.${outcome}`,
    instance: instanceId ? { id: instanceId } : null,
    // Visibility follows the task's owning instance (matching GET /api/tasks), not a newly deployed result instance.
    minAccess: taskInstanceId ? 'operate' : 'admin',
    message: { key: TASK_EVENT_KEYS[taskType][outcome] },
    error: outcome === 'failed' ? error ?? null : null,
  });
}

let attachedSource: ProcessEventSource | null = null;
let onProcessStatusListener: ((instanceId: string, status: InstanceStatus) => void) | null = null;

export function attachProcessEventLifecycle(events: ProcessEventSource = processManager): void {
  if (attachedSource === events) return;
  detachProcessEventLifecycle();
  onProcessStatusListener = (instanceId: string, status: InstanceStatus) => {
    if (status !== 'crashed') return;
    const afterReady = events.exitedAfterReady(instanceId);
    recordPanelEvent({
      category: 'system',
      tone: 'danger',
      eventType: afterReady ? 'instance.crashed' : 'instance.startFailed',
      instance: { id: instanceId },
      minAccess: 'view',
      message: { key: afterReady ? 'server.events.instance.crashed' : 'server.events.instance.startFailed' },
    });
  };
  events.on('status', onProcessStatusListener);
  attachedSource = events;
}

export function detachProcessEventLifecycle(events?: ProcessEventSource): void {
  if (!attachedSource || !onProcessStatusListener) return;
  if (events && events !== attachedSource) return;
  attachedSource.off('status', onProcessStatusListener);
  attachedSource = null;
  onProcessStatusListener = null;
}
