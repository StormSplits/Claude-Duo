// Live two-way mirror of Claude Code chats between two config folders.
// A chat starts in one folder (its origin); the other gets a copy that the desktop
// app lists like a terminal chat. New lines are passed on in both directions.
// Makes no network calls, uses no tokens.
// Usage: node mirror.mjs <folderA> <folderB> <stateDir> [--once | --parent <pid>]
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const [A, B, STATE_DIR, flag, parentPid] = process.argv.slice(2);
const once = flag === '--once', parent = flag === '--parent' ? Number(parentPid) : 0;
if (!A || !B || !STATE_DIR) { console.error('usage: node mirror.mjs <folderA> <folderB> <stateDir> [--once | --parent <pid>]'); process.exit(2); }
const TICK_MS = 1000, CHUNK = 8 << 20, ALREADY_RUNNING = 3, HOUR = 3600e3, DAY = 24 * HOUR;
const KEEP_VISIBLE_DAYS = 30; // the app hides terminal chats idle for over 48 hours
const TAG = 'claude-duo';
const roots = { a: path.resolve(A), b: path.resolve(B) };
const other = { a: 'b', b: 'a' };
const stateFile = path.join(STATE_DIR, 'state.json');
const logFile = path.join(STATE_DIR, 'mirror.log');
fs.mkdirSync(STATE_DIR, { recursive: true });

const log = m => { try { fs.appendFileSync(logFile, `${new Date().toISOString()} ${m}\n`); } catch {} if (once) console.log(m); };
const stat = f => { try { return fs.statSync(f); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
function writeAtomic(f, text) { const t = `${f}.duo-tmp`; fs.writeFileSync(t, text); fs.renameSync(t, f); }

// Quotes inside chat text are escaped in JSON, so this only matches the real field.
const relabel = buf => Buffer.from(buf.toString('latin1').replace(/"entrypoint":"claude-desktop(-3p)?"/g, '"entrypoint":"cli"'), 'latin1');

// Whole lines from `start`, about CHUNK bytes at a time (more if one line is longer).
function readLines(file, start) {
  const fd = fs.openSync(file, 'r');
  try {
    const left = fs.fstatSync(fd).size - start;
    for (let want = CHUNK; left > 0; want *= 2) {
      const buf = Buffer.alloc(Math.min(left, want));
      let n = 0;
      while (n < buf.length) { const r = fs.readSync(fd, buf, n, buf.length - n, start + n); if (!r) break; n += r; }
      const end = buf.subarray(0, n).lastIndexOf(10) + 1;
      if (end || want >= left) return buf.subarray(0, end);
    }
    return Buffer.alloc(0);
  } finally { fs.closeSync(fd); }
}
function readBytes(file, start, end) {
  const fd = fs.openSync(file, 'r');
  try { const buf = Buffer.alloc(end - start); return buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, start)); } finally { fs.closeSync(fd); }
}
function* eachLine(file) { // [relabelled line, offset after it]
  for (let at = 0, buf; (buf = readLines(file, at)).length;)
    for (let i = 0, end; i < buf.length; i = end) { end = buf.indexOf(10, i) + 1; at += end - i; yield [relabel(buf.subarray(i, end)), at]; }
}

function listChats(root) {
  const base = path.join(root, 'projects'), out = new Set();
  let dirs; try { dirs = fs.readdirSync(base, { withFileTypes: true }); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  for (const d of dirs) if (d.isDirectory())
    for (const f of fs.readdirSync(path.join(base, d.name), { withFileTypes: true }))
      if (f.isFile() && f.name.endsWith('.jsonl') && !f.name.startsWith('agent-')) out.add(`${d.name}/${f.name}`);
  return out;
}

function shownTime(ms) { // squeeze older chats into the 48h window, keeping their order
  const age = Date.now() - ms;
  if (age < 40 * HOUR || age > KEEP_VISIBLE_DAYS * DAY) return ms;
  return Date.now() - 40 * HOUR - (age / (KEEP_VISIBLE_DAYS * DAY)) * 6 * HOUR;
}
function setTime(file, st, srcMs) {
  const want = shownTime(srcMs);
  if (Math.abs(st.mtimeMs - want) > (want === srcMs ? 1500 : HOUR)) fs.utimesSync(file, new Date(), new Date(want));
}

// How far the two files hold the same lines, ignoring the label. same = one simply continues the other.
function compare(files) {
  const ia = eachLine(files.a), ib = eachLine(files.b), at = { a: 0, b: 0 };
  for (;;) {
    const la = ia.next().value, lb = ib.next().value;
    if (la && lb) { if (!la[0].equals(lb[0])) return { ...at, same: false }; at.a = la[1]; at.b = lb[1]; continue; }
    // Power loss can leave half of a line we were copying: finish that line.
    const short = la ? 'b' : 'a', next = (la ?? lb)?.[0];
    const tail = next && readBytes(files[short], at[short], fs.statSync(files[short]).size);
    if (tail?.length && tail.length < next.length && tail.equals(next.subarray(0, tail.length))) {
      fs.appendFileSync(files[short], next.subarray(tail.length));
      at[short] += next.length; at[other[short]] = (la ?? lb)[1];
    }
    return { ...at, same: true };
  }
}
function endsMatch(files, e) { // cheap check that neither file was rewritten under us
  const end = x => relabel(readBytes(files[x], Math.max(0, e[x] - 300), e[x])).subarray(-100);
  return !e.a || !e.b || end('a').equals(end('b'));
}

const state = readJson(stateFile) ?? {};
let dirty = false;

const compared = new Map(); // sizes last compared, so an unchanged pair is not re-read every second

function syncChat(key) {
  const files = { a: path.join(roots.a, 'projects', key), b: path.join(roots.b, 'projects', key) };
  const size = {}, st = {};
  const look = () => { for (const x of ['a', 'b']) { st[x] = stat(files[x]); size[x] = st[x]?.size ?? 0; } };
  look();
  if (!st.a && !st.b) { if (state[key]) { delete state[key]; dirty = true; } return; }
  let e = state[key];
  if (e?.read !== undefined) { // written by the first version
    e = state[key] = { origin: e.origin, [e.origin]: e.read, [other[e.origin]]: e.wrote, ...(e.paused && { paused: e.paused }) }; dirty = true;
  }
  if (!e) {
    // On both sides but not in our records: join them up, and never delete either.
    e = state[key] = st.a && st.b ? { origin: 'a', a: 0, b: 0, continued: true } : { origin: st.a ? 'a' : 'b', a: 0, b: 0 }; dirty = true;
  }
  // A paused record stays while either file exists, so a deleted chat is not copied back.
  if (e.paused) return;
  const pause = why => { e.paused = why; dirty = true; log(`paused ${key}: ${why}`); };
  const copy = other[e.origin];
  const gone = !st.a && e.a ? 'a' : !st.b && e.b ? 'b' : null;
  if (gone === e.origin && !e.continued && size[copy] === e[copy]) { fs.unlinkSync(files[copy]); delete state[key]; dirty = true; log(`removed copy ${key}`); return; }
  if (gone) return pause(gone === e.origin ? 'original deleted' : 'copy deleted');

  const grew = x => size[x] > e[x];
  if (!grew('a') && !grew('b') && size.a === e.a && size.b === e.b) return keepTime(e, files, st);
  if (st.a && st.b && (size.a < e.a || size.b < e.b || (grew('a') && grew('b')) || !endsMatch(files, e))) {
    const sizes = `${size.a}/${size.b}`;
    if (compared.get(key) === sizes) return;
    const at = compare(files);
    compared.set(key, sizes); // after, so a locked file is tried again
    const shortened = size[e.origin] < e[e.origin] || (e.continued && size[copy] < e[copy]);
    if (!at.same || shortened) {
      // The app rewrote its own file: rebuild our copy from there, unless someone wrote in it.
      if (e.continued || size[copy] !== e[copy]) return pause('the two versions no longer match, both kept');
      fs.truncateSync(files[copy], at[copy]);
    }
    e.a = at.a; e.b = at.b; dirty = true;
    look();
  }
  const from = grew('a') ? 'a' : 'b', to = other[from];
  if (!grew(from) || size[to] !== e[to]) return; // the other side is mid-write: next tick
  fs.mkdirSync(path.dirname(files[to]), { recursive: true });
  for (let buf; (buf = readLines(files[from], e[from])).length;) {
    const out = relabel(buf);
    fs.appendFileSync(files[to], out);
    e[from] += buf.length; e[to] += out.length; dirty = true;
    if (from !== e.origin) e.continued = true;
  }
  e.time = st[from].mtimeMs;
  look(); keepTime(e, files, st);
}
function keepTime(e, files, st) {
  if (!st.a || !st.b) return;
  const copy = other[e.origin];
  if (!e.continued) return setTime(files[copy], st[copy], st[e.origin].mtimeMs);
  // Used in both apps: either may list it as a terminal chat, so once idle keep both files
  // visible. The real time is in our records, because the files no longer show it.
  if (!e.time) { e.time = Math.max(st.a.mtimeMs, st.b.mtimeMs); dirty = true; }
  if (Date.now() - e.time >= 40 * HOUR) for (const x of ['a', 'b']) setTime(files[x], st[x], e.time);
}

function syncRunning(from) { // lets the other app show a chat as running and refuse to take it over
  const sdir = path.join(roots[from], 'sessions'), ddir = path.join(roots[other[from]], 'sessions');
  const names = d => { try { return fs.readdirSync(d).filter(f => /^\d+\.json$/.test(f)); } catch { return []; } };
  for (const f of names(sdir)) {
    const s = readJson(path.join(sdir, f));
    if (!s || s.mirroredBy || !alive(s.pid)) continue;
    const dst = path.join(ddir, f), d = readJson(dst);
    if (d ? d.mirroredBy !== TAG : fs.existsSync(dst)) continue;
    const { messagingSocketPath, bridgeSessionId, ...rest } = s;
    const text = JSON.stringify({ ...rest, entrypoint: 'cli', mirroredBy: TAG });
    if (d && JSON.stringify(d) === text) continue;
    fs.mkdirSync(ddir, { recursive: true });
    writeAtomic(dst, text);
  }
  for (const f of names(ddir)) {
    const d = readJson(path.join(ddir, f));
    if (d?.mirroredBy === TAG && (!fs.existsSync(path.join(sdir, f)) || !alive(d.pid))) fs.unlinkSync(path.join(ddir, f));
  }
}

const failing = new Map();
function guard(name, fn) { // a locked file is retried next tick
  try { fn(); failing.delete(name); } catch (e) { if (failing.get(name) !== e.code) log(`retrying ${name}: ${e.code ?? e.message}`); failing.set(name, e.code); }
}
function tick() {
  guard('running-a', () => syncRunning('a')); guard('running-b', () => syncRunning('b'));
  guard('chats', () => {
    const a = listChats(roots.a), b = listChats(roots.b);
    if (!a || !b) return;
    for (const key of new Set([...a, ...b, ...Object.keys(state)])) guard(key, () => syncChat(key));
  });
  if (dirty) guard('state', () => { writeAtomic(stateFile, JSON.stringify(state)); dirty = false; });
}

// Windows frees a named pipe when its owner dies, so it is a lock that cannot go stale.
const lock = net.createServer(c => c.destroy());
const refuse = why => { console.error(`already running (${why})`); process.exit(ALREADY_RUNNING); };
lock.on('error', e => refuse(e.code));
lock.listen(`\\\\.\\pipe\\claude-duo-${createHash('sha256').update(path.resolve(STATE_DIR).toLowerCase()).digest('hex').slice(0, 16)}`, () => {
  // The first version locked with a pid file; never run next to it.
  const oldLock = path.join(STATE_DIR, 'mirror.pid'), pid = Number(readJson(oldLock));
  if (pid && alive(pid) && /node\.exe/i.test(execFileSync('tasklist', ['/fi', `PID eq ${pid}`, '/nh'], { encoding: 'utf8', windowsHide: true }))) refuse(`older version, process ${pid}`);
  fs.rmSync(oldLock, { force: true });
  log(`started: ${roots.a} <-> ${roots.b}`);
  tick();
  if (once) return lock.close();
  setInterval(() => {
    if (parent && !alive(parent)) { log('stopped: Claude Duo closed'); process.exit(0); }
    tick();
  }, TICK_MS);
});
