import type en from '../en/instance';

/** 实例工作台外壳与实例设置文案（繁體中文）。 */
export default {
  // 工作台头部与标签页
  'instance.header.backTitle': '返回實例列表',
  'instance.gone': '實例不存在，或你沒有存取權限',
  'instance.tabs.label': '實例功能',

  // 面板托管的实例目录（用于迁移提示与设置页的安装路径占位）
  'instance.path.managed': '面板資料目錄/instances/{id}',

  // 迁移到托管目录
  'instance.migration.title': '遷移實例檔案',
  'instance.migration.instructions': '請使用系統的檔案總管，將舊實例的檔案複製到面板資料目錄下的實例資料夾：',
  'instance.migration.note': '面板不會讀取或刪除舊目錄。複製完成後按「完成遷移」，之後即可正常操作實例。',
  'instance.migration.checking': '檢查中…',
  'instance.migration.adopt': '完成遷移',

  // 重启 / 强制停止确认
  'instance.restart.title': '要重新啟動實例「{name}」嗎？',
  'instance.restart.description': '重新啟動會中斷目前的遊戲程序並中斷所有線上玩家的連線，尚未儲存的世界資料可能會遺失。',
  'instance.restart.confirm': '確認重新啟動',
  'instance.forceStop.title': '要強制停止實例「{name}」嗎？',
  'instance.forceStop.description': '強制停止會立即結束程序，可能導致世界損毀。建議先嘗試一般的「停止」。',
  'instance.forceStop.descriptionDetached': '強制停止會立即結束程序，可能導致世界損毀。面板無法向此程序傳送停服指令；若有 OP 玩家在線上，可先在遊戲內執行 /stop 儲存世界。',
  'instance.forceStop.confirm': '確認強制停止',
  'instance.slowStop.saving': '伺服器仍在儲存資料，請等候完成或強制停止。',
  'instance.slowStop.restart': '伺服器停止耗時較久，重新啟動沒有繼續，停止後請手動啟動。',

  // 实例设置
  'instance.settings.section.basic': '基本資訊',
  'instance.settings.section.runtime': '執行環境',
  'instance.settings.section.eula': '授權協議',
  'instance.settings.section.danger': '危險操作',
  'instance.settings.delete.desc': '永久刪除此實例資料夾及其中所有檔案，無法復原。',
  'instance.settings.name.label': '名稱',
  'instance.settings.jarFile.label': 'Jar 檔名',
  'instance.settings.launchFile.label': '啟動檔案',
  'instance.settings.launchFile.argsHelp': 'Forge / NeoForge 透過這個參數檔啟動。它是部署或匯入時由面板識別的，這裡無法修改。',
  'instance.settings.launchFile.pendingValue': '未安裝',
  'instance.settings.launchFile.pendingHelp': 'Forge / NeoForge 還沒有安裝完成，暫時沒有可啟動的檔案。請重新部署，或在任務中心查看安裝失敗的原因。',
  'instance.settings.installPath.label': '安裝路徑',
  'instance.settings.installPath.help': '實例目錄由面板託管，建立後無法修改。',
  'instance.settings.status.saved': '設定已儲存。',
  'instance.settings.save': '儲存設定',
  'instance.settings.unsaved.title': '要捨棄尚未儲存的設定修改嗎？',
  'instance.settings.unsaved.savingTitle': '正在儲存設定…',
  'instance.settings.unsaved.description': '離開設定頁面會遺失尚未儲存的實例設定。',

  'instance.autoRestart.countdown_one': '{count} 秒後重新啟動',
  'instance.autoRestart.countdown_other': '{count} 秒後重新啟動',
  'instance.autoRestart.now': '正在重新啟動',
  'instance.autoRestart.cancelTitle': '取消自動重新啟動',
  'instance.autoRestart.cancelLabel_one': '取消自動重新啟動，還有 {count} 秒',
  'instance.autoRestart.cancelLabel_other': '取消自動重新啟動，還有 {count} 秒',
  'instance.autoRestart.gaveUp': '已連續重新啟動 {max} 次，每次都在 {minutes} 分鐘內再次當機，已停止自動重新啟動。',
  'instance.autoRestart.failed': '自動重新啟動失敗：{reason}',
  'instance.crashed.notice': '伺服器已意外停止。原因請見主控台最後的輸出。',

  // 启动失败原因提示（控制台上方）
  'instance.detached.title': '上次啟動的伺服器程序仍在執行中（PID {pid}）',
  'instance.detached.bodyUnix': '面板上次結束後已失去對此程序的主控台連線，目前無法檢視即時日誌或傳送指令。請先停止或強制停止它，再啟動、備份或刪除此實例。',
  'instance.detached.bodyWindows': '面板上次結束後已失去對此程序的主控台連線，在 Windows 上無法傳送停服指令。請先強制停止它，再啟動、備份或刪除此實例。',
  'instance.detached.refresh': '重新整理狀態',
  'instance.detached.unverifiedTitle': '無法確認 PID {pid} 是否仍是此伺服器程序',
  'instance.detached.bodyUnverified': '面板上次結束後已失去對此伺服器的主控台連線，系統也不提供 PID {pid} 目前對應的程式。請在工作管理員中或用 ps 查看：若是此伺服器，請先在該處結束它，再點選「重新整理狀態」；若是其他程式，請點選「不是此伺服器」。',
  'instance.detached.dismiss': '不是此伺服器',
  'instance.detached.dismissConfirm.title': '要清除 PID {pid} 的佔用記錄嗎？',
  'instance.detached.dismissConfirm.body': '面板將不再把 PID {pid} 視為此實例的伺服器，啟動、備份與刪除隨即恢復可用。若該伺服器其實仍在執行，再次啟動會讓兩個伺服器同時寫入同一個世界。',
  'instance.detached.dismissConfirm.confirm': '清除記錄',
  'instance.startIssue.eula.title': '同意 Minecraft EULA 後才能啟動這個伺服器',
  'instance.startIssue.eula.body': 'Minecraft 伺服器必須先同意 <link>Minecraft EULA</link> 才能執行。點「同意並啟動」表示你已閱讀並同意該協議，面板會寫入 eula.txt 並啟動伺服器。',
  'instance.startIssue.eula.action': '同意並啟動',
  'instance.startIssue.java.title': '這個伺服器需要 Java {java}',
  'instance.startIssue.java.titleUnknown': '這個伺服器需要換一個 Java 版本',
  'instance.startIssue.javaTooNew.body': '啟動時使用的 Java 版本太新，伺服器剛啟動就結束了。請安裝 Java {java}，然後開啟「實例設定」，點「重新掃描」，選擇 Java {java}，儲存後再啟動。',
  'instance.startIssue.javaTooOld.body': '啟動時使用的 Java 版本太舊，伺服器剛啟動就結束了。請安裝 Java {java}，然後開啟「實例設定」，點「重新掃描」，選擇 Java {java}，儲存後再啟動。',
  'instance.startIssue.java.bodyUnknown': '啟動時使用的 Java 版本和這個伺服器不相符，伺服器剛啟動就結束了。請查看伺服器端或整合包要求的 Java 版本並安裝，然後開啟「實例設定」，點「重新掃描」，選擇它，儲存後再啟動。',
  'instance.startIssue.java.openSettings': '開啟實例設定',
  'instance.startIssue.java.memberBody': '到「實例設定」換一個 Java 版本，儲存後再啟動。沒有合適的版本時，請聯絡管理員安裝。',
  'instance.startIssue.javaUnavailable.title': '這個伺服器選擇的 Java 已無法使用',
  'instance.startIssue.javaUnavailable.body': '用它無法啟動。請開啟「實例設定」，點「重新掃描」，重新選擇 Java，儲存後再啟動。',

  // 启动成功后的下一步提示（控制台上方）
  'instance.ready.title': '伺服器已啟動，現在可以進入伺服器了。',
  'instance.ready.body': '想讓玩家加入？「多人連線」頁會列出加入位址。',
  'instance.ready.action': '邀請玩家',
  'instance.ready.dismiss': '不再提示',

  // 白名單已啟用但名單為空（主控台上方與多人連線頁）
  'instance.whitelist.title': '白名單已啟用，名單裡還沒有玩家。',
  'instance.whitelist.body': '不在名單裡的玩家進入伺服器時會被拒絕。',
  'instance.whitelist.add': '要讓玩家進入，請在伺服器執行時到<console>主控台</console>輸入 <cmd>whitelist add 玩家名稱</cmd>。',
  'instance.whitelist.off': '不需要白名單時，請到<config>參數設定</config>關閉「啟用白名單」，再重新啟動伺服器。',

  // 保存栏（设置与参数配置共用）：有修改才出现
  'instance.saveBar.dirty_one': '{count} 項修改尚未儲存',
  'instance.saveBar.dirty_other': '{count} 項修改尚未儲存',
  'instance.saveBar.discard': '捨棄修改',
  'instance.saveBar.savedRestart': '已儲存，重新啟動實例後生效',
  'instance.saveBar.restart': '重新啟動實例',

  // 未保存修改弹窗（设置与参数配置共用）
  'instance.unsaved.savingDescription': '儲存完成後會自動離開此頁；儲存期間不能捨棄或取消。',
  'instance.unsaved.confirm': '捨棄修改並離開',
} satisfies Record<keyof typeof en, string>;
