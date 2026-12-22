import type { PanelMessage } from './messages/index.js';

export const EVENT_CATEGORIES = ['action', 'task', 'system'] as const;
export type EventCategory = (typeof EVENT_CATEGORIES)[number];

export const EVENT_TONES = ['success', 'info', 'warning', 'danger'] as const;
export type EventTone = (typeof EVENT_TONES)[number];

/** Who may read an event: administrators only, the actor alone (`self`), or members holding at least that instance level. */
export const EVENT_MIN_ACCESS_LEVELS = ['admin', 'self', 'view', 'operate', 'manage'] as const;
export type EventMinAccess = (typeof EVENT_MIN_ACCESS_LEVELS)[number];

/** Persistent panel event backing both the Activity drawer history and toast popups. */
export interface PanelEvent {
  id: number;
  createdAt: string;
  category: EventCategory;
  tone: EventTone;
  eventType: string;
  actorUsername: string | null;
  instanceId: string | null;
  instanceName: string | null;
  message: string;
  messageI18n?: PanelMessage;
  error?: string;
  errorI18n?: PanelMessage;
}

export interface ListEventsResult {
  events: PanelEvent[];
  unreadCount: number;
  latestId: number;
  hasMore: boolean;
}

export interface MarkEventsReadInput {
  lastReadId: number;
}

export interface MarkEventsReadResult {
  lastReadId: number;
  unreadCount: number;
}
