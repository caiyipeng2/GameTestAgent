import { createReadStream, readFileSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createAgent } from './core/agent.mjs';

const home = fileURLToPath(new URL('.', import.meta.url));
const help = `GameTestAgent | 观察回放与下一步建议，不直接操作游戏
  node agent.mjs --demo --idle-root <Idle_Gunner 工程根目录>
  node agent.mjs --mode A --demo
  node agent.mjs --game <游戏> --build <版本> --input <文件或 -> [--mode A | --profile <JSON> | --idle-root <目录>]
默认 B 模式，只读加载指定先验。A 模式从可见观测开始探索。--resume <运行号> 仅延续同一游戏、版本、模式和配置下的探索经验。
输入为 JSONL，每行包含 seq、visible，可选 last 操作回执、B 模式 state。参考 examples 下的模拟样例。
通用先验格式：{"goal":"了解道具","rules":[{"when":{"level":2},"label":"仓库","why":"查看库存"}]}
输出为 JSONL，末行是汇总。各次回放独立保存在工具自身 runs 目录；consistent 只表示与当前先验一致。`;

function options(args) {
  const opts = Object.create(null);
  const keys = ['mode','game','build','input','profile','idle-root','resume','demo'];
  for (let i=0; i<args.length; i++) {
    const key = args[i].slice(2);
    if (!args[i].startsWith('--') || !keys.includes(key) || key in opts) throw new Error(`未知或重复选项 ${args[i]}`);
    if (key === 'demo') opts.demo = true;
    else {
      const value = args[++i];
      if (!value?.trim() || value.startsWith('--')) throw new Error(`缺少 ${key} 的值`);
      opts[key] = value;
    }
  }
  opts.mode ??= 'B';
  if (!['A','B'].includes(opts.mode)) throw new Error('模式应为 A 或 B');
  const sources = Number(Boolean(opts.profile)) + Number(Boolean(opts['idle-root']));
  if (opts.mode === 'A' && sources) throw new Error('A 模式禁止加载先验');
  if (opts.mode === 'B' && sources !== 1) throw new Error('B 需要一种先验：--idle-root 或 --profile');
  if (opts.demo) {
    if (opts.input || opts.profile) throw new Error('内置样例不能混用自定义输入或通用先验');
    opts.input = join(home,'examples',opts.mode === 'A' ? 'unknown.jsonl' : 'idle.jsonl');
    opts.game ??= opts.mode === 'A' ? 'unknown' : 'idle-gunner';
    opts.build ??= 'demo-1';
  }
  if (!opts.input || !opts.build || !opts.game) throw new Error('须指定 --game、--build、--input，或使用 --demo');
  if (opts.resume && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(opts.resume)) throw new Error('经验运行号格式错误');
  return opts;
}

async function loadProfile(opts) {
  if (opts.mode === 'A') return undefined;
  if (opts['idle-root']) {
    const {loadIdle} = await import('./games/idle-gunner.mjs');
    return loadIdle(opts['idle-root']);
  }
  const raw = readFileSync(opts.profile,'utf8');
  const {goal, rules} = JSON.parse(raw.replace(/^\uFEFF/,''));
  const nonempty = s => typeof s === 'string' && s.trim();
  if (!nonempty(goal) || !Array.isArray(rules) || !rules.every(r => r && nonempty(r.label) && nonempty(r.why)
      && r.when && typeof r.when === 'object' && !Array.isArray(r.when))) throw new Error('先验格式错误，请参考 --help');
  return {goal, rules, digest:createHash('sha256').update(raw).digest('hex')};
}

async function main(args) {
  if (!args.length || args.includes('--help')) return console.log(help);
  const opts = options(args);
  const {mode,game,build,input,resume} = opts;
  const profile = await loadProfile(opts);
  const source = opts.demo ? 'demo' : 'observations';
  const scope = createHash('sha256').update(JSON.stringify([mode,game,build,source,profile?.digest])).digest('hex');
  const base = join(home,'runs',mode);
  let memory;
  if (resume) {
    const report = JSON.parse(readFileSync(join(base,resume,'summary.json'),'utf8'));
    if (report.run !== resume || report.mode !== mode || !report.memory) throw new Error('经验来源不匹配');
    memory = report.memory;
  }
  const agent = createAgent({mode,profile,scope,memory});
  const run = randomUUID();
  const folder = join(base,run);
  mkdirSync(base,{recursive:true});
  mkdirSync(folder);
  const stream = input === '-' ? process.stdin : createReadStream(input,{encoding:'utf8'});
  const lines = createInterface({input:stream,crlfDelay:Infinity,terminal:false});
  let lineNumber = 0;
  try {
    for await (const line of lines) {
      lineNumber++;
      if (!line.trim()) continue;
      let raw;
      try { raw = JSON.parse(line.trim()); } catch { throw new Error('无效 JSON'); }
      const step = agent.observe(raw);
      appendFileSync(join(folder,'trace.jsonl'), JSON.stringify(step)+'\n');
      const {seq,action,why,checks} = step;
      console.log(JSON.stringify({type:'step',mode,seq,action,why,checks}));
    }
    const result = agent.summary();
    if (!result.frames) throw new Error('输入为空');
    const {memory:learned,...stats} = result;
    const summary = {type:'summary',run,source,game,build,resume,...stats,profile:profile?.info,
      digest:profile?.digest,paths:learned.edges.length,folder};
    writeFileSync(join(folder,'summary.json'),JSON.stringify({...summary,memory:learned},null,2),{flag:'wx'});
    console.log(JSON.stringify(summary));
  } catch (error) {
    throw new Error(`运行 ${run} 第 ${lineNumber} 行：${error.message}`);
  } finally {
    lines.close();
    if (input !== '-') stream.destroy();
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
