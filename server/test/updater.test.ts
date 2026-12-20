/**
 * "Check for updates": the update status logic (electron/updateState.cjs), the release feed
 * checker (scripts/verify-update-feed.cjs) and the wiring that makes auto-update work
 * (electron-builder publish config, release workflow, preload).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..', '..');
const require = createRequire(import.meta.url);
const S = require(path.join(ROOT, 'electron', 'updateState.cjs'));
const Feed = require(path.join(ROOT, 'scripts', 'verify-update-feed.cjs'));

const win = () => S.initialState({ currentVersion: '2.3.0', platform: 'win32', packaged: true });
const mac = () => S.initialState({ currentVersion: '2.3.0', platform: 'darwin', packaged: true });

describe('update status (electron/updateState.cjs)', () => {
  it('dev builds never check: "unsupported" ignores every event', () => {
    const s = S.initialState({ currentVersion: '2.3.0', platform: 'win32', packaged: false });
    assert.equal(s.status, 'unsupported');
    assert.equal(s.action, null);
    assert.equal(S.reduce(s, { type: 'available', version: '2.4.0' }).status, 'unsupported');
  });

  it('Windows: check → download in the background → ready → "Restart to update"', () => {
    let s = win();
    assert.equal(s.canAutoInstall, true);
    assert.equal(s.action, 'check');
    s = S.reduce(s, { type: 'checking' });
    assert.equal(s.status, 'checking');
    s = S.reduce(s, { type: 'available', version: '2.4.0' });
    assert.equal(s.status, 'downloading');
    assert.equal(s.latestVersion, '2.4.0');
    s = S.reduce(s, { type: 'progress', percent: 41.6 });
    assert.equal(s.percent, 42);
    assert.match(s.title, /Downloading 2\.4\.0 · 42%/);
    s = S.reduce(s, { type: 'downloaded', version: '2.4.0' });
    assert.equal(s.status, 'ready');
    assert.equal(s.action, 'install');
    assert.match(s.title, /Update 2\.4\.0 is ready/);
    assert.match(s.detail, /data is kept/);
  });

  it('a ready update stays ready: later periodic checks or errors do not hide it', () => {
    let s = S.reduce(S.reduce(win(), { type: 'available', version: '2.4.0' }), { type: 'downloaded', version: '2.4.0' });
    for (const ev of [{ type: 'checking' }, { type: 'not-available' }, { type: 'error', message: 'ENOTFOUND github.com' }] as any[]) {
      s = S.reduce(s, ev);
      assert.equal(s.status, 'ready', `after ${ev.type}`);
    }
  });

  it('macOS (unsigned app): reports the new version and offers the download page, never auto-installs', () => {
    let s = mac();
    assert.equal(s.canAutoInstall, false);
    s = S.reduce(s, { type: 'available', version: '2.4.0' });
    assert.equal(s.status, 'available');
    assert.equal(s.action, 'download-page');
    assert.equal(s.percent, null);
    assert.ok(S.RELEASES_URL.startsWith('https://github.com/kyletnguyen/scheduler/releases'));
  });

  it('up to date and errors offer "Check for updates" again, with plain-language errors', () => {
    const up = S.reduce(win(), { type: 'not-available', version: '2.3.0' });
    assert.equal(up.status, 'up-to-date');
    assert.equal(up.action, 'check');
    assert.match(up.title, /Up to date · 2\.3\.0/);
    const offline = S.reduce(win(), { type: 'error', message: 'net::ERR_INTERNET_DISCONNECTED' });
    assert.equal(offline.status, 'error');
    assert.equal(offline.action, 'check');
    assert.match(offline.detail, /No internet connection/);
    assert.match(S.friendlyError('Cannot find latest.yml in the latest release artifacts'), /No update information/);
    assert.ok(S.friendlyError('x'.repeat(400)).length <= 160);
  });

  it('progress is clamped to 0–100', () => {
    const d = S.reduce(win(), { type: 'available', version: '2.4.0' });
    assert.equal(S.reduce(d, { type: 'progress', percent: 140 }).percent, 100);
    assert.equal(S.reduce(d, { type: 'progress', percent: -3 }).percent, 0);
  });
});

describe('update feed checker (scripts/verify-update-feed.cjs)', () => {
  const feedFor = (files: { url: string; buf: Buffer }[], version = '2.4.0') => [
    `version: ${version}`,
    'files:',
    ...files.flatMap(f => [`  - url: ${f.url}`, `    sha512: ${Feed.sha512b64(f.buf)}`, `    size: ${f.buf.length}`]),
    `path: ${files[0].url}`,
    `sha512: ${Feed.sha512b64(files[0].buf)}`,
    "releaseDate: '2026-12-20T17:00:00.000Z'",
  ].join('\n');

  it('parses electron-builder latest.yml', () => {
    const buf = Buffer.from('installer');
    const feed = Feed.parseFeed(feedFor([{ url: 'Lab-Scheduler-Setup-2.4.0.exe', buf }]));
    assert.equal(feed.version, '2.4.0');
    assert.equal(feed.files.length, 1);
    assert.equal(feed.files[0].url, 'Lab-Scheduler-Setup-2.4.0.exe');
    assert.equal(feed.files[0].size, buf.length);
    assert.equal(feed.path, 'Lab-Scheduler-Setup-2.4.0.exe');
  });

  it('passes a correct feed and catches missing files, wrong checksums and spaces in names', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feed-'));
    const exe = crypto.randomBytes(2048);
    fs.writeFileSync(path.join(dir, 'Lab-Scheduler-Setup-2.4.0.exe'), exe);
    const get = async (name: string) => (fs.existsSync(path.join(dir, name)) ? fs.readFileSync(path.join(dir, name)) : null);

    const ok = await Feed.checkFeed('latest.yml', feedFor([{ url: 'Lab-Scheduler-Setup-2.4.0.exe', buf: exe }]), get);
    assert.deepEqual(ok.problems, []);

    const tampered = Buffer.from(exe); tampered[0] ^= 0xff;
    const bad = await Feed.checkFeed('latest.yml', feedFor([{ url: 'Lab-Scheduler-Setup-2.4.0.exe', buf: tampered }]), get);
    assert.ok(bad.problems.some((p: string) => /SHA-512 does not match/.test(p)), bad.problems.join('; '));

    const missing = await Feed.checkFeed('latest.yml', feedFor([{ url: 'Lab-Scheduler-Setup-9.9.9.exe', buf: exe }]), get);
    assert.ok(missing.problems.some((p: string) => /is missing/.test(p)));

    const spaced = await Feed.checkFeed('latest.yml', feedFor([{ url: 'Lab Scheduler Setup 2.4.0.exe', buf: exe }]), get);
    assert.ok(spaced.problems.some((p: string) => /contains spaces/.test(p)));
  });
});

describe('auto-update wiring', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const workflow = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8');

  it('electron-builder publishes a GitHub feed and names files without spaces', () => {
    assert.deepEqual(pkg.build.publish, [{ provider: 'github', owner: 'kyletnguyen', repo: 'scheduler' }]);
    assert.ok(!/\s/.test(pkg.build.nsis.artifactName), pkg.build.nsis.artifactName);
    assert.ok(!/\s/.test(pkg.build.mac.artifactName), pkg.build.mac.artifactName);
    assert.ok(pkg.build.mac.target.includes('zip'), 'macOS needs a zip for latest-mac.yml');
    assert.match(pkg.scripts['electron:build'], /--publish never/);
    assert.match(pkg.scripts['electron:build:mac'], /--publish never/);
  });

  it('the release workflow verifies the feed and uploads it with the installers', () => {
    for (const f of ['dist-electron/latest.yml', 'dist-electron/latest-mac.yml', 'dist-electron/*.exe.blockmap', 'dist-electron/*.zip'])
      assert.ok(workflow.includes(f), `workflow does not upload ${f}`);
    assert.match(workflow, /node scripts\/verify-update-feed\.cjs/);
  });

  it('electron-updater is bundled for the packaged app', () => {
    const prep = fs.readFileSync(path.join(ROOT, 'scripts', 'prepare-electron.cjs'), 'utf8');
    assert.match(prep, /electron-deps\/updater\/index\.cjs/);
    assert.match(prep, /--external:electron/);
    assert.ok(pkg.devDependencies['electron-updater'], 'electron-updater dependency');
  });

  it('the window gets the preload, and the preload exposes only the update API', () => {
    const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.cjs'), 'utf8');
    assert.match(main, /preload: path\.join\(__dirname, 'preload\.cjs'\)/);
    assert.match(main, /contextIsolation: true/);
    assert.match(main, /nodeIntegration: false/);
    assert.match(main, /setupUpdater\(/);
    // A draft open on the month view blocks unload; main shows a Discard / Keep working dialog
    assert.match(main, /will-prevent-unload/);
    const draftHook = fs.readFileSync(path.join(ROOT, 'client', 'src', 'components', 'calendar', 'useDraftMode.ts'), 'utf8');
    assert.match(draftHook, /addEventListener\('beforeunload'/);
    const preload = fs.readFileSync(path.join(ROOT, 'electron', 'preload.cjs'), 'utf8');
    const exposed = [...preload.matchAll(/exposeInMainWorld\('(\w+)'/g)].map(m => m[1]);
    assert.deepEqual(exposed, ['labUpdates']);
    const channels = [...preload.matchAll(/'(updates:[\w-]+)'/g)].map(m => m[1]).sort();
    assert.deepEqual([...new Set(channels)], ['updates:check', 'updates:get', 'updates:install', 'updates:open-download', 'updates:state']);
  });
});
