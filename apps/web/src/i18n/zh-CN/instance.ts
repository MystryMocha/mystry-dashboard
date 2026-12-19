import type en from '../en/instance';

/** 实例工作台外壳与实例设置文案（简体中文）。 */
export default {
  // 工作台头部与标签页
  'instance.header.backTitle': '返回实例列表',
  'instance.gone': '实例不存在，或你没有访问权限',
  'instance.tabs.label': '实例功能',

  // 面板托管的实例目录（用于迁移提示与设置页的安装路径占位）
  'instance.path.managed': '面板数据目录/instances/{id}',

  // 迁移到托管目录
  'instance.migration.title': '迁移实例文件',
  'instance.migration.instructions': '请使用系统文件管理器，将旧实例文件复制到面板数据目录下的实例文件夹：',
  'instance.migration.note': '面板不会读取或删除旧目录。复制完成后点「完成迁移」，之后就能正常操作实例。',
  'instance.migration.checking': '检查中…',
  'instance.migration.adopt': '完成迁移',

  // 重启 / 强制停止确认
  'instance.restart.title': '重启实例「{name}」？',
  'instance.restart.description': '重启会中断当前游戏进程并断开所有在线玩家，未保存的世界数据可能丢失。',
  'instance.restart.confirm': '确认重启',
  'instance.forceStop.title': '强制停止实例「{name}」？',
  'instance.forceStop.description': '强制停止会立即强制结束进程，可能导致世界损坏。建议先尝试普通「停止」。',
  'instance.forceStop.descriptionDetached': '强制停止会立即强制结束进程，可能导致世界损坏。面板无法向这个进程发送停服命令；如有 OP 玩家在线，可先在游戏内执行 /stop 保存世界。',
  'instance.forceStop.confirm': '确认强制停止',
  'instance.slowStop.saving': '服务器仍在保存数据，请等待完成或强制停止。',
  'instance.slowStop.restart': '服务器停止耗时较长，重启没有继续，停止后请手动启动。',

  // 实例设置
  'instance.settings.section.basic': '基本信息',
  'instance.settings.section.runtime': '运行环境',
  'instance.settings.section.eula': '许可协议',
  'instance.settings.section.danger': '危险操作',
  'instance.settings.delete.desc': '永久删除这个实例的文件夹和里面的全部文件，无法恢复。',
  'instance.settings.name.label': '名称',
  'instance.settings.jarFile.label': 'Jar 文件名',
  'instance.settings.launchFile.label': '启动文件',
  'instance.settings.launchFile.argsHelp': 'Forge / NeoForge 通过这个参数文件启动。它是部署或导入时由面板识别的，这里不能修改。',
  'instance.settings.launchFile.pendingValue': '未安装',
  'instance.settings.launchFile.pendingHelp': 'Forge / NeoForge 还没有安装完成，暂时没有可启动的文件。请重新部署，或在任务中心查看安装失败的原因。',
  'instance.settings.installPath.label': '安装路径',
  'instance.settings.installPath.help': '实例目录由面板托管，创建后不可修改。',
  'instance.settings.status.saved': '设置已保存。',
  'instance.settings.save': '保存设置',
  'instance.settings.unsaved.title': '放弃未保存的设置修改？',
  'instance.settings.unsaved.savingTitle': '正在保存设置…',
  'instance.settings.unsaved.description': '离开设置页会丢失尚未保存的实例设置。',

  'instance.autoRestart.countdown_one': '{count} 秒后重启',
  'instance.autoRestart.countdown_other': '{count} 秒后重启',
  'instance.autoRestart.now': '正在重启',
  'instance.autoRestart.cancelTitle': '取消自动重启',
  'instance.autoRestart.cancelLabel_one': '取消自动重启，还有 {count} 秒',
  'instance.autoRestart.cancelLabel_other': '取消自动重启，还有 {count} 秒',
  'instance.autoRestart.gaveUp': '已连续重启 {max} 次，每次都在 {minutes} 分钟内再次崩溃，已停止自动重启。',
  'instance.autoRestart.failed': '自动重启失败：{reason}',
  'instance.crashed.notice': '服务器已意外停止。原因见控制台最后的输出。',

  // 启动失败原因提示（控制台上方）
  'instance.detached.title': '上次启动的服务器进程仍在运行（PID {pid}）',
  'instance.detached.bodyUnix': '面板上次退出后已失去对该进程的控制台连接，当前无法查看实时日志或发送命令。请先停止或强制停止它，再启动、备份或删除此实例。',
  'instance.detached.bodyWindows': '面板上次退出后已失去对该进程的控制台连接，在 Windows 上无法发送停服命令。请先强制停止它，再启动、备份或删除此实例。',
  'instance.detached.refresh': '刷新状态',
  'instance.detached.unverifiedTitle': '无法确认 PID {pid} 是否仍是该服务器进程',
  'instance.detached.bodyUnverified': '面板上次退出后已失去对该服务器的控制台连接，系统也不提供 PID {pid} 当前对应的程序。请在任务管理器中或用 ps 查看：若是该服务器，先在那里结束它，再点「刷新状态」；若是其他程序，点「不是该服务器」。',
  'instance.detached.dismiss': '不是该服务器',
  'instance.detached.dismissConfirm.title': '清除 PID {pid} 的占用记录？',
  'instance.detached.dismissConfirm.body': '面板将不再把 PID {pid} 视为该实例的服务器，启动、备份与删除随即恢复可用。若该服务器其实仍在运行，再次启动会让两个服务器同时写入同一个世界。',
  'instance.detached.dismissConfirm.confirm': '清除记录',
  'instance.startIssue.eula.title': '同意 Minecraft EULA 后才能启动这个服务器',
  'instance.startIssue.eula.body': 'Minecraft 服务器必须先同意 <link>Minecraft EULA</link> 才能运行。点「同意并启动」表示你已阅读并同意该协议，面板会写入 eula.txt 并启动服务器。',
  'instance.startIssue.eula.action': '同意并启动',
  'instance.startIssue.java.title': '这个服务器需要 Java {java}',
  'instance.startIssue.java.titleUnknown': '这个服务器需要换一个 Java 版本',
  'instance.startIssue.javaTooNew.body': '启动时用的 Java 版本太新，服务器刚启动就退出了。请安装 Java {java}，然后打开「实例设置」，点「重新扫描」，选择 Java {java}，保存后再启动。',
  'instance.startIssue.javaTooOld.body': '启动时用的 Java 版本太旧，服务器刚启动就退出了。请安装 Java {java}，然后打开「实例设置」，点「重新扫描」，选择 Java {java}，保存后再启动。',
  'instance.startIssue.java.bodyUnknown': '启动时用的 Java 版本和这个服务器不匹配，服务器刚启动就退出了。请查看服务端或整合包要求的 Java 版本并安装，然后打开「实例设置」，点「重新扫描」，选择它，保存后再启动。',
  'instance.startIssue.java.openSettings': '打开实例设置',
  'instance.startIssue.java.memberBody': '到「实例设置」换一个 Java 版本，保存后再启动。没有合适的版本时，请联系管理员安装。',
  'instance.startIssue.javaUnavailable.title': '这个服务器选择的 Java 已不可用',
  'instance.startIssue.javaUnavailable.body': '用它无法启动。请打开「实例设置」，点「重新扫描」，重新选择 Java，保存后再启动。',

  // 启动成功后的下一步提示（控制台上方）
  'instance.ready.title': '服务器已启动，现在可以进服了。',
  'instance.ready.body': '想让玩家加入？「联机」页会给出加入地址。',
  'instance.ready.action': '邀请玩家',
  'instance.ready.dismiss': '不再提示',

  // 白名单已开启但名单为空（控制台上方与联机页）
  'instance.whitelist.title': '白名单已开启，名单里还没有玩家。',
  'instance.whitelist.body': '不在名单里的玩家进服时会被拒绝。',
  'instance.whitelist.add': '要让玩家进服，在服务器运行时到<console>控制台</console>执行 <cmd>whitelist add 玩家名</cmd>。',
  'instance.whitelist.off': '不需要白名单时，到<config>参数配置</config>关闭「启用白名单」，再重启服务器。',

  // 保存栏（设置与参数配置共用）：有修改才出现
  'instance.saveBar.dirty_one': '{count} 项修改未保存',
  'instance.saveBar.dirty_other': '{count} 项修改未保存',
  'instance.saveBar.discard': '放弃修改',
  'instance.saveBar.savedRestart': '已保存，重启实例后生效',
  'instance.saveBar.restart': '重启实例',

  // 未保存修改弹窗（设置与参数配置共用）
  'instance.unsaved.savingDescription': '保存完成后会自动离开此页；保存期间不能放弃或取消。',
  'instance.unsaved.confirm': '放弃修改并离开',
} satisfies Record<keyof typeof en, string>;
