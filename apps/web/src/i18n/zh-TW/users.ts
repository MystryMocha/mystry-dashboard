import type en from '../en/users';

/** 面板設定裡的帳號管理，僅管理員可見（繁體中文）。 */
export default {
  'users.title': '使用者',
  'users.you': '你',
  'users.status.disabled': '已停用',
  'users.status.mustChangePassword': '需改密碼',
  'users.row.actions': '{name} 的操作',
  'users.resetPassword': '重設密碼',
  'users.disable': '停用',
  'users.enable': '啟用',

  'users.create': '新增使用者',
  'users.create.password': '初始密碼',
  'users.create.passwordHelp': '至少 12 個字元。對方第一次登入後要改成自己的密碼。',
  'users.create.submit': '建立',

  'users.reset.title': '重設 {name} 的密碼',
  'users.reset.passwordHelp': '至少 12 個字元。{name} 已登入的裝置會登出，下次登入要改成自己的密碼。',

  'users.disable.title': '停用 {name}？',
  'users.disable.body': '{name} 會馬上登出所有裝置，開啟中的主控台也會中斷，之後無法登入。可以隨時重新啟用。',

  'users.delete.title': '刪除 {name}？',
  'users.delete.body': '帳號刪除後無法復原，{name} 會馬上登出所有裝置。',
} satisfies Record<keyof typeof en, string>;
