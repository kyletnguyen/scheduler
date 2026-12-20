#!/usr/bin/env node
/**
 * Verifies the auto-update feed that electron-updater reads.
 *
 *   node scripts/verify-update-feed.cjs                 # local: dist-electron/latest*.yml vs built files
 *   node scripts/verify-update-feed.cjs --remote v2.3.0 # remote: the GitHub release's feed vs its assets
 *
 * For every feed (latest.yml = Windows, latest-mac.yml = macOS) it checks that each file the
 * feed points at exists and that its size and SHA-512 match. A mismatch means installed apps
 * would fail to update, so this exits non-zero.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const REPO = 'kyletnguyen/scheduler';

/** Parses electron-builder's latest*.yml (flat keys + a `files:` list of {url, sha512, size}). */
function parseFeed(text) {
  const feed = { version: null, path: null, sha512: null, files: [] };
  let current = null;
  for (const raw of String(text).split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    const item = raw.match(/^\s*-\s+(\w+):\s*(.*)$/);
    const nested = raw.match(/^\s{2,}(\w+):\s*(.*)$/);
    const top = raw.match(/^(\w+):\s*(.*)$/);
    const val = v => v.replace(/^['"]|['"]$/g, '').trim();
    if (item) {
      current = { [item[1]]: val(item[2]) };
      feed.files.push(current);
    } else if (nested && current) {
      current[nested[1]] = val(nested[2]);
    } else if (top) {
      current = null;
      const [, k, v] = top;
      if (k === 'version' || k === 'path' || k === 'sha512') feed[k] = val(v);
    }
  }
  for (const f of feed.files) if (f.size != null) f.size = Number(f.size);
  return feed;
}

const sha512b64 = buf => crypto.createHash('sha512').update(buf).digest('base64');

/** GitHub stores uploaded names with spaces turned into dots; the feed must not need that. */
function problemsForName(name) {
  return /\s/.test(name) ? [`"${name}" contains spaces; GitHub renames it on upload and the feed would point at a missing file`] : [];
}

async function checkFeed(feedName, text, getFile) {
  const feed = parseFeed(text);
  const problems = [];
  if (!feed.version) problems.push(`${feedName}: no version`);
  if (feed.files.length === 0) problems.push(`${feedName}: lists no files`);
  for (const f of feed.files) {
    problems.push(...problemsForName(f.url).map(p => `${feedName}: ${p}`));
    const buf = await getFile(f.url);
    if (!buf) { problems.push(`${feedName}: ${f.url} is missing`); continue; }
    if (f.size != null && buf.length !== f.size) problems.push(`${feedName}: ${f.url} is ${buf.length} bytes, feed says ${f.size}`);
    if (f.sha512 && sha512b64(buf) !== f.sha512) problems.push(`${feedName}: ${f.url} SHA-512 does not match the feed`);
  }
  return { feed, problems };
}

async function main() {
  const args = process.argv.slice(2);
  const remoteIdx = args.indexOf('--remote');
  const results = [];
  if (remoteIdx >= 0) {
    const tag = args[remoteIdx + 1];
    if (!tag) throw new Error('usage: --remote <tag>');
    const base = `https://github.com/${REPO}/releases/download/${tag}`;
    const get = async name => {
      const res = await fetch(`${base}/${encodeURIComponent(name)}`, { redirect: 'follow' });
      return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
    };
    for (const feedName of ['latest.yml', 'latest-mac.yml']) {
      const text = await get(feedName);
      if (!text) { results.push({ feedName, problems: [`${feedName} is not attached to release ${tag}`] }); continue; }
      results.push({ feedName, ...(await checkFeed(feedName, text.toString('utf8'), get)) });
    }
  } else {
    const dir = path.join(__dirname, '..', 'dist-electron');
    const feeds = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => /^latest(-mac)?\.yml$/.test(f)) : [];
    if (feeds.length === 0) throw new Error(`no latest*.yml in ${dir}: the build did not produce an update feed`);
    const get = async name => {
      const p = path.join(dir, name);
      return fs.existsSync(p) ? fs.readFileSync(p) : null;
    };
    for (const feedName of feeds) results.push({ feedName, ...(await checkFeed(feedName, fs.readFileSync(path.join(dir, feedName), 'utf8'), get)) });
  }
  let failed = false;
  for (const r of results) {
    if (r.problems.length) { failed = true; console.error(`✗ ${r.feedName}\n  - ${r.problems.join('\n  - ')}`); }
    else console.log(`✓ ${r.feedName}: version ${r.feed.version}, ${r.feed.files.map(f => f.url).join(', ')}`);
  }
  if (failed) process.exit(1);
}

if (require.main === module) {
  main().catch(err => { console.error(err.message || err); process.exit(1); });
}

module.exports = { parseFeed, checkFeed, sha512b64, problemsForName };
