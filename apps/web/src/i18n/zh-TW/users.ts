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
  'users.role.label': '角色',
  'users.role.memberNoGrants': '成員，未授權實例',
  'users.role.memberGrants_one': '成員，已授權 {count} 個實例',
  'users.role.memberGrants_other': '成員，已授權 {count} 個實例',
  'users.create.roleHelp.member': '只能存取你授權的實例，無法修改面板設定。建立後可在選單中分配實例權限。',
  'users.create.roleHelp.admin': '擁有面板與所有實例的完整權限，包含使用者管理與面板設定。',

  'users.grants': '實例授權',
  'users.grants.title': '{name} 的實例授權',
  'users.grants.empty': '還沒有可授權的實例。請先一鍵部署或匯入伺服器，再回來分配權限。',
  'users.grants.level.view': '檢視',
  'users.grants.level.operate': '維運',
  'users.grants.level.manage': '管理',
  'users.grants.guide.view': '檢視狀態、執行紀錄、多人連線狀態與唯讀主控台',
  'users.grants.guide.operate': '包含檢視，另可啟動、停止、重新啟動、傳送指令與手動備份',
  'users.grants.guide.manage': '包含維運，另可修改檔案、設定、JVM 與 Java（相當於能在此電腦上執行程式）',
  'users.grants.manageWarning_one': '已授予「管理」權限（{count} 個實例）：對方可上傳檔案並修改啟動參數，相當於能在此電腦上執行程式，請只授予信任的人。',
  'users.grants.manageWarning_other': '已授予「管理」權限（{count} 個實例）：對方可上傳檔案並修改啟動參數，相當於能在此電腦上執行程式，請只授予信任的人。',
  'users.grants.saveNote': '儲存後立即生效，對方開啟中的主控台會中斷連線。',

  'users.role.makeAdmin': '設為管理員',
  'users.role.makeMember': '設為成員',
  'users.role.makeAdmin.title': '將 {name} 設為管理員？',
  'users.role.makeAdmin.body': '{name} 將擁有面板與所有實例的完整權限，包含修改面板設定、遠端存取與管理其他使用者。開啟中的主控台會中斷連線，新角色於下一次請求生效，無須重新登入。',
  'users.role.makeMember.title': '將 {name} 設為成員？',
  'users.role.makeMember.bodyNoGrants': '{name} 將失去面板管理權限，只能存取已授權的實例。目前尚未授權任何實例，降級後看不到任何實例，可在「實例授權」中分配。開啟中的主控台會中斷連線，新角色於下一次請求生效，無須重新登入。',
  'users.role.makeMember.bodyWithGrants_one': '{name} 將失去面板管理權限，依已儲存的 {count} 個實例授權存取。開啟中的主控台會中斷連線，新角色於下一次請求生效，無須重新登入。',
  'users.role.makeMember.bodyWithGrants_other': '{name} 將失去面板管理權限，依已儲存的 {count} 個實例授權存取。開啟中的主控台會中斷連線，新角色於下一次請求生效，無須重新登入。',

  'users.reset.title': '重設 {name} 的密碼',
  'users.reset.passwordHelp': '至少 12 個字元。{name} 已登入的裝置會登出，下次登入要改成自己的密碼。',

  'users.disable.title': '停用 {name}？',
  'users.disable.body': '{name} 會馬上登出所有裝置，開啟中的主控台也會中斷，之後無法登入。可以隨時重新啟用。',

  'users.delete.title': '刪除 {name}？',
  'users.delete.body': '帳號刪除後無法復原，{name} 會馬上登出所有裝置。',
} satisfies Record<keyof typeof en, string>;
