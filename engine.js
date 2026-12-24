// Pure calculation engine — no DOM, no Firebase. All dates are 'YYYY-MM-DD' strings handled in UTC.
export const r3 = n => Math.round((+n || 0) * 1000) / 1000;
export const fmt = n => (r3(n)).toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const MS = 86400000;
export const toD = s => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
export const toS = d => d.toISOString().slice(0, 10);
export const addDays = (s, n) => toS(new Date(toD(s).getTime() + n * MS));
export const wd = s => toD(s).getUTCDay(); // 0 Sun .. 4 Thu, 5 Fri, 6 Sat
export const dayDiff = (a, b) => Math.round((toD(b) - toD(a)) / MS);
export const todayStr = () => { const t = new Date(); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; };
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const niceDate = s => { const d = toD(s); return `${WEEKDAYS[d.getUTCDay()].slice(0, 3)} ${d.getUTCDate()} ${MON[d.getUTCMonth()]}`; };
export const niceDateY = s => { const d = toD(s); return `${d.getUTCDate()} ${MON[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
export const monthLabel = key => { const [y, m] = key.split('-').map(Number); return `${MON[m - 1]} ${y}`; };
export const addMonths = (key, n) => { let [y, m] = key.split('-').map(Number); m += n; while (m > 12) { m -= 12; y++; } while (m < 1) { m += 12; y--; } return `${y}-${String(m).padStart(2, '0')}`; };
const ymd = (y, m, d) => { const last = new Date(Date.UTC(y, m, 0)).getUTCDate(); return `${y}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`; };
// Bahrain weekend: Friday -> Thursday before, Saturday -> Thursday before
export const shiftWeekend = s => wd(s) === 5 ? addDays(s, -1) : wd(s) === 6 ? addDays(s, -2) : s;
const sumBy = (arr, f) => arr.reduce((a, x) => a + (+f(x) || 0), 0);

export function makeEngine(state) {
  // state: { settings, plans:{versions:[]}, items:[...] , today }
  const S = state.settings;
  const today = state.today || todayStr();
  const items = state.items || [];
  const K = k => items.filter(i => i.kind === k);
  const cache = {};
  const memo = (key, fn) => (key in cache ? cache[key] : (cache[key] = fn()));

  // ---------- Periods ----------
  const salaryDate = key => { const [y, m] = key.split('-').map(Number); return shiftWeekend(ymd(y, m, S.salaryDay || 25)); };
  const period = key => memo('p' + key, () => {
    const start = salaryDate(key), next = addMonths(key, 1);
    const end = addDays(salaryDate(next), -1);
    const [ny, nm] = next.split('-').map(Number);
    const subsidy = shiftWeekend(ymd(ny, nm, S.subsidyDay || 15));
    return { key, start, end, subsidy, label: `${monthLabel(key)} salary`, days: dayDiff(start, end) + 1 };
  });
  const periodKeyFor = d => { const k = d.slice(0, 7); return d >= period(k).start ? k : addMonths(k, -1); };
  const currentKey = periodKeyFor(today);
  const firstKey = S.firstPeriod || '2026-10';

  // ---------- Plan ----------
  const versions = () => [...(state.plans?.versions || [])].sort((a, b) => a.from < b.from ? -1 : 1);
  const planFor = key => { let p = null; for (const v of versions()) if (v.from <= key) p = v; return p || versions()[0]; };

  // ---------- Hangout days ----------
  const hangWd = d => { let w = 4; for (const h of [...(S.hangoutDays || [])].sort((a, b) => a.from < b.from ? -1 : 1)) if (h.from <= d) w = h.wd; return w; };
  const isHang = d => wd(d) === hangWd(d);
  const isHangSplit = d => isHang(d) && d >= (S.hangSplitFrom || '0000-00-00');
  const dailyLine = key => (planFor(key)?.lines || []).find(l => l.type === 'daily');
  const periodSplit = key => memo('sp' + key, () => {
    const p = period(key), plan = planFor(key);
    const rate = +plan?.dailyRate || 0, alloc = +(dailyLine(key)?.amount) || 0;
    const days = []; for (let d = p.start; d <= p.end; d = addDays(d, 1)) days.push(d);
    const h = days.filter(isHang).length, n = days.length;
    const share = h ? (alloc - rate * (n - h)) / h : 0;
    return { rate, alloc, share, hangDays: h, normalDays: n - h, days, dailyTotal: rate * (n - h), hangTotal: share * h };
  });
  const splitFrom = S.hangSplitFrom || '0000-00-00';
  const budgetOn = d => { const s = periodSplit(periodKeyFor(d)); if (!isHang(d)) return { daily: s.rate, hangout: 0 }; return d < splitFrom ? { daily: s.share, hangout: 0 } : { daily: 0, hangout: s.share }; };
  const accrued = (to, which) => memo(`acc${which}${to}`, () => { let t = 0; for (let d = S.trackStart; d <= to; d = addDays(d, 1)) t += budgetOn(d)[which]; return t; });

  // ---------- Daily ----------
  const dailyExp = K('daily'), repays = K('repay'), hangExp = K('hangout'), writeoffs = K('writeoff');
  // only your own share counts; money someone owes you is a receivable, not spending (unless written off)
  const own = e => (+e.amount || 0) - (e.owedBy ? (+e.owedAmt || 0) : 0);
  const ownSpent = (pred) => sumBy(dailyExp.filter(pred), own) + sumBy(writeoffs.filter(pred), w => w.amount);
  const dailyBal = (to = today) => (+S.dailyOpening || 0) + accrued(to, 'daily') - ownSpent(e => e.date <= to);
  const curEnd = () => period(currentKey).end;
  const spentDaily = (from, to) => ownSpent(e => e.date >= from && e.date <= to);
  const dailyLeft = () => (+S.dailyOpening || 0) + accrued(curEnd(), 'daily') - ownSpent(() => true);
  const dailyDaysLeft = () => { let n = 0; for (let d = today; d <= curEnd(); d = addDays(d, 1)) if (!isHangSplit(d)) n++; return n; };
  const owedPeople = () => {
    const m = {};
    for (const e of dailyExp) if (e.owedBy && +e.owedAmt) { const k = e.owedBy.trim(); m[k] = m[k] || { name: k, owed: 0, repaid: 0, entries: [], repays: [] }; m[k].owed += +e.owedAmt; m[k].entries.push(e); }
    for (const r of repays) { const k = r.person.trim(); m[k] = m[k] || { name: k, owed: 0, repaid: 0, entries: [], repays: [] }; m[k].repaid += +r.amount; m[k].repays.push(r); }
    for (const w of writeoffs) { const k = w.person.trim(); m[k] = m[k] || { name: k, owed: 0, repaid: 0, entries: [], repays: [] }; m[k].written = (m[k].written || 0) + +w.amount; (m[k].writeoffs = m[k].writeoffs || []).push(w); }
    return Object.values(m).map(p => ({ written: 0, writeoffs: [], ...p, outstanding: r3(p.owed - p.repaid - (p.written || 0)) }));
  };
  const owedTotal = () => sumBy(owedPeople(), p => Math.max(0, p.outstanding));
  const dailyRows = key => {
    const s = periodSplit(key);
    return s.days.filter(d => d >= S.trackStart).map(d => {
      const b = budgetOn(d).daily, ex = dailyExp.filter(e => e.date === d), act = ownSpent(e => e.date === d);
      const past = d <= today || ex.length > 0;
      return { date: d, hang: isHangSplit(d), budget: b, actual: act, entries: ex, diff: past ? b - act : null, bal: past ? dailyBal(d) : null };
    });
  };

  // ---------- Hangouts ----------
  const hangBal = (to = today) => (+S.hangOpening || 0) + accrued(to, 'hangout') - sumBy(hangExp.filter(e => e.date <= to), e => e.amount);
  const hangRows = key => periodSplit(key).days.filter(d => d >= S.trackStart && (isHangSplit(d) || hangExp.some(e => e.date === d))).map(d => {
    const added = budgetOn(d).hangout, spent = sumBy(hangExp.filter(e => e.date === d), e => e.amount);
    return { date: d, added, spent, hang: isHangSplit(d), bal: d <= today ? hangBal(d) : null };
  });
  const hangLeft = () => (+S.hangOpening || 0) + accrued(curEnd(), 'hangout') - sumBy(hangExp, e => e.amount);
  const nextHangDay = (from = today) => { for (let d = from, i = 0; i < 400; d = addDays(d, 1), i++) if (isHangSplit(d)) return d; return null; };
  const hangDaysOf = key => periodSplit(key).days.filter(isHangSplit).filter(d => d >= S.trackStart).map(d => {
    const spent = sumBy(hangExp.filter(e => e.date === d), e => e.amount);
    return { date: d, share: periodSplit(key).share, spent, bal: d <= today ? hangBal(d) : null };
  });

  // ---------- Liabilities ----------
  const liabs = () => S.liabilities || [];
  const liabPays = id => K('liabPay').filter(p => p.liab === id).sort((a, b) => a.date < b.date ? -1 : 1);
  const loanLine = (key, id) => (planFor(key)?.lines || []).find(l => l.type === 'loan' && l.liab === id);
  // auto schedule: one installment per salary period, marked paid on salary day
  const autoSchedule = id => memo('as' + id, () => {
    const L = liabs().find(l => l.id === id); if (!L || !L.auto) return [];
    const out = []; let autoSoFar = 0; const manual = liabPays(id);
    for (let k = L.start, i = 0; i < 120; k = addMonths(k, 1), i++) {
      const p = period(k);
      let rem = +L.total - autoSoFar - sumBy(manual.filter(m => m.date < p.start), m => m.amount);
      if (rem <= 0.0005) break;
      const planned = +(loanLine(k, id)?.amount ?? (L.total / (L.installments || 1)));
      const amt = Math.min(planned, rem); rem -= amt; autoSoFar += amt;
      out.push({ key: k, n: out.length + 1, date: p.start, amount: amt, paid: p.start <= today, after: Math.max(0, rem) });
    }
    return out;
  });
  const liabStatus = id => {
    const L = liabs().find(l => l.id === id); if (!L) return null;
    const manual = liabPays(id), sched = autoSchedule(id);
    const paidAuto = sumBy(sched.filter(s => s.paid), s => s.amount);
    const paidManual = sumBy(manual.filter(m => m.date <= today), m => m.amount);
    const paid = paidAuto + paidManual, remaining = Math.max(0, L.total - paid);
    let payoff = null;
    if (L.auto) { const last = sched[sched.length - 1]; payoff = last ? period(last.key).label : null; }
    else if (remaining <= 0.0005) payoff = 'Paid off';
    else if (manual.length) { const avg = paidManual / new Set(manual.map(m => m.date.slice(0, 7))).size; if (avg > 0) payoff = monthLabel(addMonths(manual[manual.length - 1].date.slice(0, 7), Math.ceil(remaining / avg))); }
    return { ...L, paid, remaining, pct: L.total ? Math.min(1, paid / L.total) : 0, payoff, sched, manual, avg: manual.length ? paidManual / new Set(manual.map(m => m.date.slice(0, 7))).size : 0 };
  };
  const loanAmountFor = (key, id) => { const s = autoSchedule(id).find(x => x.key === key); return s ? s.amount : 0; };

  // ---------- Savings goals ----------
  const goals = () => K('goal').sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.name < b.name ? -1 : 1));
  const goalOuts = id => [...K('goalOut').filter(o => o.goal === id).map(o => ({ ...o, src: 'manual' })),
    ...K('liabPay').filter(p => p.fromGoal === id).map(p => ({ date: p.date, amount: p.amount, note: `Paid ${liabs().find(l => l.id === p.liab)?.name || 'liability'}`, src: 'liab', id: p.id }))]
    .sort((a, b) => a.date < b.date ? -1 : 1);
  const fixedMonthly = (g, key) => { let m = +g.monthly || 0; for (const h of [...(g.monthlyHist || [])].sort((a, b) => a.from < b.from ? -1 : 1)) if (h.from <= key) m = +h.amount; return m; };
  // Simulate a goal up to date `until` (inclusive). Contributions happen on each salary day.
  const addYearS = s => { const [y, m, d] = s.split('-').map(Number); return ymd(y + 1, m, d); };
  // 1) How much each salary period saves (amounts only). By the next salary day every earlier saving has arrived,
  //    so the amounts do not depend on whether the money came with the salary or the subsidy.
  const goalPlan = (g, untilKey) => memo(`gp${g.id}${untilKey}`, () => {
    let bal = +g.opening || 0, due = g.mode === 'target' ? g.due : null;
    const contrib = {}, cash = [], outs = goalOuts(g.id); let oi = 0;
    const flush = limit => {
      while (true) {
        const nextOut = oi < outs.length && outs[oi].date < limit ? outs[oi] : null;
        const cashDue = g.mode === 'target' && g.autoCash !== false && due && due < limit ? due : null;
        if (!nextOut && !cashDue) break;
        if (cashDue && (!nextOut || cashDue <= nextOut.date)) { bal -= +g.target; cash.push({ date: cashDue, amount: +g.target }); due = g.repeat ? addYearS(cashDue) : null; }
        else { bal -= +nextOut.amount; oi++; }
      }
    };
    for (let k = g.startPeriod, i = 0; i < 400 && k <= untilKey; k = addMonths(k, 1), i++) {
      const p = period(k); flush(p.start);
      let c = 0;
      if (g.mode === 'fixed') c = fixedMonthly(g, k);
      else if (due) {
        // only count salaries whose money (incl. the subsidy part) arrives before the money is needed
        let tDue = due, have = bal;
        if (p.subsidy > due) { if (g.repeat) { tDue = addYearS(due); have = bal - (+g.target); } else tDue = null; }
        if (tDue) { let n = 0; for (let q = k; period(q).subsidy <= tDue && n < 400; q = addMonths(q, 1)) n++; c = n ? Math.max(0, +g.target - have) / n : 0; }
      }
      c = r3(c); bal += c; contrib[k] = c;
    }
    return { contrib, cash, nextDue: due };
  });
  const goalContribFor = (g, key) => key < g.startPeriod ? 0 : (goalPlan(g, key).contrib[key] || 0);
  // 2) What the pot actually holds on a date: the salary part lands on salary day, the subsidy part on subsidy day.
  const goalSim = (g, until) => memo(`gs${g.id}${until}`, () => {
    const untilKey = periodKeyFor(until) < g.startPeriod ? g.startPeriod : periodKeyFor(until);
    const plan = goalPlan(g, addMonths(untilKey, 1));
    const ev = [];
    for (const [k, c] of Object.entries(plan.contrib)) {
      if (!c) continue; const p = period(k); // savings arrive with the subsidy
      ev.push({ date: p.subsidy, amount: c, note: `${monthLabel(k)} saving (from subsidy)` });
    }
    plan.cash.forEach(x => ev.push({ date: x.date, amount: -x.amount, note: `Cashed out for ${g.name}` }));
    goalOuts(g.id).forEach(o => ev.push({ date: o.date, amount: -o.amount, note: o.note || 'Withdrawal' }));
    ev.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : b.amount - a.amount);
    const events = ev.filter(e => e.date <= until);
    const balance = (+g.opening || 0) + events.reduce((a, e) => a + e.amount, 0);
    let nextDue = g.mode === 'target' ? g.due : null; if (nextDue && g.repeat) while (nextDue < until) nextDue = addYearS(nextDue);
    return { balance, contrib: plan.contrib, events, nextDue, future: ev.filter(e => e.date > until) };
  });

  // ---------- Plan lines for a period (incl. generated goal lines) ----------
  const linesFor = key => memo('lf' + key, () => {
    const plan = planFor(key); if (!plan) return { plan: null, lines: [] };
    const lines = (plan.lines || []).map(l => {
      let amount = +l.amount || 0;
      if (l.type === 'loan') amount = loanAmountFor(key, l.liab);
      return { ...l, amount, fromSub: 0 };
    });
    for (const g of goals()) if (key >= g.startPeriod) {
      const c = goalContribFor(g, key);
      lines.push({ id: 'goal:' + g.id, name: g.name, group: 'Savings & debts', amount: c, type: 'goal', goalId: g.id, fromSub: 0 });
    }
    // Subsidy pays savings lines first (old fixed subsidy lines keep their stored split)
    let sub = +plan.subsidy || 0;
    for (const l of lines) if (l.subsidyFixed != null) { l.fromSub = Math.min(+l.subsidyFixed, l.amount); sub -= l.fromSub; }
    for (const l of lines) if (l.type === 'goal') { const t = Math.max(0, Math.min(l.amount, sub)); l.fromSub = t; sub -= t; }
    // Savings pots are paid from the subsidy only, never from the salary
    let subShort = 0;
    lines.forEach(l => { if (l.type === 'goal') { subShort += l.amount - l.fromSub; l.fromSal = 0; } else l.fromSal = r3(l.amount - l.fromSub); l.fromSub = r3(l.fromSub); });
    const total = sumBy(lines, l => l.amount);
    const income = (+plan.salary || 0) + (+plan.subsidy || 0);
    return { plan, lines, total, income, unassigned: income - total, subUnassigned: Math.max(0, sub), subShort: r3(subShort), salUnassigned: (+plan.salary || 0) - sumBy(lines, l => l.fromSal) };
  });

  // ---------- Credit card ----------
  const cardExp = K('cardExp'), cardPay = K('cardPay');
  const cats = () => S.card?.categories || [];
  const catOwing = (cat, to = '9999-12-31', excludeId) => sumBy(cardExp.filter(e => e.cat === cat && e.date <= to), e => e.amount) - sumBy(cardPay.filter(p => p.cat === cat && p.date <= to && p.id !== excludeId), p => p.amount);
  const cardSummary = () => {
    const rows = cats().map(c => {
      const spent = sumBy(cardExp.filter(e => e.cat === c.name), e => e.amount), paid = sumBy(cardPay.filter(p => p.cat === c.name), p => p.amount);
      const month = sumBy(cardExp.filter(e => e.cat === c.name && e.date.slice(0, 7) === today.slice(0, 7)), e => e.amount);
      return { ...c, spent, paid, owing: spent - paid, month };
    });
    const catTotal = sumBy(rows, r => r.owing);
    const cardLiabs = liabs().filter(l => l.onCard).map(l => liabStatus(l.id));
    const liabTotal = sumBy(cardLiabs, l => l.remaining);
    const total = catTotal + liabTotal, limit = +S.card?.limit || 0;
    const dd = +S.card?.dueDay || 0; let due = null;
    if (dd) { const [y, m] = today.split('-').map(Number); due = ymd(y, m, dd); if (due < today) { const nk = addMonths(today.slice(0, 7), 1).split('-').map(Number); due = ymd(nk[0], nk[1], dd); } }
    return { rows, catTotal, cardLiabs, liabTotal, total, limit, available: limit ? limit - total : null, due, daysToDue: due ? dayDiff(today, due) : null };
  };
  const cardMonth = mk => cats().map(c => {
    const spent = sumBy(cardExp.filter(e => e.cat === c.name && e.date.slice(0, 7) === mk), e => e.amount);
    const paid = sumBy(cardPay.filter(p => p.cat === c.name && p.date.slice(0, 7) === mk), p => p.amount);
    const end = toS(new Date(Date.UTC(+mk.slice(0, 4), +mk.slice(5, 7), 0)));
    return { ...c, spent, paid, owingEnd: catOwing(c.name, end), pct: +c.cap ? spent / c.cap : null };
  });

  // ---------- Shared summary for viewer ----------
  const sharedHangouts = () => {
    const k = currentKey, nd = nextHangDay(today);
    const recent = [...hangExp].sort((a, b) => a.date < b.date ? 1 : -1).slice(0, 30).map(e => ({ date: e.date, amount: r3(e.amount), note: e.note || '' }));
    const pd = hangDaysOf(k); return { balance: r3(hangBal()), periodLeft: r3(hangLeft()), rows: hangRows(k).map(r => ({ date: r.date, added: r3(r.added), spent: r3(r.spent), bal: r.bal == null ? null : r3(r.bal) })), periodTotal: r3(pd.reduce((a, d) => a + d.share, 0)), periodDays: pd.length, spentPeriod: r3(sumBy(hangExp.filter(e => e.date >= period(k).start && e.date <= period(k).end), e => e.amount)), nextDay: nd, nextShare: nd ? r3(periodSplit(periodKeyFor(nd)).share) : 0, weekday: WEEKDAYS[hangWd(today)], period: period(k).label, periodEnd: period(k).end, upcoming: hangDaysOf(k).filter(d => d.date >= today).map(d => ({ date: d.date, share: r3(d.share) })), recent,
      // for Bayan's view to roll forward on its own: this salary and the next two
      ahead: [k, addMonths(k, 1), addMonths(k, 2)].map(q => ({ label: period(q).label, start: period(q).start, end: period(q).end, rows: hangRows(q).map(r => ({ date: r.date, added: r3(r.added), spent: r3(r.spent) })) })) };
  };

  return { S, today, items, hangRows, goalPlan, curEnd, dailyLeft, dailyDaysLeft, spentDaily, hangLeft, isHangSplit, period, periodKeyFor, currentKey, firstKey, planFor, versions, isHang, hangWd, periodSplit, budgetOn, dailyBal, cashNow: () => dailyBal() - sumBy(owedPeople(), p => Math.max(0, p.outstanding)), owedPeople, owedTotal, dailyRows, hangBal, nextHangDay, hangDaysOf, liabs, liabStatus, liabPays, autoSchedule, goals, goalSim, goalOuts, goalContribFor, fixedMonthly, linesFor, cats, catOwing, cardSummary, cardMonth, sharedHangouts, K };
}
