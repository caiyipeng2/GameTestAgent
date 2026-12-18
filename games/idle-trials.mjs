import {readFileSync} from 'node:fs';
import {join} from 'node:path';

const routes = ['attack','speed'];

export function loadTrials(dir,run,scope) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(run)) throw new Error('无效的历史运行号');
  const report = JSON.parse(readFileSync(join(dir,run,'summary.json'),'utf8'));
  if (report.run !== run || report.ok !== true || report.mode !== 'B' || report.source !== 'unity-play' ||
      !report.learning || report.checks?.suspect || report.checks?.inconclusive) {
    throw new Error('只允许复用成功且无异常的 B 模式实跑经验');
  }
  return createTrials(scope,report.learning).snapshot();
}

function choose(samples) {
  const means = routes.map(route => {
    const times = samples.filter(s => s.route === route).map(s => s.elapsed);
    return times.length ? times.reduce((a,b)=>a+b,0) / times.length : null;
  });
  const missing = means.indexOf(null);
  if (missing >= 0) return routes[missing];
  const faster = means[0] <= means[1] ? 0 : 1;
  return routes[samples.length % 5 === 4 ? 1-faster : faster];
}

export function createTrials(scope,history) {
  if (history && (history.scope !== scope || !Array.isArray(history.samples) ||
      !history.samples.every(s => typeof s?.group === 'string' && routes.includes(s.route) &&
        Number.isFinite(s.elapsed) && s.elapsed > 0))) throw new Error('策略版本或样本格式不匹配');
  const samples = structuredClone(history?.samples ?? []);
  let trial;
  return {
    enter(s) {
      const group = JSON.stringify([s.running,s.total,s.levels.attack,s.levels.speed,s.levels.income]);
      const route = choose(samples.filter(row=>row.group===group));
      trial = s.elapsed >= 0 && s.elapsed <= 5 && s.killed === 0 && s.total > 0
        ? {group,route,level:s.running,total:s.total,battle:s.battle,used:false} : null;
      return route;
    },
    confirmUpgrade(key) {
      if (trial && trial.route === key) trial.used = true;
    },
    observe(s) {
      if (trial && s.battle === trial.battle && s.running === trial.level && s.completed === true &&
          s.killed === trial.total && s.total === trial.total && Number.isFinite(s.elapsed) && s.elapsed > 0) {
        trial.elapsed = s.elapsed;
      }
    },
    finish(s) {
      const ended = trial;
      trial = null;
      if (!ended?.used || !ended.elapsed || s.battle === ended.battle || s.running !== ended.level+1 || s.level !== s.running) return;
      const {group,route,elapsed,level} = ended;
      const row = {group,route,elapsed,level};
      samples.push(row);
      return row;
    },
    snapshot() { return {scope,samples:structuredClone(samples)}; }
  };
}
