import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, rmSync, readFileSync, writeFileSync, cpSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const home = fileURLToPath(new URL('../',import.meta.url));
const visible = {screen:'港口',controls:['航线','仓库'].map(label=>({label,kind:'view',enabled:true}))};
const frame = {seq:1,visible,state:{material:1,hidden:'DO_NOT_EXPORT'}};
const input = JSON.stringify(frame);
const trace = input + '\n' + JSON.stringify({seq:2,visible:{screen:'航线',controls:[]},last:{seq:1,label:'航线',status:'applied'}});
const a = ['--mode','A','--game','island','--build','1','--input','-'];

function setup(t) {
  assert.ok(existsSync(join(home,'agent.mjs')),'缺少可运行入口');
  const dir = mkdtempSync(join(home,'tests','cli-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  for (const name of ['agent.mjs','core','examples']) cpSync(join(home,name),join(dir,name),{recursive:true});
  const run = (args,stdin=trace) => {
    const result = spawnSync(process.execPath,[join(dir,'agent.mjs'),...args],{input:stdin, encoding:'utf8',windowsHide:true});
    assert.ifError(result.error);
    return result;
  };
  const success = (args,stdin) => {
    const result = run(args,stdin);
    assert.equal(result.status,0,result.stderr);
    return result.stdout.trim().split('\n').map(line=>JSON.parse(line));
  };
  return {dir,run,success};
}

test('无游戏目录也能运行 A；回放证据不留隐藏值，输出只落在工具运行目录', t => {
  const {dir,success} = setup(t);
  const rows = success(a);
  const report = rows.at(-1);
  assert.equal(report.frames,2);
  assert.equal(report.mode,'A');
  const folder = join(dir,'runs','A',report.run);
  const evidence = readFileSync(join(folder,'trace.jsonl'),'utf8');
  assert.ok(!evidence.includes('DO_NOT_EXPORT'));
  assert.ok(!JSON.stringify(rows).includes('DO_NOT_EXPORT'));
  const saved = JSON.parse(readFileSync(join(folder,'summary.json'),'utf8'));
  assert.equal(saved.memory.edges[0].to,'航线');
  assert.equal(saved.memory.edges[0].samples,1);
});

test('A 默认空记忆；只有主动指定同项目版本运行号才能延续探索', t => {
  const {success,run} = setup(t);
  const previous = success(a).at(-1).run;
  assert.equal(success(a,input)[0].action.label,'航线');
  assert.equal(success([...a,'--resume',previous],input)[0].action.label,'仓库');
  for (const other of ['island','1']) {
    const bad = run([...a.map(arg=>arg===other?'other':arg),'--resume',previous]);
    assert.notEqual(bad.status,0);
    assert.match(bad.stderr,/经验/);
  }
  assert.notEqual(run([...a,'--resume','../x']).status,0);
});

test('B 默认使用外部 JSON 先验，A 明确拒绝读取先验，改包后旧经验失效', t => {
  const {dir,run,success} = setup(t);
  const path = join(dir,'pack.json');
  const pack = {goal:'寻找物资',rules:[{when:{material:1},label:'仓库',why:'检查库存'}]};
  writeFileSync(path,JSON.stringify(pack));
  const b = [...a.slice(2),'--profile',path];
  const rows = success(b,input);
  assert.equal(rows[0].mode,'B');
  assert.equal(rows[0].action.label,'仓库');
  assert.match(run([...a,'--profile','non-existent']).stderr,/先验/);
  assert.match(run([...a,'--idle-root','non-existent']).stderr,/先验/);
  writeFileSync(path,JSON.stringify({...pack,goal:'新目标'}));
  assert.match(run([...b,'--resume',rows.at(-1).run]).stderr,/经验/);
});

test('空输入、非法 JSON、错误模式均不能产生成功摘要', t => {
  const {run} = setup(t);
  for (const [args,body] of [[a,''],[a,input+'\n{'],[a.map(x=>x==='A'?'X':x),input]]) {
    const result = run(args,body);
    assert.notEqual(result.status,0);
    assert.doesNotMatch(result.stdout,/"type":"summary"/);
    assert.match(result.stderr,/空|第 2 行|模式/);
  }
});

test('内置 A 样例无需游戏资源或源码，能展示返回后探索新分支', t => {
  const {success} = setup(t);
  const rows = success(['--mode','A','--demo']);
  assert.equal(rows[0].action.label,'图鉴');
  assert.equal(rows[2].action.label,'地图');
  assert.equal(rows.at(-1).source,'demo');
});
