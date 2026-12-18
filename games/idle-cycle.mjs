import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {candidates} from '../core/observation.mjs';
import {amount,upgradeCost} from './idle-checks.mjs';
import {tracks} from './idle-gunner.mjs';
import {createTrials} from './idle-trials.mjs';

function finished(p) {
  return p.upgrades ? p.beforeUpgrades >= p.upgrades : p.roundsCompleted >= p.rounds;
}

function canReset(p) {
  return p.resets < p.rounds && p.roundsCompleted === p.resets && !p.resetRequested;
}

const screens = new Map([['转生','主线'],['重生','转生'],['免费转生','转生确认']]);
const active = s => s.mode === 'mainline' && s.phase === 'active' && s.battle && s.level === s.running && s.level > 0;

function ready(s,info) {
  return s.unlocked === true && s.rebirth === true && s.highest >= info.entry && s.level > info.unlock &&
    amount(s.pending) > 0n && amount(s.wallet) !== null && s.bonusFactor > 0 && Number.isSafeInteger(s.bonusFactor) &&
    s.freeMultiplier === info.freeMultiplier && s.resetMask === 15 && info.reset === 15;
}

function plan({visible,state:s},controls,info,p) {
  if (!active(s) || visible.blocked) return {why:'等待主线战斗与窗口稳定'};
  if (finished(p)) return {why:'已达到本次授权目标'};
  const atRisk = s.elapsed >= 8 && s.killed * (s.elapsed + s.remaining) < s.total * s.elapsed;
  const coins = amount(s.coins);
  const affordable = tracks.map(t => ({...t, cost:upgradeCost(s.quotes?.[t.key])})).filter(t =>
    s.affordable?.[t.key] === true && s.levels?.[t.key] < info.limits[t.key] && t.cost > 0n && coins >= t.cost &&
    controls.some(c => c.kind === 'upgrade' && c.label === t.label));
  const eligible = canReset(p) && ready(s,info);
  if (visible.screen !== '主线') {
    const label = visible.screen === '转生' ? '重生' : '免费转生';
    if (!eligible || !p.beforeUpgrades || screens.get(label) !== visible.screen || (label === '免费转生' && !s.free)) {
      throw new Error('无法证明当前窗口可免费转生，停止操作');
    }
    return {label,why:'确认当前转生条件及免费方式'};
  }
  if (s.remaining < 12 || s.total <= 0 || s.killed >= s.total - 1) return {why:'等待结算或下一场战斗'};
  if (eligible && p.beforeUpgrades && (atRisk || (!affordable.length && (p.advanced || p.retries || p.observedSeconds >= 35)))) {
    return {label:'转生',why:atRisk ? '升级后仍预计超时，检查免费转生入口' : '暂时无法继续升级，检查免费转生入口'};
  }
  if (!affordable.length) return {why:'暂无可负担且可点击的升级，等待金币或界面变化'};
  const weight = atRisk ? {attack:130,speed:110,income:30} : {attack:115,speed:110,income:70};
  weight[p.route] += 25;
  const choice = affordable.reduce((best,t) =>
    BigInt(weight[t.key])*best.cost > BigInt(weight[best.key])*t.cost ? t : best);
  const priority = p.route === 'speed' ? '攻速' : '攻击';
  return {label:choice.label,why:`${atRisk ? '预计超时，优先提高输出' : '进度正常，继续投资提速'}；本关偏向${priority}，${choice.label}需 ${choice.cost} 金币`};
}

function authorize(step,current,info,p) {
  const {label,kind} = step.action;
  const {frame,session,visible,state:s,targets} = current;
  const matches = targets.filter(t => t.label === label);
  const track = tracks.find(t => t.label === label);
  if (!active(s) || !candidates(visible).some(c=>c.label===label && c.kind===kind) ||
      matches.length !== 1 || !Number.isInteger(matches[0].id)) throw new Error('操作目标不可用或不唯一');
  const cmd = {frame,session,label,id:matches[0].id,battle:s.battle,screen:visible.screen,level:s.level};
  if (track) {
    const used = p.beforeUpgrades + p.afterUpgrades - p.roundStart;
    if (kind !== 'upgrade' || visible.screen !== '主线' || !s.affordable[track.key] || used >= p.upgradeLimit) {
      throw new Error('升级条件或次数超出授权');
    }
    return {...cmd,price:s.quotes[track.key],beforeLevel:s.levels[track.key]};
  }
  if (screens.get(label) !== visible.screen || !canReset(p) || !p.beforeUpgrades || !ready(s,info) ||
      (label === '免费转生' ? kind !== 'free-reset' || s.free !== true : kind !== 'view')) {
    throw new Error('不在本轮免费转生授权范围');
  }
  return {...cmd,pending:s.pending,wallet:s.wallet,highest:s.highest,bonusFactor:s.bonusFactor,freeMultiplier:s.freeMultiplier};
}

function verifySpend(cmd,receipt) {
  const before = amount(receipt.beforeCoins), after = amount(receipt.afterCoins), cost = upgradeCost(cmd.price);
  if (before === null || after === null || !(cost > 0n) || before-after !== cost || after < 0n ||
      receipt.beforeLevel !== cmd.beforeLevel || receipt.afterLevel !== cmd.beforeLevel+1) {
    throw new Error('升级同帧对账失败，停止操作');
  }
}

async function outcome(capture,cmd,receipt,prior) {
  const track = tracks.find(t=>t.label===cmd.label);
  if (track) verifySpend(cmd,receipt);
  for (let n=0;n<8;n++) {
    const next = await capture(true);
    const s = next.state;
    if (next.frame <= receipt.frame || !active(s) || next.visible.blocked) continue;
    if (cmd.label === '免费转生') {
      if (s.battle === cmd.battle || next.visible.screen !== '主线') continue;
      if (s.level !== 1) throw new Error('转生未回到首关');
      return {...next,state:{...s,resetSettled:true}};
    }
    if (s.battle !== cmd.battle || s.level !== cmd.level) throw new Error('战斗已切换，无法归因本次操作');
    if (track) {
      if (s.levels[track.key] !== receipt.afterLevel || amount(s.coins) === null) throw new Error('升级回读异常');
      const incomeBefore = amount(prior.battleIncome), incomeAfter = amount(s.battleIncome);
      const otherCoinDelta = incomeBefore !== null && incomeAfter !== null && incomeAfter >= incomeBefore
        ? String(incomeAfter-incomeBefore) : null;
      return {...next,state:{...s,otherCoinDelta}};
    }
    if (next.visible.screen === (cmd.label === '转生' ? '转生' : '转生确认')) return next;
  }
  throw new Error(`未确认${cmd.label}结果，保留现场且不重发`);
}

function backup(root,folder) {
  const data = readFileSync(join(root,'Library','PlayerData.bin'));
  if (!data.length) throw new Error('磁盘存档为空，未执行');
  const dest = join(folder,'PlayerData.before.bin');
  writeFileSync(dest,data,{flag:'wx'});
  if (!data.equals(readFileSync(dest))) throw new Error('磁盘存档备份失败');
}

function watchBattle(anchor,current,save) {
  const s = current.state;
  if (!active(s) || current.visible.blocked || current.visible.screen !== '主线' || !s.total) return;
  if (!anchor || anchor.previous.state.battle !== s.battle) return {previous:current,progress:current,clock:current};
  const a = anchor.previous.state;
  const alert = (rule,from,reason) => {
    save('anomalies.jsonl',{rule,status:'suspect',level:s.level,battle:s.battle,fromImage:from.image,
      image:current.image,fromFrame:from.frame,frame:current.frame,elapsed:s.elapsed-from.state.elapsed,
      realSeconds:current.seconds-from.seconds,killed:s.killed});
    throw new Error(reason);
  };
  if (s.killed < a.killed || s.elapsed < a.elapsed) alert('battle-regression',anchor.previous,'同场击杀数或计时回退，已停机');
  if (s.elapsed > a.elapsed || s.remaining < a.remaining) anchor.clock=current;
  if (current.seconds-anchor.clock.seconds >= 30) alert('clock-frozen',anchor.clock,'战斗时钟冻结超过 30 秒，需复核');
  const damaged = Object.entries(s.enemyHp ?? {}).some(([id,hp]) => hp < (a.enemyHp?.[id] ?? 1));
  if (s.killed > a.killed || damaged) anchor.progress=current;
  if (s.killed < s.total && s.elapsed-anchor.progress.state.elapsed >= 30) {
    alert('no-kills',anchor.progress,'战斗推进 30 秒无击杀或可观测伤害，需复核');
  }
  anchor.previous=current;
  return anchor;
}

export function createCycle(base,{rounds=1,upgrades=0,scope=base.digest,history,now=Date.now}={}) {
  if (!Number.isInteger(rounds) || rounds<0 || rounds>3 || !Number.isInteger(upgrades) || upgrades<0 || upgrades>40 ||
      Boolean(rounds) === Boolean(upgrades)) throw new Error('请指定有效且互斥的转生或升级次数');
  const trials = createTrials(scope,history);
  const upgradeLimit = upgrades || (rounds > 1 ? 200 : 40);
  const p = {rounds,upgrades,upgradeLimit,roundStart:0,roundsCompleted:0,beforeUpgrades:0,afterUpgrades:0,resets:0,resetRequested:false,
    cleared:0,retries:0,advanced:0,observedSeconds:0,roundUpgrades:0,route:'attack'};
  const goal = upgrades ? `只用普通金币升级 ${upgrades} 次，不转生` : `持续升级，完成 ${rounds} 轮免费转生及新周目通关`;
  const profile = {...base,goal,start(){
    const rules = base.start();
    return {check:rules.check,plan:(frame,controls)=>plan(frame,controls,base.info,p)};
  }};
  async function run({capture,record,save,press}) {
    const minutes = rounds > 1 ? 90*rounds : 15;
    const deadline = now()+minutes*60000;
    let current = await capture(), last, previous, precedingState, upgradedAt, anchor;
    if (current.visible.screen !== '主线' || !active(current.state) || current.visible.blocked) throw new Error('需从稳定的主线开始');
    while (true) {
      const s = current.state;
      anchor = watchBattle(anchor,current,save);
      const entering = active(s) && previous?.battle !== s.battle;
      let cleared = false;
      if (entering && previous && !s.resetSettled) {
        if (s.level === previous.level) p.retries++;
        else if (s.level === previous.level+1 && s.highest >= previous.level) {
          cleared = true;
          if (p.resets) {p.cleared=previous.level; p.nextLevel=s.level;}
          else p.advanced++;
          if (!last && previous === precedingState) current={...current,state:{...s,cleared:previous.level}};
        } else throw new Error('未预期的主线进度变化');
      }
      if (p.resets>p.roundsCompleted && p.cleared && p.roundUpgrades) {
        p.roundsCompleted=p.resets;
        if (p.resets < rounds) {
          p.resetRequested=false;
          p.roundStart=p.beforeUpgrades+p.afterUpgrades;
        }
      }
      let sample;
      if (entering) {
        if (cleared) sample=trials.finish(s);
        p.route=trials.enter(s);
      }
      trials.observe(s);
      if (active(s)) previous=s;
      if (upgradedAt != null) p.observedSeconds = current.seconds-upgradedAt;
      const step = record(current,last);
      precedingState=s;
      const failed = step.checks.filter(c=>c.status !== 'consistent');
      if (failed.length) {
        save('anomalies.jsonl',{rule:'accounting',frame:current.frame,image:current.image,failed});
        throw new Error(`升级或转生对账未通过：${JSON.stringify(failed)}`);
      }
      if (sample) save('trials.jsonl',{...sample,round:p.resets,frame:current.frame});
      save('progress.jsonl',{seq:step.seq,frame:current.frame,image:current.image,...p});
      if (finished(p)) return {...p};
      if (now() >= deadline) throw new Error('达到时间上限，未确认完整目标');
      if (step.action.type === 'wait') {
        last=undefined;
        current=await capture();
        continue;
      }
      const cmd = authorize(step,current,base.info,p);
      if (cmd.label === '免费转生') p.resetRequested = true;
      save('actions.jsonl',{action:cmd,status:'requested'});
      const receipt = await press(cmd);
      save('actions.jsonl',{action:cmd,result:receipt});
      if (receipt.sent !== true || receipt.id !== cmd.id || !Number.isSafeInteger(receipt.frame) || receipt.frame < cmd.frame) {
        throw new Error(receipt.reason || '未确认派发，禁止重试');
      }
      try { current = await outcome(capture,cmd,receipt,s); }
      catch (error) {
        save('anomalies.jsonl',{rule:'action-outcome',image:current.image,action:cmd.label,frame:receipt.frame,reason:error.message});
        throw error;
      }
      last = {seq:step.seq,label:cmd.label,status:'applied'};
      if (cmd.label === '免费转生') {
        p.resets++;
        p.resetFrame=current.frame;
        p.cleared=0;
        p.roundUpgrades=0;
        p.observedSeconds=0;
        upgradedAt=undefined;
      } else if (step.action.kind === 'upgrade') {
        trials.confirmUpgrade(tracks.find(t=>t.label===cmd.label).key);
        p.roundUpgrades++;
        if (p.resets) p.afterUpgrades++;
        else p.beforeUpgrades++;
        upgradedAt ??= current.seconds;
      }
    }
  }
  return {profile,run,backup,progress:p,history:trials.snapshot};
}
