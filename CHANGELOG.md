# Changelog

**English** · [简体中文](CHANGELOG.zh-CN.md)

This file records notable changes to the project. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and version numbers follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Upgrade notes

- This release upgrades `panel.db`. The panel first saves a copy to `db-backups/` in the data directory; going back to an earlier release needs that copy.

### Added

- Settings: Administrators can add **Administrator** and **Member** accounts under **Users** in **Panel Settings**, switch roles, grant each member **View**, **Operate** or **Manage** access per instance, and reset passwords, disable or delete accounts. New accounts choose their own password at their first sign-in. Role and access changes take effect on the next request and close open consoles. The sidebar and **Panel Settings** show the role of the signed-in account; accounts created before this release are administrators and keep full access.
- Interface: **Activity** in the top bar replaces **Task Center** with a single drawer containing **Tasks** and **Messages** tabs. **Messages** keeps recent panel actions, task results and instance alerts with **Load More** pagination, syncs unread counts across devices, and shows the active task count on the button badge before falling back to unread messages. New events also appear as notifications below the top bar; errors stay until dismissed, and hovering, focusing or switching browser tabs pauses auto-dismiss.

### Changed

- Interface: When you sign out or sign in as another account in one browser tab, the panel's other open tabs follow at once.
- Interface: Clicking outside a dialog no longer closes it, so a stray click does not throw away what you entered. Close it with Escape or its own buttons. Menus and the Activity drawer still close on a click outside.
- Sign-in: Setup, changing a password, creating a user and resetting a password no longer require at least 12 characters; any non-empty password up to 72 bytes in UTF-8 is accepted.

### Security

- Multiplayer: On Linux, installing the frp client no longer passes the panel's secrets to the system `tar`.

## [0.3.1] - 2026-12-03

### Added

- Files: **New** creates a file as well as a folder, and opens the new file in the editor. In the editor, **Ctrl+S** (**⌘S** on macOS) saves. Click the space after the path to type the path of a folder to go to.
- Instances: When a server stops unexpectedly and the panel has no reason to give, the console now says so and points to its last output for the reason. Before, only the status changed to **Crashed**.

### Changed

- Interface: Reloading the panel, signing in and opening a page usually no longer show **Loading page…** before the page appears; after a reload the splash stays up briefly in its place.
- Releases: Release files are signed with a new key. Its fingerprint is `3E947305E1CA203BFD64C9B61902E04C4BD128C9`; import `mystry-release-signing-key.asc` from this release before verifying `SHA256SUMS.asc`.
- Portable: The package no longer includes the server's compiled tests and the security self-test, which are not used at runtime.

### Fixed

- Files: A text file near the 1 MiB editing limit with many line breaks could be opened but not saved.
- Files: When the panel stopped or the disk filled up during a save, the file could be left half written. The old content now stays until the new content is written in full.
- Files: On Windows, a new folder, a renamed entry, a new text file or an upload could get a name such as `con` or one ending with a dot, which Explorer could then neither open nor delete. Such names are now refused.
- Files: After `MAX_TEXT_FILE_BYTES` was changed in `panel.env`, the file list still offered **Edit** only up to the default 1 MiB.
- Files: When an upload or rename finished after you had opened another folder, the list showed the previous folder's contents under the new path.
- Files: Clicking the folder you were already in emptied the list and left it loading.
- Files: When a download manager or a link preview had first asked a file or backup download link for its headers only, the download itself failed with "The download link is invalid or has expired".
- Files: A download link that has not been opened now expires a fixed time after it was issued, whatever happens to the system clock. Before, after the clock was set back, for example by a time sync, such links could make new file and backup downloads fail because downloads were busy. After it was set forward, a link could expire before it was opened.
- Interface: A request that was too large was answered with an English message whatever the language.
- Console: After the sidebar was collapsed or expanded, the console kept its old width until the browser window was resized. It now follows its own size and keeps your place in the log.
- Console: Only the most recent part of a long log could be scrolled back to or copied with **Copy Log**. The console now keeps about ten times as much, and **Copy Log** also copies lines that wrapping pushed out of view.
- Instances: Spaces at the start or end of a name were saved with it when you deployed a server or renamed an instance.
- Instances: Stopping a server that took a while to save showed a red error on the instance page and in the server list, as if the stop had failed. The server now stays **Stopping** without an error; if it takes much longer, the instance page says it is still saving and offers **Force Stop**. When such a stop holds up a restart, the server is not started again, as before, but the instance page and the server list now say so at once.

### Security

- Sign-in: Requests to files and backups that are not signed in are refused before their body is read; one-time download links created by the panel are not affected.
- Sign-in: When the sign-in ends while a request is still being sent, for example after a password change, a save, a settings change, or an upload of a file, a backup, or the frp or EasyTier program no longer takes effect.
- Files: A one-time download link now opens only the file or backup it was created for.
- Console: Server output can no longer clear the console or switch it to another screen.
- Files: One-time download links no longer appear in the panel's log.
- Dependencies: `glob`, used through `@fastify/static`, is updated to 14.0.7 for GHSA-qxr8-q827-836c.
- Dependencies: `ws`, used through `@fastify/websocket`, is updated to 8.23.1 for GHSA-37g9-w4hg-h9qr.
- Dependencies: React Router is updated from 6.30.6 to 7.18.7 for GHSA-x8j4-g9rr-8j87, GHSA-7m2v-44vx-v55w, GHSA-wrjc-x8rr-h8h6 and GHSA-337j-9hxr-rhxg.

## [0.3.0-preview.1] - 2026-11-28

### Upgrade notes

- This release upgrades `panel.db`. The panel first saves a copy to `db-backups/` in the data directory; going back to an earlier release needs that copy.
- `CORE_DOWNLOAD_TIMEOUT_MS` now limits how long a download may stall, not how long it may take, and defaults to 60 seconds. If you set it in `panel.env`, review the value.
- The server list moved from `/` to `/instances`, and `/` now opens **Home**.

### Added

- Home: A read-only dashboard opens after sign-in. It shows running servers, CPU, memory and data-disk usage, trends over 24 hours, 7 days or 30 days, this machine's specs, and a timeline of each instance's runs and crashes. Network and disk I/O trends are available on Windows and Linux.
- Backups: **Scheduled Backups** back a server up once a day at a time you choose and keep the newest few. Off by default; manual and uploaded backups are never deleted by it.
- Settings: **Restart After a Crash** starts a server again when it crashes after it had finished starting. Off by default; the wait and the number of restarts in a row can be set.
- Instances: A server still running after the panel exited unexpectedly is shown as **Detached**. Stop it from its instance page before starting, backing up, restoring or deleting that instance.
- Interface: The sidebar can collapse to an icon rail on desktop screens.
- Files: The editor asks before discarding unsaved changes.
- Console: When the connection cannot be restored, the console shows **Disconnected**, the reason and a **Reconnect** button.

### Changed

- Interface: Every surface is now solid, without frosted glass, so text stays sharp on Windows and macOS. The accent is clay orange, the dark appearance is deep graphite, and buttons have square corners.
- Instances: Servers that need attention are listed first.
- Uploads and downloads: Transfers are stopped only when they stall, so a large upload or a slow download is no longer cut off for taking long.
- Backups: An uploaded backup may now be up to 100 GiB by default (`MAX_BACKUP_UPLOAD_BYTES`, was 10 GiB).

### Removed

- The remote-node list and the `/nodes` page. Old links open **Home**.

### Fixed

- Files: Binary files such as `level.dat`, a plugin `.jar` or `server-icon.png` opened as garbled text, and saving broke them. They now open read-only.
- Console: Chinese and other non-ASCII text showed up garbled at random.
- Console: Reopening the console of a server with a long, colored log could fail over and over, or leave fragments such as `31m` on the first line.
- Console: After the server closed a connection, the console retried every second without end and did not say why.
- Backups: A backup taken while a file was being written could store a truncated copy of it. Such a backup now fails and says which file changed.
- Backups: A Forge or NeoForge server backed up on Windows failed to start after being restored on Linux, and the other way round.
- Backups: Uploading a large backup froze the panel when the backup directory was on another drive.
- Startup: The panel refused to start when the backup directory held folders such as `lost+found` or `System Volume Information`.
- Startup: After a crash or a power loss, the panel could refuse to start until a leftover lock record was deleted by hand.
- Deploy and Import: A deploy or import that failed at its last step could leave a folder under `instances/` that belonged to no instance.
- Import: File names in a ZIP written in a legacy encoding, such as GBK from Windows Explorer, came out garbled. Such an archive is now refused with a hint when it carries no Unicode names.
- Tasks: When the disk was full as a task ended, the panel shut down without stopping the servers it had started.
- Portable (Linux): A package extracted as root refused to start because its files belonged to another user.
- Launcher: The launcher crashed on a Linux server without a desktop.
- Launcher: After `PORT` or `HOST` was changed in `panel.env` while the panel was running, `status`, `open`, `stop` and `reset-password` could not find the panel.

### Security

- Sign-in: Failed attempts are limited per address, and password checks no longer slow down the rest of the panel.
- Rate limiting: Requests to paths that do not exist are limited as well.
- Windows: The launcher restricts `config`, `data` and `logs` to the current user, `SYSTEM` and `Administrators`, and the panel warns at startup when other local accounts can reach the data directory.
- Import: A ZIP that contains the panel's own marker files is refused.

## [0.2.0-preview.7] - 2026-11-24

### Added

- The sign-in page says how to reset a forgotten password on the computer running the panel: double-click `mdash.cmd` and choose **Reset the administrator password**, or run the `reset-password` command. The source launcher's menu gains that item (`[7]`) while the panel is running; only the portable launcher had it before.
- Virtual LAN: on Windows, when the panel is not running as administrator, the page says so before EasyTier is downloaded and names the steps (right-click `mdash.cmd`, choose Run as administrator, then Restart the panel). While the panel runs as administrator, the page keeps an **Administrator Rights: Granted** row saying that servers and their plugins and mods have the same rights. `/api/lan/runtime` gains `needsAdmin` and `runsAsAdmin`.
- When a server's whitelist is on and lists no players, a notice above the console and on the Multiplayer page says that everyone else is turned away, and names the two ways out: add players with `whitelist add` in the console, or turn off "Enable Whitelist" in Properties. The panel does not change the setting itself, and a server whose whitelist already lists players gets no notice. Paper 26.3 turns the whitelist on at its first start, so without this a new server rejected everyone with no word from the panel.
- The panel now records the schema version of `panel.db`. Before an upgrade changes the database, it writes a copy to `db-backups/` in the data directory and keeps the newest five. A database already upgraded by a newer release is refused at startup instead of being opened by older code.

### Changed

- Importing a server whose own `eula.txt` already records acceptance no longer asks for the EULA again: the import page hides the checkbox and the summary says "Accepted", and the panel leaves that file to the server. This holds for ZIP, folder upload and the imports folder alike.
- The panel's pages are now served with a Content Security Policy that allows only the panel's own scripts, as a second line of defense for the sign-in token kept in the browser.

### Removed

- The `knowledge:check` and `knowledge:test` scripts; `npm run verify` no longer runs them.

### Fixed

- On Windows computers with large PowerShell modules installed, as is common on servers, the CPU and memory of running servers on the overview could stay unavailable: the process query first had PowerShell analyze every installed module and ran past its time limit. It now loads only the two built-in modules it needs.
- On a Chinese Windows, the source launcher (`mdash.cmd`) showed its menu and messages in English, including the first password that is shown only once: after `mdash.cmd` switches the console to UTF-8, Windows PowerShell reports its UI language as en-US. The launcher now reads the Windows display language instead.
- Restarting the panel while a Minecraft server was still loading could leave that server running under the old panel process, while the new panel showed it as stopped and would start a second copy on the same world. Paper can drop a `stop` that arrives just as it finishes loading. The panel now sends `stop` once more before giving up, and keeps its data directory for as long as a server it started is still running. The launcher waits for that: `restart` no longer starts a new panel in that state, and `start`, `stop` and `status` name the process that is still waiting and say what to do.
- After the panel was restarted from another window, such as one opened with Run as administrator, the window opened by double-clicking `mdash.cmd` said the panel had stopped. It now keeps showing the restarted panel's logs, and Ctrl+C there still stops it.
- A launcher without administrator rights showed a panel started as administrator as not running: checking that process was refused, and the refusal was read as the process being gone. It now counts as running.
- The virtual LAN kept offering **Copy Join Instructions** after it had failed, and, without administrator rights, while the server was stopped, so players could be sent instructions that cannot work. **Let Players Join** is now hidden in those cases, and the failure is shown as an error. The messages for a virtual adapter that cannot be created and for firewall rules that cannot be added now give the steps.
- Backing up a running Paper 26.3 server always failed after a 60-second wait: it prints the save confirmation behind a `System chat: ` prefix, which the panel did not recognize. The "Backups" page also cleared the reason of a failed backup or restore at once, leaving it only in the task center; the reason now stays on the page.
- Deleting a large folder in the file manager, deleting an instance or restoring a backup no longer freezes the panel while the files are removed; on a server with tens of thousands of files, every request and all console output used to stop for seconds. While a folder is being deleted, starting and stopping that instance wait for it to finish.
- On Windows, the virtual LAN and the panel's built-in network could fail to start with "No free port was found for direct connections" although thousands of ports were free. Windows hands out TCP and UDP ports in sequence, each from its own counter, and the panel took only the next TCP ports and checked each for UDP, so a run of ports that could not be bound for UDP made every attempt fail. The panel now takes candidates from both counters in turn, then tries random ports.
- EasyTier 2.6.4 refused the join commands the panel hands out: it printed `error: unexpected value 'true' for '--no-listener' found` and exited without joining. This affected the "Download Join Instructions" file for an instance's virtual LAN on the "Multiplayer" page, and the "Computer" command of the built-in virtual network under "Open on Another Device". The commands now pass `--no-listener` without a value. Instructions already sent out still carry the old form: download or copy them again, or delete the `=true` after `--no-listener`.

## [0.2.0-preview.6] - 2026-11-22

### Changed

- The launcher command is now `mdash` everywhere: the source launchers `PanelManager.cmd` / `PanelManager.sh` become `mdash.cmd` / `mdash.sh`, and the portable `mystryctl.cmd` / `mystryctl` become `mdash.cmd` / `mdash`. The commands themselves are unchanged. The old names are gone without aliases, so update shortcuts and scripts; to stop a panel started by an older portable package, run `mystryctl stop` in its folder. The product name, the `MYSTRY_*` environment variables and the data directory layout stay the same.

## [0.2.0-preview.5] - 2026-11-21

### Added

- "Open on other devices": a new "Other devices" button in the top bar (on the "Local" page at phone width) turns access from a phone or another computer on or off with one click inside the panel, without editing `.env` or restarting the panel. The dialog shows the URL and a QR code, which is generated locally in the browser.
- Direct access listens on all interfaces by default, or on a single chosen one; each interface is labeled with its purpose (same Wi-Fi, public network, virtual networking software, a proxy app's virtual interface, etc.). Two optional security switches: "Use HTTPS" (on by default; the certificate is issued by the panel itself, so the browser warns it is not secure the first time, and "Advanced" → "Proceed" continues; it can be turned off) and "Same subnet only" (off by default).
- On Windows, enabling it tries to add firewall allow rules named `MystryDashboard-Panel-Direct` / `MystryDashboard-Panel-Overlay`, and disabling removes them; when the panel is not running as administrator the rules cannot be added, and the page explains how to allow it manually. On Linux the page gives the `ufw` and `firewalld` commands.
- Virtual networking: when the phone is on mobile data or not on the same network, you can use the panel's built-in EasyTier network (no account needed, allows only the panel port, and is independent of each instance's virtual LAN), or virtual networking software already installed on the computer and phone (such as Tailscale). The built-in network gives join info for Android and for another computer, and lists the devices that have joined.
- The launcher has a new `remote` command: `remote on [interface name]`, `remote off`, `remote status`, `remote https on|off`, `remote renew-cert`. On a server reached through SSH, the first start asks whether to allow your own computer or phone to open the panel, and prints the URL, certificate fingerprint and a security group reminder.
- The "Multiplayer" page supports computers with a public IP (cloud servers, data centers): a public IP or domain can be entered, the page gives "public address:game port" to copy, and lists a checklist for when friends cannot connect (security group, system firewall, leaving `server-ip` empty, domain and SRV records). A public address directly on an interface is shown automatically. The panel does not auto-detect the public IP.
- "Import Server" adds "Upload Folder" and makes it the default: choose or drag in the folder holding the original server in the browser, and the panel uploads in batches and checks the launch file before importing, without first copying the folder into `imports` in the data directory. The former "Import from a local folder" is renamed "Copy from the imports folder" and becomes a secondary entry, suited to servers already on the panel's computer (such as an SSH-managed server) or very large ones: switch over with the link below "Upload Folder", and it is listed directly when `imports` already contains folders. Mobile browsers do not show Upload Folder.
- A new "Session Duration" setting: 2 hours, 12 hours, 1 day, 7 days, 30 days or never expire, saved as soon as chosen. Lengthening takes effect on this device immediately; after shortening, devices signed in for longer than the new duration have to sign in again.
- A new "Panel Settings" page, opened with the gear next to the username in the bottom left. The panel's own settings are gathered here, grouped by scope: "This device" (language and appearance, for this browser only), "Panel" (session duration, download source, open on other devices, for every signed-in device) and "Account" (change password, sign out). "Runtime Info" lists the version, listen address, data directory, backup directory and config file location, read-only; changing them still means editing the config file and restarting the panel.

### Changed

- Session duration and download source moved from the "Local Environment" page to the "Panel Settings" page; change password moved from the key button in the bottom left to the "Account" group of "Panel Settings". The "Local Environment" page keeps only local info and "Open on other devices". The download failure message now points to the "Panel Settings" page for changing the download source.
- "Instance Overview" redesigned: the server list comes first, one row per server; after the status it says what can be done now (ready to join, world loading, needs Java 21, needs EULA acceptance, exited unexpectedly), with the next-step button right there (invite friends, open instance settings, view and accept, view console). Host CPU, memory and data disk shrink into one usage bar above the list, and running servers show a bar of memory against the `-Xmx` limit. The abnormal filter becomes "All / Running / Abnormal" above the list, and with no instances the three ways to add one are listed.
- "One-Click Deploy", "Import Server", "Instance Settings" and "Config" use two columns at desktop width, so there is no more long scrolling: on the import page the source is on the left and import settings on the right; in instance settings basic info and the license agreement are on the left and the runtime environment on the right; config groups form two columns; the five cores of one-click deploy sit in one row, with instance name and game version side by side. Narrow screens keep one column.
- Commands sent from the console (including "Common Commands") are recorded in the log in bold white, like `> list`, followed directly by the server's reply; previously Minecraft did not echo commands, so a click looked like nothing happened. They are also visible after reconnecting, returning from another page, or when someone else opens the console.
- "Instance Overview" and the instance pages lose a layer of card styling: the overview description line becomes a large status sentence (such as "6 instances, 2 running", followed by a red sentence when instances need attention); the local resource bars and the server list no longer sit on a backing panel and are separated only by dividers; start and stop in each row normally show only text and icon, with a background appearing on hover, while next-step buttons such as "Invite Friends" remain the only action with a background in each row. Instance page tabs change from capsule segments to underlined text tabs; the "server started" hint shrinks from a large notice box to one line above the console.
- The other pages drop cards as well: one-click deploy, import server, multiplayer, local environment, and the instance's files / config / backups / settings. Form sections become "heading + divider + content", lists and empty states sit between two dividers, and the deploy guide is separated from the form by a vertical line. Forms and lists inside dialogs are unchanged. Pages are also somewhat shorter (instance settings and import server fit roughly on one screen on desktop).
- The core name in the instance page header matches the overview (such as "Custom Jar 1.21.4"), no longer showing the upper-case `CUSTOM`.
- The "View Instance" link in the task list loses its trailing "→".
- Font sizes are unified into eight steps (11 / 12 / 13 / 15 / 16 / 17 / 22 / 30px), with no more half-pixel sizes such as 12.5, 13.5 and 14.5; button, navigation and menu text goes from 14px to 15px, the same as body text, and instance tabs on phones become 13px so the five English tabs fit in one row too. The page background drops the two purple glows in the top left and bottom right for a solid color. The core selection blocks of "One-Click Deploy" no longer lift on hover and only change background.
- Core icons (Paper, Fabric, etc.), the avatar and the "Local Environment" icon become solid colors, without gradients and colored shadows. The status dot of a running server no longer breathes continuously; only starting and stopping still blink. Several texts joined with "·" become full sentences, such as "Live log connected" in the console, "Plugin server, recommended for beginners" on the deploy page, the memory note "Recommended … MiB, host memory about … GiB", and "System default Java 21 available".
- A few empty phrases are removed from the UI: "keep it safe" on the login page, the unfounded "performs better too" and "there are other ways too" in the deploy guide, and "upload size and extraction limits are decided by panel config" in the ZIP import area, which could not name a specific limit; deploy submission, stale data, scan instructions, public address and virtual LAN introductions are shortened and no longer repeat what the heading already says.
- Developer jargon in the UI and error messages is replaced with user wording: "pinned version" → "no official client available", "download ticket" → "download link", "frozen version / reviewed on" → "argument version / checked", and "guided mode", "launch target", "path separator", "recursive delete", "total logical core capacity", "uncatalogued config", "memory task", "streaming extraction" and "bcrypt truncation limit" are all rewritten in plain words. The button for migrating a legacy instance changes from "Take Over Managed Directory" to "Finish Migration", matching "Pending migration" and "Migrate" on the overview; Java "Re-detect" is unified as "Rescan" (the English already was Rescan). Traditional Chinese switches to wording customary in Taiwan for several terms.
- The "Multiplayer" page is laid out anew: instance selection and the three modes share one row; a new "Guide" column on the right explains the differences between tunnel modes and what to check when it does not connect, and can be closed and reopened with "Show Guide". The virtual LAN and frp are ordered by workflow: at the top is the switch "Open this instance to players", which takes effect on click rather than check-then-save; once on, the steps of "Let players join" follow (send the join instructions or player config, the player runs the client, the player connects to the join address), with the join address shown large and copyable; relay peers and saved tunnel settings are tucked into collapsible sections; the button for the first save of frp tunnel settings is "Save and Open"; when the client is not installed the download button, download source and "Install manually" are combined in one notice, with manual upload collapsed by default. When the client is not installed only the install prompt is shown. The delete button for an frp server moves next to the server dropdown. Wording drops explanations of how it works and repeated reminders, people joining are uniformly called "players" ("Invite Friends" on the overview becomes "Invite Players" too), tunnel modes are named "Public port / STCP relay / XTCP hole punching", and "friend instructions / friend config" become "join instructions / player config".
- The accent color is fixed to ink purple, and the "Appearance" popover keeps only auto / light / dark. Browsers that had chosen another accent color (blue, purple, Mystry pink, green, graphite) also show ink purple.
- The process fingerprint of `GET /api/health` is returned only to requests from this machine, and is no longer included for other devices.
- The "Same network" description on the "Multiplayer" page now also applies to computers with a public IP; a dedicated notice is given when `server-ip` is set to the public IP; the hint about the Windows firewall prompt is shown only when the panel runs on Windows.
- When logged in through SSH, the launcher no longer tries to open a browser on the server.

- "Copy from the imports folder" redesigned: it shows the full path of the imports folder on the panel's computer with one-click copy; the steps shrink to two (stop the original server, copy it to this path, one folder per server), and it explains that the panel does not modify files in imports and that large servers can be transferred with SFTP or rsync, which can resume. The dropdown is replaced by a "Servers in imports" list where each row shows the recognized core and version, the launch jar and whether there is a `user_jvm_args.txt`, with the reason written directly on rows that cannot be imported; "Refresh Directory" is renamed "Refresh". The args file path of Forge / NeoForge no longer appears in the source.
- "Import Server" simplified: before a source is chosen only the source area is shown; after the upload is checked (or a folder is selected in imports), "Import Settings" on the right lists only the instance name, the server the panel recognized, the Java to be used and max memory (noting when it comes from `user_jvm_args.txt`), and the EULA checkbox. Core type, Minecraft version, Java runtime and JVM settings are tucked into "Edit Settings", which expands automatically on a Java version mismatch, when no Java is usable, when JVM arguments have errors or warnings, or when `user_jvm_args.txt` is unusable. When the Minecraft version is unknown (such as a ZIP import) the summary notes that it cannot confirm whether the Java fits. The explanations of upload folder and ZIP shrink to one sentence.
- Options in the Java runtime dropdown state only the major version (such as "Java 21"), with the path added only when more than one of the same major version is installed; hovering over the dropdown shows the path of the selected Java.
- Sign-in expires after 12 hours by default (previously 2 hours). `JWT_EXPIRES_IN` in `.env` no longer applies, and if still present a note at startup says to set it in the panel instead; the `.env` generated by the portable package and `.env.example` no longer include it.

### Fixed

- The status under the Java runtime always described the system default Java: with Java 21 selected it still said "System default Java 1.8.0_492 available", and with no default Java on the system it said "System default Java not found". It now describes the Java that will actually be used (the same for deploy, import, instance settings and creating an empty instance).
- After leaving the settings area during a Java install (for example cancelling an uploaded folder on the import page, or changing the source), the import page's submit button stayed grey until the page was refreshed.
- In the dark appearance the options of an open dropdown were white text on light grey and nearly unreadable (Windows draws the popup list with the select's translucent background). Options now use a solid background and the normal text color.
- The copy buttons also work when the panel is opened at `http://` plus a LAN address or virtual-network address (previously the browser provided no clipboard API in that case, so copying in the console and the multiplayer page failed or errored).
- "Same network" on the "Multiplayer" page no longer treats the instance's own virtual LAN address (`10.126.x.1`) as a LAN address to send to friends.
- Installing EasyTier on Windows now installs `Packet.dll` too. `easytier-core.exe` loads it as soon as it starts, and previously only core, cli and `wintun.dll` were installed, so on computers without Npcap the virtual LAN failed to start because the DLL could not be found (`0xC0000135`). Existing installs show as not installed yet; reinstall once (download or upload the official archive) under the virtual LAN on the "Multiplayer" page.
- On a non-English Windows (such as Chinese), opening the virtual LAN without running the panel as administrator only said "The virtual LAN client stopped." It now says the virtual adapter needs an administrator, the same as on an English system.
- The README screenshots were retaken from the current interface; the previous ones still showed the old card layout and accent colors.

## [0.2.0-preview.4] - 2026-11-16

### Added

- The root `README.md` and `README.zh-CN.md` gain real UI preview screenshots in light/dark themes, a side-by-side comparison of options and a 3-step quick start, plus a GitHub social preview image (`docs/assets/social-preview.png`).
- The admin password can be changed from the bottom left of the panel.
- A new `reset-password` command resets a forgotten password on this machine.
- The "Local Environment" page gains a download source setting: the official source (default) or China mirrors, effective right after saving. Under China mirrors Vanilla, Forge, NeoForge and version lists use BMCLAPI, and frp and EasyTier use public GitHub mirrors, switching to the official source automatically on failure; the server files of Paper and Fabric still use official. The `panel_settings` table is created automatically at startup, with no manual migration.
- The deploy page and the multiplayer client install prompt show the current download source; download progress shows the source in use.
- Core downloads are checked against official checksums, and mismatched files do not enter the cache: Vanilla verifies the version details and server jar level by level from the SHA-1 in Mojang's manifest; Paper verifies when the Fill API gives a SHA-256; Forge and NeoForge verify when `.sha256` can be fetched from the official Maven, and do not verify when it cannot; the Fabric server jar has no official checksum.
- Both multiplayer modes can switch to manual install when downloading the client fails: the page lists the file name, SHA-256 and official URL of the official archive, which can be downloaded on any device (official or mirror) and uploaded, and is installed only when the digest matches. The EasyTier instructions for friends also include the Windows archive's file name and SHA-256.
- The virtual LAN accepts your own relay peers (one per line, at most 8), and the built-in community shared peers can be turned off to use only your own; the friend command uses the same peers. The `instance_lans` table gains the `custom_peers` and `use_shared_peers` columns automatically at startup, and old settings keep using the community shared peers by default.
- On Windows, when the virtual LAN is turned on the panel adds firewall allow rules named `MystryDashboard-LAN-<instance id>`: the game TCP port (restricted to this instance's virtual address) and TCP/UDP on the EasyTier listen port, deleted by name on stop. When the rules cannot be added the page shows a notice and the virtual LAN runs as usual.
- When a start fails for a recognizable reason, an explanation and the next step appear above the instance console: with the EULA not accepted, "Accept and Start" is available (acceptance is saved before starting); when Java is too new or too old it gives the Java version needed (when recognizable), a Temurin download link and an "Open Instance Settings" entry. Only fixed error patterns of the server and JVM are recognized; other crashes still show only the console text. The Java picker also carries a download link on a version mismatch or when the system default Java cannot be found.
- The "Multiplayer" page adds "Same network" and shows it by default: it lists this computer's LAN IPv4 addresses plus the game port to copy (dropping recognizable virtual interfaces by interface name and subnet), and points out the Windows firewall prompt and `server-ip` binding problems. Read-only; it opens no ports and changes no config.
- When this computer has a public IPv6 and `server-ip` is empty, `*` or `::`, "Same network" additionally shows up to 3 public IPv6 addresses (written as `[address]:port`), with a reminder to allow only the game port on the router rather than turning off the IPv6 firewall entirely. The panel does not check whether the router lets traffic through, and this has not been tested yet on a machine with a public IPv6.
- After the server finishes starting (a `Done (` line appears in the console), the console page says it can be joined and offers an "Invite Friends" entry to the "Multiplayer" page; after "Don't show again", it is no longer shown for any instance in this browser.
- ZIP import and local folder import recognize core types such as Forge from the launch file, and recognize Minecraft versions 1.7–1.21 from the launch file name (no version for NeoForge or jars with an unrecognized core); with the core on "Auto-detect" and the version left empty, the detection result is used. Local folder import fills in the recognized version automatically once a source is selected; the ZIP import page does not prefill, and applies the detection result at import time.

### Changed

- On the first start through the launcher, the administrator `admin` and a random 16-character password are created automatically and shown only once in the window, with no setup token to handle. Running the panel manually still uses the setup token.
- After double-clicking `mystryctl.cmd` the panel runs in the background and the window shows only the account and important logs, no longer opening the menu first. Closing the window does not affect the panel or servers, and Ctrl+C after reopening stops it safely. The menu is now opened with `mystryctl.cmd menu`.
- The startup window no longer shows the Node experimental feature notice or the Windows data directory permission notice; the latter is written to the log file.
- Under the official source the Forge version list now uses `files.minecraftforge.net` and the NeoForge version list uses only `maven.neoforged.net`, no longer contacting the third-party BMCLAPI.
- The virtual LAN now listens on TCP and UDP on a random free port (EasyTier also listens on IPv6), so friends with IPv6 or on the same LAN can connect directly instead of relying entirely on hole punching or relaying.
- After a password change, or running `reset-password` on this machine, earlier sign-ins are invalidated immediately: old tokens return 401 on their next request, unused console tickets and download tickets that have not started are voided, and open console connections are dropped (downloads already transferring are not interrupted). The page that changed the password gets a reissued token and stays signed in, while other browsers and devices have to sign in again with the new password. The `users` table gains the `token_version` column automatically at startup, with no manual migration for existing users.
- `reset-password` can only run in a terminal window: when output is redirected to a file or piped it refuses outright and does not reset the password, so the new password is not written into a file or log.
- When the server process ends on its own with exit code 0 (for example the EULA is not accepted) the status is recorded as "Stopped", no longer "Crashed".
- The import page uses plainer wording, such as "Upload and Check", "Copy and Import", "Launch file found" and "Auto-detect".
- The documentation index, getting started, user guide, step-by-step tutorials and configuration docs gain English versions under the original file names; the Chinese versions are renamed `*.zh-CN.md`, the two link to each other at the top, and links to the old file names now open the English version. The "Let friends join" tutorial now uses the "Multiplayer" page instead of looking up the LAN IP manually.

### Fixed

- When the install path contains a symlink or junction (for example Linux distros where `/home` itself is a link), the panel no longer exits silently right after starting with only "did not start within 60 seconds", and deploy and file operations no longer report the instance directory as out of bounds. A data directory that is itself a link is still rejected.
- When the repository path contains a symlink, scripts such as `knowledge:check` and `lockfile:check` no longer do nothing and count as passed.
- Closing the foreground window or terminal makes the panel attempt a safe shutdown.
- A foreground start no longer floods the screen: the window shows only readable, important logs without per-request records, and the full log is written to `logs/panel.stdout.log`.
- The default Forge version is now always the latest build. It used to follow the order BMCLAPI returned, which could pick a slightly older build.
- Old versions with a branch suffix, such as Forge 1.7.10, now produce the correct installer URL.
- Installing the frp client on Windows no longer depends on the system `tar`. Previously, when the GNU tar shipped with Git came first on `PATH` (for example when started from Git Bash), extraction failed after a successful download.
- NeoForge Minecraft versions now display correctly: 26.3 is no longer shown as 1.26.3, 26.1.2 can be selected on its own, the China source lists the matching builds, and the records and Java recommendations of newly deployed instances are correct accordingly. The deploy page lists only releases, without snapshots and April Fools versions mixed in.
- NeoForge under the China source always takes the latest build when the build is left empty. It used to follow the order BMCLAPI returned, and 1.21 would pick 21.0.98-beta.
- The version dropdown on the deploy page can reach every option with the mouse wheel at desktop width. Previously the first 10 items did not fill the panel, there was no scrollbar, and only the keyboard could load later versions.
- Scrolling on after reaching the bottom of the version dropdown no longer moves the page. Previously the dropdown shifted with the page, and a click then landed outside it and collapsed it.
- The "Multiplayer" page now has a browser tab title.
- The note about friends joining under "After deploying" on the deploy page now points to the "Multiplayer" page, instead of only telling users to find the address and open the port themselves.
- In the task center, a message identical to the status word after a task ends is shown only once.
- In the English UI the top bar title is no longer truncated at phone width ("Instance Workspace" becomes "Instance").
- When deploying Vanilla under the China source, the version manifest now comes only from Mojang: BMCLAPI redirects the manifest to community nodes, and a node that altered the manifest could alter the checksums of the later files along with it. Version details and the server jar can still use mirrors, their URLs must be Mojang https URLs, and a missing checksum fails outright instead of falling back to an unverified download. When Mojang is unreachable the China source cannot deploy Vanilla either, and the error explains that the manifest must be read from Mojang.
- The core cache is no longer reused without verification: when the plan carries a checksum it is re-checked before every use, and a mismatch is deleted and downloaded again (the Forge/NeoForge installer therefore fetches the official `.sha256` first; the cache is still used directly when it cannot be fetched offline).
- An https download redirected to http is rejected, for both metadata and file downloads.
- On Windows, after the panel is killed and restarted, firewall rules added earlier no longer linger when stopping, disabling the virtual LAN or deleting the instance: the panel sweeps once at startup by the instances known to it, and also deletes by name when there is no runtime state. The two rules for the EasyTier listen port now allow only the easytier-core program the panel starts, falling back to no program restriction when they cannot be added.
- The Windows portable package can be extracted with the system's built-in `tar`. Previously the package carried a dependency's test fixture directory (with the snowman character "☃" in its name), which `tar` skipped with an error exit under a non-UTF-8 code page (verified under Chinese GBK); packaging now excludes dependency files with non-ASCII names, and fails outright when one of the panel's own files has such a name.

## [0.2.0-preview.3] - 2026-11-05

### Changed

- API error responses change to `{ error, code, params }`: `error` is English text (previously Chinese) and `code` is a `server.*` message key. Scripts reading `error` directly will see English; the `code` of instance operation conflicts (409) changes from `INSTANCE_OPERATION_CONFLICT` to a specific message key. Task `message` / `error` likewise become English, with `messageI18n` / `errorI18n` added; the `tasks` table gains two columns automatically at startup, with no manual migration.
- One-click deploy selects Paper and the latest release by default; Build, Loader and Installer become optional, and the server takes the latest when they are empty (Paper prefers stable builds). The implementation notes card on the right of the deploy page becomes a beginner guide on how to choose a core and how to join the server after deploying.
- EULA acceptance is unchecked by default in all three entries (deploy, import, create empty instance); a deploy can start only after it is checked.
- UI text drops internal terms: "Node Monitoring" becomes "Local Environment", and the locked remote cluster card is removed; "Same-machine directory handoff" becomes "Import from a local folder"; "java on PATH" becomes "System default Java"; "Heap limit (Xmx)" becomes "Max memory", and so on. Import messages and some startup error messages are rewritten to match.
- The setup page says the token has been copied to the clipboard by the launcher and states where each config file is; setting a password shows the length requirement and notes that the password cannot be recovered.
- The "First server" tutorial is rewritten to follow the actual flow of the portable version and the launcher, with a new Java version table and a note to join only after seeing `Done`.
- Terminology in the UI and error messages is unified, with the glossary written into `CONTRIBUTING.md`: the task queue and background task center are uniformly "Task Center", all 401s uniformly say "Your session has expired. Please sign in again."; error messages about ZIPs, links, credentials and temp directories no longer carry English terms such as entry, symlink/junction, ticket and staging marker. The deploy button becomes "Start Deploy", and phrases such as "please be patient" and "coming soon" are removed; Chinese punctuation and quotation marks are unified, and memory units are unified as MiB / GiB.
- The Windows source launcher `PanelManager.cmd` now only checks Node, installs dependencies and builds, handing start/stop, status and logs to `mystryctl`, the same as `PanelManager.sh` on Linux (the script shrinks from about 1200 lines to about 340). The config is still `.env` in the repository root, with no migration; logs move from `data/launcher/logs/` to `logs/` in the repository root. Stop the running panel before upgrading. The command lists of the three entries are in the same order, and Windows gains `open` and `help`. Menu and log output drop the `=====` separators, and the section headings of `logs` become "Recent error output" and "Recent standard output".
- Documentation tidied: each thing is written out in one place only, and linked from elsewhere. Importing from a local folder, taking over legacy instances, console limits, the Java version table and the data directory layout each keep one full text; the user guide and tutorials drop implementation details such as API paths, HTTP status codes and internal module names, and the internal flow of deploy and import moves to `docs/architecture.md`. Sidebar, tab and button names, how files are edited on the files page, and the overview refresh interval (5 seconds) are corrected to match the actual UI.
- The root README defaults to English, with the Chinese version moved to `README.zh-CN.md`; both add backup and restore and drop the outdated "no backup feature" note.
- The GitHub Release body and `README.txt` in the portable package become bilingual, English first. Previously they were Chinese only.
- The portable doc `docs/portable-release.md` becomes English, with the Chinese version moved to `docs/portable-release.zh-CN.md`.
- `PanelManager.sh rebuild` on Linux now follows the same order as Windows: stop the panel safely first, then force a dependency reinstall, build, and start. Previously it built while the panel was running and then restarted, without reinstalling dependencies.
- The release smoke test no longer fixes the UI to Chinese and looks only at exit codes, files, the health check and log content, so the UI language does not affect the release result.
- `package-lock.json` records only official download URLs, which `npm run verify` checks; when the local npm is configured with a mirror, `npm run lockfile:fix` rewrites them.
- The README adds the multiplayer feature and prerequisites, and corrects the config file locations (`config/panel.env` for the portable version and Linux source, `.env` for Windows source).

### Added

- The instance page gains a "Backups" tab: one-click backup of the whole server directory (world, config, mods, plugins), also while running, where the panel first pauses autosave and writes the world to disk, then resumes afterwards. Backups can be downloaded, uploaded and deleted; a restore requires the server to be stopped, backs up the current files first by default, and replaces the instance directory only after the backup passes per-file verification, restoring the original directory on a failure midway or a panel exit. Backups are stored in `DATA_DIR/backups/` by default, the directory can be set with the new variable `BACKUP_DIR`, and the upload limit is controlled by `MAX_BACKUP_UPLOAD_BYTES` (10 GiB by default). During a backup or restore the instance cannot be started, restarted or deleted; during a restore its files cannot be modified. After a restore, if the server jar in the backup differs from the current one, the server file, core type and version recorded by the panel go back to the values at backup time. Deleting an instance deletes its backups too by default, and keeping them can be chosen in the confirmation dialog. The time limit for backup and restore tasks is controlled by the new variable `BACKUP_TASK_TIMEOUT_MS` (6 hours by default). Backups do not include accounts, other instance settings in the panel, or `session.lock`, which is locked while running.
- The Web UI supports English, Simplified Chinese and Traditional Chinese, with English as the default. A new "Language" button in the toolbar and the top right of the login page offers auto (Traditional Chinese for a Traditional Chinese browser, Simplified Chinese for other Chinese, English for other languages), English, Simplified Chinese or Traditional Chinese, with the choice saved in this browser; after upgrading from an older version a Chinese browser still shows Chinese. Numbers, dates and file sizes are formatted for the chosen language. Server error messages, deploy/import task progress and console errors follow the UI language too: API errors change to `{ error, code, params }`, with `error` in English by default; tasks created before the upgrade still show the original Chinese.
- The menus and messages of `PanelManager.cmd`, `PanelManager.sh` and `mystryctl` follow the system language: Chinese on a Chinese system and English elsewhere; it can be fixed with the environment variable `MYSTRY_LANG=zh-CN` / `en-US`. Previously the Linux source version and the portable version were Chinese only.
- "Multiplayer" is added under "Deploy and Maintain" in the sidebar (before "Local Environment"): choose an instance first, then switch between "Virtual LAN" and "frp Tunneling" with a segmented control, showing one at a time; switching does not change the saved settings of the other. Both modes forward only this instance's game port, do not expose the panel itself, and do not ask for a program path; they do not start while the game is not running or when `server.properties` sets `server-ip` to one specific interface.
  - **Virtual LAN**: no public IP or account needed. The panel downloads a pinned version of the official EasyTier and puts the instance into a private virtual LAN; friends copy or download a locked-down command, run it with administrator rights, and join at the virtual address shown. The network secret appears only in the instructions for friends.
  - **frp Tunneling**: uses your own frp server. The panel downloads a pinned version of the official frp client; in public mode friends add the address shown directly, and in private modes you send the downloaded config to friends, who open it with the official client and connect to their own `127.0.0.1`.
- The source launcher adds a `mirror` command, also available in the Windows menu: dependency installs can follow npm's own config, or use npm official, npmmirror, Tencent Cloud or Huawei Cloud.

### Removed

- The Windows source launcher drops the `--lang` option and switching language with `L` in the menu; it now follows the system language automatically, and `MYSTRY_LANG` fixes it when needed.
- Screenshot showcase removed: the product intro page `docs/product-intro/` and its 8 UI screenshots are removed together, and the README and documentation hub no longer link to the "UI tour"; the [user guide](docs/user-guide.md) is the reference for the UI.
- The `docs/wiki/` navigation pages (all links to the main docs, duplicating `docs/README.md`) are removed, along with the product intro PDF, the generator script `build-pdf.py` and old screenshots.
- The old one-phase ZIP import endpoint `POST /api/import` is removed. Web switched long ago to the `/api/import/previews` flow of "upload precheck → confirm config"; scripts calling the old endpoint directly have to move to the preview flow, or they get a 404.

### Fixed

- Pressing Ctrl+C in the terminal during a foreground start (`foreground`) killed the panel outright, skipping task cleanup, instance stop and releasing the data directory lock. The terminal sends Ctrl+C to both the panel and the launcher, the launcher forwarded it once more, and by the second signal the panel had already removed its handler. Repeated signals during shutdown are now ignored, and with repeated Ctrl+C the launcher also waits for the panel to finish closing before exiting; on Windows the launcher no longer forwards Ctrl+C (forwarding in Node on Windows is a forced termination).
- Stopping the panel while a browser had it open sometimes stalled at the last step: instances stopped and the port closed, but the panel process did not exit and the data directory lock was not released until the browser tab was closed. The shutdown flow waited indefinitely for the browser's leftover connections to close. It now waits at most 5 seconds, then force-closes the remaining connections and completes the shutdown, with a log entry saying the wait for connections timed out and the remaining connections were closed.
- After a download of the same core was cancelled by all waiting tasks, a new deploy started right afterwards is no longer wrongly reported as "task cancelled". Previously, while the old download was finishing up, the new task joined the aborted download and received the previous batch's cancel reason.
- Windows batch files (`PanelManager.cmd`, the portable `mystryctl.cmd`, etc.) are now checked out with CRLF line endings. Previously all text files were LF, and when cmd.exe reads a batch file with LF endings, jump labels and multi-byte characters may be misaligned and half a line gets executed as a command. They are still stored as LF in the repository; in an existing local repository these `.cmd` files have to be deleted and checked out again (`git checkout -- <file>`) for it to take effect.
- Running `PanelManager.cmd start` in a PowerShell 7 terminal no longer exits with "Get-FileHash is not recognized". Previously Windows PowerShell 5.1 inherited PowerShell 7's module path and loaded incompatible modules; double-clicking in Explorer or running in cmd was unaffected.
- When a one-click Paper deploy specifies a build number that does not exist, the task now fails saying "Paper <version> has no build #<number>"; previously it silently installed the latest build.
- `mystryctl` now reads `DATA_DIR` / `MYSTRY_DATA_DIR` from the config file like the server; previously it always set the data directory to `data`, overriding a data directory changed in the config file. Quotes around config values are stripped by the dotenv rules as well.
- `mystryctl` config backups now go to `launcher/config-backups/` under the data directory, no longer to `backups/` next to the config file.
- Pages no longer load fonts from Google Fonts and use the system font stack, so the first paint is not blocked by external styles offline or on networks in China.
- Text on primary buttons, the current tab and the task badge uses each theme's `--on-accent`, fixing unreadable white text on a light background in the Grok dark theme.
- Opening a directory with many files (such as `world/region`) no longer re-validates the whole path per item; previously 300 files took about 1 second, blocking other requests meanwhile.
- The files page no longer lists the panel marker file `.mystry-instance.json` in the instance root; previously it had edit, rename and delete buttons, all of which were rejected by the server.
- When the portable `mystryctl.cmd` is double-clicked, the window stays open after a menu command finishes or fails and closes on Enter, instead of flashing by before the token hint and error messages can be read. Command-line calls with arguments are unaffected.
- A runtime recognized as Java 25 can now choose the G1 Balanced and Paper Aikar presets, and the portable launcher no longer warns about compatibility for Java 25. Previously MC 26.x recommended Java 25, but these two places recognized only Java 8, 17 and 21.
- Servers at 1.13 and earlier: the config editor displayed numeric difficulty and gamemode as the first item, and after saving the server reset them. They are now converted to names on read and kept numeric on write, and the default config of such instances uses numbers too.
- Chinese in text such as the server description turned into mojibake on old servers: it is now written as `\uXXXX`.

### Performance

- The frontend build generates `.br` / `.gz` precompressed assets, which the server sends directly by `Accept-Encoding`; hashed `/assets/*` get a one-year `immutable` cache, and `index.html` is revalidated every time.

### Security

- `react-router-dom` / `react-router` go from 6.30.4 to 6.30.6, fixing the open-redirect-to-XSS advisory for 6.30.2–6.30.5 (GHSA-jjmj-jmhj-qwj2). Still on the 6 line.
- `@fastify/static` goes to 10.1.10, bringing `glob` to 14.0.3 and `minimatch` to 11.0.4, which removes the AbortSignal cancellation bypass (GHSA-3g3m-2fjr-6pw4) and globparts amplification denial of service (GHSA-g3hv-75wg-m249) advisories.
- The production dependency audit has 2 moderate advisories left, both from the React Router 6 line and fixed only in 7.18 and above (backslash open redirect GHSA-wrjc-x8rr-h8h6, SSR hydration construct injection GHSA-337j-9hxr-rhxg); this panel does not use SSR, and navigation targets are all fixed in-site paths or instance IDs generated by the server, so they are recorded as residual risk in [Portable Preview](docs/portable-release.md). The critical `tinypool` advisory in the dev dependency `vitest` 3 does not enter the release package; upgrading needs a major version jump and was not handled this time.

## [0.2.0-preview.2] - 2026-10-21

### Changed

- The brand is renamed **Mystry Dashboard** (no longer tied to Minecraft, leaving room to support other game servers later). The root package is renamed `mystry-dashboard`, and the health check `service` is renamed to match; the abbreviation MMD becomes mystry everywhere: workspace packages `@mystry/*`, the portable controller `mystryctl`, environment variables such as `MYSTRY_HOME` / `MYSTRY_CONFIG_PATH` / `MYSTRY_DATA_DIR`, `.mystry-staging` / `.mystry-panel-lock` in the data directory, browser storage keys `mystry_*`, and the release files `mystry-v*` and `mystry-release-signing-key.asc`. No compatibility with the old names is kept: `MMD_*` in an existing `.env` has to be renamed manually, and leftover `.mmd-*` directories in an old data directory are no longer recognized or cleaned up.

### Added

- Web files page: streaming download of regular files (one-time download ticket + `Content-Disposition`) and an entry for renaming within the same directory
- Instance detail and overview action bars: force stop (`ConfirmDialog` + `stop?force=1`)
- A "Create Empty Instance" entry on the overview: creates a custom instance and jumps to the files page to upload a jar
- A preserving document model and atomic writes for `server.properties`; Paper/Fabric core cache keys based on the resolved immutable version

### Fixed

- The data directory lock and subdirectories such as instances/staging/uploads/cache are explicitly `0700` on Unix (previously `755` under the umask, which tripped the permission gate and refused startup), and `owner.json` is explicitly `0600`.
- CI coverage gaps: the root `verify` now includes the batch A–F regression tests (data lock, task recovery, process lifecycle, file/download routes, etc.); the outdated Beta gate knowledge base docs are corrected to match.
- File downloads: an unexpired download ticket is returned when claiming the slot or opening the stream fails; the frontend triggers downloads in a new tab, so an error JSON does not replace the SPA
- The existing-server source list now uses a bounded ModLoader precheck; the task center marks the status as possibly stale when polling fails
- Accessibility of the deploy form and mobile drawer (label association, LazyScrollSelect keyboard, focus trap)
- The `mmdctl` wrapper scripts respect an `MMD_HOME` the user has already set

### Security

- The production dependency audit against the official registry on 2026-10-21 shows 0 critical, 0 high, 2 moderate. `npm audit fix` upgraded the transitive dependencies `fastify` (5.12.7), `fast-jwt` (6.3.5), `@fastify/busboy` (3.2.3), `fast-uri` (3.1.9 / 4.2.3) and `brace-expansion` (5.0.12), removing 5 high advisories that blocked a public release; the two moderate React Router 6 advisories are still recorded as Preview residual risk.

## [0.2.0-preview.1] - 2026-08-06

### Added

- Open-source repository documents: `LICENSE`, `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`
- GitHub Issue / Pull Request templates
- Windows x64 and Linux x64 portable package builds, and the cross-platform `mmdctl` (background start/stop, foreground run, PID fingerprint, health check, status, logs and opening the browser). The packaging script can still assemble Linux ARM64 / macOS locally, but they are not part of this Preview's public release.
- A smoke test of the final archive, a file-level `manifest.json`, SHA-256, a CycloneDX SBOM and the GitHub Preview Release pipeline.
- Java runtime registry: scans `JAVA_HOME` and common install directories, and instances and deploys can bind a verified runtime by ID.
- Task center, light and dark themes, a narrow-screen sidebar, config forms and confirmation dialogs for dangerous actions.
- Copying and taking over existing servers on the same machine from the fixed `DATA_DIR/imports` handoff area.

### Changed

- The version enters `0.2.0-preview.1`; the portable package bundles a pinned Node.js 22 and production dependencies, and does not bundle Minecraft Java.
- The Preview public release matrix narrows to Windows x64 and Linux x64; Linux ARM64 and macOS are not part of this version's Release.
- The runtime layout adds `MMD_HOME`, `MMD_CONFIG_PATH` and `MMD_DATA_DIR`, so config and data are no longer tied to the source repository directory.
- Production dependencies are upgraded and the unused `adm-zip` removed, and the public release gate rejects high / critical production dependency vulnerabilities.
- Instances are all managed in `DATA_DIR/instances/<id>`, removing custom instance directories and the whole-disk directory browsing convention.
- Instances use the `java` on PATH by default, and can bind a scanned and verified runtime by ID; the Java endpoints provide the default status and the runtime registry.
- First-time setup requires two different 64-digit hex values for `JWT_SECRET` and `SETUP_TOKEN`; setup uses the `X-Setup-Token` header and is available only while the users table is empty.
- A manual takeover flow for legacy external instances is added; the panel does not automatically move, access or delete old external directories.
- Default limit settings for JSON, uploads, tasks, downloads, the installer, text, commands and the console are added.
- Phase-two resource protection settings are synced: `HTTP_REQUEST_TIMEOUT_MS`, `HTTP_CONNECTION_TIMEOUT_MS`, `HTTP_KEEP_ALIVE_TIMEOUT_MS` and `UPLOAD_IDLE_TIMEOUT_MS` are `900000`, `300000`, `72000` and `30000` milliseconds; `MAX_CORE_METADATA_BYTES` / `CORE_METADATA_TIMEOUT_MS` are `2097152` bytes / `15000` milliseconds.
- An upload over the limit returns 413, and exhausted upload capacity returns 429; the core cache is published atomically after full-file verification, and tasks can queue and are protected by an execution timeout.
- File downloads add `MAX_CONCURRENT_FILE_DOWNLOADS=4` and `FILE_DOWNLOAD_IDLE_TIMEOUT_MS=60000`; exhausted concurrency returns 429, and a download idle timeout releases download resources.
- The console adds `MAX_CONSOLE_CONNECTIONS=20`, at most `MAX_CONSOLE_COMMANDS_PER_WINDOW=60` commands per `CONSOLE_COMMAND_WINDOW_MS=60000` milliseconds, `MAX_CONSOLE_INCOMING_BYTES=4352` bytes per inbound message and a `MAX_CONSOLE_STDIN_BYTES=65536` byte stdin buffer limit; after an installer cancel, a forced kill follows the `INSTALLER_KILL_GRACE_MS=5000` millisecond grace period.
- User-visible capabilities clarified: the Web UI provides instance creation (including uploading a jar to an empty instance), start/stop and restart, force stop, and file download and rename; the console and task center provide feedback for asynchronous operations.

### Security

- The production dependency audit against the official registry on 2026-08-06 shows 0 critical, 0 high, 2 moderate; the two moderate React Router 6 advisories are still recorded as Preview residual risk.
- The transitive dependencies `brace-expansion` (to 5.0.9) and `fast-uri` (to 3.1.5 / 4.1.2) are upgraded, removing the high advisories that previously blocked a public release.

## [0.1.0] - 2026-07-26

### Added

- A single-machine, all-in-one Minecraft server management panel (Fastify + React)
- Instance CRUD, start/stop / restart; force kill API (`?force=1`)
- Live WebSocket console (xterm.js)
- File browsing, upload and text editing inside the instance root; backend endpoints for download and rename
- `server.properties` editing and EULA confirmation
- One-click deploy of Vanilla / Paper / Fabric / Forge / NeoForge
- Importing a server zip package (with path escape protection)
- First-start admin account and JWT sign-in
- Availability detection of `java` on PATH
- Chinese user documentation (getting started, tutorials, user guide, configuration, architecture, API, development)
