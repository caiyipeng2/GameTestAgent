import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {loadTrials} from './games/idle-trials.mjs';
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createAgent} from './core/agent.mjs';
import {loadIdle} from './games/idle-gunner.mjs';
import {createCycle} from './games/idle-cycle.mjs';
import {parseOptions, runSession} from './live/session.mjs';
import {unityDriver} from './live/unity.mjs';

const help = `GameTestAgent | 仅连接已进入 Play 的 Idle_Gunner 工程（B 模式）
  node live.mjs --idle-root <工程根目录> [--samples 3]
  node live.mjs --idle-root <工程根目录> --settings-check
  node live.mjs --idle-root <工程根目录> --upgrades 3
  node live.mjs --idle-root <工程根目录> --cycle
  node live.mjs --idle-root <工程根目录> --cycles 2
默认只读，按编辑器通道实际速度串行采样 1~120 次，不执行养成建议。
--upgrades N 仅使用普通金币，核对 N 次升级后停止（1~40），不允许转生。
--cycles N 显式授权 1~3 次免费转生，每次重置普通养成和金币。单轮最多 40 次升级，多轮每轮最多 200 次升级。
一轮包括转生前的养成和转生后首次升级与推关的验证；多轮限时每轮平均 90 分钟。
--learn-from <运行号> 可配合升级或转生，沿用同一游戏版本和配置下已成功实跑的策略样本。
--cycle 授权本次消耗普通金币、最多一次免费转生并在新周目推关；将重置普通养成及金币。仅限测试存档。
--settings-check 仅打开设置、核对窗口再关闭。遇到遮挡或异常不重发，请查看最后截图。
输出 runs/live/<运行号>/，observations.jsonl 可用 agent.mjs 回放。截图可能含账号信息，限本地使用。`;

async function main(args) {
  if (!args.length || args.includes('--help')) return console.log(help);
  const options = parseOptions(args);
  const run = randomUUID();
  const dir = fileURLToPath(new URL('./runs/live/',import.meta.url));
  const folder = join(dir,run);
  const driver = unityDriver(options.root,folder,options.cycle,options.upgrades>0);
  const profile = loadIdle(options.root);
  const revision = spawnSync('git',['-C',options.root,'rev-parse','--verify','HEAD'],{encoding:'utf8',windowsHide:true});
  const build = revision.status === 0 ? revision.stdout.trim() : null;
  if (!build && options.learnFrom) throw new Error('无法核实游戏版本，拒绝使用历史经验');
  const scope = `live:B:idle-gunner:${build || run}:${profile.digest}`;
  const history = options.learnFrom ? loadTrials(dir,options.learnFrom,scope) : undefined;
  const cycle = options.cycle ? createCycle(profile,{...options,scope,history}) : undefined;
  const agent = createAgent({profile:cycle?.profile ?? profile,scope});
  mkdirSync(folder,{recursive:true});
  if (cycle) cycle.backup(options.root,folder);
  const meta = {run,folder,source:'unity-play',digest:profile.digest,settingsCheck:options.settingsCheck,
    cycleRequested:options.cycle,authorizedResets:options.rounds,upgradeTarget:options.upgrades};
  console.log(JSON.stringify({type:'start',...meta}));
  function finish(result) {
    const learning = result.ok && cycle ? cycle.history() : undefined;
    const report = {...meta,build,learnFrom:options.learnFrom,...result,learning};
    writeFileSync(join(folder,'summary.json'), JSON.stringify(report,null,2),{flag:'wx'});
    console.log(JSON.stringify({type:'summary',...report,memory:undefined,learning:undefined,trialCount:learning?.samples.length}));
  }
  let result;
  try {
    result = await runSession({...options,cycle,folder,driver,agent,onStep(step) {
      const {seq,frame,seconds,image,action,why,observation:{visible,state,last}} = step;
      console.log(JSON.stringify({type:'step',seq,frame,seconds,image,screen:visible.screen,state,last,suggestion:action,why}));
    }});
  } catch (error) {
    finish({ok:false,error:error.message,...agent.summary(),cycle:cycle?.progress});
    throw error;
  }
  finish({ok:true,...result});
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode=1;
});
