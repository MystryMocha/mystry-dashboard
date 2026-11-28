// `npm run dev`: run the server and restart it on code changes, with the watcher that suits the platform.
//
// Windows uses tsx watch. node --watch also restarts when NTFS updates a file's last-access time, which
// it does on the first read in about an hour: right after a login, for example, because the password
// worker loads bcryptjs again. tsx watch filters access-time-only updates when the new access time
// is later than the modification time. A file with a future modification time can still cause a restart.
// Elsewhere node --watch stays: it waits for the panel's safe shutdown before restarting, while tsx
// watch kills the panel after 5 seconds, which can be before its Minecraft servers have stopped.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const entry = 'src/index.ts';
const isWindows = process.platform === 'win32';
const args = isWindows
  ? [createRequire(import.meta.url).resolve('tsx/cli'), 'watch', '--experimental-sqlite', entry]
  : ['--watch', '--experimental-sqlite', '--import', 'tsx', entry];

// tsx watch also restarts on any terminal input, so pressing Enter would end the panel at once. The
// server does not read stdin, so on Windows the watcher gets none.
const watcher = spawn(process.execPath, [...args, ...process.argv.slice(2)], {
  stdio: isWindows ? ['ignore', 'inherit', 'inherit'] : 'inherit',
});

// Ctrl+C reaches the watcher and the server directly. A signal sent to this process alone is passed
// on too, so the watcher still shuts the server down; the duplicate that Ctrl+C causes is harmless.
// Not on Windows: there child.kill() terminates the watcher at once and leaves the server running.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (!isWindows) watcher.kill(signal);
  });
}
watcher.on('exit', (code) => process.exit(code ?? 1));
