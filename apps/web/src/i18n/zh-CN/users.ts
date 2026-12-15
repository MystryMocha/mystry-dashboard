import type en from '../en/users';

/** 面板设置里的账号管理，仅管理员可见（简体中文）。 */
export default {
  'users.title': '用户',
  'users.you': '你',
  'users.status.disabled': '已停用',
  'users.status.mustChangePassword': '需改密码',
  'users.row.actions': '{name} 的操作',
  'users.resetPassword': '重置密码',
  'users.disable': '停用',
  'users.enable': '启用',

  'users.create': '新建用户',
  'users.create.password': '初始密码',
  'users.create.passwordHelp': '至少 12 个字符。对方第一次登录后要改成自己的密码。',
  'users.create.submit': '新建',

  'users.reset.title': '重置 {name} 的密码',
  'users.reset.passwordHelp': '至少 12 个字符。{name} 已登录的设备会退出，下次登录要改成自己的密码。',

  'users.disable.title': '停用 {name}？',
  'users.disable.body': '{name} 会马上退出所有设备，打开的控制台也会断开，之后不能登录。可以随时重新启用。',

  'users.delete.title': '删除 {name}？',
  'users.delete.body': '账号删除后不能恢复，{name} 会马上退出所有设备。',
} satisfies Record<keyof typeof en, string>;
