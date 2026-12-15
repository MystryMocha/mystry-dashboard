# <img src="docs/assets/brand-mark.svg" width="32" height="32" align="top" alt="" /> Mystry Dashboard

**English** · [简体中文](README.zh-CN.md)

[![Version](https://img.shields.io/badge/version-0.3.1-bc4f1f)](https://github.com/MystryMocha/mystry-dashboard/releases/latest)
[![License](https://img.shields.io/badge/license-MIT-bc4f1f)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows%20x64%20%7C%20Linux%20x64-bc4f1f)
![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522%20%28bundled%20in%20portable%29-bc4f1f)

**Host game servers for yourself and your friends on a home PC or a cloud VM. Extract the portable build and run it, with no public IP, Docker or external database needed.** Built-in Virtual LAN and frp multiplayer, one-click Java and server core setup, live world backups, and automatic crash recovery, now supporting **Minecraft: Java Edition**.

[Download Portable Build](https://github.com/MystryMocha/mystry-dashboard/releases/latest) · [Quick Start](#quick-start) · [Features](#features) · [Documentation](docs/README.md) · [Tutorials](docs/tutorials.md) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md)

![The Home page showing running servers, CPU, memory and disk usage, a 7-day CPU trend, machine info and an instance run timeline](docs/assets/overview-light.en.png)

Manage every server on the machine from a desktop or mobile browser. Mystry Dashboard is a standalone Node.js application, not a game mod, and needs neither Fabric nor Forge.

---

## Who It's For

For players hosting servers for themselves and their friends, at home or in the cloud:

- **Unzip and Run**: The portable builds for Windows x64 and Linux x64 bundle Node.js 22 and every runtime dependency. Double-clicking `mdash.cmd` starts the panel in the background and prints the one-time `admin` password. Closing the log window leaves the panel and your servers running; reopen it and press `Ctrl+C` to stop them safely.
- **Multiplayer Without a Public IP**: Turn on **Virtual LAN** and send friends the join instructions. There is no port forwarding or account sign-up, and the panel adds the Windows Firewall rules for you. Public IPv6, your own relay nodes and your own **frp** server work too. Only the game port is shared, never the panel.
- **Startup Failures and Crashes, Handled**: If the EULA has not been accepted, click **Agree and Start**. If a server needs another Java version, the panel names it and installs Eclipse Temurin in one click. Memory and JVM flags use a guided form with G1GC presets and Aikar's flags for Paper, and **Restart After a Crash** can bring a crashed server back automatically.
- **Live Backups**: Backing up a running server pauses world saving, flushes chunks to disk, archives the folder and resumes saving, so you never copy a half-written world. Scheduled daily backups keep the newest copies, and restores verify every entry and back up the current server first.
- **Slow or Blocked Networks**: Switch the download source to **China Mirrors** in **Panel Settings**. Mirrored files are used only when their checksum can be verified, and frp or EasyTier can also be installed from an uploaded archive.
- **Any Device, Three Languages**: Light and dark appearances, bottom navigation on phones and tablets, and a screen-reader mode for the console. No web fonts are fetched, so the UI opens offline in English, Simplified Chinese and Traditional Chinese.

### How It Compares

| | Startup scripts (`.bat` / `.sh`) | Data-center panels (e.g. Pterodactyl) | Mystry Dashboard |
|---|---|---|---|
| **Setup** | Edit flags, `eula.txt` and ports by hand | Linux, Docker, MySQL, Redis and the Wings daemon | One portable folder, Node.js 22 included |
| **Friends without a public IP** | Set up a tunnel and firewall rules yourself | Not built in | Virtual LAN (EasyTier) and frp built in |
| **Java, EULA & crash recovery** | Read logs and swap `PATH` by hand | Pick container images by hand | Installs matching Temurin JREs, accepts the EULA in one click, warns about an empty whitelist, optional crash auto-restart |
| **Backing up a running world** | Copy the folder while the server writes to it | Built in | Pauses saving and flushes the world before every backup |
| **Slow or blocked downloads** | Download files by hand | No built-in mirror switch | China mirrors with checksum checks, or upload the archive yourself |

---

## Features

| Area | What you can do |
|---|---|
| **Instances** | Create, start, stop, restart, force stop and delete multiple servers. Slow saves stay **Stopping** without false errors and offer **Force Stop** if stuck; servers left running after an unexpected panel exit appear as **Detached**; **Restart After a Crash** is configurable in **Panel Settings**. |
| **Console** | Live output colored by log level, adaptive width, deep scrollback with **Copy Log**, clear notices when a server crashes without a known cause or when an empty whitelist blocks players, a command box, screen-reader mode, and reconnect controls. |
| **Files & Properties** | Create files and folders, jump to a folder by typing its path, stream uploads and downloads of any size, edit text files (`Ctrl+S` / `⌘S`, atomic saves, unsaved-change prompt, read-only guard on binary files), and edit `server.properties` in a grouped form that preserves comments. |
| **Quick Deploy** | Deploy **Paper**, **Fabric**, **Forge**, **NeoForge** or **Vanilla**, from legacy releases up to Minecraft 26.x, with Paper and the latest stable release preselected. |
| **Import Server** | Check a ZIP archive and confirm its detected settings before importing, upload an existing server folder from the browser, or copy large servers in from `imports/`. Your original folder is never modified. |
| **Backups** | Back up a whole server folder, even while it is running, by hand or on a daily **Scheduled Backups** timer that keeps the newest N copies. Download, upload and delete archives, and restore after every file is verified. |
| **Multiplayer** | Switch between **Direct Connection** (LAN IPv4, public IPv6, or a public IP or domain), **Virtual LAN** (EasyTier, no public IP needed) and **frp Tunnel**. Only the chosen game port is opened. |
| **Java & JVM** | Scan installed Java runtimes, match the recommended version for each Minecraft release, install checksum-pinned Eclipse Temurin JREs in one click, and configure memory with JVM presets. |
| **Download Sources** | **Official** (default) or **China Mirrors** (BMCLAPI and GitHub mirrors, falling back to official). Java, frp and EasyTier downloads are verified against pinned SHA-256 hashes. |
| **Tasks & Monitoring** | **Task Center** tracks deploys, imports and backups. **Home** displays running servers, CPU, memory and data-disk breakdowns, 24-hour / 7-day / 30-day CPU, memory, network and disk I/O trends, machine specs and an instance run/crash timeline; **Instances** shows live per-server CPU and memory. |
| **Account & Remote Access** | Several administrator accounts, managed under **Users** in **Panel Settings**. Access from phones or other computers is off until you turn it on; see [Security](#security). |
| **Appearance & Languages** | Light, dark or follow the system. English, Simplified Chinese and Traditional Chinese across the UI, server errors and task progress. |

### Screenshots

![The Survival SMP console in dark appearance with live colored logs, a banner confirming players can join, and common command shortcuts](docs/assets/console-dark.en.png)

*The server console in dark appearance, with live colored output, a ready-to-join banner and one-click common commands.*

| Quick Deploy | Multiplayer: Virtual LAN |
|---|---|
| ![Quick Deploy with Paper selected, game version 1.21.4 and Java 21](docs/assets/deploy-light.en.png) | ![Virtual LAN turned on for Survival SMP, with join instructions and the address players connect to](docs/assets/multiplayer-dark.en.png) |

### Supported Games

| Game | Status |
|---|---|
| **Minecraft: Java Edition** | Supported in the current preview, with Windows x64 and Linux x64 portable builds |
| **Left 4 Dead 2** | Planned, the first SteamCMD dedicated server |
| **Other mainstream SteamCMD dedicated servers** | Planned |

---

## Quick Start

| Option | Requirements | How |
|---|---|---|
| **1. Portable preview (Recommended)** | Windows x64 or Linux x64 (Node.js 22 bundled) | [Download from Releases](https://github.com/MystryMocha/mystry-dashboard/releases/latest) · [Portable guide](docs/portable-release.md) |
| **2. Windows, from source** | Node.js 22 or later | Double-click `mdash.cmd` in the repository root |
| **3. Linux / WSL, from source** | Node.js 22 or later | Run `./mdash.sh start` |
| **4. Manual development** | Node.js 22 or later, two terminals | [Install & setup](docs/getting-started.md#manual-install-and-first-time-configuration) · [Development guide](docs/development.md) |

### Run the Portable Preview in 3 Steps

1. **Download and extract**: Download the Windows x64 (`.zip`) or Linux x64 (`.tar.gz`) archive from [GitHub Releases](https://github.com/MystryMocha/mystry-dashboard/releases/latest) and extract it to a new folder.
2. **Launch and sign in**: On Windows, double-click `mdash.cmd`; on Linux, run `chmod +x mdash && ./mdash start`. Copy the one-time 16-character `admin` password shown in the window and sign in at `http://127.0.0.1:3000`. To set your own password, open **Panel Settings** (the gear at the bottom left) and click **Change Password**; if you forget it, run `reset-password` on this computer.
3. **Deploy**: Open **Quick Deploy**, pick a core and version, check the EULA box, and click **Start Deploy**.

To open the panel on a phone or another computer, click **Other Devices** in the top bar. On a server you reach over SSH, run `./mdash remote on` (or `./mdash.sh remote on` from source). See [Open the Panel on Another Device](docs/user-guide.md#open-the-panel-on-another-device).

Each release also publishes SHA-256 checksums, a GPG signature and a CycloneDX SBOM; see the [portable release guide](docs/portable-release.md) for launcher commands, upgrades and optional verification.

### Start from Source

With Node.js 22 or later installed, the source launcher checks your environment, installs dependencies, generates `config/panel.env` (or `.env` on Windows) with random secrets, creates the `admin` account, and starts the panel in the background.

Windows PowerShell (in the repository root, double-clicking `mdash.cmd` opens an interactive menu, and `help` lists every command; see [Getting Started](docs/getting-started.md)):

```powershell
.\mdash.cmd start
```

Linux / WSL:

```bash
chmod +x mdash.sh
./mdash.sh start
```

For manual production builds after completing [Getting Started](docs/getting-started.md#manual-install-and-first-time-configuration), run `npm run build` followed by `npm start` (use `npm.cmd` on Windows PowerShell). Fastify serves the pre-compressed (`.br` / `.gz`) web UI directly.

### Java for Minecraft

**Java isn't bundled.** A server uses **System Default Java** (the `java` on the panel's `PATH`) by default, or any Java the panel finds and verifies. When the recommended version is missing, the Java picker offers **Install Java N**, which installs Eclipse Temurin into the panel's data folder.

| Minecraft version | Recommended Java |
|---|---|
| 26.1 and later | **Java 25** |
| 1.20.5 to 1.21.x | **Java 21** |
| 1.17 to 1.20.4 | **Java 17** |
| 1.16.5 and earlier | **Java 8** |

**Slow dependency downloads?** For source installations, run `.\mdash.cmd mirror` or `./mdash.sh mirror` to select npm's own config (default), the official registry, or a mainland China mirror (npmmirror, Tencent Cloud, Huawei Cloud). See [npm download source](docs/configuration.md#npm-registry). Portable builds already bundle production dependencies.

> **Preview software.** Read [Scope and limitations](#scope-and-limitations) before running a long-term server on it.

---

## Configuration

Which config file the panel reads depends on how you run it:

| How you run it | Config file |
|---|---|
| Portable package (`mdash`) | `config/panel.env` in the package folder |
| Linux / WSL, from source (`mdash.sh`) | `config/panel.env` in the repository |
| Windows, from source (`mdash.cmd`) | `.env` in the repository root |
| Manual (`npm run dev:server`, `npm start`) | `.env` in the repository root |

The launchers create the file and generate its secrets automatically. For manual setup, copy [`.env.example`](.env.example).

| Variable | Default | Purpose |
|---|---|---|
| `HOST` / `PORT` | `127.0.0.1` / `3000` | Listen address |
| `MYSTRY_DATA_DIR` or `DATA_DIR` | `data` | Data root (`MYSTRY_DATA_DIR` takes precedence) |
| `BACKUP_DIR` | `DATA_DIR/backups` | Where server backups are stored |
| `JWT_SECRET`, `SETUP_TOKEN`, `LAUNCHER_TOKEN` | generated by the launcher | Three distinct 64-character hex secrets |

In the docs, `DATA_DIR/...` means the resolved data root; see [Data Directory](docs/configuration.md#data-directory) for its layout. Upload sizes, timeouts, concurrency and console limits are all configurable. See [`.env.example`](.env.example) and the [configuration guide](docs/configuration.md) for the full list.

---

## Scope and Limitations

- **Managing other machines**: Not supported yet. The panel manages only the servers on the machine it runs on; managing several machines from one panel is on the [roadmap](#roadmap).
- **Managed instance root**: Every server lives in `instances/<id>` under the data root. The panel never browses arbitrary system paths or binds directly to external directories. Instances that older panel versions kept in an external folder can be moved in; see [Adopting a Legacy External Instance](docs/user-guide.md#adopting-a-legacy-external-instance).
- **Folder import**: To import an existing server, stop it first, then choose its folder in the browser. The panel receives a copy and the original folder is kept untouched. Very large servers can be copied into `DATA_DIR/imports/` instead. See [Upload a Folder](docs/user-guide.md#upload-a-folder).
- **In-memory task execution**: Task metadata is stored in SQLite, while tasks run in memory. If the panel restarts, unfinished tasks are marked as failed and their staging folders are cleaned up.
- **Per-instance backups**: Backups cover one server folder at a time, made by hand or on a daily schedule. Backups of the whole panel, including its database (`panel.db`), are not included yet. See [backup and migration](docs/tutorials.md#tutorial-8-backup-and-migration).
- **Multiplayer requirements**: On Windows, Virtual LAN requires starting the panel as administrator, and friends must run their join command as administrator too. When direct P2P fails, encrypted traffic is relayed through shared community nodes (or your custom nodes). frp requires your own frp server. Share the network secret or **Player Config** only with people you trust. See [multiplayer](docs/user-guide.md#multiplayer).
- **Administrators only**: Every account has full access. Changing or resetting a password, or disabling or deleting an account, revokes its tokens, download links and console connections. Limited roles, per-instance permissions, session listing and 2FA are not implemented yet.

## Security

The panel listens on `127.0.0.1` by default, and access from other devices is something you turn on in the panel. Because it manages server files and spawns Java processes, read the [security policy](SECURITY.md) and the [configuration guide](docs/configuration.md) before exposing it to a network. Never commit `.env`, `config/panel.env`, secrets or the `data/` folder. Please report security vulnerabilities privately via [SECURITY.md](SECURITY.md).

## Project Structure

| Path | Contents |
|---|---|
| `apps/server/` | Fastify 5 API, `node:sqlite`, process, file, backup, LAN/frp and task services |
| `apps/web/` | React 19, Vite 6, React Router 7 and xterm.js |
| `packages/shared/` | Shared TypeScript types, JSON Schemas, JVM presets and i18n message keys |
| `scripts/` | Launcher (`mdash`), verification scripts and portable packager |
| `docs/` | Bilingual user documentation (`en` & `zh-CN`), and architecture/API reference |

User documentation ([Documentation Center](docs/README.md), [Getting Started](docs/getting-started.md), [Tutorials](docs/tutorials.md), [User Guide](docs/user-guide.md), [Configuration](docs/configuration.md), [Portable Release](docs/portable-release.md)) is available in both **English** and **Simplified Chinese**. Developer references ([Development Guide](docs/development.md), [API Reference](docs/api.md), [Architecture](docs/architecture.md)), the [Contributing Guide](CONTRIBUTING.md) and the [Changelog](CHANGELOG.md) are available in both languages as well. Run the full verification suite with `npm run verify` (`npm.cmd run verify` on Windows PowerShell).

## Roadmap

- [x] Portable Windows x64 and Linux x64 builds with bundled Node.js 22, GPG-signed checksums and CycloneDX SBOM
- [x] Home monitoring dashboard, daily scheduled backups and automatic crash recovery
- [ ] Mainstream dedicated servers available through SteamCMD, starting with Left 4 Dead 2
- [ ] Managing servers on multiple machines from one panel
- [ ] Multi-user accounts, role permissions and two-factor authentication

See the [changelog](CHANGELOG.md) for detailed release history.

## Contributing & Support

Issues, pull requests and documentation improvements are welcome. Please read the [contributing guide](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md) first.

If Mystry Dashboard makes hosting servers for your friends easier, consider giving the repository a **Star** on GitHub so more players and self-hosters can find it.

## License

[MIT](LICENSE). Minecraft is a trademark of Microsoft / Mojang. This project is not affiliated with Mojang Studios or Microsoft.
