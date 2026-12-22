import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X, type LucideIcon } from 'lucide-react';
import type { EventTone, PanelEvent } from '@mystry/shared';
import { openActivityDrawer, subscribeNewEvents } from '../activity-store';
import { t as translateCurrent, tm as translateMessageCurrent, useI18n } from '../i18n';
import { clearToasts, dismissToast, pauseToast, pushToast, resumeToast, useToasts, type ToastInput } from '../toast-store';

const toneIcon: Record<EventTone, LucideIcon> = {
  success: CheckCircle2,
  info: Info,
  warning: AlertTriangle,
  danger: AlertCircle,
};

function eventToToast(event: PanelEvent): ToastInput {
  let action: ToastInput['action'];
  if (event.instanceId && event.eventType !== 'instance.deleted') {
    action = {
      kind: 'link',
      label: translateCurrent('tasks.card.viewInstance'),
      to: `/instances/${encodeURIComponent(event.instanceId)}`,
    };
  } else if (event.tone === 'danger' || event.tone === 'warning') {
    action = {
      kind: 'openActivity',
      tab: 'events',
      label: translateCurrent('activity.toast.viewMessages'),
    };
  }
  return {
    dedupeKey: `event:${event.id}`,
    tone: event.tone,
    title: translateMessageCurrent(event.messageI18n, event.message),
    description: event.error ? translateMessageCurrent(event.errorI18n, event.error) : undefined,
    meta: event.instanceName ?? undefined,
    action,
  };
}

/**
 * Global toast viewport mounted inside Shell so account switches clear active popups.
 * Rendered at z-index: 95 so toasts appear above menus without introducing popover lifecycle overhead over modal dialogs.
 */
export function ToastViewport() {
  const { t } = useI18n();
  const toasts = useToasts();
  const hoveredIdsRef = useRef(new Set<string>());
  const focusedIdsRef = useRef(new Set<string>());

  useEffect(() => {
    const unsubscribe = subscribeNewEvents((fresh) => {
      for (const event of fresh) pushToast(eventToToast(event));
    });
    return () => {
      unsubscribe();
      clearToasts();
    };
  }, []);

  useEffect(() => {
    const activeIds = new Set(toasts.map((toast) => toast.id));
    for (const id of hoveredIdsRef.current) {
      if (!activeIds.has(id)) hoveredIdsRef.current.delete(id);
    }
    for (const id of focusedIdsRef.current) {
      if (!activeIds.has(id)) focusedIdsRef.current.delete(id);
    }
  }, [toasts]);

  return createPortal(
    <section className="toast-viewport" aria-label={t('activity.toast.region')}>
      {toasts.map((toast) => {
        const ToneIcon = toneIcon[toast.tone] ?? Info;
        const isDanger = toast.tone === 'danger';
        return (
          <article
            key={toast.id}
            className={`toast tone-${toast.tone}`}
            role={isDanger ? 'alert' : 'status'}
            aria-live={isDanger ? 'assertive' : 'polite'}
            aria-atomic="true"
            onMouseEnter={() => {
              hoveredIdsRef.current.add(toast.id);
              pauseToast(toast.id);
            }}
            onMouseLeave={() => {
              hoveredIdsRef.current.delete(toast.id);
              if (!focusedIdsRef.current.has(toast.id)) resumeToast(toast.id);
            }}
            onFocus={() => {
              focusedIdsRef.current.add(toast.id);
              pauseToast(toast.id);
            }}
            onBlur={(event) => {
              if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
              focusedIdsRef.current.delete(toast.id);
              if (!hoveredIdsRef.current.has(toast.id)) resumeToast(toast.id);
            }}
          >
            <span className="toast-icon" aria-hidden="true"><ToneIcon size={16} /></span>
            <div className="toast-body">
              <p className="toast-title">{toast.title}</p>
              {toast.description && <p className="toast-desc">{toast.description}</p>}
              {toast.meta && <span className="toast-meta">{toast.meta}</span>}
              {toast.action && (() => {
                const action = toast.action;
                return (
                  <div className="toast-actions">
                    {action.kind === 'link' ? (
                      <Link
                        to={action.to}
                        className="link-button toast-action"
                        onClick={() => dismissToast(toast.id)}
                      >
                        {action.label}
                      </Link>
                    ) : (
                      <button
                        type="button"
                        className="link-button toast-action"
                        onClick={() => {
                          openActivityDrawer(action.tab);
                          dismissToast(toast.id);
                        }}
                      >
                        {action.label}
                      </button>
                    )}
                  </div>
                );
              })()}
            </div>
            <button
              type="button"
              className="btn btn-sm btn-icon btn-plain toast-close"
              aria-label={t('activity.toast.close')}
              title={t('action.close')}
              onClick={() => dismissToast(toast.id)}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </article>
        );
      })}
    </section>,
    document.body,
  );
}
