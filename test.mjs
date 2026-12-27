// Runs the helper against throwaway folders only.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import assert from 'node:assert/strict'; import { spawn, spawnSync } from 'node:child_process';
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'duo-')), M = `${T}/main`, st = `${T}/state`, P = `${M}/projects/p`;
fs.mkdirSync(`${P}`, { recursive: true });
const line = (n, ep = 'claude-desktop') => JSON.stringify({ type: 'user', n, entrypoint: ep, text: 'é "entrypoint":"claude-desktop"' }) + '\n';
const cli = l => l.replace('"entrypoint":"claude-desktop"', '"entrypoint":"cli"           ').replace('"entrypoint":"claude-desktop-3p"', '"entrypoint":"cli"              ');
const run = (...a) => spawnSync(process.execPath, ['helper.mjs', M, st, ...a], { encoding: 'utf8' });
const once = () => { const r = run('--once'); assert.equal(r.status, 0, r.stderr); };
const rd = f => fs.readFileSync(f, 'utf8'), put = (f, ...l) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, l.join('')); }, add = (f, ...l) => fs.appendFileSync(f, l.join(''));
const wait = ms => new Promise(r => setTimeout(r, ms)), ok = m => console.log('ok  ' + m);
const age = f => (Date.now() - fs.statSync(f).mtimeMs) / 36e5, setAge = (f, h) => { const t = new Date(Date.now() - h * 36e5); fs.utimesSync(f, t, t); };

// labels
const snap = '{"type":"queue-operation"}\n';
put(`${P}/a.jsonl`, snap, line(1), line(2)); put(`${P}/3p.jsonl`, line(1, 'claude-desktop-3p')); put(`${P}/v.jsonl`, line(1, 'claude-vscode'), line(2)); once();
assert.equal(rd(`${P}/a.jsonl`), snap + cli(line(1)) + line(2)); assert.equal(rd(`${P}/3p.jsonl`), cli(line(1, 'claude-desktop-3p'))); ok('only the first label changes, same length, chat text untouched');
assert.equal(rd(`${P}/v.jsonl`), line(1, 'claude-vscode') + line(2)); ok('chats already listed are left alone');
const nested = JSON.stringify({ tool: { entrypoint: 'claude-desktop' }, entrypoint: 'claude-desktop' }) + '\n'; put(`${P}/n.jsonl`, nested); once();
{ const o = JSON.parse(rd(`${P}/n.jsonl`)); assert.equal(o.entrypoint, 'cli'); assert.equal(o.tool.entrypoint, 'claude-desktop'); } ok('a label inside other data is not touched');
put(`${P}/h.jsonl`, line(1).slice(0, 40)); once(); assert.equal(rd(`${P}/h.jsonl`), line(1).slice(0, 40)); add(`${P}/h.jsonl`, line(1).slice(40)); once(); assert.equal(rd(`${P}/h.jsonl`), cli(line(1))); ok('half-written line waits until complete');
const big = JSON.stringify({ x: 'y'.repeat(20 << 20) }) + '\n'; put(`${P}/big.jsonl`, big, line(1)); once(); assert.ok(rd(`${P}/big.jsonl`) === big + cli(line(1))); ok('a 20 MB first line is handled');
put(`${P}/s1/subagents/agent-1.jsonl`, line(1)); once(); assert.equal(rd(`${P}/s1/subagents/agent-1.jsonl`), line(1)); ok('subagent logs are not touched');

// times
put(`${P}/o.jsonl`, line(1)); setAge(`${P}/o.jsonl`, 240); put(`${P}/o2.jsonl`, line(1)); setAge(`${P}/o2.jsonl`, 480); once(); once();
assert.ok([age(`${P}/o.jsonl`), age(`${P}/o2.jsonl`)].every(h => h > 39 && h < 48)); assert.ok(age(`${P}/o.jsonl`) < age(`${P}/o2.jsonl`)); ok('idle chats stay inside the 48h window, in order');
{ const j = JSON.parse(rd(`${st}/times.json`)); j['p/o.jsonl'].real -= 30 * 864e5; put(`${st}/times.json`, JSON.stringify(j)); } once(); assert.ok(age(`${P}/o.jsonl`) > 900); once(); assert.ok(age(`${P}/o.jsonl`) > 900); ok('after 30 days a chat gets its real time back');
add(`${P}/o2.jsonl`, line(2)); once(); assert.ok(age(`${P}/o2.jsonl`) < 1); assert.ok(!JSON.parse(rd(`${st}/times.json`))['p/o2.jsonl']); ok('a chat used again is recent again');
put(`${P}/y.jsonl`, line(1)); setAge(`${P}/y.jsonl`, 5); once(); assert.ok(Math.abs(age(`${P}/y.jsonl`) - 5) < .1); ok('changing a label does not make a chat look recent');

// live, while an app keeps writing
const w = spawn(process.execPath, ['-e', `const fs=require('fs');let i=0;const t=setInterval(()=>{for(let k=0;k<50;k++)fs.appendFileSync(${JSON.stringify(`${P}/live.jsonl`)},JSON.stringify({n:i++,entrypoint:'claude-desktop'})+'\\n');if(i>=5000)clearInterval(t)},20)`]);
const par = spawn(process.execPath, ['-e', 'setInterval(()=>{},1e3)']), h = spawn(process.execPath, ['helper.mjs', M, st, '--parent', String(par.pid)]);
await new Promise(r => w.on('exit', r)); await wait(1500);
const rows = rd(`${P}/live.jsonl`).trim().split('\n').map(l => JSON.parse(l)); assert.equal(rows.length, 5000); assert.ok(rows.every((r, i) => r.n === i)); assert.equal(rows[0].entrypoint, 'cli'); ok('live: label changed while the app was writing, no line lost');
assert.equal(run('--once').status, 3); ok('second helper refuses to start');
par.kill(); await wait(2500); assert.equal(h.exitCode, 0); ok('helper stops when Claude Duo closes');

// one-time move from version 1
const O = `${T}/old`, B = `${T}/backup`, OP = `${O}/projects/p`, short = l => l.replaceAll('"entrypoint":"claude-desktop"', '"entrypoint":"cli"');
put(`${P}/m1.jsonl`, line(1), line(2)); put(`${OP}/m1.jsonl`, short(line(1)));                       // main is ahead
put(`${P}/m2.jsonl`, short(line(1))); put(`${OP}/m2.jsonl`, line(1), line(2), line(3));                // old is ahead
put(`${OP}/m3.jsonl`, line(1)); put(`${OP}/m3/subagents/agent-9.jsonl`, line(9));                      // only in old
put(`${P}/m4.jsonl`, line(1), line('x')); put(`${OP}/m4.jsonl`, line(1), line('y'));                   // two versions
put(`${OP}/gone.jsonl`, line(1)); put(`${OP}/gone/tool-results/r.txt`, 'r');                           // deleted in main
put(`${M}/projects/p/memory/MEMORY.md`, 'main'); put(`${OP}/memory/MEMORY.md`, 'old'); put(`${OP}/memory/note.md`, 'note');
put(`${O}/file-history/m3/f@v1`, 'v1'); put(`${M}/skills/s/SKILL.md`, 'skill'); fs.symlinkSync(path.resolve(M, 'skills'), path.resolve(O, 'skills'), 'junction');
put(`${M}/sessions/1.json`, '{"mirroredBy":"claude-duo"}'); put(`${M}/sessions/2.json`, '{"pid":2}');
put(`${st}/state.json`, JSON.stringify({ 'p/gone.jsonl': { origin: 'a', a: 9, b: 9, paused: 'original deleted' } }));
{ const r = run('--merge', O, B); assert.equal(r.status, 0, r.stderr); }
assert.equal(rd(`${P}/m1.jsonl`), line(1) + line(2)); assert.equal(rd(`${P}/m2.jsonl`), short(line(1)) + line(2) + line(3)); ok('move: the longer version of each chat wins');
assert.equal(rd(`${P}/m3.jsonl`), line(1)); assert.equal(rd(`${P}/m3/subagents/agent-9.jsonl`), line(9)); assert.equal(rd(`${M}/file-history/m3/f@v1`), 'v1'); assert.equal(rd(`${P}/memory/note.md`), 'note'); ok('move: chats, subagent logs, history and memory come along');
assert.equal(rd(`${P}/m4.jsonl`), line(1) + line('x')); assert.equal(rd(`${P}/memory/MEMORY.md`), 'main'); assert.equal(rd(`${B}/duo/projects/p/m4.jsonl`), line(1) + line('y')); assert.match(rd(`${st}/helper.log`), /two versions.*m4/); ok('move: two different versions, main kept, other in the backup');
assert.ok(!fs.existsSync(`${P}/gone.jsonl`) && !fs.existsSync(`${P}/gone`)); ok('move: chats deleted in the main app stay deleted');
assert.equal(rd(`${B}/main/projects/p/m2.jsonl`), short(line(1))); assert.ok(!fs.existsSync(O) && !fs.existsSync(`${st}/state.json`)); assert.ok(fs.existsSync(`${M}/skills/s/SKILL.md`) && !fs.existsSync(`${B}/duo/skills`)); ok('move: both folders backed up, linked skills untouched');
assert.deepEqual(fs.readdirSync(`${M}/sessions`), ['2.json']); ok('move: old running records cleared');
fs.rmSync(T, { recursive: true, force: true }); console.log('all passed');
