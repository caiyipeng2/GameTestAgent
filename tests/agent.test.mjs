import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgent } from '../core/agent.mjs';

test('禁用或遮挡控件的成功回执不能写入经验', () => {
  for (const property of [{enabled:false}, {covered:true}]) {
    const agent = createAgent({mode:'A'});
    const first = frame(1,'首页',['仓库']);
    Object.assign(first.visible.controls[0],property);
    agent.observe(first);
    assert.throws(() => agent.observe(frame(2,'仓库',[],{last:receipt(1,'仓库')})),/回执/);
    assert.equal(agent.summary().memory.edges.length,0);
  }
});

test('两个受阻入口不能饿死第三个入口', () => {
  const agent = createAgent({mode:'A'});
  const labels = ['图鉴','旅行','仓库'];
  agent.observe(frame(1,'首页',labels));
  agent.observe(frame(2,'首页',labels,{last:receipt(1,'图鉴','blocked')}));
  const third = agent.observe(frame(3,'首页',labels,{last:receipt(2,'旅行','blocked')}));
  assert.equal(third.action.label,'仓库');
});

test('拒绝跨模式、跨版本和无效的历史经验', () => {
  const memory = createAgent({mode:'A',scope:'g1'}).summary().memory;
  assert.throws(() => createAgent({mode:'B',profile:prior,scope:'g1',memory}),/经验/);
  assert.throws(() => createAgent({mode:'A',scope:'g2',memory}),/经验/);
  memory.edges.push({samples:-2});
  assert.throws(() => createAgent({mode:'A',scope:'g1',memory}),/经验/);
});
const view = label => ({label, kind: 'view', enabled: true});
const frame = (seq, screen, labels, other = {}) => ({
  seq, visible: {screen, controls: labels.map(view)}, ...other
});
const receipt = (seq, label, status = 'applied') => ({seq, label, status});
const prior = {goal: '寻找仓库', rules: [{when: {level: 2}, label: '仓库', why: '查看物资'}]};

function session(options) {
  assert.equal(typeof createAgent, 'function', '需要可执行的观察决策入口');
  return createAgent(options);
}

test('默认 B 用外部先验规划；未满足条件时探索而不是强行触发', () => {
  const known = session({profile: prior});
  const input = frame(1, '城镇', ['地图', '仓库'], {state: {level: 2}});
  const decision = known.observe(input);
  assert.equal(decision.action.label, '仓库');
  assert.equal(decision.goal, '寻找仓库');
  assert.equal(session({profile: prior}).observe({...input, state: {level: 1}}).action.label, '地图');
  assert.throws(() => session({}), /先验/);
  assert.throws(() => session({mode: 'C'}), /模式/);
});

test('A 冷启动不接受先验；隐藏状态与控件内部字段不会改变结果或进入轨迹', () => {
  assert.throws(() => session({mode: 'A', profile: prior}), /先验/);
  const clean = frame(1, '城镇', ['地图', '仓库']);
  const dirty = structuredClone(clean);
  dirty.state = {level: 2, internal: 'SECRET'};
  dirty.visible.node = 'SECRET';
  dirty.visible.controls[0].path = 'SECRET';
  const first = session({mode: 'A'});
  const result = first.observe(dirty);
  assert.deepEqual(result, session({mode: 'A'}).observe(clean));
  assert.equal(result.action.label, '地图');
  assert.ok(!JSON.stringify([result, first.summary()]).includes('SECRET'));
});

test('按已确认的实际操作学习界面关系，优先未探索分支，允许加载同范围经验', () => {
  const agent = session({mode: 'A'});
  agent.observe(frame(1, '首页', ['图鉴', '旅行']));
  const second = frame(2, '图鉴', [], {last: receipt(1, '图鉴')});
  second.visible.controls = [{...view('返回'), kind: 'back'}];
  assert.equal(agent.observe(second).action.label, '返回');
  const next = agent.observe(frame(3, '首页', ['图鉴', '旅行'], {last: receipt(2, '返回')}));
  assert.equal(next.action.label, '旅行');
  const memory = agent.summary().memory;
  assert.equal(memory.edges[0].to, '图鉴');
  assert.equal(memory.edges[0].samples, 1);
  assert.equal(session({mode:'A', memory}).observe(frame(1, '首页', ['图鉴', '旅行'])).action.label, '旅行');
  assert.equal(session({mode:'A'}).observe(frame(1, '首页', ['图鉴', '旅行'])).action.label, '图鉴');
});

test('屏幕跳转不等于确认操作，重复序号和过期回执不可污染经验', () => {
  const agent = session({mode: 'A'});
  agent.observe(frame(1, '页面1', ['打开']));
  assert.throws(() => agent.observe(frame(1, '页面2', [])), /seq/);
  agent.observe(frame(2, '页面2', ['离开']));
  assert.equal(agent.summary().memory.edges.length, 0);
  assert.throws(() => agent.observe(frame(3, '首页', [], {last: receipt(1, '离开')})), /回执/);
  assert.throws(() => agent.observe(frame(3, '首页', [], {last: receipt(2, '打开')})), /回执/);
  assert.equal(agent.summary().memory.edges.length, 0);
});

test('未知、遮挡、同名歧义、禁用及高风险按钮不应被建议点击', () => {
  const input = frame(1, '商店', ['¥6', '看广告', '删除存档', 'Buy', '继续', '继续']);
  input.visible.controls.push({...view('不可点'), enabled: false}, {...view('领取'), kind: 'unknown'},
    {...view('升级'), kind:'upgrade'}, {...view('弹窗下'), covered:true}, {label:'未确认状态', kind:'view'});
  assert.equal(session({mode: 'A'}).observe(input).action.type, 'wait');
  assert.equal(session({profile: prior}).observe(input).action.type, 'wait');
  const blocked = frame(1, '城镇', ['仓库'], {state: {level: 2}});
  blocked.visible.blocked = true;
  assert.equal(session({profile: prior}).observe(blocked).action.type, 'wait');
});

test('受阻操作保留失败证据，不把它学成可达路径，不反复撞同一按钮', () => {
  const agent = session({mode:'A'});
  agent.observe(frame(1, '首页', ['图鉴', '旅行']));
  const next = agent.observe(frame(2, '首页', ['图鉴', '旅行'], {last:receipt(1, '图鉴', 'blocked')}));
  assert.equal(next.action.label, '旅行');
  assert.equal(agent.summary().memory.edges.length, 0);
  assert.equal(agent.summary().blocked, 1);
});

test('多次实际观察的界面变化只作为假设，不当作游戏正确性的证明', () => {
  const agent = session({mode:'A'});
  const first = frame(1,'首页',['探索']);
  first.visible.values = {体力:'10', 分数:'3'};
  const second = frame(2,'首页',['探索'],{last:receipt(1,'探索')});
  second.visible.values = {体力:'9', 分数:'3'};
  agent.observe(first);
  agent.observe(second);
  const edge = agent.summary().memory.edges[0];
  assert.deepEqual(edge.changed, ['体力']);
  assert.equal(edge.status, 'hypothesis');
});
