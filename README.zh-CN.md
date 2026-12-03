# <img src="docs/assets/brand-mark.svg" width="32" height="32" align="top" alt="" /> Mystry Dashboard

[English](README.md) · **简体中文**

[![Version](https://img.shields.io/badge/version-0.3.0--preview.2-bc4f1f)](https://github.com/MystryMocha/mystry-dashboard/releases/latest)
[![License](https://img.shields.io/badge/license-MIT-bc4f1f)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows%20x64%20%7C%20Linux%20x64-bc4f1f)
![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522%20%28%E4%BE%BF%E6%90%BA%E7%89%88%E5%B7%B2%E5%86%85%E7%BD%AE%29-bc4f1f)

**在家用电脑或云服务器上为自己与好友开服——解压即运行，不需要公网 IP，也不需要 Docker 或外部数据库。** 内置虚拟局域网与 frp 联机、Java 与服务端核心一键部署、运行中备份与崩溃后自动重启，现已支持 **Minecraft Java 版**。

[下载便携包](https://github.com/MystryMocha/mystry-dashboard/releases/latest) · [快速开始](#快速开始) · [功能](#功能) · [文档中心](docs/README.zh-CN.md) · [分步教程](docs/tutorials.zh-CN.md) · [变更日志](CHANGELOG.zh-CN.md) · [贡献指南](CONTRIBUTING.zh-CN.md)

![首页：运行中实例与本机占用、7 天 CPU 趋势、本机信息与实例运行时间线](docs/assets/overview-light.zh-CN.png)

用电脑或手机浏览器即可管理所在机器上的全部服务端实例。面板是独立的 Node.js 程序，并非游戏模组，本身无需安装 Fabric 或 Forge。

---

## 适合谁

为自己与好友开服的玩家，服务器在家中或云端皆可：

- **解压即用**：Windows x64 与 Linux x64 便携包内置 Node.js 22 与全部生产依赖。Windows 双击 `mdash.cmd` 即在后台启动，管理员 `admin` 的随机密码仅显示一次；关闭日志窗口不影响后台面板与服务端，重新打开后按 `Ctrl+C` 即可安全停止。
- **无公网 IP 联机**：开启「虚拟局域网」，将加入说明发给好友即可，无需端口转发与注册，Windows 防火墙规则由面板自动配置。另支持公网 IPv6、自建中继节点与自有 **frp** 服务器；仅开放游戏端口，不暴露面板。
- **启动失败与意外崩溃，皆有着落**：未同意 EULA 时可直接「同意并启动」；Java 版本不符时指明所需版本，并可一键安装 Eclipse Temurin。内存与 JVM 参数以表单配置，提供 G1GC 预设与 Paper 专用 Aikar 预设；开启「崩溃后自动重启」后，运行中意外崩溃的服务端可按设定自动拉起。
- **运行中备份**：备份前暂停自动保存、将存档刷写到磁盘，打包完成后再恢复，不会复制到写了一半的存档。支持每天定时备份并保留最新若干份；还原前逐一校验文件，并先备份当前服务端。
- **适应国内网络**：在「面板设置」将下载来源切换为「国内镜像」，镜像文件须通过校验方可使用。无法连接 GitHub 时，frp 与 EasyTier 可直接上传离线包安装。
- **多端与多语言**：全实色清晰表面，支持浅色与深色外观，手机与平板采用底部导航，控制台提供读屏模式。不加载外网字体，离线亦可打开；界面、报错与任务进度均提供简体中文、繁體中文与 English。

### 方案对比

| | 启动脚本（`.bat` / `.sh`） | 机房级面板（如 Pterodactyl 翼龙） | Mystry Dashboard |
|---|---|---|---|
| **上手门槛** | 手改启动参数、`eula.txt` 与端口 | Linux、Docker、MySQL、Redis 与 Wings 守护进程 | 一个便携文件夹，内置 Node.js 22 |
| **没有公网 IP 时联机** | 自行配置内网穿透与防火墙 | 没有内置 | 内置虚拟局域网（EasyTier）与 frp |
| **Java、EULA 与崩溃恢复** | 查日志排错、手动切换 `PATH` | 手动选择容器镜像版本 | 自动安装匹配的 Temurin JRE、提示 EULA 与空名单、可选崩溃后自动重启 |
| **运行中备份** | 服务端写盘时直接复制目录 | 自带备份 | 每次备份前暂停保存并将存档写入磁盘 |
| **国内网络** | 手动找包下载 | 没有内置镜像切换 | 国内镜像加哈希校验，或直接上传离线包 |

---

## 功能

| 能力 | 可以做什么 |
|---|---|
| **实例管理** | 创建、启动、停止、重启、强制停止与删除多个服务端；保存较慢时保持「停止中」而不误报错，久等可「强制停止」；面板异常退出后仍在运行的服务端标记为「独立运行中」；支持在「面板设置」开启「崩溃后自动重启」 |
| **控制台** | 按日志级别着色的实时日志、随布局自适应宽度、大容量回滚与「复制日志」、未知原因崩溃提示与空白名单提醒、命令输入框、读屏模式及断线重连提示 |
| **文件与参数配置** | 新建文件与文件夹、点击路径栏直接输入目录跳转、流式上传与下载任意大小的文件、在线编辑文本（支持 `Ctrl+S` / `⌘S`、原子写入防半截损坏、未保存离开提醒、二进制文件只读保护），并用分组表单编辑 `server.properties` 且保留原有注释 |
| **一键部署** | 部署 **Paper / Fabric / Forge / NeoForge / Vanilla**，覆盖 1.7.10 等旧版本至 26.x；默认选中 Paper 与最新稳定版 |
| **导入服务端** | 上传 ZIP 后先校验压缩包并确认识别出的设置再导入，在浏览器上传已有服务端文件夹，或将大型服务端放入 `imports/` 导入；原目录保持不变 |
| **备份与还原** | 手动一键备份整个实例目录（运行中亦可），或开启「每天定时备份」并只保留最新的若干份；支持下载、上传、删除备份，逐个校验文件后再还原 |
| **联机** | 在「直接连接」（局域网 IPv4、公网 IPv6 或公网域名）、「虚拟局域网」（EasyTier，无需公网 IP）与「frp 穿透」之间切换；仅开放所选实例的游戏端口 |
| **Java 与 JVM** | 扫描并验证本机已安装的 Java，新建服务端时按 MC 版本匹配推荐 Java，缺失时一键安装固定校验值的 Eclipse Temurin JRE，并用 JVM 预设配置内存 |
| **下载来源** | 「官方来源」（默认）或「国内镜像」（BMCLAPI 与 GitHub 镜像，失败时回退官方）；Java、frp 与 EasyTier 下载均按固定的 SHA-256 校验 |
| **任务与监测** | 顶栏「任务中心」跟踪部署、导入与备份；「首页」展示运行中实例、CPU、内存与数据盘占用明细、24 小时 / 7 天 / 30 天 CPU、内存、网络与磁盘读写趋势、本机规格及实例运行与崩溃时间线；「实例」页集中管理服务端并显示实时 CPU 与内存 |
| **账号与跨设备访问** | 单管理员账号 `admin`，修改或重置密码会使旧登录令牌、下载链接与控制台连接随即失效；默认仅监听 `127.0.0.1`，从手机或其他电脑访问需主动开启并默认启用 HTTPS |
| **外观与语言** | 浅色、深色或跟随系统；简体中文、繁體中文与 English，涵盖界面、服务端报错与任务进度 |

### 界面预览

![深色外观下的 Survival SMP 控制台：实时着色日志、提示可以进服的横幅与常用命令快捷入口](docs/assets/console-dark.zh-CN.png)

*深色外观下的服务器控制台：实时着色日志、进服就绪横幅与常用命令快捷发送。*

| 一键部署 | 联机：虚拟局域网 |
|---|---|
| ![一键部署：选中 Paper，游戏版本 1.21.4，Java 21](docs/assets/deploy-light.zh-CN.png) | ![Survival SMP 已开启虚拟局域网，显示加入说明和玩家连接的地址](docs/assets/multiplayer-dark.zh-CN.png) |

### 支持的游戏

| 游戏 | 状态 |
|---|---|
| **Minecraft: Java Edition** | 已支持（提供 Windows x64 与 Linux x64 便携包） |
| **Left 4 Dead 2（求生之路 2）** | 计划中，首个通过 SteamCMD 支持的专用服务端 |
| **SteamCMD 上的其他主流服务端** | 计划中 |

---

## 快速开始

| 运行方式 | 环境要求 | 入口 |
|---|---|---|
| **1. 便携包（推荐）** | Windows x64 / Linux x64；**包内自带 Node.js 22** | [前往 Releases 下载](https://github.com/MystryMocha/mystry-dashboard/releases/latest) · [便携版说明](docs/portable-release.zh-CN.md) |
| **2. Windows 源码管理器** | Node.js ≥ 22 | 双击仓库根目录 `mdash.cmd` |
| **3. Linux / WSL 源码管理器** | Node.js ≥ 22 | 运行 `./mdash.sh start` |
| **4. 手动开发** | Node.js ≥ 22，两个开发终端 | [安装与配置](docs/getting-started.zh-CN.md#手动安装与首次配置)、[开发指南](docs/development.zh-CN.md) |

### 3 步运行便携包（推荐）

1. **下载解压**：前往 [GitHub Releases](https://github.com/MystryMocha/mystry-dashboard/releases/latest) 下载 Windows x64（`.zip`）或 Linux x64（`.tar.gz`）压缩包并解压到新目录。
2. **启动并登录**：Windows 双击 `mdash.cmd`；Linux 运行 `chmod +x mdash && ./mdash start`。用窗口中仅显示一次的管理员 `admin` 随机 16 位密码打开 `http://127.0.0.1:3000` 登录。想换成自己的密码，点左下角齿轮进入「面板设置」并点「修改密码」；忘记密码时，在本机执行 `reset-password` 命令重置。
3. **部署开服**：进入「一键部署」，选择服务端核心与版本，勾选同意 EULA，点击「开始部署」。

想用手机或另一台电脑打开面板，点顶栏的「其他设备」；面板在经 SSH 登录的服务器上时运行 `./mdash remote on`（源码运行为 `./mdash.sh remote on`）。详见 [在其他设备上打开面板](docs/user-guide.zh-CN.md#在其他设备上打开面板)。

发布包同时附带 SHA-256 校验和、GPG 签名与 CycloneDX SBOM；管理器完整命令、升级回滚及可选签名校验步骤见 [便携预览版说明](docs/portable-release.zh-CN.md)。

### 从源码启动

已安装 Node.js 22 及以上版本时，源码管理器会自动检查环境、安装依赖、生成带随机密钥的 `config/panel.env`（Windows 为 `.env`），并创建管理员 `admin` 在后台启动面板。

Windows PowerShell（在仓库根目录不带命令双击 `mdash.cmd` 会打开交互菜单，`help` 列出全部命令；详见 [快速开始](docs/getting-started.zh-CN.md)）：

```powershell
.\mdash.cmd start
```

Linux / WSL：

```bash
chmod +x mdash.sh
./mdash.sh start
```

已按 [快速开始](docs/getting-started.zh-CN.md#手动安装与首次配置) 完成依赖安装和密钥配置后，也可手动构建并启动生产服务：执行 `npm.cmd run build` 与 `npm.cmd start`（Linux/macOS 将 `npm.cmd` 换成 `npm`），后端会直接托管预压缩（`.br` / `.gz`）后的 Web 页面。

### Minecraft 所需的 Java 版本

**面板不自带 Java。** 实例默认使用「系统默认 Java」（即面板进程 `PATH` 中的 `java`），也可以选择面板扫描并验证过的本机 Java。缺少推荐版本时，Java 选择框下方会出现「安装 Java N」，一键把 Eclipse Temurin 装进面板的数据目录。

| Minecraft 版本 | 推荐 Java 版本 |
|---|---|
| 26.1 及更高 | **Java 25** |
| 1.20.5 至 1.21.x | **Java 21** |
| 1.17 至 1.20.4 | **Java 17** |
| 1.16.5 及更早 | **Java 8** |

**依赖下载慢？** 源码管理器用 npm 安装依赖。运行 `.\mdash.cmd mirror` 或 `./mdash.sh mirror` 可选择下载源：跟随 npm 自身配置（默认）、npm 官方，或国内镜像（npmmirror、腾讯云、华为云），见 [npm 下载源](docs/configuration.zh-CN.md#npm-下载源)。便携版已自带生产依赖，无需设置。

> **预览版**：长期开服前，请先阅读 [使用边界](#使用边界)。

---

## 配置

面板读取哪个配置文件，取决于运行方式：

| 运行方式 | 配置文件 |
|---|---|
| 便携包（`mdash`） | 便携包目录下的 `config/panel.env` |
| Linux / WSL 源码管理器（`mdash.sh`） | 仓库里的 `config/panel.env` |
| Windows 源码管理器（`mdash.cmd`） | 仓库根目录的 `.env` |
| 手动运行（`npm run dev:server`、`npm start`） | 仓库根目录的 `.env` |

管理器会自动创建这个文件并生成密钥；手动配置时复制 [`.env.example`](.env.example)。

| 变量 | 默认值 | 作用 |
|---|---|---|
| `HOST` / `PORT` | `127.0.0.1` / `3000` | 监听地址 |
| `MYSTRY_DATA_DIR` 或 `DATA_DIR` | `data` | 数据根目录（`MYSTRY_DATA_DIR` 优先） |
| `BACKUP_DIR` | `DATA_DIR/backups` | 服务端备份存放位置 |
| `JWT_SECRET`、`SETUP_TOKEN`、`LAUNCHER_TOKEN` | 由管理器生成 | 三个互不相同的 64 位十六进制密钥 |

文档里的 `DATA_DIR/...` 都指最终解析出的数据根目录，目录结构见 [数据目录](docs/configuration.zh-CN.md#数据目录)。上传大小、超时、并发和控制台限制都可以配置，完整列表见 [`.env.example`](.env.example) 与 [配置说明](docs/configuration.zh-CN.md)。

---

## 使用边界

- **跨机器管理**：暂不支持。面板目前仅管理所在机器上的服务端；在一个面板中统一管理多台机器，已列入 [路线图](#路线图)。
- **托管目录隔离**：实例工作目录固定为最终数据根下的 `instances/<id>`；面板不提供全盘浏览或外部目录直接绑定。旧版使用外部目录的实例可以迁入，见 [旧版外部实例接管](docs/user-guide.zh-CN.md#旧版外部实例接管)。
- **导入文件夹**：已有服务端先停止，再在浏览器里选它的文件夹上传，面板收到的是一份副本，原目录完整保留；特别大的服务端也可以复制到数据目录的 `imports/` 下导入。步骤见 [上传文件夹](docs/user-guide.zh-CN.md#上传文件夹)。
- **后台任务不跨重启**：任务元数据保存在 SQLite，任务在内存中执行；面板重启后，未完成的遗留任务会标记为失败并清理临时文件，不会自动续跑。
- **单实例备份范围**：备份只针对单个实例目录，可手动备份，也可每天定时备份；暂未提供包含面板数据库 `panel.db` 的整面板备份，整面板迁移见 [备份与迁移](docs/tutorials.zh-CN.md#教程-8备份与迁移)。
- **联机前提**：Windows 上需以管理员身份启动面板才能使用虚拟局域网，好友也须以管理员身份运行加入命令；直连打洞失败时，流量经社区共享节点（或你填写的自建节点）加密中转；frp 需自备服务器。持有网络密钥或「玩家配置」者均可连接该游戏端口，请仅交给信任的人。详见 [联机](docs/user-guide.zh-CN.md#联机)。
- **单管理员账号**：修改或重置密码会使旧登录令牌、下载链接与控制台连接随即失效；多用户权限、会话列表与双重验证（2FA）尚未实现。

## 安全

默认只监听本机回环地址 `127.0.0.1`，从其他设备访问需要在面板里主动开启。面板能读写服务端文件并启动 Java 进程，对外开放前请阅读 [安全政策](SECURITY.zh-CN.md) 与 [配置说明](docs/configuration.zh-CN.md)。不要提交 `.env`、`config/panel.env`、密钥或 `data/` 目录。安全漏洞请按 [SECURITY.zh-CN.md](SECURITY.zh-CN.md) 私下报告。

## 项目结构

| 路径 | 职责 |
|---|---|
| `apps/server/` | Fastify 5 API、`node:sqlite`、进程、文件、备份、联机与任务服务 |
| `apps/web/` | React 19、Vite 6、React Router 7 与 xterm.js |
| `packages/shared/` | 前后端共享类型、JSON Schema、JVM 预设与多语言消息键 |
| `scripts/` | 启动器（`mdash`）、验证与便携打包工具 |
| `docs/` | 中英双语用户文档与开发参考 |

用户文档（[文档中心](docs/README.zh-CN.md)、[快速开始](docs/getting-started.zh-CN.md)、[分步教程](docs/tutorials.zh-CN.md)、[使用指南](docs/user-guide.zh-CN.md)、[配置说明](docs/configuration.zh-CN.md)、[便携预览版](docs/portable-release.zh-CN.md)）均提供 **简体中文** 与 **English** 双语版本。开发参考（[开发指南](docs/development.zh-CN.md)、[API 参考](docs/api.zh-CN.md)、[架构设计](docs/architecture.zh-CN.md)）、[贡献指南](CONTRIBUTING.zh-CN.md) 与 [变更日志](CHANGELOG.zh-CN.md) 也有中英两版。完整验证套件可运行 `npm.cmd run verify`（Linux/macOS 为 `npm run verify`）。

## 路线图

- [x] 发布内置 Node.js 22、附带 GPG 签名校验和与 CycloneDX SBOM 的 Windows x64 与 Linux x64 便携包
- [x] 首页数据看板、每天定时备份与崩溃后自动重启
- [ ] 支持 SteamCMD 上的主流专用游戏服务端，先从 Left 4 Dead 2（求生之路 2）做起
- [ ] 在一个面板里管理多台机器上的服务端
- [ ] 多用户账号、角色权限与双重验证（2FA）

已发布版本记录见 [变更日志](CHANGELOG.zh-CN.md)。

## 贡献与支持

欢迎提交 Issue、Pull Request 和文档修正，请先阅读 [贡献指南](CONTRIBUTING.zh-CN.md) 与 [行为准则](CODE_OF_CONDUCT.zh-CN.md)。

如果 Mystry Dashboard 帮到了你和好友的服务器，欢迎在 GitHub 右上角点一颗 **Star**，让更多服主和自托管玩家看到这个项目。

## 许可证

项目采用 [MIT License](LICENSE)。Minecraft 是 Microsoft / Mojang 的商标；本项目与 Mojang Studios、Microsoft 无官方关联。
