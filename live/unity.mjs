import {spawnSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join, resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const pngEnd = Buffer.from('0000000049454e44ae426082','hex');

const probe = fileURLToPath(new URL('./idle-probe.js', import.meta.url));

export function execValue(result) {
  if (result.error) throw result.error;
  let response;
  try { response = JSON.parse(result.stdout); }
  catch { throw new Error(`编辑器响应格式错误：${result.stderr?.slice(-400) || '无有效 JSON'}`); }
  if (result.status !== 0 || response?.ok !== true || response.status !== 'completed' || !response.value) {
    throw new Error([response?.status, response?.requestId, response?.hint || response?.message || '未取得执行结果'].filter(Boolean).join(' '));
  }
  return response.value;
}

export function unityDriver(root, folder, cycle = false, upgradesOnly = false) {
  const cwd = resolve(root);
  const cli = join(cwd,'Tools','unityexec','upe.mjs');
  if (!existsSync(cli)) throw new Error(`未找到 ${cli}，请指定已打开的 Unity 工程根目录`);
  let index = 0;
  function exec(args) {
    const child = spawnSync(process.execPath,[cli,'exec',probe,'--script-args',JSON.stringify({...args,cycle,upgradesOnly})],{
      cwd, windowsHide:true, encoding:'utf8', timeout:90000,
      env:{...process.env, UPE_ALLOW_COLD_START:'0', UPE_PROBE_TIMEOUT_MS:'30000'}
    });
    return execValue(child);
  }
  return {
    async capture() {
      const image = String(++index).padStart(4,'0') + '.png';
      const png = join(folder,image);
      const started = Date.now();
      const reading = exec({png:png.replaceAll('\\','/')});
      const deadline = Date.now()+15000;
      while (Date.now() < deadline) {
        if (existsSync(png) && readFileSync(png).subarray(-12).equals(pngEnd)) {
          return {...reading,image,capturedAt:new Date().toISOString(),durationMs:Date.now()-started};
        }
        await delay(80);
      }
      throw new Error(`未收到完整且尺寸匹配的 Game View：${image}`);
    },
    press(command) { return exec({press:command}); }
  };
}
