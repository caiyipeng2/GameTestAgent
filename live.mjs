import {randomUUID} from 'node:crypto';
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
  node live.mjs --idle-root <工程根目录> --cycle
默认只读，按编辑器通道实际速度串行采样 1~120 次，不执行养成建议。
--cycle 授权本次消耗普通金币、最多一次免费转生并在新周目推关；将重置普通养成及金币。仅限测试存档。
--settings-check 仅打开设置、核对窗口再关闭。遇到遮挡或异常不重发，请查看最后截图。
输出 runs/live/<运行号>/，observations.jsonl 可用 agent.mjs 回放。截图可能含账号信息，限本地使用。`;

async function main(args) {
  if (!args.length || args.includes('--help')) return console.log(help);
  const options = parseOptions(args);
  const run = randomUUID();
  const folder = join(fileURLToPath(new URL('./runs/live/',import.meta.url)),run);
  const driver = unityDriver(options.root,folder,options.cycle);
  const profile = loadIdle(options.root);
  const cycle = options.cycle ? createCycle(profile) : undefined;
  const agent = createAgent({profile:cycle?.profile ?? profile,scope:`live:idle-gunner:${profile.digest}`});
  mkdirSync(folder,{recursive:true});
  if (cycle) cycle.backup(options.root,folder);
  const meta = {run,folder,source:'unity-play',digest:profile.digest,settingsCheck:options.settingsCheck,cycleRequested:options.cycle};
  console.log(JSON.stringify({type:'start',...meta}));
  function finish(result) {
    const report = {...meta,...result};
    writeFileSync(join(folder,'summary.json'), JSON.stringify(report,null,2),{flag:'wx'});
    console.log(JSON.stringify({type:'summary',...report,memory:undefined}));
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
