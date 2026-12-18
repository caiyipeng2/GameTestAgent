import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgent } from '../core/agent.mjs';
import { idleProfile, loadIdle } from '../games/idle-gunner.mjs';
const tables = {
  tbsystemstatus: [{ID:801, SystemCfgString:'20', Param0:[[10]]}],
  tbreincarnationconst:[{UnlockLevelId:6, ResetOnReincarnate:true, ResetTargets:15, FreeMultiplier:1}],
  tbreincarnationlevelbonus:[{Id:9, ReincarnationBonus:45},{Id:10, ReincarnationBonus:50},{Id:11, ReincarnationBonus:55}],
  tbstagecurve:[{StageIndex:10, ReincarnationBonus:0},{StageIndex:11, ReincarnationBonus:316}],
  tbattributeupgrade:[{AttributeType:1, MaxLv:100}, {AttributeType:2, MaxLv:100}, {AttributeType:3, MaxLv:100}]
};
function pack(data = tables) {
  assert.equal(typeof idleProfile, 'function', '缺少外置 Idle_Gunner 知识包');
  return idleProfile(data);
}
const ctrl = (label, kind = 'view') => ({label,kind,enabled:true});
const reset = ctrl('免费转生','free-reset');
const attack = ctrl('升级攻击','upgrade');
const levels = {attack:0, speed:0, income:0};
function snapshot(seq, state, controls = [ctrl('转生')], last) {
  return {seq,visible:{screen:'主线',controls},state:{mode:'mainline',phase:'active',battle:'run1',...state},last};
}
const first = {level:11,highest:10,pending:275,threshold:10,coins:'1000',wallet:30,levels:{...levels,attack:4}};
const next = {level:1,highest:10,pending:0,threshold:9,coins:'0',wallet:305,levels,battle:'run2',resetSettled:true};
const done = label => ({seq:1,label,status:'applied'});
function pair(before, after, action, changed = {}) {
  const agent = createAgent({profile:pack()});
  agent.observe(snapshot(1,before,[action]));
  return agent.observe(snapshot(2,{...after,...changed},[],done(action.label))).checks;
}

test('入口、重生、免费确认是三道条件，改配置后不沿用旧门槛', () => {
  const p = pack();
  const decide = (s, profile = p) => createAgent({profile}).observe(snapshot(1,s,[reset,ctrl('转生')]));
  assert.equal(decide({...first,highest:9}).action.type,'wait');
  assert.equal(decide({...first,level:6}).action.type,'wait');
  assert.equal(decide({...first,level:7,pending:0}).action.type,'wait');
  assert.equal(decide(first).action.label,'免费转生');
  assert.equal(decide(first).action.requiresApproval,true);
  assert.equal(decide({...first,mode:'boss'}).action.type,'wait');
  assert.equal(decide({...first,phase:'loading'}).action.type,'wait');
  const changed = structuredClone(tables);
  changed.tbsystemstatus[0].Param0 = [[12]];
  assert.equal(decide(first,pack(changed)).action.type,'wait');
  changed.tbsystemstatus[0].SystemCfgString = '1';
  assert.throws(() => pack(changed), /801/);
});

test('只在跨过阈值时预测暂存币，正值曲线优先、零值保留基础表', () => {
  const p = pack();
  assert.equal(p.bonus(9,9),0);
  assert.equal(p.bonus(10,9),50);
  assert.equal(p.bonus(11,10),316);
  assert.equal(p.bonus(12,11),316);
  const agent = createAgent({profile:p});
  agent.observe(snapshot(1,{...next,level:10}));
  const result = agent.observe(snapshot(2,{...first,cleared:10,pending:0}));
  assert.ok(result.checks.some(c => c.rule === 'pending' && c.status === 'suspect' && c.expected === '50'));
});

test('按实时报价和余额选择升级，卡关偏向攻击而非固定点击', () => {
  const choose = state => createAgent({profile:pack()}).observe(snapshot(1,{
    ...first,highest:3,level:4,pending:0,levels,quotes:{attack:'120',income:'50'},...state
  }, [ctrl('升级金币获取','upgrade'),attack])).action;
  assert.equal(choose({stalled:true}).label,'升级攻击');
  assert.equal(choose({stalled:true,coins:'60'}).label,'升级金币获取');
  assert.equal(choose({coins:'49'}).type,'wait');
  assert.equal(choose({coins:'1e500', quotes:{attack:'2e500'}}).type,'wait');
  assert.equal(choose({coins:'2e500', quotes:{attack:'2e500'}}).label,'升级攻击');
});

test('小数报价按背包成本向上取整，余额和流水仍须为精确整数', () => {
  for (const price of ['95.2','9.52e1',95.2]) {
    const before = {...first,level:3,highest:2,pending:0,coins:'96',quotes:{attack:price}};
    const choose = coins => createAgent({profile:pack()}).observe(snapshot(1,{...before,coins},[attack])).action;
    assert.equal(choose('95').type,'wait');
    assert.equal(choose('96').label,'升级攻击');
    const after = {...before,coins:'0',levels:{...levels,attack:5},otherCoinDelta:'0'};
    assert.equal(pair(before,after,attack).find(c=>c.rule==='coins').status,'consistent');
    assert.equal(pair(before,after,attack,{coins:'1'}).find(c=>c.rule==='coins').status,'suspect');
    assert.equal(pair(before,after,attack,{coins:'0.8'}).find(c=>c.rule==='coins').status,'inconclusive');
  }
});

test('金币流水精确核对：并发收入、缺失流水和重复扣款分开处理', () => {
  const before = {...first,coins:'100000000000000000001',quotes:{attack:'100'}};
  const after = {...first,coins:'99999999999999999961',levels:{...levels,attack:5},otherCoinDelta:'60'};
  const status = change => pair(before,after,attack,change).find(c => c.rule === 'coins').status;
  assert.equal(status({}),'consistent');
  assert.equal(status({otherCoinDelta:undefined}),'inconclusive');
  assert.equal(status({coins:'99999999999999999861'}),'suspect');
  assert.equal(status({battle:'run2'}),'inconclusive');
  assert.equal(status({coins:9007199254740992}),'inconclusive');
});

test('转生对账只接受结算证据，分别验证新实例、关卡、阈值、资源和普通养成', () => {
  const before = {...first, bonusFactor:1};
  const checks = pair(before,next,reset);
  for (const rule of ['level','highest','threshold','coins','pending','wallet','levels','battle']) {
    assert.equal(checks.find(c => c.rule === rule)?.status,'consistent',rule);
  }
  const broken = pair(before,next,reset,{threshold:10,battle:'run1',wallet:30});
  assert.deepEqual(broken.filter(c => c.status === 'suspect').map(c => c.rule).sort(),['battle','threshold','wallet']);
  assert.equal(pair(first,next,reset).find(c => c.rule === 'wallet').status,'inconclusive');
  const loading = pair(before,next,reset,{phase:'loading',resetSettled:false});
  assert.ok(loading.length && loading.every(c => c.status === 'inconclusive'));
});

test('对比同一输入：B 按玩家目标推进，A 不因内部转生状态改变策略', () => {
  const f = snapshot(1,first,[ctrl('图鉴'),ctrl('转生')]);
  assert.equal(createAgent({profile:pack()}).observe(f).action.label,'转生');
  assert.equal(createAgent({mode:'A'}).observe(f).action.label,'图鉴');
});

test('等待成长时只探索安全支路，拒绝提前进入转生或在结算时误点', () => {
  const agent = createAgent({profile:pack()});
  const controls = [ctrl('转生'), ctrl('重生'), ctrl('图鉴'), ctrl('背包')];
  const state = {...first, level:5, highest:4, pending:0};
  const firstChoice = agent.observe(snapshot(1,state,controls));
  assert.equal(firstChoice.action.label,'图鉴');
  assert.match(firstChoice.why,/10/);
  agent.observe(snapshot(2,{...state, phase:'loading'},[],done('图鉴')));
  assert.equal(agent.observe(snapshot(3,state,controls)).action.label,'背包');
  assert.equal(agent.observe(snapshot(4,{...state, phase:'loading'},controls)).action.type,'wait');
});

test('转生切场跨多帧，使用点击前的余额与新实例首个结算快照核对且只核对一次', () => {
  const agent = createAgent({profile:pack()});
  agent.observe(snapshot(1,{...first,bonusFactor:1},[reset]));
  agent.observe(snapshot(2,{phase:'loading'},[],done('免费转生')));
  const mid = agent.observe(snapshot(3,first,[reset]));
  assert.equal(mid.action.type,'wait');
  const settled = agent.observe(snapshot(4,{...next,wallet:304}));
  assert.equal(settled.checks.find(c => c.rule === 'wallet')?.status,'suspect');
  assert.equal(agent.observe(snapshot(5,next)).checks.length,0);
});

if (process.env.IDLE_ROOT) test('实际导出表：校验双表覆盖和历史门槛', () => {
  const p = loadIdle(process.env.IDLE_ROOT);
  assert.equal(p.info.entry,10);
  assert.equal(p.info.unlock,6);
  assert.equal(p.bonus(10,9),50);
  assert.equal(p.bonus(11,10),316);
  assert.match(p.digest,/^[a-f0-9]{64}$/);
});
