import type { USERS_MESSAGES } from '@mystry/shared';

/** 服务端消息（用户管理）的简体中文翻译；英文模板在 packages/shared/src/messages/users.ts。 */
export default {
  'server.users.notFound': '找不到这个账号',
  'server.users.usernameTaken': '用户名已被占用',
  'server.users.lastAdministrator': '至少要保留一个启用中的管理员',
  'server.users.cannotChangeSelf': '不能对自己的账号做这项操作，请让另一位管理员来做',
  'server.users.grantInstanceNotFound': '找不到实例 {instanceId}',
} satisfies Record<keyof typeof USERS_MESSAGES, string>;
