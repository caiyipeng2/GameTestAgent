import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {createAgent} from '../core/agent.mjs';

import * as api from '../live/session.mjs';
import {spawnSync} from 'node:child_process';

const entry = fileURLToPath(new URL('../live.mjs', import.meta.url));
test('实时命令声明只读默认值，遇到错误项目路径不会启动编辑器', () => {
  const run = (...args) => spawnSync(process.execPath,[entry,...args],{encoding:'utf8',windowsHide:true});
  assert.ok(existsSync(entry),'需要真实游戏 CLI');
  const help = run('--help');
  assert.equal(help.status,0);
  assert.match(help.stdout,/只读/);
  const bad = run('--idle-root',fileURLToPath(new URL('.',import.meta.url)));
  assert.notEqual(bad.status,0);
  assert.match(bad.stderr,/upe.mjs/);
});

test('编辑器失败时保留原因与请求号，不能把 running 当成功', async () => {
  const url = new URL('../live/unity.mjs',import.meta.url);
  assert.ok(existsSync(url),'需要编辑器传输层');
  const {execValue} = await import(url);
  const result = obj => ({stdout:JSON.stringify(obj),status:0});
  assert.deepEqual(execValue(result({ok:true,status:'completed',value:{frame:21}})),{frame:21});
  assert.throws(()=>execValue(result({ok:true,status:'running',requestId:'req-1'})),/req-1/);
  assert.throws(()=>execValue(result({ok:false,status:'unobservable',hint:'看不到实例'})),/看不到实例/);
  assert.throws(()=>execValue({status:1,stdout:'not-json'}),/响应/);
});
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
function snapshot(frame, settings = false, changes = {}) {
  const label = settings ? '关闭设置' : '设置';
  return {frame, seconds:frame/60, width:1, height:1, session:123, image:`${frame}.png`,
    visible:{screen:settings ? '设置' : '主线', blocked:false, controls:[{label,kind:settings?'back':'view',enabled:true,covered:false}]},
    targets:[{label,id:settings?10:5}], state:{battle:'B',level:3,mode:'mainline',phase:'active',coins:'800'}, ...changes};
}
function setup(t, list, send) {
  assert.equal(typeof api.runSession,'function','需要实时执行器');
  const folder = mkdtempSync(fileURLToPath(new URL('./run-',import.meta.url)));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  const calls = [];
  const driver = {
    capture() {
      const item = list.shift();
      if (!item) throw new Error('无新帧');
      if (item.image && !item.missing) writeFileSync(join(folder,item.image),png);
      return item;
    },
    press(action) {calls.push(action); return send ? send(action) : {sent:true,frame:action.frame+1};}
  };
  const run = (settingsCheck=false,samples=2) => api.runSession({driver,folder,agent:createAgent({profile:{goal:'测试',rules:[]}}),settingsCheck,samples});
  const read = name => readFileSync(join(folder,name),'utf8').trim().split('\n').map(JSON.parse);
  return {run,read,calls};
}

test('只读采样不执行任何建议，并产出可交给原型回放的帧', async t => {
  const sim = setup(t,[snapshot(1),snapshot(2)]);
  const result = await sim.run();
  assert.equal(result.frames,2);
  assert.equal(sim.calls.length,0);
  const rows = sim.read('observations.jsonl');
  assert.equal(rows[1].state.coins,'800');
  assert.equal(rows[1].seq,2);
  assert.equal(rows[1].last,undefined);
  assert.equal(sim.read('trace.jsonl')[0].action.label,'设置');
});

test('只在确认设置窗口实际出现及消失后写成功回执，延迟显示不重复点击', async t => {
  const sim = setup(t,[snapshot(10),snapshot(12),snapshot(20,true),snapshot(22,true),snapshot(30)]);
  const result = await sim.run(true);
  assert.deepEqual(sim.calls.map(c => [c.label,c.id]),[['设置',5],['关闭设置',10]]);
  assert.equal(result.applied,2);
  assert.deepEqual(sim.read('observations.jsonl').slice(1).map(x=>x.last.label),['设置','关闭设置']);
  assert.equal(sim.read('trace.jsonl').at(-1).observation.visible.screen,'主线');
});

test('拒绝遮挡、禁用、重复目标、场景切换或已有弹窗，避免误操作', async t => {
  for (const edit of [s=>s.visible.blocked=true, s=>s.visible.controls[0].covered=true,
    s=>s.visible.controls[0].enabled=false,s=>s.targets.push({...s.targets[0]}),
    s=>s.state.phase='loading',s=>s.visible.screen='设置',s=>s.visible.controls[0].label='购买']) {
    const start = snapshot(2);
    edit(start);
    const sim = setup(t,[start]);
    await assert.rejects(sim.run(true),/设置|操作/);
    assert.equal(sim.calls.length,0);
  }
});

test('状态改变或通道丢失不重发，不生成虚假点击经验', async t => {
  for (const sent of [()=>{throw new Error('通道中断');},()=>({sent:false,reason:'已遮挡'}),()=>({sent:true,frame:2})]) {
    const sim = setup(t,[snapshot(1),snapshot(3,true,{session:124})],sent);
    await assert.rejects(sim.run(true),/通道|遮挡|实例/);
    assert.equal(sim.calls.length,1);
    assert.equal(sim.read('observations.jsonl').length,1);
  }
});

test('重复帧不能伪装成实时推进；拒绝损坏、截断或尺寸不匹配的截图',async t=>{
  const sim=setup(t,[snapshot(10),snapshot(10)]);
  await assert.rejects(sim.run(),/帧/);
  assert.equal(api.isFramePng(png,1,1),true);
  assert.equal(api.isFramePng(png,2,1),false);
  assert.equal(api.isFramePng(png.subarray(0,-5),1,1),false);
  assert.equal(api.isFramePng(Buffer.alloc(50),1,1),false);
});

test('跨战斗、非主线、结算帧不算点击成功，也不继续发出关闭操作', async t => {
  for (const patch of [{battle:'other'},{mode:'boss'},{phase:'settling'}]) {
    const after = snapshot(20,true);
    Object.assign(after.state,patch);
    const sim = setup(t,[snapshot(10),after,snapshot(30)]);
    await assert.rejects(sim.run(true),/战斗/);
    assert.equal(sim.calls.length,1);
    assert.equal(sim.read('observations.jsonl').length,1);
  }
});

test('点击确认期间同帧只重读，帧号回退则停止', async t => {
  const sim = setup(t,[snapshot(10), snapshot(10,false,{image:'11.png'}), snapshot(20,true), snapshot(30)]);
  assert.equal((await sim.run(true)).applied,2);
  assert.equal(sim.calls.length,2);
  const reset = setup(t,[snapshot(10),snapshot(2,true)]);
  await assert.rejects(reset.run(true),/帧/);
  assert.equal(reset.calls.length,1);
});

test('截图缺失、复用和内部损坏均不能验收', async t => {
  const corrupt = Buffer.from(png);
  corrupt[43] ^= 1;
  assert.equal(api.isFramePng(corrupt,1,1),false);
  for (const change of [{image:undefined},{image:'1.png'},{missing:true}]) {
    const sim=setup(t,[snapshot(1),snapshot(2,false,change)]);
    await assert.rejects(sim.run(),/截图/);
  }
});

test('仅显式选择才允许可逆设置检查，禁止未知操作和无界采样',()=>{
  assert.equal(typeof api.parseOptions,'function','需要实时命令入口');
  assert.equal(api.parseOptions(['--idle-root','game']).settingsCheck,false);
  assert.equal(api.parseOptions(['--idle-root','game','--settings-check']).settingsCheck,true);
  for(const args of [['--pay'],['--samples','0'],['--samples','1.5'],['--samples','2000'],['--mode','A']]) {
    assert.throws(()=>api.parseOptions(['--idle-root','game',...args]));
  }
});
