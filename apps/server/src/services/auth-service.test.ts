import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

process.env.JWT_SECRET = 'a'.repeat(64);
process.env.SETUP_TOKEN = 'b'.repeat(64);
process.env.LAUNCHER_TOKEN = 'c'.repeat(64);

test('a token that expires while an upload arrives no longer counts as signed in', async (t) => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mystry-auth-service-test-'));
  process.env.MYSTRY_DATA_DIR = dataRoot;
  process.env.MYSTRY_CONFIG_PATH = path.join(dataRoot, 'none.env');
  const { initDb, closeDb } = await import('../db.js');
  const { getSignedInAccount, setupAdmin } = await import('./auth-service.js');
  initDb();
  t.after(() => {
    closeDb();
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });
  // A real user with its current token version, so that exp is the only thing that can decide.
  const { id, tokenVersion } = await setupAdmin('admin12', 'password1234');
  const now = Date.now();
  const issuedAt = Math.floor(now / 1000) - 60;
  const user = (exp: number) => ({ id, tv: tokenVersion, iat: issuedAt, exp });

  assert.equal(getSignedInAccount(user(issuedAt + 120), now)?.id, id);
  // Same boundary as signature verification: the token still stands during the millisecond of exp itself.
  assert.equal(getSignedInAccount(user(issuedAt + 60), Math.floor(now / 1000) * 1000)?.id, id);
  // The signature was verified when the request came in; by the time the upload is about to take effect, exp has passed.
  assert.equal(getSignedInAccount(user(issuedAt + 30), now), null);
});
