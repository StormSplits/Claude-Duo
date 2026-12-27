// Both apps use the same Claude folder. This keeps every Claude Code chat in it listed in both.
//  - The app hides chats whose first "entrypoint" label says another desktop app started them.
//    That one label is changed to "cli" in place, at the same length, so nothing moves in the file.
//  - The app hides such chats after 48 idle hours, so their file time is kept inside that window.
// Makes no network calls, uses no tokens.
// Usage: node helper.mjs <claudeDir> <stateDir> [--once | --parent <pid> | --merge <oldDir> <backupDir>]
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createHash } from 'node:crypto';

const [ROOT, STATE_DIR, flag, arg, backupDir] = process.argv.slice(2);
if (!ROOT || !STATE_DIR) { console.error('usage: node helper.mjs <claudeDir> <stateDir> [--once | --parent <pid> | --merge <oldDir> <backupDir>]'); process.exit(2); }
const parent = flag === '--parent' ? Number(arg) : 0;
const TICK_MS = 1000, ALREADY_RUNNING = 3, HOUR = 3600e3, KEEP_VISIBLE_DAYS = 30;
const projects = path.join(ROOT, 'projects'), timesFile = path.join(STATE_DIR, 'times.json');
fs.mkdirSync(STATE_DIR, { recursive: true });

const log = m => { try { fs.appendFileSync(path.join(STATE_DIR, 'helper.log'), `${new Date().toISOString()} ${m}\n`); } catch {} };
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const stat = f => { try { return fs.statSync(f); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };

function readBytes(fd, start, length) {
  const buf = Buffer.alloc(length); let n = 0;
  while (n < length) { const r = fs.readSync(fd, buf, n, length - n, start + n); if (!r) break; n += r; }
  return buf.subarray(0, n);
}
function* eachLine(fd, chunk) { // [complete line, its offset]
  const size = fs.fstatSync(fd).size;
  for (let at = 0, want = chunk; at < size;) {
    const buf = readBytes(fd, at, Math.min(want, size - at)), last = buf.lastIndexOf(10) + 1;
    if (!last) { if (at + buf.length >= size) return; want *= 2; continue; } // one line longer than the chunk
    for (let i = 0, end; i < last; i = end) { end = buf.indexOf(10, i) + 1; yield [buf.subarray(i, end), at + i]; }
    at += last; want = chunk;
  }
}

const NEW = '"entrypoint":"cli"';
function fixLabel(file) { // false: the file changed while we looked, so look again
  const fd = fs.openSync(file, 'r+');
  try {
    for (const [line, at] of eachLine(fd, 64 << 10)) {
      if (at > 32 << 20) return true; // no label this far in: not worth reading on
      let was; try { was = JSON.parse(line); } catch { continue; }
      if (typeof was?.entrypoint !== 'string') continue;
      if (!/^claude-desktop(-3p)?$/.test(was.entrypoint)) return true;
      const old = `"entrypoint":"${was.entrypoint}"`, text = Buffer.from(NEW.padEnd(old.length));
      for (let i = line.indexOf(old); i >= 0; i = line.indexOf(old, i + 1)) {
        const next = Buffer.from(line); text.copy(next, i);
        if (JSON.parse(next).entrypoint !== 'cli') continue; // the same words deeper inside the line
        if (readBytes(fd, at + i, old.length).toString() !== old) return false;
        fs.writeSync(fd, text, 0, text.length, at + i);
        return true;
      }
      return true;
    }
    return true; // none yet: checked again when the chat grows
  } finally { fs.closeSync(fd); }
}

function shownTime(ms) { // squeeze chats up to 30 days old into the 48 h window, keeping their order
  const age = Date.now() - ms;
  if (age < 40 * HOUR || age > KEEP_VISIBLE_DAYS * 24 * HOUR) return ms;
  return Date.now() - 40 * HOUR - (age / (KEEP_VISIBLE_DAYS * 24 * HOUR)) * 6 * HOUR;
}
const times = readJson(timesFile) ?? {}; // chat -> { real, set }: its real time, and the one we gave the file
const seen = new Map(); // chat -> size and time when its label was last checked
let dirty = false;

function keepListed(key) {
  const file = path.join(projects, key), st = fs.statSync(file), mark = `${st.size}/${st.mtimeMs}`;
  let now = st.mtimeMs;
  if (seen.get(key) !== mark) {
    const done = fixLabel(file), after = fs.statSync(file);
    if (after.mtimeMs !== now && after.size === st.size && Date.now() - now > 60e3) fs.utimesSync(file, new Date(), new Date(now));
    else now = after.mtimeMs;
    if (done) seen.set(key, `${after.size}/${now}`);
  }
  const t = times[key], real = t && Math.abs(now - t.set) < 1500 ? t.real : now;
  const want = shownTime(real);
  if (want === real && !(t && real === t.real)) { if (t) { delete times[key]; dirty = true; } return; } // recent, or used again
  if (Math.abs(now - want) <= (want === real ? 1500 : HOUR)) return;
  fs.utimesSync(file, new Date(), new Date(want));
  const set = fs.statSync(file).mtimeMs;
  seen.set(key, `${st.size}/${set}`);
  if (want === real) delete times[key]; else times[key] = { real, set };
  dirty = true;
}

function listChats() {
  const out = [];
  for (const d of fs.readdirSync(projects, { withFileTypes: true })) if (d.isDirectory())
    for (const f of fs.readdirSync(path.join(projects, d.name), { withFileTypes: true }))
      if (f.isFile() && f.name.endsWith('.jsonl') && !f.name.startsWith('agent-')) out.push(`${d.name}/${f.name}`);
  return out;
}

const failing = new Map();
function guard(name, fn) { // a locked file is retried next tick
  try { fn(); failing.delete(name); } catch (e) { const c = e.code ?? e.message; if (c !== 'ENOENT' && failing.get(name) !== c) log(`retrying ${name}: ${c}`); failing.set(name, c); }
}
function tick() {
  guard('chats', () => {
    const chats = listChats(), here = new Set(chats);
    for (const key of chats) guard(key, () => keepListed(key));
    for (const key of Object.keys(times)) if (!here.has(key)) { delete times[key]; seen.delete(key); dirty = true; }
  });
  if (dirty) guard('times', () => { fs.writeFileSync(`${timesFile}.tmp`, JSON.stringify(times)); fs.renameSync(`${timesFile}.tmp`, timesFile); dirty = false; });
}

// ---- one-time move from version 1, which kept a second folder with copies of every chat ----
const label = line => Buffer.from(line.toString('latin1').replace(/"entrypoint":"(?:claude-desktop(?:-3p)?|cli)" */g, NEW), 'latin1');
function mergeLines(from, to) { // adds what `from` has beyond `to`; false if they are two different versions
  const a = fs.openSync(from, 'r'), b = fs.openSync(to, 'r');
  try {
    const ia = eachLine(a, 8 << 20), ib = eachLine(b, 8 << 20), sizeA = fs.fstatSync(a).size, sizeB = fs.fstatSync(b).size;
    let endA = 0, endB = 0;
    for (;;) {
      const la = ia.next().value, lb = ib.next().value;
      if (la && lb) { if (!label(la[0]).equals(label(lb[0]))) return false; endA = la[1] + la[0].length; endB = lb[1] + lb[0].length; continue; }
      if (!la) return true;
      if (endB !== sizeB || fs.statSync(to).size !== sizeB) return false; // half a line, or in use right now
      for (let at = endA; at < sizeA;) { const buf = readBytes(a, at, Math.min(8 << 20, sizeA - at)); fs.appendFileSync(to, buf); at += buf.length; }
      const t = fs.fstatSync(a).mtime; fs.utimesSync(to, t, t);
      return true;
    }
  } finally { fs.closeSync(a); fs.closeSync(b); }
}
function merge(old, backup) {
  const conflicts = [], added = [], was = readJson(path.join(STATE_DIR, 'state.json')) ?? {};
  fs.mkdirSync(backup, { recursive: true });
  const folders = ['projects', 'file-history'];
  for (const d of folders) if (fs.existsSync(path.join(ROOT, d))) fs.cpSync(path.join(ROOT, d), path.join(backup, 'main', d), { recursive: true, preserveTimestamps: true });
  log(`backup made: ${backup}`);
  for (const d of folders) {
    const base = path.join(old, d);
    if (!fs.existsSync(base)) continue;
    for (const f of fs.readdirSync(base, { withFileTypes: true, recursive: true })) {
      if (!f.isFile() || f.name.endsWith('.duo-tmp')) continue;
      const from = path.join(f.parentPath, f.name), rel = path.relative(base, from), to = path.join(ROOT, d, rel);
      const key = rel.replaceAll('\\', '/'), chat = key.split('/').slice(0, 2).join('/').replace(/\.jsonl$/, '') + '.jsonl';
      if (!stat(to)) {
        if (d === 'projects' && was[chat] && was[chat].a && !stat(path.join(ROOT, d, chat))) continue; // deleted in the main app
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
        const s = fs.statSync(from); fs.utimesSync(to, s.atime, s.mtime);
        added.push(rel);
      } else if (rel.endsWith('.jsonl') ? !mergeLines(from, to) : !fs.readFileSync(from).equals(fs.readFileSync(to))) conflicts.push(`${d}/${key}`);
    }
  }
  const sessions = path.join(ROOT, 'sessions'); // running records the old mirror put there
  if (fs.existsSync(sessions)) for (const f of fs.readdirSync(sessions)) if (readJson(path.join(sessions, f))?.mirroredBy === 'claude-duo') fs.rmSync(path.join(sessions, f));
  for (const d of ['skills', 'agents', 'commands']) { // links to the real folders: remove the link only
    const l = path.join(old, d);
    if (fs.lstatSync(l, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(l);
  }
  for (let i = 1; ; i++) try { fs.renameSync(old, path.join(backup, 'duo')); break; } catch (e) { if (i === 10) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500); }
  for (const f of ['state.json', 'state.before-takeover.json', 'mirror.mjs', 'mirror.log', 'mirror.pid']) if (fs.existsSync(path.join(STATE_DIR, f))) { fs.copyFileSync(path.join(STATE_DIR, f), path.join(backup, f)); fs.rmSync(path.join(STATE_DIR, f)); }
  for (const c of conflicts) log(`two versions, main one kept, other in backup: ${c}`);
  log(`merged: ${added.length} files added, ${conflicts.length} kept in backup only`);
}

// Windows frees a named pipe when its owner dies, so it is a lock that cannot go stale.
const lock = net.createServer(c => c.destroy());
let tries = flag === '--merge' ? 20 : 0; // the old mirror may still be closing
lock.on('error', e => {
  if (tries-- > 0) return setTimeout(listen, 500);
  console.error(`already running (${e.code})`); process.exit(ALREADY_RUNNING); });
const listen = () => lock.listen(`\\\\.\\pipe\\claude-duo-${createHash('sha256').update(path.resolve(STATE_DIR).toLowerCase()).digest('hex').slice(0, 16)}`);
lock.on('listening', () => {
  if (flag === '--merge') {
    try { merge(arg, backupDir); process.exit(0); } catch (e) { log(`merge stopped: ${e.stack}`); console.error(e); process.exit(1); }
  }
  tick();
  if (flag === '--once') return lock.close();
  log(`started: ${path.resolve(ROOT)}`);
  setInterval(() => {
    if (parent && !alive(parent)) { log('stopped: Claude Duo closed'); process.exit(0); }
    tick();
  }, TICK_MS);
});
listen();
