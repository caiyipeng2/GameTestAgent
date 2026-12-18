import { candidates, observeFrame } from './observation.mjs';

function matchRules(profile, {state}, controls) {
  const rule = profile.rules.find(r => Object.entries(r.when).every(([k,v]) => state[k] === v)
    && controls.some(c => c.kind === 'view' && c.label === r.label));
  return rule && {label: rule.label, why: rule.why};
}

function learn(edges, before, after) {
  const from = before.screen, to = after.visible.screen, label = after.last.label;
  const changed = Object.keys(before.values).filter(k => Object.hasOwn(after.visible.values, k)
    && before.values[k] !== after.visible.values[k]).sort();
  const key = JSON.stringify([from, label, to, changed]);
  const edge = edges.get(key) ?? {from, label, to, changed, samples:0, status:'hypothesis'};
  edge.samples++;
  edges.set(key, edge);
}

function explore(screen, controls, edges) {
  const attempts = new Map();
  for (const edge of edges.values()) {
    if (edge.from === screen) attempts.set(edge.label, (attempts.get(edge.label) ?? 0) + edge.samples);
  }
  const options = controls.filter(c => ['view','back'].includes(c.kind));
  const score = c => (attempts.get(c.label) ?? 0) + (c.kind === 'back' ? 0.5 : 0);
  options.sort((a,b) => score(a) - score(b));
  const best = options[0];
  if (!best || score(best) >= 3) return {why: '没有安全的新分支，等待新观测'};
  return {label: best.label, why: attempts.has(best.label) ? '复查低覆盖路径' : '探索未观察过的路径'};
}

export function createAgent({mode = 'B', profile, memory, scope = 'local'} = {}) {
  if (!['A', 'B'].includes(mode)) throw new Error('模式须为 A 或 B');
  if (mode === 'A' && profile) throw new Error('A 模式禁止加载项目先验');
  if (mode === 'B' && !profile) throw new Error('B 模式需要先验知识包');
  if (memory && (memory.mode !== mode || memory.scope !== scope)) throw new Error('经验与当前模式或项目版本不匹配');
  const goal = profile?.goal ?? '从玩家可见信息探索未知界面';
  const session = profile?.start?.() ?? profile;
  const edges = new Map();
  if (memory && !Array.isArray(memory.edges)) throw new Error('经验必须包含路径列表');
  for (const e of memory?.edges ?? []) {
    if (!e || ![e.from,e.label,e.to].every(v => typeof v === 'string' && v.trim()) ||
        !Number.isSafeInteger(e.samples) || e.samples < 1 || e.status !== 'hypothesis' ||
        !Array.isArray(e.changed) || !e.changed.every(k => typeof k === 'string')) {
      throw new Error('经验路径格式不正确');
    }
    const {from,label,to,changed,samples,status} = e;
    edges.set(JSON.stringify([from,label,to,changed]), {from,label,to,changed:[...changed],samples,status});
  }
  const cooldown = new Map();
  let previous, frames = 0, blocked = 0, applied = 0;
  const counts = {suspect:0, inconclusive:0, consistent:0};

  function observe(raw) {
    const frame = observeFrame(raw, previous, mode === 'B');
    const {seq, visible, last} = frame;
    const checks = session?.check?.(previous, frame) ?? [];
    if (last?.status === 'blocked') {
      cooldown.set(JSON.stringify([previous.visible.screen, last.label]), frames + 3);
    }
    const controls = candidates(visible).filter(c =>
      (cooldown.get(JSON.stringify([visible.screen,c.label])) ?? 0) <= frames);
    const planned = session && (session.plan ? session.plan(frame, controls) : matchRules(profile, frame, controls));
    if (last?.status === 'applied') {
      learn(edges, previous.visible, frame);
      applied++;
    } else if (last) blocked++;
    let plan = planned ?? explore(visible.screen, controls, edges);
    if (planned?.branches?.length) {
      const branch = explore(visible.screen, planned.branches, edges);
      if (branch.label) plan = {label:branch.label, why:`${planned.why}；${branch.why}`};
    }
    const target = controls.find(c => c.label === plan.label);
    const action = target ? {type: 'suggest', label: target.label, kind: target.kind,
      requiresApproval: !['view','back'].includes(target.kind)} : {type: 'wait'};
    for (const check of checks) counts[check.status]++;
    previous = frame;
    frames++;
    return {mode, seq, goal, observation: structuredClone(frame), action, why:plan.why, checks};
  }

  function summary() {
    return {mode, goal, frames, applied, blocked, checks:{...counts},
      memory: {mode, scope, edges: structuredClone([...edges.values()])}};
  }
  return {observe, summary};
}
