import {appendFileSync, existsSync, readFileSync} from 'node:fs';
import {crc32, inflateSync} from 'node:zlib';
import {join} from 'node:path';
import {candidates} from '../core/observation.mjs';

export function parseOptions(args) {
  const values = new Map();
  for (let i=0; i<args.length; i++) {
    const key = args[i];
    if (!['--idle-root','--samples','--settings-check','--cycle','--cycles','--upgrades','--learn-from'].includes(key) || values.has(key)) throw new Error(`无效选项 ${key}`);
    const value = ['--settings-check','--cycle'].includes(key) ? true : args[++i];
    if (!value || String(value).startsWith('--')) throw new Error(`缺少 ${key} 的值`);
    values.set(key,value);
  }
  const root = values.get('--idle-root');
  const settingsCheck = values.has('--settings-check');
  const samples = Number(values.get('--samples') ?? 3);
  if (!root || !Number.isInteger(samples) || samples < 1 || samples > 120 || (settingsCheck && values.has('--samples'))) {
    throw new Error('需要 --idle-root；--samples 1~120 与 --settings-check 二选一');
  }
  const modes = ['--settings-check','--samples','--cycle','--cycles','--upgrades'];
  if (modes.filter(key=>values.has(key)).length > 1) throw new Error('采样、设置检查、限次升级和转生模式不能混用');
  function limit(key,max) {
    if (!values.has(key)) return 0;
    const raw = values.get(key);
    if (!/^[1-9]\d*$/.test(raw) || Number(raw)>max) throw new Error(`${key} 只能指定 1~${max} 的整数`);
    return Number(raw);
  }
  const rounds = values.has('--cycle') ? 1 : limit('--cycles',3);
  const upgrades = limit('--upgrades',40);
  const learnFrom = values.get('--learn-from');
  const cycle = rounds>0 || upgrades>0;
  if (learnFrom && !cycle) throw new Error('--learn-from 仅适用于升级或转生模式');
  return {root,settingsCheck,samples,cycle,rounds,upgrades,learnFrom};
}

export function isFramePng(data,width,height) {
  if (data.length < 45 || data.subarray(0,8).toString('hex') !== '89504e470d0a1a0a' ||
      data.readUInt32BE(8) !== 13 || data.toString('ascii',12,16) !== 'IHDR' ||
      data.readUInt32BE(16) !== width || data.readUInt32BE(20) !== height || !width || !height ||
      data[24] !== 8 || data[26] || data[27] || data[28]) return false;
  const channels = {0:1,2:3,4:2,6:4}[data[25]];
  const stride = width * channels + 1;
  if (!channels || stride * height > 128 * 1024 * 1024) return false;
  const parts = [];
  for (let pos = 8; pos + 12 <= data.length;) {
    const size = data.readUInt32BE(pos);
    const end = pos + 8 + size;
    if (end + 4 > data.length || crc32(data.subarray(pos+4,end)) !== data.readUInt32BE(end)) return false;
    const tag = data.toString('ascii',pos+4,pos+8);
    if (tag === 'IDAT') parts.push(data.subarray(pos+8,end));
    if (tag === 'IEND') {
      if (size !== 0 || end + 4 !== data.length || !parts.length) return false;
      let pixels;
      try { pixels = inflateSync(Buffer.concat(parts),{maxOutputLength:stride*height}); }
      catch { return false; }
      if (pixels.length !== stride * height) return false;
      for (let row=0; row<height; row++) if (pixels[row*stride] > 4) return false;
      return true;
    }
    pos = end + 4;
  }
  return false;
}

function command(current,label) {
  const expected = label === '设置' ? '主线' : '设置';
  const {visible,state,targets,session,frame} = current;
  const matches = targets.filter(t => t.label === label);
  const control = candidates(visible).find(c => c.label === label);
  if (visible.screen !== expected || state.phase !== 'active' || state.mode !== 'mainline' || !state.battle ||
      !control || control.kind !== (label === '设置' ? 'view' : 'back') || matches.length !== 1 || !Number.isInteger(matches[0].id)) {
    throw new Error(`当前不可操作“${label}”，请检查遮挡、窗口或战斗阶段`);
  }
  return {label,id:matches[0].id,session,frame,battle:state.battle};
}

export async function runSession({driver,folder,agent,settingsCheck,samples,onStep,cycle}) {
  const save = (file,item) => appendFileSync(join(folder,file),JSON.stringify(item)+'\n');
  let latest,seq = 0;
  const images = new Set();
  async function capture(confirming = false) {
    const next = await driver.capture();
    if (!Number.isSafeInteger(next.session) || (latest && latest.session !== next.session)) throw new Error('编辑器实例已改变');
    if (!Number.isSafeInteger(next.frame) || (latest && (next.frame < latest.frame || (!confirming && latest.frame === next.frame)))) {
      throw new Error('画面帧未推进或已重启');
    }
    if (!/^\d+\.png$/.test(next.image) || images.has(next.image)) throw new Error('截图缺失或复用');
    const file = join(folder,next.image);
    if (!existsSync(file) || !isFramePng(readFileSync(file), next.width, next.height)) {
      throw new Error(`截图缺失、损坏或尺寸不匹配：${next.image}`);
    }
    images.add(next.image);
    latest = next;
    save('captures.jsonl',next);
    return next;
  }
  function record(current,last) {
    const {visible,state,frame,image,seconds} = current;
    const input = {seq:++seq,visible,state,last};
    const step = {...agent.observe(input),frame,image,seconds};
    save('observations.jsonl',input);
    save('trace.jsonl',step);
    onStep?.(step);
    return step;
  }
  if (cycle) {
    const progress = await cycle.run({capture,record,save,press:cmd => driver.press(cmd)});
    return {...agent.summary(),cycle:progress};
  }
  if (!settingsCheck) {
    for (let i=0; i<samples; i++) record(await capture());
  } else {
    record(await capture());
    for (const [label,destination] of [['设置','设置'],['关闭设置','主线']]) {
      const action = command(latest,label);
      save('actions.jsonl',{action,status:'requested'});
      const result = await driver.press(action);
      save('actions.jsonl',{action,result});
      if (result.sent !== true || !Number.isSafeInteger(result.frame) || result.frame < action.frame) {
        throw new Error(result.reason || '未确认输入派发');
      }
      let confirmed = false;
      const deadline = Date.now() + 15000;
      for (let i=0; i<6 && Date.now() < deadline; i++) {
        const after = await capture(true);
        if (after.state.battle !== action.battle || after.state.mode !== 'mainline' || after.state.phase !== 'active') {
          throw new Error('战斗实例或阶段改变，停止确认；请核对设置窗口是否仍打开');
        }
        if (Date.now() >= deadline || after.frame <= result.frame || after.visible.screen !== destination || after.visible.blocked) continue;
        if (!candidates(after.visible).some(c => c.label === (label === '设置' ? '关闭设置' : '设置'))) continue;
        record(after,{seq,label,status:'applied'});
        confirmed = true;
        break;
      }
      if (!confirmed) throw new Error(`未确认“${label}”生效，保留现场，不重发`);
    }
  }
  return agent.summary();
}
