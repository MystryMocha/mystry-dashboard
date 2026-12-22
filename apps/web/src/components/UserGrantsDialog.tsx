import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import {
  INSTANCE_ACCESS_LEVELS,
  type InstanceAccessLevel,
  type InstanceGrant,
  type InstanceInfo,
  type UserSummary,
} from '@mystry/shared';
import { ApiError, getUserGrants, listInstances, setUserGrants } from '../api';
import { errorMessage } from '../errors';
import { useI18n, type MessageKey } from '../i18n';
import { ConfirmDialog } from './ConfirmDialog';
import { coreDisplayName } from './CoreIcon';

type GrantChoice = 'none' | InstanceAccessLevel;

const LEVEL_LABEL_KEYS: Record<InstanceAccessLevel, MessageKey> = {
  view: 'users.grants.level.view',
  operate: 'users.grants.level.operate',
  manage: 'users.grants.level.manage',
};

const LEVEL_GUIDE_KEYS: Record<InstanceAccessLevel, MessageKey> = {
  view: 'users.grants.guide.view',
  operate: 'users.grants.guide.operate',
  manage: 'users.grants.guide.manage',
};

function buildChoices(instances: readonly InstanceInfo[], grants: readonly InstanceGrant[]): Record<string, GrantChoice> {
  const byInstance = new Map(grants.map((grant) => [grant.instanceId, grant.level]));
  const choices: Record<string, GrantChoice> = {};
  for (const inst of instances) choices[inst.id] = byInstance.get(inst.id) ?? 'none';
  return choices;
}

/**
 * Per-instance access editor for one account. Saves replace the account's entire grant set and take effect immediately;
 * administrators may keep saved grants too, which apply once the account is made a member.
 */
export function UserGrantsDialog({
  user,
  onSaved,
  onStaleUsers,
  onCancel,
}: {
  user: UserSummary | null;
  onSaved: () => Promise<void> | void;
  onStaleUsers: () => void;
  onCancel: () => void;
}) {
  const { t, tp } = useI18n();
  const idPrefix = useId();
  const [instances, setInstances] = useState<InstanceInfo[] | null>(null);
  const [saved, setSaved] = useState<Record<string, GrantChoice>>({});
  const [draft, setDraft] = useState<Record<string, GrantChoice>>({});
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const savingRef = useRef(false);
  const loadSeq = useRef(0);
  const onStaleUsersRef = useRef(onStaleUsers);
  onStaleUsersRef.current = onStaleUsers;
  const userId = user?.id ?? null;

  const loadData = useCallback(async (targetUserId: string) => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setLoadError('');
    try {
      const [instanceList, grantList] = await Promise.all([listInstances(), getUserGrants(targetUserId)]);
      if (seq !== loadSeq.current) return;
      const initial = buildChoices(instanceList, grantList);
      setInstances(instanceList);
      setSaved(initial);
      setDraft(initial);
    } catch (err) {
      if (seq !== loadSeq.current) return;
      setLoadError(errorMessage(err));
      if (err instanceof ApiError && err.status === 404) onStaleUsersRef.current();
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSeq.current += 1;
    setInstances(null);
    setSaved({});
    setDraft({});
    setLoadError('');
    setSaveError('');
    setSaving(false);
    savingRef.current = false;
    if (userId) void loadData(userId);
    return () => {
      loadSeq.current += 1;
    };
  }, [userId, loadData]);

  const hasInstances = instances !== null && instances.length > 0;
  const emptyInstances = instances !== null && instances.length === 0;
  const dirty = hasInstances && instances.some((inst) => (draft[inst.id] ?? 'none') !== (saved[inst.id] ?? 'none'));
  const manageCount = hasInstances ? instances.filter((inst) => draft[inst.id] === 'manage').length : 0;

  async function save(): Promise<void> {
    if (!user || !instances || !dirty || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError('');
    const grants: InstanceGrant[] = [];
    for (const inst of instances) {
      const choice = draft[inst.id] ?? 'none';
      if (choice !== 'none') grants.push({ instanceId: inst.id, level: choice });
    }
    const seq = loadSeq.current;
    try {
      await setUserGrants(user.id, { grants });
    } catch (err) {
      if (seq !== loadSeq.current) return;
      setSaveError(errorMessage(err));
      if (err instanceof ApiError && err.status === 404) {
        onStaleUsersRef.current();
      } else if (err instanceof ApiError && err.messageI18n?.key === 'server.users.grantInstanceNotFound') {
        // An instance deletion cascades its grants, so refresh both the account counts and the instance list while keeping remaining edits.
        onStaleUsersRef.current();
        try {
          const fresh = await listInstances();
          if (seq !== loadSeq.current) return;
          const prune = (prev: Record<string, GrantChoice>): Record<string, GrantChoice> => {
            const next: Record<string, GrantChoice> = {};
            for (const inst of fresh) next[inst.id] = prev[inst.id] ?? 'none';
            return next;
          };
          setInstances(fresh);
          setSaved(prune);
          setDraft(prune);
        } catch {
          // Keep the save error visible if refreshing the instance list fails.
        }
      }
      return;
    } finally {
      if (seq === loadSeq.current) {
        savingRef.current = false;
        setSaving(false);
      }
    }
    if (seq !== loadSeq.current) return;
    await onSaved();
  }

  return (
    <ConfirmDialog
      open={user !== null}
      className="users-grants-dialog"
      title={user ? t('users.grants.title', { name: user.username }) : ''}
      confirmLabel={t('action.save')}
      cancelLabel={emptyInstances ? t('action.close') : undefined}
      hideConfirm={emptyInstances}
      confirmDisabled={!hasInstances || !dirty || loading}
      busy={saving}
      error={saveError}
      onConfirm={() => void save()}
      onCancel={onCancel}
      description={
        loading && !instances ? (
          <div className="page-loading" role="status">
            <span className="spinner spinner-sm" aria-hidden="true" />
            {t('common.loading')}
          </div>
        ) : loadError && !instances ? (
          <div className="settings-load-error">
            <p className="error" role="alert">{loadError}</p>
            <button type="button" className="link-button" onClick={() => user && void loadData(user.id)}>
              {t('action.retry')}
            </button>
          </div>
        ) : emptyInstances ? (
          <p>{t('users.grants.empty')}</p>
        ) : hasInstances ? (
          <>
            <dl className="users-grants-guide">
              {INSTANCE_ACCESS_LEVELS.map((level) => (
                <div key={level} className="users-grants-guide-row">
                  <dt>{t(LEVEL_LABEL_KEYS[level])}</dt>
                  <dd>{t(LEVEL_GUIDE_KEYS[level])}</dd>
                </div>
              ))}
            </dl>
            <div className="users-grants-list">
              {instances.map((inst) => {
                const selectId = `${idPrefix}-${inst.id}`;
                const core = coreDisplayName(inst.coreType, t);
                const meta = inst.mcVersion ? `${core} ${inst.mcVersion}` : core;
                return (
                  <div key={inst.id} className="users-grant-row">
                    <div className="users-grant-meta">
                      <label className="users-grant-name" htmlFor={selectId} title={inst.name}>{inst.name}</label>
                      <span className="users-grant-sub">{meta}</span>
                    </div>
                    <select
                      id={selectId}
                      className="input users-grant-select"
                      value={draft[inst.id] ?? 'none'}
                      disabled={saving}
                      onChange={(event) => {
                        const value = event.target.value as GrantChoice;
                        setDraft((prev) => ({ ...prev, [inst.id]: value }));
                      }}
                    >
                      <option value="none">{t('common.none')}</option>
                      {INSTANCE_ACCESS_LEVELS.map((level) => (
                        <option key={level} value={level}>{t(LEVEL_LABEL_KEYS[level])}</option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>
            {manageCount > 0 && (
              <p className="callout callout-warning" role="note">
                <TriangleAlert size={16} aria-hidden="true" className="callout-icon" />
                <span>{tp('users.grants.manageWarning', manageCount)}</span>
              </p>
            )}
            <p className="field-help">{t('users.grants.saveNote')}</p>
          </>
        ) : null
      }
    />
  );
}
