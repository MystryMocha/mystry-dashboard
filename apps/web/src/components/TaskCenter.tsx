import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  Bell,
  CheckCircle2,
  Download,
  FolderDown,
  History,
  Inbox,
  Info,
  Package,
  RefreshCw,
  Rocket,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { EventTone, TaskInfo } from '@mystry/shared';
import { useActivityEvents, type ActivityTab } from '../activity-store';
import { useAuth } from '../auth';
import { useI18n, type MessageKey } from '../i18n';
import { useTaskCenter } from '../task-center-store';
import { clampProgress } from './TaskProgress';

const typeLabel: Record<TaskInfo['type'], MessageKey> = {
  download: 'tasks.type.download',
  extract: 'tasks.type.extract',
  deploy: 'tasks.type.deploy',
  import: 'tasks.type.import',
  backup: 'tasks.type.backup',
  restore: 'tasks.type.restore',
};

const typeIcon: Record<TaskInfo['type'], LucideIcon> = {
  download: Download,
  extract: Package,
  deploy: Rocket,
  import: FolderDown,
  backup: Archive,
  restore: History,
};

const statusLabel: Record<TaskInfo['status'], MessageKey> = {
  pending: 'task.status.pending',
  running: 'task.status.running',
  completed: 'task.status.completed',
  failed: 'task.status.failed',
};

const toneIcon: Record<EventTone, LucideIcon> = {
  success: CheckCircle2,
  info: Info,
  warning: AlertTriangle,
  danger: AlertCircle,
};

/**
 * A cancelled task is still failed in the data and is recognized by the key of its progress message: both ones the user cancelled and ones cancelled at panel shutdown count.
 * A cancel is not an error, so the card uses "Cancelled" and a neutral color, not the red "Failed".
 */
function isCancelled(task: TaskInfo): boolean {
  return task.status === 'failed' && task.messageI18n?.key === 'server.tasks.cancelled';
}

const ENTRY_TIME_FORMAT: Intl.DateTimeFormatOptions = { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' };

/** The Activity entry in the top bar; opens a single drawer switching between Tasks and persistent Messages. */
export function TaskCenter() {
  const { t, tp, tm, fmt } = useI18n();
  const { isAdmin } = useAuth();
  const {
    tasks,
    error: tasksError,
    loading: tasksLoading,
    activeCount,
    lastSuccessAt: tasksLastSuccessAt,
    retry: retryTasks,
  } = useTaskCenter();
  const {
    events,
    unreadCount,
    hasMore,
    loading: eventsLoading,
    loadingMore,
    error: eventsError,
    lastSuccessAt: eventsLastSuccessAt,
    drawerOpen,
    activeTab,
    refresh: refreshEvents,
    loadMore,
    openDrawer,
    closeDrawer: closeActivityState,
    setTab,
  } = useActivityEvents();

  const formatTime = (iso: string | null): string => (iso ? fmt.dateTime(iso, ENTRY_TIME_FORMAT) : '');
  const toggleRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLDialogElement>(null);
  const tasksTabRef = useRef<HTMLButtonElement>(null);
  const eventsTabRef = useRef<HTMLButtonElement>(null);
  const drawerId = useId();
  const titleId = useId();
  const tasksTabId = useId();
  const eventsTabId = useId();
  const tasksPanelId = useId();
  const eventsPanelId = useId();

  useEffect(() => {
    const dialog = drawerRef.current;
    if (!drawerOpen || !dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => { if (dialog.open) dialog.close(); };
  }, [drawerOpen]);

  function closeDrawer() {
    drawerRef.current?.close();
    closeActivityState();
    toggleRef.current?.focus();
  }

  function handleToggle() {
    if (drawerOpen) {
      closeDrawer();
      return;
    }
    openDrawer(activeCount === 0 && unreadCount > 0 ? 'events' : 'tasks');
  }

  function handleTabKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const next: ActivityTab = activeTab === 'tasks' ? 'events' : 'tasks';
    setTab(next);
    (next === 'tasks' ? tasksTabRef : eventsTabRef).current?.focus();
  }

  function handleRefresh() {
    retryTasks();
    refreshEvents({ full: true });
  }

  const triggerLabel = drawerOpen
    ? t('activity.center.close')
    : activeCount > 0
      ? tp('activity.center.openActive', activeCount)
      : unreadCount > 0
        ? tp('activity.center.openUnread', unreadCount)
        : t('activity.center.open');

  return (
    <>
      <button
        ref={toggleRef}
        type="button"
        className="toolbar-button toolbar-button-labeled"
        aria-label={triggerLabel}
        aria-expanded={drawerOpen}
        aria-controls={drawerId}
        onClick={handleToggle}
        title={t('activity.center.title')}
      >
        <Bell size={18} aria-hidden="true" />
        <span className="toolbar-label">{t('activity.center.title')}</span>
        {activeCount > 0 ? (
          <span className="toolbar-badge is-active" aria-hidden="true">{fmt.number(activeCount)}</span>
        ) : unreadCount > 0 ? (
          <span className="toolbar-badge" aria-hidden="true">{unreadCount > 99 ? '99+' : fmt.number(unreadCount)}</span>
        ) : null}
      </button>

      {createPortal(<dialog
        id={drawerId}
        ref={drawerRef}
        className="task-drawer"
        onCancel={(event) => { event.preventDefault(); closeDrawer(); }}
        onClose={() => {
          // Ignore old close events left by a quick reopen or strict mode cleanup.
          if (drawerRef.current?.open) return;
          closeActivityState();
          toggleRef.current?.focus();
        }}
        onClick={(event) => {
          if (event.target !== event.currentTarget) return;
          const rect = event.currentTarget.getBoundingClientRect();
          if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) closeDrawer();
        }}
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <div className="drawer-header">
          <div className="drawer-head-row">
            <h2 id={titleId} className="drawer-title">{t('activity.center.title')}</h2>
            <div className="drawer-tools">
              <button
                className="btn btn-icon btn-plain"
                type="button"
                title={t('activity.center.refresh')}
                aria-label={t('activity.center.refresh')}
                onClick={handleRefresh}
              >
                <RefreshCw size={15} aria-hidden="true" />
              </button>
              <button
                className="btn btn-icon btn-plain"
                type="button"
                title={t('action.close')}
                aria-label={t('activity.center.close')}
                onClick={closeDrawer}
              >
                <X size={17} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div
            className="segmented drawer-segmented"
            role="tablist"
            aria-label={t('activity.tabs.label')}
            onKeyDown={handleTabKeyDown}
          >
            <button
              ref={tasksTabRef}
              id={tasksTabId}
              type="button"
              role="tab"
              aria-selected={activeTab === 'tasks'}
              aria-controls={tasksPanelId}
              tabIndex={activeTab === 'tasks' ? 0 : -1}
              className={`segmented-item${activeTab === 'tasks' ? ' active' : ''}`}
              onClick={() => setTab('tasks')}
            >
              <span>{t('activity.tabs.tasks')}</span>
              {activeCount > 0 && <span className="segmented-count">{fmt.number(activeCount)}</span>}
            </button>
            <button
              ref={eventsTabRef}
              id={eventsTabId}
              type="button"
              role="tab"
              aria-selected={activeTab === 'events'}
              aria-controls={eventsPanelId}
              tabIndex={activeTab === 'events' ? 0 : -1}
              className={`segmented-item${activeTab === 'events' ? ' active' : ''}`}
              onClick={() => setTab('events')}
            >
              <span>{t('activity.tabs.messages')}</span>
              {unreadCount > 0 && <span className="segmented-count">{unreadCount > 99 ? '99+' : fmt.number(unreadCount)}</span>}
            </button>
          </div>
        </div>

        {activeTab === 'tasks' ? (
          <div id={tasksPanelId} className="drawer-body" role="tabpanel" aria-labelledby={tasksTabId}>
            {Boolean(tasksError) && (
              <div className="callout callout-danger" role="alert">
                <div>
                  <strong>{t('tasks.center.stale', { error: tasksError })}</strong>
                  {tasksLastSuccessAt && <p>{t('tasks.center.lastSync', { time: formatTime(tasksLastSuccessAt) })}</p>}
                </div>
              </div>
            )}

            {tasksLoading && (
              <p className="drawer-hint">
                <span className="spinner spinner-sm" aria-hidden="true" />
                {t('tasks.center.loading')}
              </p>
            )}

            {!tasksLoading && !tasksError && tasks.length === 0 && (
              <div className="empty-state empty-state-compact">
                <span className="empty-icon" aria-hidden="true"><Inbox size={26} /></span>
                <h3>{t('tasks.center.empty.title')}</h3>
                <p>{t(isAdmin ? 'tasks.center.empty.body' : 'tasks.center.empty.memberBody')}</p>
              </div>
            )}

            {tasks.map((task) => {
              const Icon = typeIcon[task.type] ?? Package;
              const active = task.status === 'pending' || task.status === 'running';
              // The message after a task ends is often the same as the status word (both "Completed"), and the duplicate one is not shown.
              const cancelled = isCancelled(task);
              const statusText = t(cancelled ? 'task.status.cancelled' : statusLabel[task.status]);
              const message = task.message ? tm(task.messageI18n, task.message) : '';
              const showMessage = message !== '' && (active || message !== statusText);
              return (
                <article key={task.id} className={`task-card status-${cancelled ? 'cancelled' : task.status}`}>
                  <div className="task-card-head">
                    <span className="task-card-icon" aria-hidden="true"><Icon size={16} /></span>
                    <span className="task-card-title">{t(typeLabel[task.type])}</span>
                    <span className="task-card-status">
                      {task.status === 'running'
                        ? t('tasks.card.runningProgress', { percent: fmt.percent(task.progress, 0) })
                        : statusText}
                    </span>
                  </div>

                  {active && (
                    <div className="progress" role="progressbar" aria-label={t('tasks.card.progressLabel', { type: t(typeLabel[task.type]) })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={clampProgress(task.progress)}>
                      <div className="progress-fill" style={{ width: `${clampProgress(task.progress)}%` }} />
                    </div>
                  )}

                  {showMessage && <p className="task-card-message">{message}</p>}
                  {/* The reason for a cancel (cancelled by the user, cancelled at panel shutdown) is an explanation, not an error, so no red text. */}
                  {task.status === 'failed' && task.error && (
                    <p className={cancelled ? 'task-card-message' : 'task-card-error'}>{tm(task.errorI18n, task.error)}</p>
                  )}

                  <div className="task-card-foot">
                    <time>{formatTime(task.createdAt)}</time>
                    {task.result?.instanceId && (task.status === 'completed' || task.status === 'failed') && (
                      <Link to={`/instances/${task.result.instanceId}`} onClick={closeDrawer} className="link">
                        {t('tasks.card.viewInstance')}
                      </Link>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div id={eventsPanelId} className="drawer-body" role="tabpanel" aria-labelledby={eventsTabId}>
            {Boolean(eventsError) && (
              <div className="callout callout-danger" role="alert">
                <div>
                  <strong>{t('tasks.center.stale', { error: eventsError })}</strong>
                  {eventsLastSuccessAt && <p>{t('tasks.center.lastSync', { time: formatTime(eventsLastSuccessAt) })}</p>}
                </div>
              </div>
            )}

            {eventsLoading && (
              <p className="drawer-hint">
                <span className="spinner spinner-sm" aria-hidden="true" />
                {t('activity.events.loading')}
              </p>
            )}

            {!eventsLoading && !eventsError && events.length === 0 && (
              <div className="empty-state empty-state-compact">
                <span className="empty-icon" aria-hidden="true"><Inbox size={26} /></span>
                <h3>{t('activity.events.empty.title')}</h3>
                <p>{t(isAdmin ? 'activity.events.empty.body' : 'activity.events.empty.memberBody')}</p>
              </div>
            )}

            {events.map((event) => {
              const ToneIcon = toneIcon[event.tone] ?? Info;
              const canLinkInstance = Boolean(event.instanceId && event.instanceName && event.eventType !== 'instance.deleted');
              return (
                <article key={event.id} className={`event-card tone-${event.tone}`}>
                  <div className="event-row">
                    <span className="event-icon" aria-hidden="true"><ToneIcon size={16} /></span>
                    <div className="event-content">
                      <p className="event-message">{tm(event.messageI18n, event.message)}</p>
                      {event.error && <p className="event-error">{tm(event.errorI18n, event.error)}</p>}
                      <div className="event-meta">
                        <span>{event.actorUsername ?? t('activity.events.systemActor')}</span>
                        {canLinkInstance ? (
                          <Link
                            to={`/instances/${encodeURIComponent(event.instanceId!)}`}
                            onClick={closeDrawer}
                            className="link event-instance-link"
                          >
                            {event.instanceName}
                          </Link>
                        ) : event.instanceName ? (
                          <span>{event.instanceName}</span>
                        ) : null}
                        <time className="event-time">{formatTime(event.createdAt)}</time>
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}

            {hasMore && (
              <button
                type="button"
                className="btn btn-block drawer-load-more"
                disabled={loadingMore}
                onClick={() => void loadMore()}
              >
                {loadingMore ? t('activity.events.loadingMore') : t('activity.events.loadMore')}
              </button>
            )}
          </div>
        )}
      </dialog>, document.body)}
    </>
  );
}
