/** User-facing server messages: account management by administrators. Values are English templates with `{name}` placeholders; the Web string tables translate other languages by key. */
export const USERS_MESSAGES = {
  'server.users.notFound': 'The account was not found.',
  'server.users.usernameTaken': 'This username is already taken.',
  'server.users.lastAdministrator': 'At least one enabled administrator must remain.',
  'server.users.cannotChangeSelf': 'Another administrator has to make this change to your account.',
  'server.users.grantInstanceNotFound': 'Instance {instanceId} was not found.',
} as const satisfies Record<string, string>;
