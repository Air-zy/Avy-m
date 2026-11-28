// node src/discordBot/interactions/test_tomp4.js
// Offline: stubbed fetch, no network. Live checks: research_notes/tomp4/prototype/e2e.js
const assert = require('assert');
const { fetchMedia } = require('./tomp4.js');
const { normalize } = require('../modules/downloadAny.js');

let queue;
const realFetch = global.fetch;
global.fetch = async () => queue.shift();

const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom'), Buffer.alloc(20)]);
const res = (status, body, { len, type = 'video/mp4' } = {}) => {
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body);
  return {
    ok: status < 400,
    status,
    headers: { get: (h) => h === 'content-length' ? String(len ?? bytes.length) : type },
    text: async () => bytes.toString(),
    body: (async function* () { for (let i = 0; i < bytes.length; i += 8) yield bytes.subarray(i, i + 8); })(),
  };
};

(async () => {
  // the CDN 403s with a 30-byte error page: never an attachment
  queue = [res(403, 'An error occurred (code: 1-4).'), res(403, 'An error occurred (code: 1-4).')];
  let [buf, err] = await fetchMedia('u', 1e6);
  assert.strictEqual(buf, null);
  assert.match(err, /403 An error occurred/);

  // it is transient, so retry
  queue = [res(403, 'nope'), res(206, MP4)];
  [buf, err] = await fetchMedia('u', 1e6);
  assert.strictEqual(err, null);
  assert.ok(buf.equals(MP4));

  // oversize by content-length: never read, numeric so the handler posts the link
  queue = [res(200, MP4, { len: 999 * 1024 * 1024 })];
  [buf, err] = await fetchMedia('u', 20 << 20);
  assert.strictEqual(buf, null);
  assert.strictEqual(typeof err, 'number');

  // oversize with no/lying content-length: cut off while streaming
  queue = [res(200, Buffer.alloc(100), { len: 0 })];
  [buf, err] = await fetchMedia('u', 50);
  assert.strictEqual(buf, null);
  assert.strictEqual(typeof err, 'number');

  // a 200 that is really a web page is not media
  queue = [res(200, '<!DOCTYPE html><html>login</html>', { type: 'text/html' }), res(200, '{"error":"x"}', { type: 'application/json' })];
  [buf, err] = await fetchMedia('u', 1e6);
  assert.strictEqual(buf, null);
  assert.match(err, /web page/);

  // network throw is not a crash
  global.fetch = async () => { throw new Error('ECONNRESET'); };
  [buf, err] = await fetchMedia('u', 1e6);
  assert.strictEqual(buf, null);
  assert.match(err, /ECONNRESET/);
  global.fetch = realFetch;

  // links the old startsWith() routing rejected
  const host = (t) => normalize(t).hostname;
  assert.strictEqual(host('https://mobile.twitter.com/a/status/1'), 'twitter.com');
  assert.strictEqual(host('http://x.com/a/status/1'), 'x.com');
  assert.strictEqual(host('  lol <https://WWW.Instagram.com/p/abc/?igsh=x>  '), 'instagram.com');
  assert.strictEqual(host('https://m.youtube.com/watch?v=jNQXAC9IVRw'), 'youtube.com');
  assert.strictEqual(normalize('look https://x.com/a/status/123?s=20 wow').pathname, '/a/status/123');
  assert.throws(() => normalize('hello'), /doesn't look like a link/);

  console.log('tomp4 ok');
})();
