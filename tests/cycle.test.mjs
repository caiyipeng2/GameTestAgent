import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {createAgent} from '../core/agent.mjs';
import {idleProfile} from '../games/idle-gunner.mjs';
import {createCycle} from '../games/idle-cycle.mjs';
import {runSession,parseOptions} from '../live/session.mjs';

const profile = idleProfile({
  tbsystemstatus:[{ID:801,SystemCfgString:'20',Param0:[[10]]}],
  tbreincarnationconst:[{UnlockLevelId:6,ResetOnReincarnate:true,ResetTargets:15,FreeMultiplier:1}],
  tbreincarnationlevelbonus:[{Id:1,ReincarnationBonus:5}],
  tbstagecurve:[{StageIndex:11,ReincarnationBonus:316}],
  tbattributeupgrade:[1,2,3].map(AttributeType=>({AttributeType,MaxLv:10000}))
});

test('备份与磁盘存档一致且不覆盖历史文件，源文件缺失时拒绝运行',t=>{
  const folder = mkdtempSync(fileURLToPath(new URL('./save-',import.meta.url)));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  const cycle = createCycle(profile);
  assert.throws(()=>cycle.backup(folder,folder));
  assert.equal(existsSync(join(folder,'PlayerData.before.bin')),false);
  mkdirSync(join(folder,'Library'));
  writeFileSync(join(folder,'Library','PlayerData.bin'),'first');
  cycle.backup(folder,folder);
  writeFileSync(join(folder,'Library','PlayerData.bin'),'second');
  assert.throws(()=>cycle.backup(folder,folder));
  assert.equal(readFileSync(join(folder,'PlayerData.before.bin'),'utf8'),'first');
});
const levels = {attack:0,speed:0,income:0};
const start = {battle:'old',mode:'mainline',phase:'active',level:18,running:18,highest:17,threshold:17,
  pending:'100',wallet:'30',bonusFactor:2,freeMultiplier:1,resetMask:15,unlocked:true,rebirth:true,
  coins:'200',levels,quotes:{attack:'100',speed:'60',income:'50'},affordable:{attack:true,speed:true,income:true},
  killed:20,total:100,elapsed:90,remaining:90};
const first = {...start,battle:'new',level:1,running:1,threshold:16,pending:'0',wallet:'230',coins:'0',
  rebirth:false,killed:0,total:30,elapsed:0,remaining:180};
const kinds = {'升级攻击':'upgrade','升级攻速':'upgrade','升级金币获取':'upgrade','转生':'view','重生':'view','免费转生':'free-reset'};
function frame(n,state,screen='主线',labels=['升级攻击','升级攻速','升级金币获取','转生']) {
  return {frame:n*100,seconds:n*2,session:1,image:`${n}.png`,width:1,height:1,state,
    visible:{screen,blocked:false,controls:labels.map(label=>({label,kind:kinds[label]??'view',enabled:true,covered:false}))},
    targets:labels.map((label,id)=>({label,id:id+10}))};
}
function policy() {
  return createCycle(profile);
}
function sequence() {
  const upgraded = {...start,levels:{...levels,attack:1},coins:'125',killed:22,elapsed:94,remaining:86};
  return [frame(1,start,'主线',['升级攻击','转生']),frame(2,upgraded),
    frame(3,upgraded,'转生',['重生']),frame(4,{...upgraded,free:true},'转生确认',['免费转生']),
    frame(5,{mode:'unknown',phase:'loading'},'切场',[]),frame(6,first),
    frame(7,{...first,coins:'120',killed:6,elapsed:10,remaining:170},'主线',['升级攻击']),
    frame(8,{...first,coins:'20',killed:6,elapsed:12,remaining:168,levels:{...levels,attack:1}}),
    frame(9,{...first,level:2,running:2,battle:'next',coins:'540',levels:{...levels,attack:1}})];
}
function simulate(t,frames,alter=()=>{}) {
  const cycle = policy();
  const folder=mkdtempSync(fileURLToPath(new URL('./journey-',import.meta.url)));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  let current;
  const calls=[];
  const driver={capture(){
    current=frames.shift();
    if(!current) throw new Error('样本耗尽');
    writeFileSync(join(folder,current.image),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'));
    return current;
  },press(cmd){
    calls.push(cmd.label);
    const result={sent:true,frame:current.frame+1,id:cmd.id};
    if(cmd.label==='升级攻击') Object.assign(result,{beforeCoins:current.state.coins,afterCoins:String(BigInt(current.state.coins)-100n),beforeLevel:0,afterLevel:1});
    alter(cmd,result);
    return result;
  }};
  const run=()=>runSession({cycle,folder,agent:createAgent({profile:cycle.profile}),driver});
  const trace=()=>readFileSync(join(folder,'trace.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
  return {run,trace,calls};
}

test('只有显式单轮授权启用养成，不允许和只读采样、设置检查混用',()=>{
  assert.equal(parseOptions(['--idle-root','x','--cycle']).cycle,true);
  for(const extra of [['--settings-check'],['--samples','2'],['--cycle']]) {
    assert.throws(()=>parseOptions(['--idle-root','x','--cycle',...extra]));
  }
});

test('卡关选择负担得起的输出，条件不够不转生，不建议购买',()=>{
  const agent = createAgent({profile:policy().profile});
  const input=frame(1,{...start,coins:'75',highest:5,unlocked:false},'主线',['购买','升级攻击','升级攻速','升级金币获取','转生']);
  assert.equal(agent.observe({...input,seq:1}).action.label,'升级攻速');
  const poor=frame(2,{...start,coins:'0',unlocked:false,pending:'0'});
  assert.equal(agent.observe({...poor,seq:2}).action.type,'wait');
});

test('确认只转生一次；切场等待，单次扣款考虑并发收入，新周目另有升级与通关证据', async t=>{
  const sim=simulate(t,sequence());
  const result=await sim.run();
  assert.deepEqual(sim.calls,['升级攻击','转生','重生','免费转生','升级攻击']);
  assert.equal(result.cycle.resets,1);
  assert.equal(result.cycle.cleared,1);
  assert.equal(result.cycle.afterUpgrades,1);
  assert.equal(result.checks.suspect,0);
  assert.equal(sim.trace()[1].checks.find(c=>c.rule==='coins').expected,'125');
  assert.equal(sim.trace().find(x=>x.observation.state.resetSettled).checks.find(c=>c.rule==='wallet').actual,'230');
});

test('缺少免费证明、模式错误或结算条件变化时不派发确认', async t=>{
  for (const patch of [{free:false},{free:undefined},{pending:'0'},{freeMultiplier:3},{resetMask:0}]) {
    const list=sequence(); Object.assign(list[3].state,patch);
    const sim=simulate(t,list);
    await assert.rejects(sim.run());
    assert.equal(sim.calls.includes('免费转生'),false);
  }
});

test('重复扣款、升级未生效、转生奖励错误都停止，不重发', async t=>{
  for (const key of ['afterCoins','afterLevel','wallet']) {
    const list=sequence();
    if (key==='wallet') list[5].state={...first,wallet:'231'};
    const sim=simulate(t,list,(cmd,result)=>{if(key!=='wallet')result[key]=0;});
    await assert.rejects(sim.run(),/升级|转生|对账/);
    assert.equal(sim.calls.length,key==='wallet'?4:1);
  }
});

test('新周目先发生击杀时，金币余额须与独立的本局产出相等',async t=>{
  const good=sequence();
  good[5].state={...first,killed:1,battleIncome:'20',coins:'20'};
  assert.equal((await simulate(t,good).run()).checks.suspect,0);
  const bad=sequence();
  bad[5].state={...first,killed:1,battleIncome:'20',coins:'21'};
  await assert.rejects(simulate(t,bad).run(),/对账/);
});

test('同关重开和旧关卡残留不能算完成，拒绝第二次转生', async t=>{
  const list=sequence();
  list[8].state={...list[7].state,battle:'retry'};
  const sim=simulate(t,list);
  await assert.rejects(sim.run(),/样本耗尽/);
  assert.equal(sim.calls.filter(c=>c==='免费转生').length,1);
});
