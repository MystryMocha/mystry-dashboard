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
  'users.role.label': '角色',
  'users.role.memberNoGrants': '成员，未授权实例',
  'users.role.memberGrants_one': '成员，已授权 {count} 个实例',
  'users.role.memberGrants_other': '成员，已授权 {count} 个实例',
  'users.create.roleHelp.member': '只能访问你授权的实例，不能修改面板设置。新建后可在菜单里分配实例权限。',
  'users.create.roleHelp.admin': '拥有面板和所有实例的完整权限，包括用户管理与面板设置。',

  'users.grants': '实例授权',
  'users.grants.title': '{name} 的实例授权',
  'users.grants.empty': '还没有可授权的实例。先一键部署或导入服务端，再来这里分配权限。',
  'users.grants.level.view': '查看',
  'users.grants.level.operate': '运维',
  'users.grants.level.manage': '管理',
  'users.grants.guide.view': '看状态、运行记录、联机状态与只读控制台',
  'users.grants.guide.operate': '含查看，另可启停、重启、发命令、手动备份',
  'users.grants.guide.manage': '含运维，另可改文件、配置、JVM 与 Java（相当于能在这台电脑上运行程序）',
  'users.grants.manageWarning_one': '已授予「管理」档（{count} 个实例）：对方可以上传文件并修改启动参数，相当于能在这台电脑上运行程序，请只授给信得过的人。',
  'users.grants.manageWarning_other': '已授予「管理」档（{count} 个实例）：对方可以上传文件并修改启动参数，相当于能在这台电脑上运行程序，请只授给信得过的人。',
  'users.grants.saveNote': '保存后立即生效，对方已打开的控制台会断开。',

  'users.role.makeAdmin': '设为管理员',
  'users.role.makeMember': '设为成员',
  'users.role.makeAdmin.title': '将 {name} 设为管理员？',
  'users.role.makeAdmin.body': '{name} 将拥有面板和所有实例的完整权限，包括修改面板设置、远程访问和管理其他用户。已打开的控制台会断开，下一个请求生效，无需重新登录。',
  'users.role.makeMember.title': '将 {name} 设为成员？',
  'users.role.makeMember.bodyNoGrants': '{name} 将失去面板管理权限，只能访问已授权的实例。当前未授权任何实例，降级后看不到任何实例，可在「实例授权」里分配。已打开的控制台会断开，下一个请求生效，无需重新登录。',
  'users.role.makeMember.bodyWithGrants_one': '{name} 将失去面板管理权限，按已保存的 {count} 个实例授权访问。已打开的控制台会断开，下一个请求生效，无需重新登录。',
  'users.role.makeMember.bodyWithGrants_other': '{name} 将失去面板管理权限，按已保存的 {count} 个实例授权访问。已打开的控制台会断开，下一个请求生效，无需重新登录。',

  'users.reset.title': '重置 {name} 的密码',
  'users.reset.passwordHelp': '至少 12 个字符。{name} 已登录的设备会退出，下次登录要改成自己的密码。',

  'users.disable.title': '停用 {name}？',
  'users.disable.body': '{name} 会马上退出所有设备，打开的控制台也会断开，之后不能登录。可以随时重新启用。',

  'users.delete.title': '删除 {name}？',
  'users.delete.body': '账号删除后不能恢复，{name} 会马上退出所有设备。',
} satisfies Record<keyof typeof en, string>;
