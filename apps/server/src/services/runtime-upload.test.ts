/**
 * A manual upload of the frp or EasyTier program first waits for an install that is already under way, such as an automatic
 * download that is slow to fail, then verifies and extracts the archive. The sign-in may end during either, so the upload checks
 * it after the wait and again right before the program is written.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { createZip } from '../test-fixtures/zip.js';

process.env.JWT_SECRET = 'a'.repeat(64);
process.env.SETUP_TOKEN = 'b'.repeat(64);
process.env.LAUNCHER_TOKEN = 'c'.repeat(64);

type InstallFromArchive = (source: string, options: { beforeCommit?: () => void }) => Promise<void>;

test('a manual program upload checks the sign-in after any earlier install and right before writing', async (t) => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mystry-runtime-upload-test-'));
  process.env.MYSTRY_DATA_DIR = dataRoot;
  // The config is read at load time; without this the repo's .env could point the runtimes somewhere else.
  process.env.MYSTRY_CONFIG_PATH = path.join(dataRoot, 'none.env');
  const { initDb, closeDb } = await import('../db.js');
  const { PanelError } = await import('../utils/errors.js');
  const frp = await import('./frp-runtime.js');
  const lan = await import('./lan-runtime.js');
  initDb();
  t.after(() => {
    closeDb();
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });
  // Not a genuine archive, so the upload could only ever fail; what matters is when it is checked.
  const upload = path.join(dataRoot, 'uploaded-archive');
  fs.writeFileSync(upload, 'not an archive');

  async function checkAfterEarlierInstall(
    st: TestContext,
    ensureInstalled: () => Promise<void>,
    installFromArchive: InstallFromArchive,
  ) {
    let openGate!: () => void;
    const gate = new Promise<void>((resolve) => { openGate = resolve; });
    let fetches = 0;
    // Every download attempt hangs until the gate opens, then fails, as a download over a dead connection would.
    st.mock.method(globalThis, 'fetch', async () => {
      fetches += 1;
      await gate;
      throw new TypeError('fetch failed');
    });
    // Both outcomes are taken as values right away, and the gate opens even when an assertion fails first, so a failing run
    // neither reports an unhandled rejection nor leaves a download hanging until its timeout.
    const earlier = ensureInstalled().then(() => null, (error: unknown) => error);
    let checks = 0;
    const uploading = installFromArchive(upload, {
      beforeCommit: () => {
        checks += 1;
        throw new PanelError('server.common.unauthorized', undefined, { statusCode: 401 });
      },
    }).then(() => null, (error: unknown) => error);
    try {
      for (let attempt = 0; fetches === 0; attempt += 1) {
        assert.ok(attempt < 500, 'the earlier install never started downloading');
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      assert.equal(checks, 0, 'the upload checked the sign-in while the earlier install was still under way');
    } finally {
      openGate();
    }
    assert.ok(await earlier, 'the earlier install should have failed');
    const error = await uploading;
    assert.ok(error instanceof PanelError && error.messageKey === 'server.common.unauthorized', String(error));
    assert.equal(checks, 1);
  }

  /**
   * The digest is pinned to the official archive, which a test cannot have. The pinned asset is a plain object, so for this case
   * only it describes a small archive built here, named as a ZIP so the panel's own parser reads it on every platform.
   */
  async function checkRightBeforeWriting(
    st: TestContext,
    asset: { archive: string; sha256: string },
    members: string[],
    outputs: string[],
    runtimeDir: string,
    installed: () => boolean,
    installFromArchive: InstallFromArchive,
  ) {
    const zip = createZip(members.map((name) => ({ name, contents: Buffer.from(`not really ${name}`) })));
    const archive = path.join(dataRoot, 'built-archive.zip');
    fs.writeFileSync(archive, zip);
    const pinned = { archive: asset.archive, sha256: asset.sha256 };
    st.after(() => {
      Object.assign(asset, pinned);
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    });
    asset.archive = 'built-archive.zip';
    asset.sha256 = createHash('sha256').update(zip).digest('hex');

    let checks = 0;
    const refused = await installFromArchive(archive, {
      beforeCommit: () => {
        checks += 1;
        // The first check runs before the archive is read; the one under test runs after it is verified and extracted.
        if (checks === 2) throw new PanelError('server.common.unauthorized', undefined, { statusCode: 401 });
      },
    }).then(() => null, (error: unknown) => error);
    assert.ok(refused instanceof PanelError && refused.messageKey === 'server.common.unauthorized', String(refused));
    assert.equal(installed(), false);
    for (const name of outputs) assert.equal(fs.existsSync(path.join(runtimeDir, name)), false, `${name} was written`);

    // The same archive installs when the check passes, so the refusal above did come right before the write.
    await installFromArchive(archive, {});
    assert.equal(installed(), true);
  }

  const frpSkip = !frp.frpcPlatformSupported() && 'frp has no build for this platform';
  const lanSkip = !lan.lanPlatformSupported() && 'EasyTier has no build for this platform';

  await t.test('frp waits for an earlier install', { skip: frpSkip }, (st) =>
    checkAfterEarlierInstall(st, frp.ensureFrpcInstalled, frp.installFrpcFromArchive));

  await t.test('EasyTier waits for an earlier install', { skip: lanSkip }, (st) =>
    checkAfterEarlierInstall(st, lan.ensureLanInstalled, lan.installLanFromArchive));

  await t.test('frp checks again right before writing', { skip: frpSkip }, (st) => {
    const asset = frp.resolveFrpcAsset(process.platform, process.arch);
    return checkRightBeforeWriting(
      st,
      asset,
      [asset.member],
      [asset.binaryName, 'archive.sha256'],
      frp.frpcRuntimeDir(),
      frp.frpcInstalled,
      frp.installFrpcFromArchive,
    );
  });

  await t.test('EasyTier checks again right before writing', { skip: lanSkip }, (st) => {
    const asset = lan.resolveLanAsset(process.platform, process.arch);
    const names = [asset.coreName, asset.cliName, ...asset.extraNames];
    return checkRightBeforeWriting(
      st,
      asset,
      names.map((name) => `easytier/${name}`),
      [...names, 'archive.sha256'],
      lan.lanRuntimeDir(),
      lan.lanInstalled,
      lan.installLanFromArchive,
    );
  });
});
