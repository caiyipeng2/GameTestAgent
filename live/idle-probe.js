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
  const snapshot = (visible, state, targets = [], windows = []) => {
    if (args.png) load('UnityEngine.ScreenCapture').CaptureScreenshot(args.png);
    return {session,frame,seconds:time.realtimeSinceStartup,width:screen.width,height:screen.height,windows,visible,targets,state};
  };
  const loading = () => {
    if (args.press) return {sent:false,frame,reason:'切场中，禁止操作'};
    return snapshot({screen:'切场',blocked:true,controls:[]},{mode:'unknown',phase:'loading'});
  };
  if (!battle || !query.BattleLevel || !query.Upgrade || !query.Reincarnation || !entity.Backpack) {
    if (args.cycle) return loading();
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
  if (!windows.includes('Main/UIMain')) {
    if (args.cycle) return loading();
    throw new Error('主界面尚未就绪');
  }
  const settings = roots.some(tr => tr.name === 'UISettingWindow');
  const panel = roots.some(tr => tr.name === 'UIReincarnationWindow');
  const confirm = roots.some(tr => tr.name === 'UIReincarnationConfirmWindow');
  const layer = confirm ? '转生确认' : panel ? '转生' : '主线';
  const allowedWindows = args.cycle ? ['UIReincarnationWindow','UIReincarnationConfirmWindow'] : ['UISettingWindow'];
  const blocked = windows.some(w => !w.startsWith('Main/') && !allowedWindows.includes(w.split('/')[1]));
  const ui = load('Hlwd.Framework.BaseEntity').UI;
  const windowOf = name => ui.GetOpenWindow(type('Hlwd.Game.' + name));
  const flags = load('System.Reflection.BindingFlags');
  const field = (obj,key) => obj.GetType().GetField(key, flags.Instance | flags.NonPublic | flags.Public).GetValue(obj);
  const systemId = load('cfg.ESystemID').Reincarnation;
  const rebirth = query.Reincarnation;
  const unlocked = entity.System.Check(systemId) && !entity.System.IsForceUnlocked(systemId);
  const selected = confirm ? field(windowOf('UIReincarnationConfirmWindow'),'m_ModeView') : null;
  const free = selected != null && selected.IsFree === true && selected.Mode === load('cfg.EReincarnationMode').Free &&
    selected.IsAd === false && selected.IsPurchase === false && selected.IsItem === false &&
    !selected.ProductId && selected.Multiplier === rebirth.FreeMultiplier;
  let tabId;
  if (!settings && !panel && !confirm && unlocked) {
    const main = windowOf('UIMainBottom');
    const target = puer.$ref(null);
    if (main && main.TryGetMainEntryTransform(systemId,target)) tabId = puer.$unref(target).gameObject.GetInstanceID();
  }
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
    if (!['UIMain','UISettingWindow','UIUpgradeWindow','UIMainBottom','UIReincarnationWindow','UIReincarnationConfirmWindow'].includes(root.name)) continue;
    const list = root.gameObject.GetComponentsInChildren(Button,false);
    for (let i=0; i<list.Length; i++) {
      const btn = list.GetValue(i);
      if (confirm) {
        if (free && root.name === 'UIReincarnationConfirmWindow' && btn.name === 'Btn_Confirm') inspect(btn,'免费转生','free-reset');
        continue;
      }
      if (panel) {
        if (root.name === 'UIReincarnationWindow' && btn.name === 'Btn_Rebirth') inspect(btn,'重生','view');
        continue;
      }
      if (root.name === 'UIMainBottom' && btn.gameObject.GetInstanceID() === tabId && btn.name === 'ItemBottomTab(Clone)') inspect(btn,'转生','view');
      if (settings && root.name === 'UISettingWindow' && btn.name === 'BtnClose') inspect(btn,'关闭设置','back');
      if (!settings && root.name === 'UIMain' && btn.name === 'ui#SettingEntry') inspect(btn,'设置','view');
      if (!settings && root.name === 'UIUpgradeWindow' && btn.name === 'Btn' && btn.transform.parent.name === 'ItemUpgradeAttr(Clone)') {
        const trigger = btn.gameObject.GetComponent(type('Hlwd.Game.PressRepeatTrigger'));
        if (!trigger || !trigger.isActiveAndEnabled || trigger.Pressed) continue;
        const owner = field(trigger,'m_Action')?.Target;
        if (!owner || owner.GetType().FullName !== 'Hlwd.Game.ItemUpgradeAttr' || !field(owner,'m_Bound')) continue;
        const uiButton = field(owner,'ui').Btn_UpgradeBottonItem;
        if (!uiButton || uiButton.GetInstanceID() !== btn.GetInstanceID()) continue;
        const label = ['升级攻击','升级攻速','升级金币获取'][Number(field(owner,'m_Type'))-1];
        if (label) inspect(btn,label,'upgrade');
      }
    }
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
  if (args.cycle && mode === 'mainline') {
    state.battleIncome = String(field(field(entity.Upgrade,'m_CoinIncomeSampler'),'m_Coins'));
    if (!args.press && phase === 'active') {
      const report = JSON.parse(load('Hlwd.Game.EnemyHpBarProbe').GetEnemyHpReport());
      state.enemyHp = {};
      for (const enemy of report) {
        if (enemy.damaged && Number.isFinite(enemy.ratio)) state.enemyHp[enemy.id] = enemy.ratio;
      }
    }
  }
  Object.assign(state, {unlocked,rebirth:rebirth.IsRebirthUnlocked,free,
    bonusFactor:rebirth.GetMultiplierBonusFactor(),freeMultiplier:rebirth.FreeMultiplier,
    resetMask:rebirth.ResetOnReincarnate ? rebirth.ResetTargets : 0});
  const visible = {screen:settings ? '设置' : blocked ? '弹窗' : mode === 'mainline' ? layer : mode, blocked, controls};
  if (!args.press) return snapshot(visible,state,targets,windows);

  const cmd = args.press;
  const matches = targets.filter(t => t.label === cmd.label);
  const reject = reason => ({sent:false,frame,reason});
  if (blocked || phase !== 'active' || mode !== 'mainline' || cmd.session !== session || cmd.battle !== instance ||
      !Number.isSafeInteger(cmd.frame) || cmd.frame > frame || frame - cmd.frame > 600 ||
      matches.length !== 1 || matches[0].id !== cmd.id || !buttons.has(cmd.id) || load('UnityEngine.Input').GetMouseButton(0)) {
    return reject('窗口、战斗或命中目标已改变，或用户正在操作');
  }
  const receipt = {sent:true,frame,id:cmd.id};
  let attr;
  if (args.cycle === true) {
    if (settings || cmd.screen !== visible.screen || cmd.level !== state.running || state.level !== state.running) return reject('场景已变化');
    const index = ['升级攻击','升级攻速','升级金币获取'].indexOf(cmd.label);
    if (index >= 0 && layer === '主线') {
      const key = ['attack','speed','income'][index];
      attr = [attrs.Attack,attrs.AttackSpeed,attrs.CoinGain][index];
      if (!affordable[key] || cmd.price !== quotes[key] || cmd.beforeLevel !== levels[key]) return reject('升级报价或等级变化');
      receipt.beforeCoins = state.coins;
      receipt.beforeLevel = levels[key];
    } else {
      if (args.upgradesOnly) return reject('限次升级禁止进入转生流程');
      const expected = {'主线':'转生','转生':'重生','转生确认':'免费转生'}[layer];
      if (cmd.label !== expected || !unlocked || !state.rebirth || state.pending !== cmd.pending || BigInt(state.pending) <= 0n) {
        return reject('不符合转生入口条件');
      }
      if (confirm && (!free || state.resetMask !== 15 || cmd.wallet !== state.wallet || cmd.highest !== state.highest ||
          cmd.bonusFactor !== state.bonusFactor || cmd.freeMultiplier !== state.freeMultiplier)) return reject('免费转生模式或收益已变化');
    }
  } else if (cmd.label !== (settings ? '关闭设置' : '设置')) return reject('未授权养成操作');
  const {button,pointer} = buttons.get(cmd.id);
  const repeat = attr === undefined ? null : button.gameObject.GetComponent(type('Hlwd.Game.PressRepeatTrigger'));
  if (attr !== undefined && (!repeat || !repeat.isActiveAndEnabled || repeat.Pressed)) return reject('升级按压组件不可用');
  try {
    button.OnPointerDown(pointer);
    if (repeat) repeat.OnPointerDown(pointer);
  } finally {
    try { if (repeat) repeat.OnPointerUp(pointer); }
    finally { button.OnPointerUp(pointer); }
  }
  button.OnPointerClick(pointer);
  if (attr !== undefined) {
    receipt.afterLevel = query.Upgrade.GetLevel(attr);
    receipt.afterCoins = String(entity.Backpack.GetPropsCount(prop.Coin));
  }
  return receipt;
}
