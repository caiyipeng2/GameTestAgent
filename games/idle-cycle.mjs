import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {candidates} from '../core/observation.mjs';
import {amount} from './idle-checks.mjs';
import {tracks} from './idle-gunner.mjs';

const screens = new Map([['转生','主线'],['重生','转生'],['免费转生','转生确认']]);
const active = s => s.mode === 'mainline' && s.phase === 'active' && s.battle && s.level === s.running && s.level > 0;

function ready(s,info) {
  return s.unlocked === true && s.rebirth === true && s.highest >= info.entry && s.level > info.unlock &&
    amount(s.pending) > 0n && amount(s.wallet) !== null && s.bonusFactor > 0 && Number.isSafeInteger(s.bonusFactor) &&
    s.freeMultiplier === info.freeMultiplier && s.resetMask === 15 && info.reset === 15;
}

function plan({visible,state:s},controls,info,p) {
  if (!active(s) || visible.blocked) return {why:'等待主线战斗与窗口稳定'};
  if (p.cleared && p.afterUpgrades) return {why:'新周目已完成升级与推关'};
  const atRisk = s.elapsed >= 8 && s.killed * (s.elapsed + s.remaining) < s.total * s.elapsed;
  const affordable = tracks.filter(t => s.affordable?.[t.key] === true && s.levels?.[t.key] < info.limits[t.key] &&
    amount(s.quotes?.[t.key]) > 0n && amount(s.coins) >= amount(s.quotes[t.key]) &&
    controls.some(c => c.kind === 'upgrade' && c.label === t.label));
  const eligible = !p.resets && ready(s,info);
  if (visible.screen !== '主线') {
    const label = visible.screen === '转生' ? '重生' : '免费转生';
    if (!eligible || !p.beforeUpgrades || screens.get(label) !== visible.screen || (label === '免费转生' && !s.free)) {
      throw new Error('无法证明当前窗口可免费转生，停止操作');
    }
    return {label,why:'确认当前转生条件及免费方式'};
  }
  if (s.remaining < 12 || s.total <= 0 || s.killed >= s.total - 1) return {why:'等待结算或下一场战斗'};
  if (eligible && p.beforeUpgrades) {
    if (atRisk || p.advanced || p.retries || p.observedSeconds >= 35) {
      return {label:'转生',why:atRisk ? '当前击杀速度不足以按时清场，转入免费转生' : '已评估推关收益，检查免费转生入口'};
    }
    return {why:'观察升级后击杀进度，判断能否继续推进'};
  }
  if (p.resets && p.afterUpgrades && !atRisk) return {why:'新周目战斗进度正常，等待自然通关'};
  if (!affordable.length) return {why:'暂无可负担的升级，等待战斗获取金币'};
  const priority = atRisk ? ['attack','speed','income'] : ['income','attack','speed'];
  const choice = affordable.sort((a,b)=>priority.indexOf(a.key)-priority.indexOf(b.key))[0];
  return {label:choice.label,why:atRisk ? '按击杀速度预计超时，优先升级输出' : '有推进余量，优先提高金币收入'};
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
    if (kind !== 'upgrade' || visible.screen !== '主线' || !s.affordable[track.key] || p.beforeUpgrades+p.afterUpgrades >= 40) {
      throw new Error('升级条件或次数超出授权');
    }
    return {...cmd,price:s.quotes[track.key],beforeLevel:s.levels[track.key]};
  }
  if (screens.get(label) !== visible.screen || p.resetRequested || !p.beforeUpgrades || !ready(s,info) ||
      (label === '免费转生' ? kind !== 'free-reset' || s.free !== true : kind !== 'view')) {
    throw new Error('不在本轮免费转生授权范围');
  }
  return {...cmd,pending:s.pending,wallet:s.wallet,highest:s.highest,bonusFactor:s.bonusFactor,freeMultiplier:s.freeMultiplier};
}

function verifySpend(cmd,receipt) {
  const before = amount(receipt.beforeCoins), after = amount(receipt.afterCoins), cost = amount(cmd.price);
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
      const otherCoinDelta = String((amount(receipt.beforeCoins)-amount(prior.coins))+(amount(s.coins)-amount(receipt.afterCoins)));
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

export function createCycle(base) {
  const p = {beforeUpgrades:0,afterUpgrades:0,resets:0,resetRequested:false,cleared:0,retries:0,advanced:0,observedSeconds:0};
  const profile = {...base,goal:'按实际战斗效率升级、免费转生一次并在新周目升级通关',start(){
    const rules = base.start();
    return {check:rules.check,plan:(frame,controls)=>plan(frame,controls,base.info,p)};
  }};
  async function run({capture,record,save,press}) {
    const deadline = Date.now()+15*60*1000;
    let current = await capture(), last, previous, upgradedAt;
    if (current.visible.screen !== '主线' || !active(current.state) || current.visible.blocked) throw new Error('需从稳定的主线开始');
    for (let i=0;i<360 && Date.now()<deadline;i++) {
      const s = current.state;
      if (active(s)) {
        if (previous && s.battle !== previous.battle && !s.resetSettled) {
          if (s.level === previous.level) p.retries++;
          else if (s.level === previous.level+1 && s.highest >= previous.level) {
            if (p.resets) {p.cleared=previous.level; p.nextLevel=s.level;}
            else p.advanced++;
            if (last == null && previous === precedingState) s.cleared=previous.level;
          } else throw new Error('未预期的主线进度变化');
        }
        previous=s;
      }
      if (upgradedAt != null) p.observedSeconds = current.seconds-upgradedAt;
      const step = record(current,last);
      precedingState=s;
      const failed = step.checks.filter(c=>c.status !== 'consistent');
      if (failed.length) throw new Error(`升级或转生对账未通过：${JSON.stringify(failed)}`);
      save('progress.jsonl',{seq:step.seq,frame:current.frame,image:current.image,...p});
      if (p.resets === 1 && p.afterUpgrades && p.cleared) return {...p};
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
      current = await outcome(capture,cmd,receipt,s);
      last = {seq:step.seq,label:cmd.label,status:'applied'};
      if (cmd.label === '免费转生') {
        p.resets++;
        p.resetFrame = current.frame;
      } else if (step.action.kind === 'upgrade') {
        if (p.resets) p.afterUpgrades++;
        else { p.beforeUpgrades++; upgradedAt=current.seconds; }
      }
    }
    throw new Error('单轮已达到采样或时间上限，未确认完整循环');
  }
  let precedingState;
  return {profile,run,backup,progress:p};
}
