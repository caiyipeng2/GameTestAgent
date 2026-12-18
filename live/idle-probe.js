export default function (ctx) {
  const args = ctx.args || {};
  const load = name => puer.loadType(name);
  const type = name => puer.$typeof(load(name));
  const editor = load('UnityEditor.EditorApplication');
  if (!editor.isPlaying || editor.isPaused || editor.isCompiling || editor.isUpdating) {
    throw new Error('需要已运行、未暂停且未编译的 Play 会话');
  }
  const time = load('UnityEngine.Time');
  const screen = load('UnityEngine.Screen');
  const frame = time.frameCount;
  const session = load('System.Diagnostics.Process').GetCurrentProcess().Id;
  const entity = load('Hlwd.Game.GameEntity');
  const query = load('Hlwd.Game.GameQuery');
  const server = entity.BattleServer?.CurrentServer;
  const battle = server && server.InitParams;
  if (!battle || !query.BattleLevel || !query.Upgrade || !query.Reincarnation || !entity.Backpack) {
    throw new Error('战斗或玩家数据未就绪');
  }
  const mode = ({1:'mainline',2:'challenge',3:'collection',5:'boss'})[battle.LevelConfig?.LevelType] || 'unknown';
  const instance = String(load('System.Runtime.CompilerServices.RuntimeHelpers').GetHashCode(server));
  const canvases = load('UnityEngine.Object').FindObjectsOfType(type('UnityEngine.Canvas'));
  const windows = [];
  const roots = [];
  for (let i=0; i<canvases.Length; i++) {
    const canvas = canvases.GetValue(i);
    if (!['Main','PopUp','Guide','MessageBox'].includes(canvas.name) || !canvas.isActiveAndEnabled) continue;
    for (let j=0; j<canvas.transform.childCount; j++) {
      const child = canvas.transform.GetChild(j);
      if (!child.gameObject.activeInHierarchy) continue;
      windows.push(`${canvas.name}/${child.name}`);
      roots.push(child);
    }
  }
  if (!windows.includes('Main/UIMain')) throw new Error('主界面尚未就绪');
  const settings = roots.some(tr => tr.name === 'UISettingWindow');
  const blocked = windows.some(w => !w.startsWith('Main/') && !w.endsWith('/UISettingWindow'));
  const phase = server.LevelCompleted || (server.LevelTimeLimit > 0 && server.LevelTimeRemain <= 0)
    ? 'settling' : 'active';
  const eventSystem = load('UnityEngine.EventSystems.EventSystem').current;
  if (!eventSystem) throw new Error('UI 事件系统未就绪');
  const Button = type('UnityEngine.UI.Button');
  const Vector2 = load('UnityEngine.Vector2');
  const Pointer = load('UnityEngine.EventSystems.PointerEventData');
  const hits = load('System.Activator').CreateInstance(type('System.Collections.Generic.List`1[UnityEngine.EventSystems.RaycastResult]'));
  const targets = [];
  const controls = [];
  const buttons = new Map();

  function inspect(button, label, kind) {
    const id = button.GetInstanceID();
    const corners = load('System.Array').CreateInstance(type('UnityEngine.Vector3'),4);
    button.transform.GetWorldCorners(corners);
    const a = corners.GetValue(0), b = corners.GetValue(2);
    const x = Math.round((a.x+b.x)/2), y = Math.round((a.y+b.y)/2);
    const pointer = new Pointer(eventSystem);
    pointer.position = new Vector2(x,y);
    pointer.button = 0;
    pointer.clickCount = 1;
    eventSystem.RaycastAll(pointer,hits);
    let tr = hits.Count > 0 ? hits.get_Item(0).gameObject.transform : null;
    let hit = null;
    while (tr && !hit) {
      hit = tr.GetComponent(Button);
      tr = tr.parent;
    }
    const covered = !hit || hit.GetInstanceID() !== id || x < 0 || y < 0 || x >= screen.width || y >= screen.height;
    const enabled = button.isActiveAndEnabled && button.IsInteractable();
    controls.push({label, kind, enabled, covered});
    targets.push({label, id, x, y});
    if (enabled && !covered) buttons.set(id,{button,pointer});
  }

  for (const root of roots) {
    if (!['UIMain','UISettingWindow','UIUpgradeWindow'].includes(root.name)) continue;
    const list = root.gameObject.GetComponentsInChildren(Button,false);
    for (let i=0; i<list.Length; i++) {
      const btn = list.GetValue(i);
      if (settings && root.name === 'UISettingWindow' && btn.name === 'BtnClose') inspect(btn,'关闭设置','back');
      if (!settings && root.name === 'UIMain' && btn.name === 'ui#SettingEntry') inspect(btn,'设置','view');
      if (!settings && root.name === 'UIUpgradeWindow' && btn.name === 'Btn' && btn.transform.parent.name === 'ItemUpgradeAttr(Clone)') {
        const label = ['升级攻击','升级攻速','升级金币获取'][btn.transform.parent.GetSiblingIndex()-1];
        if (label) inspect(btn,label,'upgrade');
      }
    }
  }

  if (args.press) {
    const cmd = args.press;
    const allowed = settings ? '关闭设置' : '设置';
    const matches = targets.filter(t => t.label === allowed);
    if (blocked || phase !== 'active' || mode !== 'mainline' || cmd.label !== allowed ||
        cmd.session !== session || cmd.battle !== instance || cmd.frame > frame || frame - cmd.frame > 600 ||
        matches.length !== 1 || matches[0].id !== cmd.id || !buttons.has(cmd.id) ||
        load('UnityEngine.Input').GetMouseButton(0)) {
      return {sent:false,frame,reason:'窗口、战斗或命中目标已改变，或用户正在操作'};
    }
    const {button,pointer} = buttons.get(cmd.id);
    button.OnPointerDown(pointer);
    button.OnPointerUp(pointer);
    button.OnPointerClick(pointer);
    return {sent:true,frame,id:cmd.id};
  }

  const prop = load('cfg.EGamePropId');
  const attrs = load('Hlwd.Game.EAttributeUpgradeType');
  const levels = {}, quotes = {}, affordable = {};
  for (const [key,attr] of [['attack',attrs.Attack],['speed',attrs.AttackSpeed],['income',attrs.CoinGain]]) {
    const quote = query.Upgrade.QuoteOf(attr);
    levels[key] = quote.Level;
    quotes[key] = String(quote.Cost);
    affordable[key] = quote.CanUpgrade;
  }
  const state = {
    mode,phase,battle:instance,level:query.BattleLevel.CurMainlineLevelId,running:battle.LevelId,
    highest:query.BattleLevel.HighestMainlineLevelId,threshold:query.Reincarnation.GetThresholdLevelId(),
    pending:String(query.Reincarnation.GetPendingCoin()),wallet:String(entity.Backpack.GetPropsCount(prop.ReincarnationCoin)),
    coins:String(entity.Backpack.GetPropsCount(prop.Coin)),levels,quotes,affordable,
    killed:server.LevelKilledEnemyCount,total:server.LevelTotalEnemyCount,remaining:server.LevelTimeRemain,
    elapsed:server.ElapsedSeconds,completed:server.LevelCompleted
  };
  const visible = {screen:settings ? '设置' : blocked ? '弹窗' : mode === 'mainline' ? '主线' : mode, blocked, controls};
  if (args.png) load('UnityEngine.ScreenCapture').CaptureScreenshot(args.png);
  return {session,frame,seconds:time.realtimeSinceStartup,width:screen.width,height:screen.height,windows,visible,targets,state};
}
