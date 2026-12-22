import fs from 'node:fs';
import { nanoid } from 'nanoid';
import { isPanelMessage, renderPanelMessage, type PanelMessage, type TaskInfo } from '@mystry/shared';
import { config } from '../config.js';
import { getDb, type TaskRow } from '../db.js';
import { inInstances } from '../utils/instance-filter.js';
import { nowIso } from '../utils/path.js';
import { getInstanceRow } from './instance-service.js';
import {
  removeTaskStagingTreeSync,
  stagingMarkerMatches,
  taskStagingDir,
} from './task-staging-service.js';
import { errorMessage, hasErrorCode, PanelError, toPanelMessage } from '../utils/errors.js';
import { recordTaskSettledEvent } from './event-service.js';

export class TaskCapacityError extends PanelError {
  readonly code = 'TASK_CAPACITY';

  constructor() {
    super('server.tasks.capacity');
    this.name = 'TaskCapacityError';
  }
}

export class TaskShuttingDownError extends PanelError {
  readonly code = 'TASK_SHUTTING_DOWN';

  constructor() {
    super('server.tasks.shuttingDown');
    this.name = 'TaskShuttingDownError';
  }
}

export function isTaskCapacityError(error: unknown): error is TaskCapacityError {
  return error instanceof TaskCapacityError
    || hasErrorCode(error, 'TASK_CAPACITY');
}

export function isTaskShuttingDownError(error: unknown): error is TaskShuttingDownError {
  return error instanceof TaskShuttingDownError
    || hasErrorCode(error, 'TASK_SHUTTING_DOWN');
}

type TaskWorker = (
  taskId: string,
  signal: AbortSignal,
  report: (progress: number, msg: PanelMessage) => void,
) => Promise<TaskInfo['result'] | void>;

type QueuedTask = {
  task: TaskInfo;
  instanceId: string | null;
  worker: TaskWorker;
  timeoutMs: number;
  onSettled?: () => void;
};

export type BackgroundTaskOptions = {
  /** Time limit for a single task (counted from when it starts running, excluding queue time), TASK_TIMEOUT_MS by default. */
  timeoutMs?: number;
  /** Accepts the task only while no other task is running or queued; throws TaskCapacityError otherwise. */
  onlyWhenIdle?: boolean;
  /**
   * Called once when an accepted task is over, whichever way: the worker returned or threw, the task failed before
   * its worker was called, or it was cancelled or shut down while still waiting. Whatever was taken for the task
   * before queueing it is released here rather than at the end of the worker, which does not run in the last two cases.
   * Not called when runBackgroundTask itself throws: the task was never accepted then.
   */
  onSettled?: () => void;
  /** The instance the task works on. Members see a task only through the instance it belongs to. */
  instanceId?: string;
};

const taskQueue: QueuedTask[] = [];
let runningTasks = 0;
let shuttingDown = false;
const runningControllers = new Map<string, AbortController>();
const runningExecutions = new Map<string, Promise<void>>();
/** Tasks the user asked to cancel that are waiting for the worker to finish up; on ending they are recorded as "you cancelled this task" based on this, not as ordinary failures. */
const userCancelled = new Set<string>();
const PROGRESS_WRITE_INTERVAL_MS = 250;

type TaskResultPayload = {
  instanceId?: string;
  stagingToken?: string;
};

/** Reads the localized message column; ignored when the content is corrupted or the key no longer exists, falling back to showing the original text. */
function parseMessageColumn(value: string | null): PanelMessage | undefined {
  if (!value) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return isPanelMessage(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Task text: translatable messages write both the English text and the key; plain text (raw errors or legacy calls) writes only the original text. */
export type TaskText = PanelMessage | string;

function textColumns(value: TaskText): [text: string, i18n: string | null] {
  return typeof value === 'string'
    ? [value, null]
    : [renderPanelMessage(value), JSON.stringify(value)];
}

/** Failure reason: translatable errors keep the key, the rest use the English or raw text. */
function failureText(error: unknown): TaskText {
  return toPanelMessage(error) ?? errorMessage(error);
}

function rowToTask(row: TaskRow): TaskInfo {
  const messageI18n = parseMessageColumn(row.message_i18n);
  const errorI18n = parseMessageColumn(row.error_i18n);
  return {
    id: row.id,
    type: row.type as TaskInfo['type'],
    status: row.status as TaskInfo['status'],
    progress: row.progress,
    message: row.message,
    ...(messageI18n ? { messageI18n } : {}),
    result: row.result_json ? JSON.parse(row.result_json) : undefined,
    error: row.error ?? undefined,
    ...(errorI18n ? { errorI18n } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseTaskResult(row: TaskRow): TaskResultPayload | null {
  if (!row.result_json) return null;
  try {
    return JSON.parse(row.result_json) as TaskResultPayload;
  } catch {
    return null;
  }
}

export function createTask(
  type: TaskInfo['type'],
  message: TaskText = { key: 'server.tasks.queued' },
  instanceId: string | null = null,
): TaskInfo {
  const id = nanoid(12);
  const now = nowIso();
  getDb()
    .prepare(
      `INSERT INTO tasks (id, type, status, phase, progress, message, message_i18n, result_json, error, error_i18n, instance_id, created_at, updated_at)
       VALUES (?, ?, 'pending', NULL, 0, ?, ?, NULL, NULL, NULL, ?, ?, ?)`,
    )
    .run(id, type, ...textColumns(message), instanceId, now, now);
  return getTask(id)!;
}

/** `instanceIds` hides every task outside those instances, as if it did not exist. */
export function getTask(id: string, instanceIds: readonly string[] | null = null): TaskInfo | null {
  const scope = inInstances(instanceIds);
  const row = getDb().prepare(`SELECT * FROM tasks WHERE id = ? AND ${scope.sql}`).get(id, ...scope.params) as TaskRow | undefined;
  return row ? rowToTask(row) : null;
}

/** Task center list: recent tasks in descending creation time, only of `instanceIds` when given; limit is bounded by the server. */
export function listTasks(limit = 50, instanceIds: readonly string[] | null = null): TaskInfo[] {
  const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 200);
  const scope = inInstances(instanceIds);
  const rows = getDb()
    .prepare(`SELECT * FROM tasks WHERE ${scope.sql} ORDER BY created_at DESC, id DESC LIMIT ?`)
    .all(...scope.params, safeLimit) as TaskRow[];
  return rows.map(rowToTask);
}

export type TaskPatch = Partial<Pick<TaskInfo, 'status' | 'progress' | 'result'>> & {
  message?: TaskText;
  /** null clears the failure reason. */
  error?: TaskText | null;
};

export function updateTask(
  id: string,
  patch: TaskPatch,
  options?: { phase?: string | null },
): TaskInfo {
  const row = getDb().prepare('SELECT * FROM tasks WHERE id = ?').get(id) as TaskRow | undefined;
  if (!row) throw new PanelError('server.tasks.notFound');
  const now = nowIso();
  const phase = options?.phase !== undefined ? options.phase : row.phase;
  const updated = getDb()
    .prepare(
      `UPDATE tasks SET
        status = ?,
        phase = ?,
        progress = ?,
        message = ?,
        message_i18n = ?,
        result_json = ?,
        error = ?,
        error_i18n = ?,
        updated_at = ?
      WHERE id = ?
      RETURNING *`,
    )
    .get(
      patch.status ?? row.status,
      phase,
      patch.progress ?? row.progress,
      ...(patch.message !== undefined ? textColumns(patch.message) : [row.message, row.message_i18n]),
      patch.result !== undefined ? JSON.stringify(patch.result) : row.result_json,
      ...(patch.error === null
        ? [null, null]
        : patch.error !== undefined
          ? textColumns(patch.error)
          : [row.error, row.error_i18n]),
      now,
      id,
    ) as TaskRow;
  return rowToTask(updated);
}

/** Records task staging resources, so only half-finished directories are cleaned up after a crash. */
export function recordTaskStaging(taskId: string, instanceId: string, stagingToken: string): TaskInfo {
  return updateTask(
    taskId,
    { result: { instanceId, stagingToken } },
    { phase: 'staging' },
  );
}

export type InterruptedTaskRecovery = {
  interrupted: number;
  cleanedStaging: number;
  stagingCleanupFailures: number;
};

function tryCleanInterruptedStaging(row: TaskRow): { cleaned: boolean; cleanupError: TaskText | null } {
  const result = parseTaskResult(row);
  if (!result?.instanceId || !result.stagingToken) {
    return { cleaned: false, cleanupError: null };
  }
  const stagingPath = taskStagingDir(row.id, result.instanceId, config.dataDir);
  if (!fs.existsSync(stagingPath)) {
    return { cleaned: false, cleanupError: null };
  }
  const marker = {
    version: 1 as const,
    taskId: row.id,
    instanceId: result.instanceId,
    token: result.stagingToken,
  };
  if (!stagingMarkerMatches(stagingPath, marker)) {
    return { cleaned: false, cleanupError: { key: 'server.tasks.stagingMarkerMismatch' } };
  }
  try {
    removeTaskStagingTreeSync(row.id, result.instanceId, config.dataDir);
    return { cleaned: true, cleanupError: null };
  } catch (error) {
    return {
      cleaned: false,
      cleanupError: failureText(error),
    };
  }
}

/**
 * In-memory workers cannot be resumed across panel processes; at startup, leftover tasks are settled into the failed final state.
 * Only half-finished items provably inside .mystry-staging are cleaned up; registered instances and the final instances directory are never deleted.
 */
export function recoverInterruptedTasks(): InterruptedTaskRecovery {
  const rows = getDb()
    .prepare("SELECT * FROM tasks WHERE status IN ('pending', 'running') ORDER BY created_at")
    .all() as TaskRow[];
  let cleanedStaging = 0;
  let stagingCleanupFailures = 0;
  const update = getDb().prepare(
    `UPDATE tasks
     SET status = 'failed', phase = 'failed', message = ?, message_i18n = ?, error = ?, error_i18n = ?,
       result_json = ?, updated_at = ?
     WHERE id = ?`,
  );
  const markFailed = (error: TaskText, resultJson: string | null, id: string) => {
    update.run(...textColumns({ key: 'server.tasks.interrupted' }), ...textColumns(error), resultJson, nowIso(), id);
  };

  for (const row of rows) {
    const result = parseTaskResult(row);
    const instanceId = result?.instanceId;
    const stagingCleanup = tryCleanInterruptedStaging(row);
    if (stagingCleanup.cleaned) {
      cleanedStaging += 1;
    } else if (stagingCleanup.cleanupError) {
      stagingCleanupFailures += 1;
    }

    // The final instance directory and database record are always kept, even when the task did not complete.
    const cleanupFailed: TaskText | null = stagingCleanup.cleanupError
      ? { key: 'server.tasks.restartCleanupFailed', params: { reason: stagingCleanup.cleanupError } }
      : null;
    if (instanceId && getInstanceRow(instanceId)) {
      markFailed(cleanupFailed ?? { key: 'server.tasks.restartLostKeptInstance' }, row.result_json, row.id);
      continue;
    }

    markFailed(
      cleanupFailed ?? { key: 'server.tasks.restartLost' },
      stagingCleanup.cleaned ? null : row.result_json,
      row.id,
    );
  }

  return { interrupted: rows.length, cleanedStaging, stagingCleanupFailures };
}

function settle(item: QueuedTask): void {
  try {
    item.onSettled?.();
  } catch (error) {
    // A callback that throws must not stop the queue from moving on, nor a shutdown from ending the tasks behind this one.
    console.warn(`任务 ${item.task.id} 结束后的收尾出错`, error);
  }
}

function drainTaskQueue(): void {
  while (!shuttingDown && runningTasks < config.maxConcurrentTasks && taskQueue.length > 0) {
    const item = taskQueue.shift()!;
    runningTasks += 1;
    const controller = new AbortController();
    runningControllers.set(item.task.id, controller);
    const execution = executeTask(item, controller)
      .catch((error) => {
        console.error(`任务 ${item.task.id} 执行出现未捕获异常`, error);
      })
      .finally(() => {
        runningTasks -= 1;
        runningControllers.delete(item.task.id);
        runningExecutions.delete(item.task.id);
        settle(item);
        drainTaskQueue();
      });
    runningExecutions.set(item.task.id, execution);
    void execution;
  }
}

async function executeTask(item: QueuedTask, controller: AbortController): Promise<void> {
  let timedOut = false;
  let ended = false;
  let result: TaskInfo['result'] | void = undefined;
  let failure: unknown;
  let failed = false;

  let lastProgressWriteAt = 0;
  let lastProgressValue: number | null = null;
  let lastMessageKey: string | null = null;
  let lastMessageJson: string | null = null;
  let pendingProgress: { progress: number; msg: PanelMessage; msgJson: string } | null = null;
  let progressTimer: NodeJS.Timeout | undefined;

  const clearPendingProgress = () => {
    if (progressTimer) {
      clearTimeout(progressTimer);
      progressTimer = undefined;
    }
    pendingProgress = null;
  };

  const writeProgress = (progress: number, msg: PanelMessage, msgJson: string, now: number) => {
    clearPendingProgress();
    lastProgressWriteAt = now;
    lastProgressValue = progress;
    lastMessageKey = msg.key;
    lastMessageJson = msgJson;
    try {
      updateTask(item.task.id, { progress, message: msg, status: 'running' });
    } catch (persistError) {
      // Progress updates are non-critical telemetry; a transient SQLite failure must not abort the worker.
      console.error(`写入任务 ${item.task.id} 进度失败`, persistError);
    }
  };

  // Download streams call report() per network chunk; throttle same-stage updates so SQLite WAL fsyncs stay bounded while stage changes and trailing updates flush promptly.
  const report = (progress: number, msg: PanelMessage) => {
    if (ended || controller.signal.aborted) return;
    const msgJson = JSON.stringify(msg);
    if (progress === lastProgressValue && msgJson === lastMessageJson) return;
    const now = Date.now();
    const elapsed = now - lastProgressWriteAt;
    if (msg.key !== lastMessageKey || progress >= 100 || elapsed >= PROGRESS_WRITE_INTERVAL_MS) {
      writeProgress(progress, msg, msgJson, now);
      return;
    }
    pendingProgress = { progress, msg, msgJson };
    if (!progressTimer) {
      progressTimer = setTimeout(() => {
        progressTimer = undefined;
        if (ended || controller.signal.aborted || !pendingProgress) {
          pendingProgress = null;
          return;
        }
        const next = pendingProgress;
        pendingProgress = null;
        writeProgress(next.progress, next.msg, next.msgJson, Date.now());
      }, PROGRESS_WRITE_INTERVAL_MS - elapsed);
    }
  };

  try {
    updateTask(item.task.id, { status: 'running', message: item.task.messageI18n ?? item.task.message }, { phase: 'staging' });
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort(new PanelError('server.tasks.timeout'));
    }, item.timeoutMs);

    try {
      result = await item.worker(item.task.id, controller.signal, report);
      // A normal return from the worker counts as success. If a timeout/shutdown lands after the return, an instance that has already landed must not be rewritten as failed.
    } catch (error) {
      failure = error;
      failed = true;
    } finally {
      clearTimeout(timeout);
      clearPendingProgress();
      ended = true;
    }
  } catch (error) {
    failure = error;
    failed = true;
    ended = true;
  }

  // A cancel does not count once the worker has returned normally (see above), so the flag is cleared here too.
  const cancelledByUser = userCancelled.delete(item.task.id);
  // Persisting the terminal state can fail when the disk is full or SQLite is temporarily locked; never let it escape as an unhandled rejection and kill running servers.
  try {
    if (failed) {
      const error: TaskText = timedOut
        ? { key: 'server.tasks.timeout' }
        : cancelledByUser ? { key: 'server.tasks.cancelledByUser' } : failureText(failure);
      const abortedByShutdown = !timedOut && !cancelledByUser && failure instanceof PanelError && failure.messageKey === 'server.tasks.aborted';
      const outcome = (cancelledByUser && !timedOut) || abortedByShutdown ? 'cancelled' : 'failed';
      const message: TaskText = { key: cancelledByUser && !timedOut ? 'server.tasks.cancelled' : 'server.tasks.failed' };
      updateTask(item.task.id, { status: 'failed', message, error }, { phase: 'failed' });
      recordTaskSettledEvent(item.task.type, outcome, item.instanceId, null, outcome === 'failed' ? error : null);
      return;
    }

    updateTask(item.task.id, {
      status: 'completed',
      progress: 100,
      message: { key: 'server.tasks.completed' },
      result: result ?? undefined,
    }, { phase: 'completed' });
    recordTaskSettledEvent(item.task.type, 'completed', item.instanceId, result?.instanceId ?? null);
  } catch (persistError) {
    console.error(`写入任务 ${item.task.id} 终态失败`, persistError);
  }
}

export async function runBackgroundTask(
  type: TaskInfo['type'],
  message: PanelMessage,
  worker: TaskWorker,
  options: BackgroundTaskOptions = {},
): Promise<TaskInfo> {
  if (shuttingDown) {
    throw new TaskShuttingDownError();
  }
  if (options.onlyWhenIdle
    ? runningTasks > 0 || taskQueue.length > 0
    : runningTasks + taskQueue.length >= config.maxConcurrentTasks + config.maxQueuedTasks) {
    throw new TaskCapacityError();
  }

  const instanceId = options.instanceId ?? null;
  const task = createTask(type, message, instanceId);
  taskQueue.push({ task, instanceId, worker, timeoutMs: options.timeoutMs ?? config.taskTimeoutMs, onSettled: options.onSettled });
  drainTaskQueue();

  return getTask(task.id)!;
}

/**
 * The user cancels a task. A queued one is recorded as cancelled directly; a running one has its signal aborted, and after the worker finishes up on its own (cleaning temp files)
 * executeTask records it as cancelled, so the task may still be running on return. Returns false for one that has ended or is not in this process's queue.
 * Not every task can be interrupted safely, so the caller must confirm the task type first (currently only open to one-click Java install).
 */
export function cancelTask(id: string): boolean {
  const queuedIndex = taskQueue.findIndex((item) => item.task.id === id);
  if (queuedIndex !== -1) {
    const [item] = taskQueue.splice(queuedIndex, 1);
    try {
      updateTask(id, {
        status: 'failed',
        message: { key: 'server.tasks.cancelled' },
        error: { key: 'server.tasks.cancelledByUser' },
      }, { phase: 'failed' });
      recordTaskSettledEvent(item!.task.type, 'cancelled', item!.instanceId);
    } finally {
      settle(item!);
    }
    return true;
  }
  const controller = runningControllers.get(id);
  if (!controller) return false;
  if (!controller.signal.aborted) {
    userCancelled.add(id);
    controller.abort(new PanelError('server.tasks.cancelledByUser'));
  }
  return true;
}

/** Whether no task is running or waiting, and the queue is still accepting work. */
export function isTaskQueueIdle(): boolean {
  return !shuttingDown && runningTasks === 0 && taskQueue.length === 0;
}

export function getTaskActivity(): { running: number; queued: number } {
  return { running: runningTasks, queued: taskQueue.length };
}

/** Stops accepting tasks, cancels queued items and waits for running tasks to finish cleaning up. */
export async function shutdownTasks(): Promise<void> {
  shuttingDown = true;

  while (taskQueue.length > 0) {
    const item = taskQueue.shift()!;
    try {
      updateTask(item.task.id, {
        status: 'failed',
        message: { key: 'server.tasks.cancelled' },
        error: { key: 'server.tasks.cancelledByShutdown' },
      }, { phase: 'failed' });
      recordTaskSettledEvent(item.task.type, 'cancelled', item.instanceId);
    } catch (persistError) {
      // Shutdown must continue to stop running servers even when the database cannot be written.
      console.error(`关闭面板时更新排队任务 ${item.task.id} 状态失败`, persistError);
    } finally {
      settle(item);
    }
  }

  for (const controller of runningControllers.values()) {
    if (!controller.signal.aborted) {
      controller.abort(new PanelError('server.tasks.aborted'));
    }
  }

  await Promise.allSettled([...runningExecutions.values()]);
}

/** Tests only: restores the in-memory queue, so shutdownTasks does not pollute later cases. */
export function resetTaskRuntimeForTests(): void {
  shuttingDown = false;
  taskQueue.length = 0;
  runningTasks = 0;
  for (const controller of runningControllers.values()) {
    if (!controller.signal.aborted) controller.abort(new Error('测试重置'));
  }
  runningControllers.clear();
  runningExecutions.clear();
  userCancelled.clear();
}

