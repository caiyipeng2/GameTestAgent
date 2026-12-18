const risky = /[$€£¥￥]|广告|购买|付费|支付|清档|充值|删除|重置|注销|兑换|订阅|抽奖|分享|授权|\b(buy|pay|purchase|ads?|delete|reset|subscribe|share|install|watch|erase|confirm)\b/i;

function text(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('缺少可见的界面或控件名称');
  return value.trim();
}

export function observeFrame(raw, previous, withState) {
  const {seq, visible, last} = raw;
  if (!Number.isSafeInteger(seq) || seq < 0 || (previous && seq <= previous.seq)) {
    throw new Error('seq 必须是严格递增的非负整数');
  }
  if (!Array.isArray(visible?.controls)) throw new Error('缺少 visible.controls 列表');
  const values = visible.values ?? {};
  if (typeof values !== 'object' || Array.isArray(values) || Object.values(values).some(v =>
    typeof v !== 'string' && typeof v !== 'boolean' && !Number.isFinite(v))) {
    throw new Error('visible.values 只能包含可见标量');
  }
  const controls = visible.controls.map(c => ({
    label: text(c.label), kind: ['back','view','upgrade','free-reset'].includes(c.kind) ? c.kind : 'unknown',
    enabled: c.enabled === true, covered: c.covered !== undefined && c.covered !== false
  }));
  const frame = {seq, visible: {screen: text(visible.screen), controls, values: {...values},
    blocked: visible.blocked !== undefined && visible.blocked !== false}};
  if (withState) frame.state = structuredClone(raw.state ?? {});
  if (last != null) {
    const control = previous?.visible.controls.find(c => c.label === last.label);
    if (!control || last.seq !== previous.seq || !['applied', 'blocked'].includes(last.status) ||
        previous.visible.controls.filter(c => c.label === last.label).length !== 1) {
      throw new Error('回执须指向前一帧唯一可见控件，并标明 applied 或 blocked');
    }
    if (last.status === 'applied' && (!control.enabled || control.covered || previous.visible.blocked)) {
      throw new Error('成功回执与前一帧可操作状态冲突');
    }
    frame.last = {seq:last.seq, label:control.label, kind:control.kind, status:last.status};
  }
  return frame;
}

export function candidates(visible) {
  if (visible.blocked) return [];
  const counts = new Map();
  for (const {label} of visible.controls) counts.set(label, (counts.get(label) ?? 0) + 1);
  return visible.controls.filter(c => c.enabled && !c.covered && counts.get(c.label) === 1 &&
    c.kind !== 'unknown' && !risky.test(c.label.normalize('NFKC')));
}
