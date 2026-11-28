// yt-dlp as an optional fallback for sites with no simple API (youtube, twitch clips, pinterest...).
// The standalone binary is fetched from the official release, checksum-checked, and kept in tmp.
// Set YTDLP_PATH to use a binary you already have instead.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { once } = require('events');
const { execFile } = require('child_process');

const DIR = path.join(os.tmpdir(), 'avy-ytdlp');
const RELEASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/';
const REFRESH_MS = 3 * 24 * 3600 * 1000; // youtube breaks old versions fast

function assetName() {
  const { platform, arch } = process;
  if (platform === 'win32') return arch === 'arm64' ? 'yt-dlp_arm64.exe' : 'yt-dlp.exe';
  if (platform === 'darwin') return 'yt-dlp_macos';
  if (platform === 'linux' && (arch === 'x64' || arch === 'arm64')) {
    const musl = !process.report?.getReport?.().header?.glibcVersionRuntime;
    return `yt-dlp_${musl ? 'musl' : ''}linux${arch === 'arm64' ? '_aarch64' : ''}`;
  }
  return null;
}

async function download(name) {
  const sums = await (await fetch(RELEASE + 'SHA2-256SUMS', { signal: AbortSignal.timeout(30000) })).text();
  const want = sums.split('\n').map((l) => l.trim().split(/\s+/)).find(([, f]) => f === name)?.[0];
  if (!want) throw new Error('yt-dlp: no checksum for ' + name);

  const res = await fetch(RELEASE + name, { signal: AbortSignal.timeout(300000) });
  if (!res.ok) throw new Error('yt-dlp download http ' + res.status);
  fs.mkdirSync(DIR, { recursive: true });
  const file = path.join(DIR, name);
  const part = file + '.part';
  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(part);
  for await (const chunk of res.body) { // stream to disk, the box only has 512MB
    hash.update(chunk);
    if (!out.write(chunk)) await once(out, 'drain');
  }
  out.end();
  await once(out, 'finish');
  if (hash.digest('hex') !== want) { fs.rmSync(part, { force: true }); throw new Error('yt-dlp checksum mismatch'); }
  fs.chmodSync(part, 0o755);
  fs.renameSync(part, file);
  return file;
}

let cached = null; // { promise, at }
function ensure() {
  if (process.env.YTDLP_PATH) return Promise.resolve(process.env.YTDLP_PATH);
  const name = assetName();
  if (!name) return Promise.reject(new Error('yt-dlp: no build for ' + process.platform + '/' + process.arch));
  if (cached && Date.now() - cached.at < REFRESH_MS) return cached.promise;

  const old = cached;
  const promise = download(name).catch((e) => {
    console.log('[ytdlp] download failed:', e.message);
    if (old) return old.promise; // keep using the previous binary
    cached = null; // let the next call retry
    throw e;
  });
  cached = { promise, at: Date.now() };
  if (old) return old.promise; // refresh in the background, serve the old one meanwhile
  return promise;
}

// one yt-dlp at a time: each run is ~100MB and a lot of cpu on a quarter-vcpu box
let chain = Promise.resolve();
let waiting = 0;

function exec(bin, args) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: 120000, maxBuffer: 64 << 20, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        const msg = String(stderr).match(/ERROR: (.*)/)?.[1] || (err.killed ? 'timed out' : String(err.message));
        return reject(new Error(msg.slice(0, 400)));
      }
      resolve(stdout);
    });
  });
}

// measured peak RSS (linux, 2026-11-27): ~64MB for most sites, ~240MB for youtube because
// yt-dlp spawns node to solve youtube's js challenge. Koyeb's OOM killer would take the bot
// down with it, so refuse when there isn't room. os.freemem() is MemAvailable on linux.
async function run(args, { needMB = 120 } = {}) {
  if (waiting >= 3) throw new Error('busy');
  waiting++;
  const p = chain.then(async () => {
    const freeMB = Math.round(os.freemem() / 1048576);
    console.log(`[ytdlp] free ${freeMB}MB, need ${needMB}MB`);
    if (freeMB < needMB) throw new Error('lowmem');
    return exec(await ensure(), [
      '--ignore-config', '--no-warnings', '--socket-timeout', '20',
      '--cache-dir', path.join(DIR, 'cache'),
      '--js-runtimes', 'node:' + process.execPath, // youtube's js challenges
      ...args,
    ]);
  }).finally(() => { waiting--; });
  chain = p.catch(() => {});
  return p;
}

module.exports = { ensure, run };
