import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { KeyRound, Plus, Shield, Trash2, UserCheck, UserCog, UserX } from 'lucide-react';
import type { UserRole, UserSummary } from '@mystry/shared';
import { ApiError, createUser, deleteUser, listUsers, resetUserPassword, updateUser } from '../api';
import { useAuth, USER_ROLE_LABEL_KEYS } from '../auth';
import { errorMessage } from '../errors';
import { useI18n } from '../i18n';
import { newPasswordIssue, usernameIssue } from '../validation';
import { ActionMenu, type ActionMenuItem } from './ActionMenu';
import { ConfirmDialog } from './ConfirmDialog';
import { Field, FormFeedbackProvider, focusFirstInvalidField, useFormFeedback } from './Field';
import { PasswordInput } from './PasswordInput';
import { StatusPill } from './StatusPill';
import { UserGrantsDialog } from './UserGrantsDialog';

/** At most one dialog is open at a time, and it carries the account it acts on. */
type UserDialog =
  | { kind: 'create' }
  | { kind: 'resetPassword'; user: UserSummary }
  | { kind: 'grants'; user: UserSummary }
  | { kind: 'changeRole'; user: UserSummary; nextRole: UserRole }
  | { kind: 'disable'; user: UserSummary }
  | { kind: 'delete'; user: UserSummary }
  | null;

type PasswordDialogTarget = Extract<UserDialog, { kind: 'create' | 'resetPassword' }>;

/** Another administrator changed the accounts since the list was read, so the list on screen is out of date. */
function isStaleList(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.status === 409);
}

/**
 * The accounts in panel settings, for administrators; the page puts it under its own heading.
 * The list is read when the page opens and after every change, never polled.
 * The dialogs stay mounted and open through `open`, so closing one hands focus back to the button that opened it.
 */
export function UsersSection() {
  const { t, tp } = useI18n();
  const { user: self } = useAuth();
  const [users, setUsers] = useState<UserSummary[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [dialog, setDialog] = useState<UserDialog>(null);
  const [busy, setBusy] = useState(false);
  // The last change that failed: shown in the open dialog, or under the list for Enable, which has no dialog.
  const [error, setError] = useState('');
  // A second click in the same event loop cannot see busy yet.
  const busyRef = useRef(false);
  const loadSeq = useRef(0);
  const createButtonRef = useRef<HTMLButtonElement>(null);

  const load = useCallback(async () => {
    // Only the newest read may land: the read after a refused change can still be out when the next change reads again.
    const seq = ++loadSeq.current;
    try {
      const list = await listUsers();
      if (seq !== loadSeq.current) return;
      setUsers(list);
      setLoadError('');
    } catch (err) {
      if (seq === loadSeq.current) setLoadError(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      loadSeq.current += 1;
    };
  }, [load]);

  function openDialog(next: NonNullable<UserDialog>): void {
    if (busyRef.current) return;
    setError('');
    setDialog(next);
  }

  function closeDialog(): void {
    setError('');
    setDialog(null);
  }

  /** One change at a time. Success closes the dialog and reads the list again. */
  async function write(change: () => Promise<unknown>): Promise<boolean> {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      await change();
    } catch (err) {
      setError(errorMessage(err));
      if (isStaleList(err)) void load();
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
    setDialog(null);
    await load();
    return true;
  }

  function submitPassword(username: string, password: string, role: UserRole): void {
    if (dialog?.kind === 'create') void write(() => createUser({ username, password, role }));
    if (dialog?.kind === 'resetPassword') void write(() => resetUserPassword(dialog.user.id, { password }));
  }

  async function confirmDelete(user: UserSummary): Promise<void> {
    // The row is gone together with the menu button that opened the dialog, which is where focus would return.
    if (await write(() => deleteUser(user.id))) createButtonRef.current?.focus();
  }

  function roleSummary(user: UserSummary): string {
    if (user.role === 'admin') return t(USER_ROLE_LABEL_KEYS.admin);
    return user.grantCount === 0
      ? t('users.role.memberNoGrants')
      : tp('users.role.memberGrants', user.grantCount);
  }

  function menuItems(user: UserSummary): ActionMenuItem[] {
    // Enable has no dialog to show that it is still running, so while a change is out no item can start until it settles.
    const items: ActionMenuItem[] = user.role === 'member'
      ? [
        {
          key: 'grants',
          label: t('users.grants'),
          icon: <Shield size={14} />,
          onSelect: () => openDialog({ kind: 'grants', user }),
        },
        {
          key: 'changeRole',
          label: t('users.role.makeAdmin'),
          icon: <UserCog size={14} />,
          onSelect: () => openDialog({ kind: 'changeRole', user, nextRole: 'admin' }),
        },
      ]
      : [
        {
          key: 'changeRole',
          label: t('users.role.makeMember'),
          icon: <UserCog size={14} />,
          onSelect: () => openDialog({ kind: 'changeRole', user, nextRole: 'member' }),
        },
      ];
    items.push(
      {
        key: 'resetPassword',
        label: t('users.resetPassword'),
        icon: <KeyRound size={14} />,
        onSelect: () => openDialog({ kind: 'resetPassword', user }),
      },
      user.disabled
        ? {
          key: 'enable',
          label: t('users.enable'),
          icon: <UserCheck size={14} />,
          onSelect: () => void write(() => updateUser(user.id, { disabled: false })),
        }
        : {
          key: 'disable',
          label: t('users.disable'),
          icon: <UserX size={14} />,
          onSelect: () => openDialog({ kind: 'disable', user }),
        },
      {
        key: 'delete',
        label: t('action.delete'),
        icon: <Trash2 size={14} />,
        danger: true,
        onSelect: () => openDialog({ kind: 'delete', user }),
      },
    );
    return items.map((item) => ({ ...item, disabled: busy || item.disabled }));
  }

  const passwordTarget = dialog?.kind === 'create' || dialog?.kind === 'resetPassword' ? dialog : null;
  const grantsTarget = dialog?.kind === 'grants' ? dialog.user : null;
  const changeRoleTarget = dialog?.kind === 'changeRole' ? dialog : null;
  const disableTarget = dialog?.kind === 'disable' ? dialog.user : null;
  const deleteTarget = dialog?.kind === 'delete' ? dialog.user : null;

  return (
    <>
      {users && (
        <div className="list-group">
          {users.map((user) => {
            const isSelf = user.id === self?.id;
            return (
              <div key={user.id} className="list-row users-row">
                <div className="list-row-text">
                  <span className="list-row-title users-name">
                    <span className="users-username">{user.username}</span>
                    {isSelf && <span className="users-self">{t('users.you')}</span>}
                  </span>
                  <span className="list-row-desc">{roleSummary(user)}</span>
                </div>
                <div className="list-row-control">
                  {(user.disabled || user.mustChangePassword) && (
                    <span className="users-tags">
                      {user.disabled && <StatusPill tone="stopped">{t('users.status.disabled')}</StatusPill>}
                      {user.mustChangePassword && <StatusPill tone="warning">{t('users.status.mustChangePassword')}</StatusPill>}
                    </span>
                  )}
                  {/* The server refuses every change to your own account here; your password is under Account. */}
                  {!isSelf && <ActionMenu label={t('users.row.actions', { name: user.username })} items={menuItems(user)} />}
                </div>
              </div>
            );
          })}
          <button
            ref={createButtonRef}
            type="button"
            className="list-row list-row-button"
            onClick={() => openDialog({ kind: 'create' })}
          >
            <Plus size={16} aria-hidden="true" className="list-row-button-icon" />
            <span className="list-row-text">
              <span className="list-row-title">{t('users.create')}</span>
            </span>
          </button>
        </div>
      )}
      {loadError && (
        <div className="settings-load-error">
          <p className="error" role="alert">{loadError}</p>
          <button type="button" className="link-button" onClick={() => void load()}>
            {t('action.retry')}
          </button>
        </div>
      )}
      {dialog === null && error && <p className="callout callout-danger" role="alert">{error}</p>}

      <UserPasswordDialog
        target={passwordTarget}
        busy={busy}
        error={passwordTarget ? error : ''}
        onSubmit={submitPassword}
        onCancel={closeDialog}
      />
      <UserGrantsDialog
        user={grantsTarget}
        onSaved={async () => {
          closeDialog();
          await load();
        }}
        onStaleUsers={() => void load()}
        onCancel={closeDialog}
      />
      <ConfirmDialog
        open={changeRoleTarget !== null}
        title={changeRoleTarget
          ? t(changeRoleTarget.nextRole === 'admin' ? 'users.role.makeAdmin.title' : 'users.role.makeMember.title', {
            name: changeRoleTarget.user.username,
          })
          : ''}
        description={changeRoleTarget
          ? changeRoleTarget.nextRole === 'admin'
            ? t('users.role.makeAdmin.body', { name: changeRoleTarget.user.username })
            : changeRoleTarget.user.grantCount === 0
              ? t('users.role.makeMember.bodyNoGrants', { name: changeRoleTarget.user.username })
              : tp('users.role.makeMember.bodyWithGrants', changeRoleTarget.user.grantCount, {
                name: changeRoleTarget.user.username,
              })
          : ''}
        confirmLabel={changeRoleTarget
          ? t(changeRoleTarget.nextRole === 'admin' ? 'users.role.makeAdmin' : 'users.role.makeMember')
          : t('action.confirm')}
        busy={busy}
        error={changeRoleTarget ? error : ''}
        onConfirm={() => {
          if (changeRoleTarget) void write(() => updateUser(changeRoleTarget.user.id, { role: changeRoleTarget.nextRole }));
        }}
        onCancel={closeDialog}
      />
      <ConfirmDialog
        open={disableTarget !== null}
        title={disableTarget ? t('users.disable.title', { name: disableTarget.username }) : ''}
        description={disableTarget ? t('users.disable.body', { name: disableTarget.username }) : ''}
        confirmLabel={t('users.disable')}
        busy={busy}
        error={disableTarget ? error : ''}
        onConfirm={() => {
          if (disableTarget) void write(() => updateUser(disableTarget.id, { disabled: true }));
        }}
        onCancel={closeDialog}
      />
      <ConfirmDialog
        open={deleteTarget !== null}
        title={deleteTarget ? t('users.delete.title', { name: deleteTarget.username }) : ''}
        description={deleteTarget ? t('users.delete.body', { name: deleteTarget.username }) : ''}
        confirmLabel={t('action.deletePermanently')}
        danger
        busy={busy}
        error={deleteTarget ? error : ''}
        onConfirm={() => {
          if (deleteTarget) void confirmDelete(deleteTarget);
        }}
        onCancel={closeDialog}
      />
    </>
  );
}

/**
 * Sets another account's password: the first one of a new account, or a reset. Either way that account chooses its own at its next sign-in.
 * Closing the dialog forgets what was typed.
 */
function UserPasswordDialog({
  target,
  busy,
  error,
  onSubmit,
  onCancel,
}: {
  target: PasswordDialogTarget | null;
  busy: boolean;
  error: string;
  onSubmit: (username: string, password: string, role: UserRole) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const roleLabelId = useId();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<UserRole>('member');
  const feedback = useFormFeedback();
  const { reset } = feedback;
  const fieldsRef = useRef<HTMLDivElement>(null);
  const open = target !== null;
  const creating = target?.kind === 'create';
  const name = target?.kind === 'resetPassword' ? target.user.username : '';

  useEffect(() => {
    if (open) return;
    setUsername('');
    setPassword('');
    setRole('member');
    reset();
  }, [open, reset]);

  const nameIssue = creating ? usernameIssue(username) : null;
  const passwordIssue = newPasswordIssue(password);
  const canSubmit = (!creating || (username.trim() !== '' && nameIssue === null)) && password !== '' && passwordIssue === null;

  function submit(): void {
    if (busy) return;
    if (!canSubmit) {
      // Enter cannot submit yet: show the reason and jump to the field to fix; a field that is only still empty is not marked red.
      feedback.revealAll();
      focusFirstInvalidField(fieldsRef.current);
      return;
    }
    onSubmit(username, password, role);
  }

  function onEnter(event: React.KeyboardEvent<HTMLInputElement>): void {
    // Enter that ends an input method composition only picks the characters.
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  }

  return (
    <ConfirmDialog
      open={open}
      title={creating ? t('users.create') : t('users.reset.title', { name })}
      confirmLabel={creating ? t('users.create.submit') : t('users.resetPassword')}
      busy={busy}
      confirmDisabled={!canSubmit}
      error={error}
      onConfirm={submit}
      onCancel={onCancel}
      description={open && (
        <FormFeedbackProvider value={feedback.value}>
          <div className="form-fields" ref={fieldsRef}>
            {creating && (
              <Field label={t('login.form.username')} error={nameIssue ? t(nameIssue.key, nameIssue.params) : null}>
                {(control) => (
                  <input
                    {...control}
                    value={username}
                    onChange={(event) => setUsername(event.target.value)}
                    onKeyDown={onEnter}
                    // Not this browser's saved sign-in: the account being created is someone else's.
                    autoComplete="off"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                  />
                )}
              </Field>
            )}
            <Field
              label={t(creating ? 'users.create.password' : 'shell.password.new')}
              help={creating ? t('users.create.passwordHelp') : t('users.reset.passwordHelp', { name })}
              errorReplacesHelp
              error={passwordIssue ? t(passwordIssue.key, passwordIssue.params) : null}
            >
              {(control) => (
                <PasswordInput
                  {...control}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  onKeyDown={onEnter}
                  autoComplete="new-password"
                  maxLength={128}
                />
              )}
            </Field>
            {creating && (
              <div className="field">
                <span className="field-label" id={roleLabelId}>{t('users.role.label')}</span>
                <div className="segmented users-role-segmented" role="group" aria-labelledby={roleLabelId}>
                  {(['member', 'admin'] as const).map((option) => (
                    <button
                      key={option}
                      type="button"
                      className={`segmented-item${role === option ? ' active' : ''}`}
                      aria-pressed={role === option}
                      disabled={busy}
                      onClick={() => setRole(option)}
                    >
                      {t(USER_ROLE_LABEL_KEYS[option])}
                    </button>
                  ))}
                </div>
                <p className="field-help">
                  {t(role === 'member' ? 'users.create.roleHelp.member' : 'users.create.roleHelp.admin')}
                </p>
              </div>
            )}
          </div>
        </FormFeedbackProvider>
      )}
    />
  );
}
