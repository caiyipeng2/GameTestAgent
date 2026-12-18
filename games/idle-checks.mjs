export function amount(value) {
  return parseAmount(value, false);
}

export function upgradeCost(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= Number.MAX_SAFE_INTEGER) {
    value = String(value);
  }
  return parseAmount(value, true);
}

function parseAmount(value, roundCost) {
  if (Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value !== 'string' || value.length > 5000) return null;
  const parts = /^([+-]?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(value);
  if (!parts) return null;
  const [, sign, whole, decimals = '', exponent = 0] = parts;
  const power = Number(exponent) - decimals.length;
  if (Math.abs(power) > 5000) return null;
  const digits = BigInt(sign + whole + decimals);
  const scale = 10n ** BigInt(Math.abs(power));
  if (power >= 0) return digits * scale;
  if (roundCost && digits > 0n) return (digits + scale - 1n) / scale;
  return digits % scale === 0n ? digits / scale : null;
}

function compare(rule, expected, actual) {
  const status = expected == null || actual == null ? 'inconclusive' :
    expected === actual ? 'consistent' : 'suspect';
  return {rule, status, expected: expected?.toString() ?? null, actual: actual?.toString() ?? null};
}

function resetChecks(a, b, info) {
  if (b.resetSettled !== true || b.phase !== 'active' || b.mode !== 'mainline') {
    return [compare('resetSettled',true,null)];
  }
  const mask = info.reset;
  const results = [compare('highest',a.highest,b.highest),
    compare('battle',true,a.battle && b.battle ? a.battle !== b.battle : null)];
  if (mask & 1) {
    results.push(compare('level',1,b.level),compare('threshold',
      Number.isSafeInteger(a.highest) ? Math.max(0,a.highest-1) : null,b.threshold));
  }
  if (mask & 2) {
    const earned = b.killed > 0 ? amount(b.battleIncome) : 0n;
    results.push(compare('coins',earned,amount(b.coins)));
  }
  if (mask & 4) results.push(compare('pending',0n,amount(b.pending)));
  if (mask & 8) {
    const levels = Object.keys(info.limits).map(k => b.levels?.[k]);
    results.push(compare('levels',true,levels.every(Number.isSafeInteger) ? levels.every(n => n === 0) : null));
  }
  const wallet = amount(a.wallet), pending = amount(a.pending), factor = amount(a.bonusFactor);
  let expected = null;
  if (wallet != null && pending > 0n && factor > 0n) {
    const credit = pending * BigInt(info.freeMultiplier) * factor;
    const max = (1n << 63n) - 1n;
    expected = wallet + (credit > max ? max : credit);
  }
  results.push(compare('wallet', expected, amount(b.wallet)));
  return results;
}

export function checkTransition(before, after, profile, tracks) {
  if (!before) return [];
  const a = before.state, b = after.state;
  const performed = after.last?.status === 'applied' ? after.last : null;
  if (performed?.kind === 'free-reset' && performed.label === '免费转生') {
    return resetChecks(a,b,profile.info);
  }
  const checks = [];
  if (Number.isSafeInteger(b.cleared) && a.mode === 'mainline') {
    const pending = amount(a.pending);
    const known = a.level === b.cleared && Number.isSafeInteger(a.threshold) && pending != null;
    const expected = known ? pending + BigInt(profile.bonus(b.cleared,a.threshold)) : null;
    checks.push(compare('pending',expected,amount(b.pending)));
  }
  if (performed?.kind === 'upgrade') {
    const key = tracks.find(t => t.label === performed.label)?.key;
    const same = key && a.battle && a.battle === b.battle && a.mode === b.mode && b.phase === 'active';
    const level = a.levels?.[key];
    const coins = amount(a.coins), delta = amount(b.otherCoinDelta), quote = upgradeCost(a.quotes?.[key]);
    const expected = same && coins != null && delta != null && quote > 0n ? coins + delta - quote : null;
    checks.push(compare('coins',expected,amount(b.coins)),
      compare('upgrade',same && Number.isSafeInteger(level) ? level + 1 : null,b.levels?.[key]));
  }
  return checks;
}
