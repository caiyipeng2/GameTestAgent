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
  coins:'200',battleIncome:'100',levels,quotes:{attack:'100',speed:'60',income:'50'},affordable:{attack:true,speed:true,income:true},
  killed:20,total:100,elapsed:90,remaining:90};
const first = {...start,battle:'new',level:1,running:1,threshold:16,pending:'0',wallet:'230',coins:'0',
  rebirth:false,killed:0,total:30,elapsed:0,remaining:180,battleIncome:'0'};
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
  const upgraded = {...start,levels:{...levels,attack:1},coins:'125',battleIncome:'125',killed:22,elapsed:94,remaining:86};
  return [frame(1,start,'主线',['升级攻击','转生']),frame(2,upgraded),
    frame(3,upgraded,'转生',['重生']),frame(4,{...upgraded,free:true},'转生确认',['免费转生']),
    frame(5,{mode:'unknown',phase:'loading'},'切场',[]),frame(6,first),
    frame(7,{...first,coins:'120',killed:6,elapsed:10,remaining:170},'主线',['升级攻击']),
    frame(8,{...first,coins:'20',killed:6,elapsed:12,remaining:168,levels:{...levels,attack:1}}),
    frame(9,{...first,level:2,running:2,battle:'next',coins:'540',levels:{...levels,attack:1}})];
}
function simulate(t,frames,alter=()=>{},options) {
  const cycle = createCycle(profile,options);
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
  return {run,trace,calls,folder};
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

test('新周目已升过金币，5/30、52 金币且攻击/攻速各需 50 时继续升级输出',()=>{
  const cycle=policy();
  Object.assign(cycle.progress,{resets:1,afterUpgrades:1,resetRequested:true});
  const agent=createAgent({profile:cycle.profile});
  const state={...first,coins:'52',levels:{...levels,income:1},quotes:{attack:'50',speed:'50',income:'69'},
    affordable:{attack:true,speed:true,income:false},killed:5,elapsed:19.434,remaining:160.566};
  const result=agent.observe({seq:14,...frame(14,state)});
  assert.ok(['升级攻击','升级攻速'].includes(result.action.label),result.why);
  const faster={...state,coins:'140',levels:{attack:1,speed:0,income:1},quotes:{attack:'69',speed:'50',income:'69'}};
  assert.equal(agent.observe({seq:15,...frame(15,faster)}).action.label,'升级攻速');
});

test('能转生但仍顺利推进时不再空等；升级机会不被固定观察时长挡住',()=>{
  const cycle=policy();
  Object.assign(cycle.progress,{beforeUpgrades:1,observedSeconds:20});
  const agent=createAgent({profile:cycle.profile});
  const state={...start,killed:70,elapsed:90,remaining:90,coins:'110'};
  assert.equal(agent.observe({seq:1,...frame(1,state)}).action.kind,'upgrade');
  cycle.progress.observedSeconds=50;
  assert.equal(agent.observe({seq:2,...frame(2,state)}).action.kind,'upgrade');
});

test('只剩金币收益可买时也继续升级；不足、禁用、临近切场或被挡仍等待',()=>{
  const cycle=policy();
  Object.assign(cycle.progress,{resets:1,afterUpgrades:2});
  const agent=createAgent({profile:cycle.profile});
  const s={...first,coins:'50',killed:6,elapsed:15,remaining:165};
  assert.equal(agent.observe({seq:1,...frame(1,s)}).action.label,'升级金币获取');
  let seq=1;
  for(const patch of [{coins:'49'},{remaining:3},{killed:29},{phase:'settling'},{affordable:{income:false}}]) {
    const input=frame(++seq,{...s,...patch});
    assert.equal(agent.observe({...input,seq}).action.type,'wait');
  }
  const input=frame(++seq,s); input.visible.blocked=true;
  assert.equal(agent.observe({...input,seq}).action.type,'wait');
});

test('限次升级和多周目必须单独显式授权，默认只读且不能扩大原单轮权限',()=>{
  const parse=(...args)=>parseOptions(['--idle-root','x',...args]);
  assert.equal(parse('--upgrades','3').upgrades,3);
  assert.equal(parse('--upgrades','3').rounds,0);
  assert.equal(parse('--cycles','2').rounds,2);
  assert.equal(parse('--cycle').rounds,1);
  assert.equal(parse().rounds,0);
  for(const args of [['--cycles','4'],['--cycles','-1'],['--upgrades','0'],['--upgrades','41'],['--cycles','2','--cycle'],
    ['--upgrades','2','--cycles','2'],['--upgrades','2','--samples','1'],['--upgrades','2','--settings-check']]) assert.throws(()=>parse(...args));
});

test('只升级：即使满足转生条件也连续重算报价，确认第二次扣款后立即停止',async t=>{
  const base={...start,coins:'200',killed:70,elapsed:80,remaining:100};
  const second={...base,coins:'100',levels:{...levels,attack:1},quotes:{...base.quotes,attack:'138'}};
  const third={...second,coins:'40',levels:{...levels,attack:1,speed:1}};
  const sim=simulate(t,[frame(1,base,'主线',['升级攻击','转生']),frame(2,second),frame(3,third)],(cmd,r)=>{
    if(cmd.label==='升级攻速') Object.assign(r,{beforeLevel:0,afterLevel:1,beforeCoins:'100',afterCoins:'40'});
  },{rounds:0,upgrades:2});
  const result=await sim.run();
  assert.deepEqual(sim.calls,['升级攻击','升级攻速']);
  assert.equal(result.cycle.resets,0);
  assert.equal(result.checks.consistent,4);
  assert.equal(sim.trace().at(-1).action.type,'wait');
});

test('显式双轮从零推回门槛，两个周目均确认新实例、扣费及通关，绝不第三次确认',async t=>{
  const list=sequence();
  list.at(-1).state.coins='0';
  let n=10;
  for(let level=3;level<=17;level++) list.push(frame(n++,{...first,level,running:level,battle:`b${level}`,coins:'0',levels:{...levels,attack:1}}));
  const higher={...start,battle:'b18',pending:'316',wallet:'230',levels:{...levels,attack:1}};
  list.push(frame(n++,higher),frame(n++,higher,'转生',['重生']),frame(n++,{...higher,free:true},'转生确认',['免费转生']));
  for(const sample of sequence().slice(5)) list.push(frame(n++,{...sample.state,battle:'again-'+sample.state.battle,wallet:'862'},'主线',sample.visible.controls.map(c=>c.label)));
  const sim=simulate(t,list,undefined,{rounds:2});
  const result=await sim.run();
  assert.equal(result.cycle.resets,2);
  assert.equal(result.cycle.roundsCompleted,2);
  assert.equal(sim.calls.filter(c=>c==='免费转生').length,2);
});

test('同一场倒计时仍走却长期没有击杀时，保存疑点及证据帧而非自动重试',async t=>{
  const base={...first,coins:'0',killed:2};
  const sim=simulate(t,[0,10,20,31].map((dt,i)=>frame(i+1,{...base,elapsed:dt+10,remaining:170-dt})),undefined,{upgrades:1,rounds:0});
  await assert.rejects(sim.run(),/击杀/);
  assert.equal(sim.calls.length,0);
  const incident=JSON.parse(readFileSync(join(sim.folder,'anomalies.jsonl'),'utf8').trim());
  assert.equal(incident.rule,'no-kills');
  assert.equal(incident.image,'4.png');
  assert.equal(incident.fromImage,'1.png');
});

test('未完成战斗不得沉淀效率；同关完整战斗优先探索不同路线，再利用较快的路线', async t=>{
  const {createTrials} = await import('../games/idle-trials.mjs');
  const trials=createTrials('build1');
  const state={...first,level:1,running:1,killed:0,total:30,elapsed:0,remaining:180};
  const run=(id,elapsed,expected)=>{
    const begin={...state,battle:id};
    assert.equal(trials.enter(begin),expected);
    trials.confirmUpgrade(expected);
    trials.observe({...begin,killed:30,completed:true,elapsed,remaining:180-elapsed});
    trials.finish({...begin,level:2,running:2,battle:id+'-next'});
  };
  run('one',110,'attack');
  run('two',75,'speed');
  const history=trials.snapshot();
  assert.equal(history.samples.length,2);
  assert.equal(createTrials('build1',history).enter({...state,battle:'three'}),'speed');
  assert.equal(createTrials('build1',history).enter({...state,level:2,running:2}),'attack');
  assert.throws(()=>createTrials('build2',history),/版本/);
  const late=createTrials('build1');
  late.enter({...state,elapsed:30,killed:8});
  late.confirmUpgrade('attack');
  late.observe({...state,elapsed:70,killed:30,completed:true});
  late.finish({...state,level:2,running:2,battle:'other'});
  assert.equal(late.snapshot().samples.length,0);
});

test('同版本上一局的完整记录改变实跑升级选择；失败、串版本或未授权不导入',async t=>{
  const {createTrials,loadTrials}=await import('../games/idle-trials.mjs');
  assert.equal(typeof loadTrials,'function');
  const dir=mkdtempSync(fileURLToPath(new URL('./training-',import.meta.url)));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const run='12345678-1234-1234-1234-123456789abc';
  mkdirSync(join(dir,run));
  const base={...first,coins:'150',quotes:{attack:'50',speed:'50',income:'69'}};
  const trials=createTrials('v1');
  trials.enter(base);
  trials.confirmUpgrade('attack');
  trials.observe({...base,completed:true,killed:30,elapsed:103});
  trials.finish({...base,battle:'other',level:2,running:2});
  const report={ok:true,run,mode:'B',source:'unity-play',learning:trials.snapshot()};
  const save=data=>writeFileSync(join(dir,run,'summary.json'),JSON.stringify(data));
  save(report);
  const history=loadTrials(dir,run,'v1');
  const after={...base,coins:'100',levels:{...levels,speed:1},elapsed:3,killed:1};
  const sim=simulate(t,[frame(1,base),frame(2,after)],(cmd,r)=>{
    if(cmd.label==='升级攻速') Object.assign(r,{beforeLevel:0,afterLevel:1,beforeCoins:'150',afterCoins:'100'});
  },{rounds:0,upgrades:1,scope:'v1',history});
  await sim.run();
  assert.deepEqual(sim.calls,['升级攻速']);
  assert.throws(()=>loadTrials(dir,run,'v2'),/版本/);
  assert.throws(()=>loadTrials(dir,'../x','v1'));
  save({...report,ok:false});
  assert.throws(()=>loadTrials(dir,run,'v1'));
  const parse=(...args)=>parseOptions(['--idle-root','x',...args]);
  assert.throws(()=>parse('--learn-from',run));
  assert.equal(parse('--upgrades','1','--learn-from',run).learnFrom,run);
});

test('升级同帧扣款正常，但回读余额与独立击杀收入对不上时留证停止',async t=>{
  const list=sequence();
  list[0].state={...list[0].state,battleIncome:'100'};
  list[1].state={...list[1].state,battleIncome:'120'};
  const sim=simulate(t,list,undefined,{rounds:0,upgrades:1});
  await assert.rejects(sim.run(),/对账/);
  assert.equal(sim.calls.length,1);
  assert.match(readFileSync(join(sim.folder,'anomalies.jsonl'),'utf8'),/coins/);
});

test('持续伤害高血量敌人不是停滞；游戏时钟冻结也能独立发现',async t=>{
  const frames=[0,15,31].map((dt,i)=>frame(i+1,{...first,killed:2,elapsed:10+dt,remaining:170-dt,enemyHp:{5:0.9-0.1*i}}));
  const damage=simulate(t,frames,undefined,{rounds:0,upgrades:1});
  await assert.rejects(damage.run(),/样本耗尽/);
  assert.equal(existsSync(join(damage.folder,'anomalies.jsonl')),false);
  const frozen=simulate(t,[frame(1,first),frame(17,first)],undefined,{rounds:0,upgrades:1});
  await assert.rejects(frozen.run(),/冻结/);
  assert.match(readFileSync(join(frozen.folder,'anomalies.jsonl'),'utf8'),/clock-frozen/);
});

test('多轮不共用旧的40次上限，单轮和限次模式不扩大预算',async t=>{
  const list=()=>Array.from({length:42},(_,i)=>frame(i+1,{...first,coins:String(5000-100*i),
    killed:Math.floor(i/2),elapsed:i*2,remaining:180-i*2,levels:{...levels,attack:i}},'主线',['升级攻击']));
  const receipt=(cmd,r)=>Object.assign(r,{beforeLevel:cmd.beforeLevel,afterLevel:cmd.beforeLevel+1});
  const multi=simulate(t,list(),receipt,{rounds:2});
  await assert.rejects(multi.run(),/样本耗尽/);
  assert.ok(multi.calls.length>40);
  const single=simulate(t,list(),receipt,{rounds:1});
  await assert.rejects(single.run(),/授权|上限/);
  assert.equal(single.calls.length,40);
});

test('到达运行时限仍须校验已派发的最后一笔扣款，不得继续派发',async t=>{
  let now=0;
  const sim=simulate(t,sequence().slice(0,2),()=>{now=1e7;},{rounds:0,upgrades:1,now:()=>now});
  assert.equal((await sim.run()).checks.consistent,2);
  assert.equal(sim.calls.length,1);
  now=0;
  const unfinished=simulate(t,sequence().slice(0,2),()=>{now=1e7;},{rounds:0,upgrades:2,now:()=>now});
  await assert.rejects(unfinished.run(),/时间上限/);
  assert.equal(unfinished.calls.length,1);
  assert.equal(unfinished.trace().at(-1).checks.length,2);
});

test('只有小数报价可用时保留原价派发，扣款按整金币核对',async t=>{
  const state={...first,coins:'96',levels:{...levels,attack:2},quotes:{attack:'95.2'},elapsed:20,killed:5,remaining:160};
  const after={...state,coins:'0',levels:{...levels,attack:3}};
  const sim=simulate(t,[frame(1,state,'主线',['升级攻击']),frame(2,after)],(cmd,r)=>{
    assert.equal(cmd.price,'95.2');
    Object.assign(r,{beforeCoins:'96',afterCoins:'0',beforeLevel:2,afterLevel:3});
  },{rounds:0,upgrades:1});
  assert.equal((await sim.run()).checks.consistent,2);
  assert.deepEqual(sim.calls,['升级攻击']);
});

test('同关重开和旧关卡残留不能算完成，拒绝第二次转生', async t=>{
  const list=sequence();
  list[8].state={...list[7].state,battle:'retry'};
  const sim=simulate(t,list);
  await assert.rejects(sim.run(),/样本耗尽/);
  assert.equal(sim.calls.filter(c=>c==='免费转生').length,1);
});
