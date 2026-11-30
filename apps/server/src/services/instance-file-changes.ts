import { PanelError } from '../utils/errors.js';
import { noteInstanceFilesChanged } from './backup-schedule-service.js';
import { deletePath } from './file-service.js';
import { processManager } from './process-manager.js';

/** A restore replaces the whole instance directory; all modifying file operations are rejected meanwhile, so changes do not land in the old directory that is about to be replaced. */
function rejectWhileRestoring(instanceId: string): void {
  if (processManager.getMaintenance(instanceId) === 'server.backups.busyRestoring') {
    throw new PanelError('server.backups.busyRestoring', undefined, { statusCode: 409 });
  }
}

/**
 * Every file manager change to instance files runs through here, except the delete below, which keeps its own form because
 * it also needs the instance lock. The change is refused while a restore is under way and noted once it is made, so the next scheduled
 * backup is not skipped as unchanged. A change slow enough for a restore to start meanwhile calls `assertNotRestoring` again
 * right before it commits.
 */
export async function changeInstanceFiles<T>(
  instanceId: string,
  change: (assertNotRestoring: () => void) => T | Promise<T>,
): Promise<T> {
  const assertNotRestoring = () => rejectWhileRestoring(instanceId);
  assertNotRestoring();
  const result = await change(assertNotRestoring);
  noteInstanceFilesChanged(instanceId);
  return result;
}

/**
 * File manager delete. The removal yields to the event loop while it works through the tree, so the check made before it is not
 * enough on its own: the delete takes the instance lock, which a restore also holds while it swaps the instance directory, so the
 * two cannot interleave. A restore may enter maintenance while this call waits for the lock, hence the second check inside it.
 */
export async function deleteInstancePath(instanceId: string, relativePath: string): Promise<void> {
  rejectWhileRestoring(instanceId);
  await processManager.runExclusive(instanceId, async () => {
    rejectWhileRestoring(instanceId);
    try {
      await deletePath(instanceId, relativePath);
    } finally {
      // Also when it failed: a folder may have been removed in part by then.
      noteInstanceFilesChanged(instanceId);
    }
  });
}
