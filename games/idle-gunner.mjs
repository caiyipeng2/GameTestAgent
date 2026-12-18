import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { amount, checkTransition, upgradeCost } from './idle-checks.mjs';

export const tracks = [
  {id:1,key:'attack',label:'升级攻击'},
  {id:2,key:'speed',label:'升级攻速'},
  {id:3,key:'income',label:'升级金币获取'}
];
const names = ['tbsystemstatus','tbreincarnationconst','tbreincarnationlevelbonus','tbstagecurve','tbattributeupgrade'];
const count = n => Number.isSafeInteger(n) && n >= 0;

export function loadIdle(root) {
  const data = {};
  const hash = createHash('sha256');
  for (const name of names) {
    const bytes = readFileSync(join(root,'LubanData','JsonData',`${name}.json`));
    hash.update(bytes);
    data[name] = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));
  }
  return {...idleProfile(data), digest:hash.digest('hex')};
}

export function idleProfile(data) {
  for (const name of names) {
    if (!Array.isArray(data[name]) || !data[name].length) throw new Error(`缺少有效配置 ${name}`);
  }
  const system = data.tbsystemstatus.find(row => row.ID === 801);
  const entry = system?.Param0?.[0]?.[0];
  if (system?.SystemCfgString !== '20' || !count(entry)) throw new Error('无法解释转生入口 801 条件');
  const cfg = data.tbreincarnationconst[0];
  if (!count(cfg.UnlockLevelId) || !count(cfg.FreeMultiplier) || !cfg.FreeMultiplier ||
      typeof cfg.ResetOnReincarnate !== 'boolean' || !count(cfg.ResetTargets) || cfg.ResetTargets > 15) {
    throw new Error('无法解释转生常量');
  }
  const limits = {};
  for (const track of tracks) {
    const limit = data.tbattributeupgrade.find(row => row.AttributeType === track.id)?.MaxLv;
    if (!count(limit)) throw new Error(`缺少养成配置 ${track.key}`);
    limits[track.key] = limit;
  }
  const rewards = new Map();
  let fallback = 0, lastStage = 0;
  for (const {Id,ReincarnationBonus:n} of data.tbreincarnationlevelbonus) {
    if (!count(Id) || !count(n)) throw new Error('转生基础奖励格式错误');
    if (Id && n) rewards.set(Id,n);
    if (Id) fallback = Math.max(fallback,n);
  }
  for (const {StageIndex:id,ReincarnationBonus:n} of data.tbstagecurve) {
    if (!count(id) || !count(n)) throw new Error('主线曲线奖励格式错误');
    if (!id || !n) continue;
    rewards.set(id,n);
    if (id > lastStage) { lastStage = id; fallback = n; }
  }
  const info = {entry,unlock:cfg.UnlockLevelId,freeMultiplier:cfg.FreeMultiplier,
    reset:cfg.ResetOnReincarnate ? cfg.ResetTargets : 0, limits, stages:data.tbstagecurve.length};
  const profile = {
    goal:'通过主线养成达到免费转生条件，核对新周目', info,
    bonus(level, threshold) { return level <= threshold ? 0 : rewards.get(level) ?? fallback; },
    start() {
      let pendingReset;
      return {
        check(before, after) {
          const {last, state} = after;
          if (!pendingReset && last?.status === 'applied' && last.kind === 'free-reset' && last.label === '免费转生') {
            pendingReset = {before, last};
          }
          if (!pendingReset) return checkTransition(before, after, profile, tracks);
          const settled = state.resetSettled === true && state.phase === 'active' && state.mode === 'mainline';
          if (!settled && pendingReset.before !== before) return [];
          const checks = checkTransition(pendingReset.before, {...after, last:pendingReset.last}, profile, tracks);
          if (settled) pendingReset = undefined;
          return checks;
        },
        plan(frame, controls) {
          if (pendingReset) return {why:'等待转生结算证据，禁止重复确认'};
          return plan(frame.state, controls, info);
        }
      };
    }
  };
  return profile;
}

function plan(state, controls, info) {
  if (state.mode !== 'mainline' || state.phase !== 'active') return {why:'非稳定主线，等待结算、切场或返回主线'};
  if (!count(state.level) || !count(state.highest) || amount(state.pending) == null) {
    return {why:'缺少当前进度、历史通关或暂存币信息'};
  }
  const present = (label, kind) => controls.some(c => c.kind === kind && c.label === label);
  let subgoal;
  if (state.highest < info.entry) subgoal = `推进主线，历史通关需达到 ${info.entry}`;
  else if (state.level <= info.unlock) subgoal = `新周目当前主线需超过 ${info.unlock}`;
  else if (amount(state.pending) <= 0n) subgoal = count(state.threshold)
    ? `积累暂存币，需通关 ${state.threshold + 1} 或更高关卡` : '继续推进，等待暂存币';
  else {
    if (present('免费转生','free-reset')) return {label:'免费转生', why:'条件满足，需人工批准并核对重置范围'};
    for (const label of ['重生','转生']) {
      if (present(label,'view')) return {label, why:'查看免费转生确认条件，不触发支付或广告'};
    }
    return {why:'转生条件满足，等待出现可操作入口'};
  }
  const coins = amount(state.coins);
  const options = tracks.filter(({key,label}) => {
    const level = state.levels?.[key], price = upgradeCost(state.quotes?.[key]);
    return present(label,'upgrade') && count(level) && level < info.limits[key]
      && coins != null && price > 0n && coins >= price;
  });
  options.sort((a,b) => state.stalled ? a.id - b.id : state.levels[a.key] - state.levels[b.key]);
  if (options.length) return {label:options[0].label, why:`${subgoal}；${state.stalled ? '卡关优先输出' : '平衡普通养成'}`};
  if (present('返回','back')) return {label:'返回', why:subgoal};
  const branches = controls.filter(c => c.kind === 'view' && !['转生','重生','免费转生'].includes(c.label));
  return {branches, why:`${subgoal}；观察挂机战斗和金币收入`};
}
