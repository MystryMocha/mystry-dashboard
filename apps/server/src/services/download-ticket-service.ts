import { randomBytes } from 'node:crypto';
import {
  renderPanelMessage,
  type FileDownloadTicketResult,
  type FileDownloadTicketStatus,
  type FileDownloadTicketStatusResult,
  type PanelMessage,
} from '@mystry/shared';
import { config } from '../config.js';

/**
 * What a ticket opens: a file in an instance by its relative path, or one of its backups by ID. The kind is part of it because
 * a file and a backup can carry the same name.
 */
export type DownloadTicketTarget = { instanceId: string; kind: 'file' | 'backup'; name: string };

type DownloadTicketRecord = {
  userId: string;
  target: DownloadTicketTarget;
  status: FileDownloadTicketStatus;
  releaseSlot: () => void;
  expiresTimer: NodeJS.Timeout | null;
};

const tickets = new Map<string, DownloadTicketRecord>();

type EndedTicket = {
  userId: string;
  status: 'expired' | 'consumed' | 'failed';
  error?: string;
  errorI18n?: PanelMessage;
  expiresAt: number;
};

/** Ticket failure reason: a translatable message, or the raw error text of a Node.js stream. */
export type DownloadTicketFailure = PanelMessage | string;

/**
 * Short-lived tombstones for finished tickets, so frontend polling still gets the final state after the ticket leaves the in-memory pool:
 * expired for expiry, consumed for a completed download, failed with the reason for failure or cancel, instead of being mistaken for 404.
 */
const endedTickets = new Map<string, EndedTicket>();
const ENDED_TOMBSTONE_MS = 60_000;

/** setTimeout fires after 1 ms when asked to wait longer than this, so a longer ticket lifetime is waited out in steps. */
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

export type CancelReservedDownloadTicketResult = 'cancelled' | 'streaming' | 'not_found';

function noopRelease(): void {}

function releaseTicketSlot(record: DownloadTicketRecord): void {
  record.releaseSlot();
  record.releaseSlot = noopRelease;
}

function clearReservedExpiry(record: DownloadTicketRecord): void {
  if (!record.expiresTimer) return;
  clearTimeout(record.expiresTimer);
  record.expiresTimer = null;
}

function failureFields(failure?: DownloadTicketFailure): Pick<EndedTicket, 'error' | 'errorI18n'> {
  if (!failure) return {};
  if (typeof failure === 'string') return { error: failure };
  return { error: renderPanelMessage(failure), errorI18n: failure };
}

/** Releases the slot, removes it from the in-memory pool, and leaves a tombstone. */
function endTicket(
  ticket: string,
  record: DownloadTicketRecord,
  status: EndedTicket['status'],
  failure?: DownloadTicketFailure,
  now = Date.now(),
): void {
  clearReservedExpiry(record);
  releaseTicketSlot(record);
  tickets.delete(ticket);
  endedTickets.set(ticket, {
    userId: record.userId,
    status,
    ...failureFields(failure),
    expiresAt: now + ENDED_TOMBSTONE_MS,
  });
}

function expireReservedTicket(ticket: string, record: DownloadTicketRecord): void {
  if (tickets.get(ticket) !== record || record.status !== 'reserved') return;
  endTicket(ticket, record, 'expired', { key: 'server.files.download.ticketExpired' });
}

/**
 * Ends a reserved ticket once `delayMs` has passed; nothing else expires a reserved ticket. Timers do not follow the system clock,
 * so the ticket keeps its whole lifetime however the clock is changed meanwhile. Checking Date.now() instead would keep the ticket,
 * and its download slot, after the clock was set back, and end it early after the clock jumped forward.
 */
function scheduleReservedExpiry(ticket: string, record: DownloadTicketRecord, delayMs: number): void {
  clearReservedExpiry(record);
  const step = Math.min(delayMs, MAX_TIMER_DELAY_MS);
  record.expiresTimer = setTimeout(() => {
    record.expiresTimer = null;
    if (delayMs > step) scheduleReservedExpiry(ticket, record, delayMs - step);
    else expireReservedTicket(ticket, record);
  }, step);
  record.expiresTimer.unref?.();
}

function pruneExpired(now = Date.now()): void {
  for (const [ticket, value] of endedTickets) {
    if (value.expiresAt <= now) endedTickets.delete(ticket);
  }
}

/** Issued by POST: pre-claims a download slot and enters the reserved state. */
export function reserveDownloadTicket(
  userId: string,
  target: DownloadTicketTarget,
  releaseSlot: () => void,
): FileDownloadTicketResult {
  pruneExpired();
  const ticket = randomBytes(32).toString('base64url');
  const record: DownloadTicketRecord = {
    userId,
    // Only these fields: the route passes its request callbacks along with them, and a ticket must not keep those alive.
    target: { instanceId: target.instanceId, kind: target.kind, name: target.name },
    status: 'reserved',
    releaseSlot,
    expiresTimer: null,
  };
  tickets.set(ticket, record);
  scheduleReservedExpiry(ticket, record, config.fileDownloadTicketTtlSeconds * 1000);
  return { ticket, expiresIn: config.fileDownloadTicketTtlSeconds };
}

export function getDownloadTicketStatus(
  ticket: string,
  userId: string,
): FileDownloadTicketStatusResult | null {
  const now = Date.now();
  pruneExpired(now);
  const value = tickets.get(ticket);
  if (value) return value.userId === userId ? { status: value.status } : null;
  const ended = endedTickets.get(ticket);
  if (!ended || ended.userId !== userId) return null;
  return {
    status: ended.status,
    ...(ended.error ? { error: ended.error } : {}),
    ...(ended.errorI18n ? { errorI18n: ended.errorI18n } : {}),
  };
}

/** Before GET opens the stream: reserved → streaming. */
export function beginDownloadStream(
  ticket: string,
  target: DownloadTicketTarget,
): { userId: string } | null {
  const now = Date.now();
  pruneExpired(now);
  const value = tickets.get(ticket);
  if (!value) return null;
  const issued = value.target;
  if (issued.instanceId !== target.instanceId || issued.kind !== target.kind || issued.name !== target.name) return null;
  if (value.status !== 'reserved') return null;
  clearReservedExpiry(value);
  value.status = 'streaming';
  return { userId: value.userId };
}

/** Only the user the ticket was issued to may cancel the pre-claimed slot, before the native GET opens the stream. */
export function cancelReservedDownloadTicket(
  ticket: string,
  userId: string,
  instanceId: string,
): CancelReservedDownloadTicketResult {
  pruneExpired();
  const value = tickets.get(ticket);
  if (!value || value.userId !== userId || value.target.instanceId !== instanceId) return 'not_found';
  if (value.status === 'streaming') return 'streaming';
  if (value.status !== 'reserved') return 'not_found';

  endTicket(ticket, value, 'failed', { key: 'server.files.download.cancelled' });
  return 'cancelled';
}

/** After a password change or reset, voids that user's download tickets that have not opened a stream yet; downloads already transferring are not interrupted. */
export function revokeReservedDownloadTickets(userId: string): void {
  for (const [ticket, value] of tickets) {
    if (value.userId !== userId || value.status !== 'reserved') continue;
    endTicket(ticket, value, 'failed', { key: 'server.files.download.cancelled' });
  }
}

export function completeDownloadStream(ticket: string): void {
  const value = tickets.get(ticket);
  if (!value) return;
  endTicket(ticket, value, 'consumed');
}

export function failDownloadStream(ticket: string, failure: DownloadTicketFailure): void {
  const value = tickets.get(ticket);
  if (!value) return;
  endTicket(ticket, value, 'failed', failure);
}

/** Tests only: clears the in-memory tickets. */
export function resetDownloadTicketsForTests(): void {
  for (const value of tickets.values()) {
    clearReservedExpiry(value);
    releaseTicketSlot(value);
  }
  tickets.clear();
  endedTickets.clear();
}
