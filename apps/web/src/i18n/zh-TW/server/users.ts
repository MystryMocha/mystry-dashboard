import type { USERS_MESSAGES } from '@mystry/shared';

/** 服務端訊息（使用者管理）的繁體中文翻譯；英文模板在 packages/shared/src/messages/users.ts。 */
export default {
  'server.users.notFound': '找不到這個帳號',
  'server.users.usernameTaken': '使用者名稱已被使用',
  'server.users.lastAdministrator': '至少要保留一位啟用中的管理員',
  'server.users.cannotChangeSelf': '不能對自己的帳號進行這項操作，請由另一位管理員處理',
  'server.users.grantInstanceNotFound': '找不到實例 {instanceId}',
} satisfies Record<keyof typeof USERS_MESSAGES, string>;
