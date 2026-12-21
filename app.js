import { makeEngine, r3, fmt, todayStr, niceDate, niceDateY, monthLabel, addMonths, addDays, WEEKDAYS, toD } from './engine.js';
import { FIREBASE_CONFIG } from './config.js';

// ======================= STORE =======================
const DEMO = !FIREBASE_CONFIG.apiKey || new URLSearchParams(location.search).has('demo');
const st = { role: null, user: null, items: [], settings: null, plans: null, checks: {}, access: null, shared: null, ready: false };
let api = null; // {add, update, remove, setConfig, setAccess, batchAdd, signOut}
let fb = null;

async function initDemo() {
  const key = 'mymoney-demo';
  const load = () => JSON.parse(localStorage.getItem(key) || 'null');
  let db = load();
  if (!db) {
    const { SEED_SETTINGS, SEED_PLANS } = await import('./seedconfig.js');
    db = { items: [], settings: null, plans: null, checks: {}, access: { owner: 'demo', viewers: [] } };
  }
  const save = () => { localStorage.setItem(key, JSON.stringify(db)); Object.assign(st, { items: db.items, settings: db.settings, plans: db.plans, checks: db.checks, access: db.access }); render(); };
  const id = () => Math.random().toString(36).slice(2, 12);
  api = {
    add: async x => { db.items.push({ id: id(), ...x }); save(); },
    batchAdd: async xs => { xs.forEach(x => db.items.push({ id: id(), ...x })); save(); },
    update: async (i, p) => { const it = db.items.find(x => x.id === i); Object.assign(it, p); for (const k in p) if (p[k] === undefined) delete it[k]; save(); },
    remove: async i => { db.items = db.items.filter(x => x.id !== i); save(); },
    setConfig: async (n, v) => { db[n] = v; save(); },
    setCheck: async (k, v) => { db.checks[k] = v; save(); },
    setAccess: async v => { db.access = v; save(); },
    writeShared: async () => {},
    wipe: async () => { db.items = []; save(); },
    signOut: async () => { localStorage.removeItem(key); location.reload(); }
  };
  st.role = 'owner'; st.user = { email: 'demo mode' }; st.ready = true; save();
}

async function initFirebase() {
  const V = '10.12.2', B = `https://www.gstatic.com/firebasejs/${V}/`;
  const [{ initializeApp }, A, F] = await Promise.all([import(B + 'firebase-app.js'), import(B + 'firebase-auth.js'), import(B + 'firebase-firestore.js')]);
  const app = initializeApp(FIREBASE_CONFIG);
  const auth = A.getAuth(app);
  let db; try { db = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) }); } catch { db = F.getFirestore(app); }
  fb = { A, F, auth, db };
  const c = n => F.doc(db, 'config', n);
  api = {
    add: x => F.addDoc(F.collection(db, 'items'), clean(x)),
    batchAdd: async xs => { for (let i = 0; i < xs.length; i += 400) { const b = F.writeBatch(db); xs.slice(i, i + 400).forEach(x => b.set(F.doc(F.collection(db, 'items')), clean(x))); await b.commit(); } },
    update: (i, p) => F.updateDoc(F.doc(db, 'items', i), Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v === undefined ? F.deleteField() : v]))),
    remove: i => F.deleteDoc(F.doc(db, 'items', i)),
    setConfig: (n, v) => F.setDoc(c(n), clean(v)),
    setCheck: (k, v) => F.setDoc(c('checks'), { [k]: v }, { merge: true }),
    setAccess: v => F.setDoc(c('access'), clean(v)),
    writeShared: v => F.setDoc(F.doc(db, 'shared', 'hangouts'), clean(v)),
    wipe: async () => { const snap = await F.getDocs(F.collection(db, 'items')); const ids = snap.docs.map(d => d.id); for (let i = 0; i < ids.length; i += 400) { const b = F.writeBatch(db); ids.slice(i, i + 400).forEach(x => b.delete(F.doc(db, 'items', x))); await b.commit(); } },
    signOut: () => A.signOut(auth)
  };
  A.getRedirectResult(auth).catch(e => toast(e.message));
  A.onAuthStateChanged(auth, async user => {
    unsubAll(); Object.assign(st, { user, role: null, ready: false, items: [], settings: null, plans: null, checks: {}, access: null, shared: null });
    if (!user) { st.ready = true; return render(); }
    render();
    try {
      const a = await F.getDoc(c('access'));
      if (!a.exists()) { st.role = 'unclaimed'; st.ready = true; return render(); }
      st.access = a.data(); st.role = 'owner'; subscribeOwner();
    } catch (e) {
      try { await F.getDoc(F.doc(db, 'shared', 'hangouts')); st.role = 'viewer'; subscribeViewer(); }
      catch { st.role = 'none'; st.ready = true; render(); }
    }
  });
}
const clean = x => JSON.parse(JSON.stringify(x));
let unsubs = [];
const unsubAll = () => { unsubs.forEach(u => u()); unsubs = []; };
function subscribeOwner() {
  const { F, db } = fb; let got = new Set();
  const done = n => { got.add(n); if (got.size >= 4) { st.ready = true; } render(); };
  unsubs.push(F.onSnapshot(F.collection(db, 'items'), s => { st.items = s.docs.map(d => ({ id: d.id, ...d.data() })); done('items'); }, err));
  for (const n of ['settings', 'plans', 'checks', 'access']) unsubs.push(F.onSnapshot(F.doc(db, 'config', n), s => { st[n] = s.exists() ? s.data() : (n === 'checks' ? {} : null); done(n); }, err));
}
function subscribeViewer() {
  const { F, db } = fb;
  unsubs.push(F.onSnapshot(F.doc(db, 'shared', 'hangouts'), s => { st.shared = s.exists() ? s.data() : null; st.ready = true; render(); }, err));
}
const err = e => toast('Sync error: ' + e.message);
async function signIn() {
  const { A, auth } = fb; const p = new A.GoogleAuthProvider(); p.setCustomParameters({ prompt: 'select_account' });
  try { await A.signInWithPopup(auth, p); } catch (e) { if (/popup/.test(e.code)) await A.signInWithRedirect(auth, p); else toast(e.message); }
}

// ======================= UI HELPERS =======================
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const m = (n, cls = '') => `<span class="num ${cls}">${fmt(n)}</span>`;
const sg = n => r3(n) < 0 ? 'neg' : '';
const ui = { page: localStorage.getItem('mm-page') || 'budget', sel: {}, cardMonth: null, projMonth: null };
let E = null;
function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('on'), 2400); }
const PAGES = [['budget', '🧮', 'Budget'], ['daily', '📅', 'Daily'], ['hang', '🌙', 'Hangouts'], ['card', '💳', 'Card'], ['debts', '📉', 'Liabilities'], ['save', '🏦', 'Savings']];

function periodPicker(page) {
  const cur = ui.sel[page] || E.currentKey; const opts = [];
  for (let k = E.firstKey; k <= addMonths(E.currentKey, 12); k = addMonths(k, 1)) opts.push(k);
  return `<div class="persel"><button class="iconbtn" data-act="per" data-page="${page}" data-d="-1">‹</button>
   <select data-act="perSel" data-page="${page}">${opts.map(k => `<option value="${k}" ${k === cur ? 'selected' : ''}>${E.period(k).label}${k === E.currentKey ? ' (now)' : ''}</option>`).join('')}</select>
   <button class="iconbtn" data-act="per" data-page="${page}" data-d="1">›</button></div>`;
}
const selKey = page => ui.sel[page] || E.currentKey;

// ======================= FORMS =======================
let formCtx = null;
function openForm({ title, fields, onSave, onDelete, saveLabel = 'Save', extra = '' }) {
  formCtx = { fields, onSave, onDelete };
  $('#dlgBody').onclick = null; $('#dlgBody').oninput = null;
  $('#dlgBody').innerHTML = `<h3>${esc(title)}</h3><form id="frm">${fields.map(fieldHtml).join('')}${extra}
    <div class="btns"><button type="button" class="btn sec" data-act="close">Cancel</button><button class="btn" type="submit">${saveLabel}</button></div>
    ${onDelete ? `<div class="btns"><button type="button" class="btn danger" data-act="del">Delete</button></div>` : ''}</form>`;
  $('#dlg').showModal();
  $('#frm').onsubmit = async e => { e.preventDefault(); const v = readForm(); try { const r = await formCtx.onSave(v); if (r === false) return; $('#dlg').close(); } catch (x) { toast(x.message); } };
  $('#frm').oninput = () => fields.forEach(f => f.live && f.live(readForm()));
  fields.forEach(f => f.live && f.live(readForm()));
}
function fieldHtml(f) {
  if (f.type === 'html') return f.html;
  const id = 'f_' + f.name, v = f.value ?? '';
  let inp;
  if (f.type === 'select') inp = `<select id="${id}" name="${f.name}">${f.options.map(o => { const [val, lab] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(val)}" ${String(val) === String(v) ? 'selected' : ''}>${esc(lab)}</option>`; }).join('')}</select>`;
  else if (f.type === 'check') inp = `<label style="display:flex;gap:10px;align-items:center;color:var(--ink);font-weight:500"><input type="checkbox" id="${id}" name="${f.name}" ${v ? 'checked' : ''}>${esc(f.text || '')}</label>`;
  else if (f.type === 'money') inp = `<input id="${id}" name="${f.name}" type="number" inputmode="decimal" step="0.001" value="${v === '' || v == null ? '' : r3(v)}" ${f.req === false ? '' : 'required'}>`;
  else inp = `<input id="${id}" name="${f.name}" type="${f.type || 'text'}" value="${esc(v)}" ${f.req ? 'required' : ''} ${f.ph ? `placeholder="${esc(f.ph)}"` : ''}>`;
  return `<div class="fld" ${f.hideIf ? `data-hid="${f.name}"` : ''}>${f.type === 'check' ? '' : `<label for="${id}">${esc(f.label)}</label>`}${inp}<div class="hint" id="h_${f.name}">${f.hint || ''}</div></div>`;
}
function readForm() {
  const o = {};
  for (const f of formCtx.fields) {
    if (f.type === 'html') continue; const el = document.getElementById('f_' + f.name); if (!el) continue;
    o[f.name] = f.type === 'check' ? el.checked : f.type === 'money' ? (el.value === '' ? null : +el.value) : el.value;
  }
  return o;
}
const hint = (n, h) => { const el = document.getElementById('h_' + n); if (el) el.innerHTML = h; };
const showFld = (n, on) => { const el = document.getElementById('f_' + n)?.closest('.fld'); if (el) el.style.display = on ? '' : 'none'; };
const confirmDel = async (what, fn) => { if (confirm(`Delete ${what}? This cannot be undone.`)) { await fn(); $('#dlg').open && $('#dlg').close(); toast('Deleted'); } };

// ======================= RENDER =======================
function render() {
  const app = $('#app');
  if (!st.ready && st.user) { app.innerHTML = `<div class="login"><div class="sub">Loading your data…</div></div>`; return; }
  if (!DEMO && !st.user) { app.innerHTML = `<div class="login"><div style="font-size:44px">💰</div><h1 style="margin:0">My Money</h1><div class="sub">Budgets, daily spending, hangouts, card and savings in one place.</div><button class="btn" data-act="signin">Sign in with Google</button></div>`; return; }
  if (st.role === 'unclaimed') { app.innerHTML = `<div class="login"><h2>First-time setup</h2><div class="sub">This app has no owner yet. Signed in as <b>${esc(st.user.email)}</b>.<br>Make this account the owner? Only the owner can see and edit everything.</div><button class="btn" data-act="claim">Make me the owner</button><button class="btn sec" data-act="signout">Sign out</button></div>`; return; }
  if (st.role === 'none') { app.innerHTML = `<div class="login"><h2>No access</h2><div class="sub"><b>${esc(st.user.email)}</b> doesn't have access to this app.</div><button class="btn sec" data-act="signout">Sign out</button></div>`; return; }
  if (st.role === 'viewer') return renderViewer();
  if (!st.settings || !st.plans) { app.innerHTML = `<div class="login"><h2>Almost there</h2><div class="sub">Load your starting setup and the history from your two Excel trackers?</div><button class="btn" data-act="seed">Load setup and history</button><button class="btn sec" data-act="seedEmpty">Start with setup only (no history)</button></div>`; return; }
  E = makeEngine({ settings: st.settings, plans: st.plans, items: st.items });
  const P = { budget: pgBudget, daily: pgDaily, hang: pgHang, card: pgCard, debts: pgDebts, save: pgSave, settings: pgSettings };
  const title = ui.page === 'settings' ? 'Settings' : PAGES.find(p => p[0] === ui.page)?.[2];
  app.innerHTML = `<header><h1>${title}</h1>${DEMO ? '<span class="pill warn">Demo</span>' : ''}<button class="iconbtn" data-act="go" data-p="settings" aria-label="Settings">⚙︎</button></header>
   <main>${(P[ui.page] || pgBudget)()}</main>
   <nav>${PAGES.map(([k, i, l]) => `<button class="${ui.page === k ? 'on' : ''}" data-act="go" data-p="${k}"><span>${i}</span>${l}</button>`).join('')}</nav>`;
  queueShared();
}

// ---------- Budget / allocation ----------
function pgBudget() {
  const k = selKey('budget'), p = E.period(k), L = E.linesFor(k), sp = E.periodSplit(k);
  if (!L.plan) return `<div class="card">No budget plan yet.</div>`;
  const groups = ['Living costs', 'Spending', 'Savings & debts'];
  const ck = (id, w) => !!st.checks[`${k}|${id}|${w}`];
  const lineRow = (l, w) => {
    const amt = w === 'sal' ? l.fromSal : l.fromSub;
    let s = l.group;
    if (l.type === 'daily') s = `Daily ${fmt(sp.rate)} × ${sp.normalDays} days = ${fmt(sp.dailyTotal)} · Hangouts ${sp.hangDays} × ${fmt(sp.share)}`;
    if (l.type === 'loan') s = 'Marked paid automatically on salary day';
    if (l.type === 'goal') s = 'Savings · worked out from the goal';
    return `<div class="row"><input type="checkbox" data-act="chk" data-k="${k}|${l.id}|${w}" ${ck(l.id, w) ? 'checked' : ''}><div class="t"><b>${esc(l.name)}</b><div class="sub">${esc(s)}</div></div><div class="amt">${m(amt)}</div></div>`;
  };
  const sal = L.lines.filter(l => l.fromSal > 0.0004), sub = L.lines.filter(l => l.fromSub > 0.0004);
  const doneSal = sal.filter(l => ck(l.id, 'sal')).length, doneSub = sub.filter(l => ck(l.id, 'sub')).length;
  const un = r3(L.unassigned);
  return `${periodPicker('budget')}
  <div class="card hero"><div class="lbl">Income this period</div><div class="big num">${fmt(L.income)}</div>
   <div class="sub">Salary ${fmt(L.plan.salary)} on ${niceDate(p.start)} · Subsidy ${fmt(L.plan.subsidy)} on ${niceDate(p.subsidy)}</div>
   <div class="bar"><i style="width:${Math.min(100, L.total / L.income * 100)}%"></i></div>
   <div class="sub">${fmt(L.total)} planned · ${un === 0 ? 'everything is assigned ✓' : un > 0 ? `${fmt(un)} not assigned yet` : `over-planned by ${fmt(-un)}`}</div></div>
  ${un < 0 ? `<div class="banner bad">Your plan uses ${fmt(-un)} more than your income this period. Lower a budget or a savings goal.</div>` : ''}
  <div class="card"><div class="lbl">Where the money goes</div>${groups.map(g => { const t = L.lines.filter(l => l.group === g).reduce((a, l) => a + l.amount, 0); return `<div class="k"><span>${g}</span><span class="num">${fmt(t)} <span class="mute">· ${Math.round(t / L.income * 100)}%</span></span></div>`; }).join('')}
   <div class="k"><span>Not assigned</span><span class="num ${sg(un)}">${fmt(un)}</span></div></div>
  <h2>💼 On salary day · ${niceDate(p.start)}<span class="sp"></span><span class="pill ${doneSal === sal.length ? '' : 'gray'}">${doneSal}/${sal.length} done</span></h2>
  <div class="card">${sal.map(l => lineRow(l, 'sal')).join('')}<div class="row"><div class="t"><b>Total from salary</b></div><div class="amt">${m(L.lines.reduce((a, l) => a + l.fromSal, 0))}</div></div></div>
  <h2>🏛 On subsidy day · ${niceDate(p.subsidy)}<span class="sp"></span><span class="pill ${doneSub === sub.length ? '' : 'gray'}">${doneSub}/${sub.length} done</span></h2>
  <div class="card">${sub.length ? sub.map(l => lineRow(l, 'sub')).join('') : '<div class="sub">Nothing is paid from the subsidy.</div>'}
   ${L.subUnassigned > 0.0004 ? `<div class="row"><div class="t"><b>Subsidy not assigned</b></div><div class="amt">${m(L.subUnassigned)}</div></div>` : ''}
   <div class="hint">Savings goals are paid from the subsidy first, then from the salary.</div></div>
  <div class="btns"><button class="btn" data-act="editPlan">Edit budget amounts</button></div>
  <div class="sub center">Plan in use: from ${E.period(L.plan.from).label}${E.versions().length > 1 ? ` · ${E.versions().length} versions saved` : ''}</div>`;
}
function editPlan() {
  const k = selKey('budget'), base = JSON.parse(JSON.stringify(E.planFor(k)));
  const draft = { salary: base.salary, subsidy: base.subsidy, dailyRate: base.dailyRate, lines: base.lines };
  const opts = []; for (let q = E.firstKey; q <= addMonths(E.currentKey, 12); q = addMonths(q, 1)) opts.push([q, E.period(q).label]);
  const gl = ['Living costs', 'Spending', 'Savings & debts'];
  const linesHtml = () => draft.lines.map((l, i) => `<div class="linegrid"><div><input data-li="${i}" data-f="name" value="${esc(l.name)}" ${l.type !== 'normal' ? 'readonly' : ''}>
     <select data-li="${i}" data-f="group" style="margin-top:4px;font-size:13px">${gl.map(g => `<option ${g === l.group ? 'selected' : ''}>${g}</option>`).join('')}</select>
     ${l.type === 'daily' ? '<div class="hint">Daily + hangouts</div>' : l.type === 'loan' ? '<div class="hint">Monthly installment</div>' : ''}</div>
     <input data-li="${i}" data-f="amount" type="number" step="0.001" inputmode="decimal" value="${r3(l.amount)}">
     ${l.type === 'normal' ? `<button type="button" class="x" data-act="rmLine" data-i="${i}">✕</button>` : '<span></span>'}</div>`).join('');
  const goalsNote = E.goals().length ? `<div class="hint">Savings goal amounts (${E.goals().map(g => esc(g.name)).join(', ')}) are worked out on the Savings page.</div>` : '';
  openForm({
    title: 'Edit budget amounts', saveLabel: 'Save plan',
    fields: [
      { name: 'from', label: 'Apply from', type: 'select', options: opts, value: k, hint: 'Earlier periods keep their old amounts.' },
      { name: 'salary', label: 'Net salary', type: 'money', value: draft.salary },
      { name: 'subsidy', label: 'Government subsidy', type: 'money', value: draft.subsidy },
      { name: 'dailyRate', label: 'Daily budget (each non-hangout day)', type: 'money', value: draft.dailyRate },
      { type: 'html', html: `<div class="lbl" style="margin-top:14px">Budgets</div><div id="lines">${linesHtml()}</div><button type="button" class="btn sec sm" data-act="addLine">+ Add budget</button>${goalsNote}<div class="hint" id="planTot"></div>` }
    ],
    onSave: async v => {
      document.querySelectorAll('[data-li]').forEach(el => { const l = draft.lines[+el.dataset.li]; l[el.dataset.f] = el.dataset.f === 'amount' ? +el.value : el.value; });
      if (draft.lines.some(l => !l.name.trim())) { toast('Every budget needs a name'); return false; }
      const ver = { from: v.from, salary: v.salary, subsidy: v.subsidy, dailyRate: v.dailyRate, lines: draft.lines.map(l => { const x = { ...l }; delete x.subsidyFixed; if (l.subsidyFixed != null && l.type === 'normal') x.subsidyFixed = l.subsidyFixed; return x; }) };
      const versions = (st.plans.versions || []).filter(x => x.from !== v.from).concat(ver);
      await api.setConfig('plans', { versions }); toast('Plan saved from ' + E.period(v.from).label);
    }
  });
  const sync = () => document.querySelectorAll('[data-li]').forEach(el => { const l = draft.lines[+el.dataset.li]; if (l) l[el.dataset.f] = el.dataset.f === 'amount' ? +el.value : el.value; });
  const tot = () => { if (!$('#planTot')) return; sync(); const g = E.goals().reduce((a, x) => a + E.goalContribFor(x, k), 0); const t = draft.lines.reduce((a, l) => a + (+l.amount || 0), 0) + g; const inc = (+$('#f_salary').value || 0) + (+$('#f_subsidy').value || 0); $('#planTot').innerHTML = `Planned ${fmt(t)} of ${fmt(inc)} → <b class="${sg(inc - t)}">${fmt(inc - t)}</b> not assigned`; };
  $('#dlgBody').onclick = e => {
    const a = e.target.closest('[data-act]')?.dataset.act;
    if (a === 'addLine') { sync(); draft.lines.push({ id: 'l' + Date.now().toString(36), name: '', group: 'Living costs', amount: 0, type: 'normal' }); $('#lines').innerHTML = linesHtml(); tot(); }
    if (a === 'rmLine') { sync(); draft.lines.splice(+e.target.dataset.i, 1); $('#lines').innerHTML = linesHtml(); tot(); }
  };
  $('#dlgBody').oninput = tot; tot();
}

// ---------- Daily ----------
function pgDaily() {
  const today = E.today, cur = E.dailyBal(), owed = E.owedTotal(), b = E.budgetOn(today);
  const spentToday = E.K('daily').filter(e => e.date === today).reduce((a, e) => a + +e.amount, 0);
  const k = selKey('daily'), rows = E.dailyRows(k), sp = E.periodSplit(k);
  const people = E.owedPeople().filter(p => Math.abs(p.outstanding) > 0.0004);
  const spentP = rows.reduce((a, r) => a + r.actual, 0);
  return `<div class="card hero"><div class="lbl">Available now</div><div class="big num">${fmt(cur)}</div>
   <div class="sub">${cur < 0 ? 'Overspent — future days will cover it' : 'Includes today\'s budget, carried over from earlier days'}</div></div>
  <div class="grid2"><div class="card"><div class="lbl">Actual available</div><div class="mid num ${sg(cur + owed)}">${fmt(cur + owed)}</div><div class="sub">incl. ${fmt(owed)} owed to you</div></div>
   <div class="card"><div class="lbl">Today</div><div class="mid num">${fmt(spentToday)}</div><div class="sub">${E.isHang(today) ? 'Hangout day — no daily budget' : `spent of ${fmt(b.daily)} budget`}</div></div></div>
  <div class="btns"><button class="btn" data-act="addDaily">+ Daily expense</button>${people.length ? '<button class="btn sec" data-act="addRepay">Record repayment</button>' : ''}</div>
  ${people.length ? `<h2>🤝 Owed to you</h2><div class="card">${people.map(p => `<div class="row tap" data-act="person" data-n="${esc(p.name)}"><div class="t"><b>${esc(p.name)}</b><div class="sub">${p.entries.length} item(s) · repaid ${fmt(p.repaid)}</div></div><div class="amt">${m(p.outstanding, sg(p.outstanding))}</div></div>`).join('')}</div>` : ''}
  <h2>📅 Day by day</h2>${periodPicker('daily')}
  <div class="card"><div class="k"><span>Daily budget this period</span><span class="num">${fmt(sp.rate)} × ${sp.normalDays} = ${fmt(sp.dailyTotal)}</span></div><div class="k"><span>Spent so far</span><span class="num">${fmt(spentP)}</span></div>
  <div class="scroll"><table><tr><th>Date</th><th>Budget</th><th>Spent</th><th>Diff</th><th>Balance</th></tr>
  ${rows.map(r => `<tr class="${r.date === today ? 'today' : ''} ${r.hang ? 'hang' : ''} tap" data-act="dayEntries" data-d="${r.date}"><td>${niceDate(r.date)}${r.hang ? ' 🌙' : ''}</td><td class="num">${r.budget ? fmt(r.budget) : '–'}</td><td class="num">${r.actual ? fmt(r.actual) : (r.diff == null ? '' : '–')}</td><td class="num ${sg(r.diff)}">${r.diff == null || (r.hang && !r.actual) ? '' : fmt(r.diff)}</td><td class="num ${sg(r.bal)}">${r.bal == null ? '' : fmt(r.bal)}</td></tr>`).join('') || '<tr><td colspan=5 class="mute">Tracking starts ' + niceDateY(E.S.trackStart) + '</td></tr>'}
  </table></div><div class="hint">🌙 = hangout day (its money goes to Hangouts). Tap a day to see or edit its entries.</div></div>`;
}
function dailyForm(e = {}) {
  const people = [...new Set(E.owedPeople().map(p => p.name))];
  openForm({
    title: e.id ? 'Edit daily expense' : 'Daily expense',
    fields: [
      { name: 'date', label: 'Date', type: 'date', value: e.date || E.today, req: true },
      { name: 'amount', label: 'Amount I paid (BD)', type: 'money', value: e.amount },
      { name: 'note', label: 'What for (optional)', value: e.note || '' },
      { name: 'owes', type: 'check', text: 'Someone owes me part of this', value: !!e.owedBy, live: v => { showFld('owedBy', v.owes); showFld('owedAmt', v.owes); } },
      { name: 'owedBy', label: 'Who owes you', value: e.owedBy || '', ph: people.join(', ') },
      { name: 'owedAmt', label: 'How much they owe (BD)', type: 'money', value: e.owedAmt, req: false }
    ],
    onSave: async v => {
      if (!(v.amount > 0)) { toast('Enter an amount'); return false; }
      const x = { kind: 'daily', date: v.date, amount: v.amount, note: v.note.trim() };
      if (v.owes) { if (!v.owedBy.trim() || !(v.owedAmt > 0)) { toast('Enter who owes you and how much'); return false; } x.owedBy = v.owedBy.trim(); x.owedAmt = v.owedAmt; }
      else if (e.id) { x.owedBy = undefined; x.owedAmt = undefined; }
      e.id ? await api.update(e.id, x) : await api.add(x); toast('Saved');
    },
    onDelete: e.id ? () => confirmDel('this expense', () => api.remove(e.id)) : null
  });
}
function repayForm(r = {}, person) {
  const people = E.owedPeople().filter(p => p.outstanding > 0.0004 || p.name === r.person);
  openForm({
    title: r.id ? 'Edit repayment' : 'Record repayment',
    fields: [
      { name: 'person', label: 'Who paid you back', type: 'select', options: people.map(p => [p.name, `${p.name} (owes ${fmt(p.outstanding)})`]), value: r.person || person || people[0]?.name },
      { name: 'date', label: 'Date', type: 'date', value: r.date || E.today, req: true },
      { name: 'amount', label: 'Amount received (BD)', type: 'money', value: r.amount ?? people.find(p => p.name === (person || people[0]?.name))?.outstanding, hint: 'Goes back into your daily balance.' }
    ],
    onSave: async v => { if (!(v.amount > 0)) { toast('Enter an amount'); return false; } const x = { kind: 'repay', person: v.person, date: v.date, amount: v.amount }; r.id ? await api.update(r.id, x) : await api.add(x); toast('Repayment saved'); },
    onDelete: r.id ? () => confirmDel('this repayment', () => api.remove(r.id)) : null
  });
}
function personSheet(name) { $('#dlgBody').onclick = null; $('#dlgBody').oninput = null;
  const p = E.owedPeople().find(x => x.name === name); if (!p) return;
  $('#dlgBody').innerHTML = `<h3>${esc(name)}</h3><div class="k"><span>Owes you</span><b class="num">${fmt(p.outstanding)}</b></div>
   <div class="lbl" style="margin-top:12px">Paid for them</div>${p.entries.map(e => `<div class="row tap" data-act="editItem" data-id="${e.id}"><div class="t">${niceDate(e.date)}<div class="sub">${esc(e.note || '')}</div></div><div class="amt">${m(e.owedAmt)}</div></div>`).join('')}
   <div class="lbl" style="margin-top:12px">Repaid</div>${p.repays.map(r => `<div class="row tap" data-act="editItem" data-id="${r.id}"><div class="t">${niceDate(r.date)}</div><div class="amt">${m(r.amount)}</div></div>`).join('') || '<div class="sub">Nothing yet</div>'}
   <div class="btns"><button class="btn sec" data-act="close">Close</button>${p.outstanding > 0 ? `<button class="btn" data-act="repayP" data-n="${esc(name)}">Record repayment</button>` : ''}</div>`;
  $('#dlg').showModal();
}
function dayEntries(d) { $('#dlgBody').onclick = null; $('#dlgBody').oninput = null;
  const ds = E.K('daily').filter(e => e.date === d), hs = E.K('hangout').filter(e => e.date === d);
  $('#dlgBody').innerHTML = `<h3>${niceDateY(d)}</h3>
   <div class="lbl">Daily</div>${ds.map(e => `<div class="row tap" data-act="editItem" data-id="${e.id}"><div class="t">${esc(e.note || 'Expense')}${e.owedBy ? `<div class="sub">${esc(e.owedBy)} owes ${fmt(e.owedAmt)}</div>` : ''}</div><div class="amt">${m(e.amount)}</div></div>`).join('') || '<div class="sub">No daily entries</div>'}
   ${hs.length ? `<div class="lbl" style="margin-top:10px">Hangouts</div>${hs.map(e => `<div class="row tap" data-act="editItem" data-id="${e.id}"><div class="t">${esc(e.note || 'Hangout')}</div><div class="amt">${m(e.amount)}</div></div>`).join('')}` : ''}
   <div class="btns"><button class="btn sec" data-act="close">Close</button><button class="btn" data-act="addDailyOn" data-d="${d}">+ Add</button></div>`;
  $('#dlg').showModal();
}

// ---------- Hangouts ----------
function hangBody(s, owner) {
  const bal = s.balance;
  const words = bal >= 0 ? `You have <b>${fmt(bal)} BD</b> for outings` : `You've used <b>${fmt(-bal)} BD</b> ahead of coming outings`;
  return `<div class="card hero"><div class="lbl">Outings budget</div><div class="big num">${fmt(bal)}</div><div class="sub">${words}</div></div>
   <div class="card"><div class="lbl">Next ${esc(s.weekday)}</div><div class="mid">${s.nextDay ? niceDate(s.nextDay) : '–'}</div><div class="sub">adds <b class="num">${fmt(s.nextShare)}</b> to the outings budget</div></div>
   ${owner ? '<div class="btns"><button class="btn" data-act="addHang">+ Hangout expense</button></div>' : ''}
   ${s.upcoming?.length ? `<h2>🗓 Still to come this period</h2><div class="card">${s.upcoming.map(u => `<div class="row"><div class="t">${niceDate(u.date)}</div><div class="amt">+${m(u.share)}</div></div>`).join('')}</div>` : ''}
   <h2>🧾 Recent outings</h2><div class="card">${s.recent.map(e => `<div class="row ${owner ? 'tap' : ''}" ${owner ? `data-act="editItem" data-id="${e.id}"` : ''}><div class="t"><b>${niceDate(e.date)}</b><div class="sub">${esc(e.note || '')}</div></div><div class="amt">${m(e.amount)}</div></div>`).join('') || '<div class="sub">Nothing yet</div>'}</div>`;
}
function pgHang() {
  const s = E.sharedHangouts(); s.recent = E.K('hangout').sort((a, b) => a.date < b.date ? 1 : -1).slice(0, 40);
  const k = selKey('hang'), days = E.hangDaysOf(k), sp = E.periodSplit(k);
  return `${hangBody(s, true)}
   <h2>🌙 Hangout days</h2>${periodPicker('hang')}
   <div class="card"><div class="sub" style="margin-bottom:6px">Each hangout day gets what's left of your daily-spending budget: (${fmt(sp.alloc)} − ${fmt(sp.rate)} × ${sp.normalDays}) ÷ ${sp.hangDays} = <b>${fmt(sp.share)}</b></div>
   <table><tr><th>Day</th><th>Added</th><th>Spent that day</th><th>Balance</th></tr>${days.map(d => `<tr class="${d.date === E.today ? 'today' : ''}"><td>${niceDate(d.date)}</td><td class="num">${fmt(d.share)}</td><td class="num">${d.spent ? fmt(d.spent) : '–'}</td><td class="num ${sg(d.bal)}">${d.bal == null ? '' : fmt(d.bal)}</td></tr>`).join('')}</table>
   <div class="hint">Outings on other days take from the same budget. Anything left carries over; spending ahead goes negative and later hangout days fill it back.</div></div>
   <div class="sub center">Shared with: ${(st.access?.viewers || []).map(esc).join(', ') || 'nobody yet (add Bayan in Settings)'}</div>`;
}
function hangForm(e = {}) {
  openForm({
    title: e.id ? 'Edit hangout expense' : 'Hangout expense',
    fields: [{ name: 'date', label: 'Date', type: 'date', value: e.date || E.today, req: true }, { name: 'amount', label: 'Amount (BD)', type: 'money', value: e.amount }, { name: 'note', label: 'Where / what (optional)', value: e.note || '', hint: 'Bayan can see this note.' }],
    onSave: async v => { if (!(v.amount > 0)) { toast('Enter an amount'); return false; } const x = { kind: 'hangout', date: v.date, amount: v.amount, note: v.note.trim() }; e.id ? await api.update(e.id, x) : await api.add(x); toast('Saved'); },
    onDelete: e.id ? () => confirmDel('this hangout expense', () => api.remove(e.id)) : null
  });
}
function renderViewer() {
  const s = st.shared;
  $('#app').innerHTML = `<header><h1>Our outings</h1><button class="iconbtn" data-act="signout" aria-label="Sign out">⎋</button></header><main>${s ? hangBody(s, false) + `<div class="sub center">Updated ${s.updatedAt ? new Date(s.updatedAt).toLocaleString() : ''}</div>` : '<div class="card">Nothing shared yet.</div>'}</main>`;
}
let sharedTimer = null, lastShared = '';
function queueShared() {
  if (DEMO || st.role !== 'owner') return;
  clearTimeout(sharedTimer);
  sharedTimer = setTimeout(() => {
    const s = E.sharedHangouts(); const j = JSON.stringify(s);
    if (j === lastShared) return; lastShared = j; api.writeShared({ ...s, updatedAt: Date.now() }).catch(err);
  }, 800);
}

// ---------- Credit card ----------
function pgCard() {
  const c = E.cardSummary(), mk = ui.cardMonth || E.today.slice(0, 7), mrows = E.cardMonth(mk);
  const months = []; const fm = (E.K('cardExp').map(e => e.date).sort()[0] || E.today).slice(0, 7); for (let q = fm; q <= E.today.slice(0, 7); q = addMonths(q, 1)) months.push(q);
  const exps = E.K('cardExp').sort((a, b) => a.date < b.date ? 1 : -1), pays = E.K('cardPay').sort((a, b) => a.date < b.date ? 1 : -1);
  const ip = c.cardLiabs;
  return `<div class="card hero"><div class="lbl">Total owed on card</div><div class="big num">${fmt(c.total)}</div>
    <div class="sub">Expenses ${fmt(c.catTotal)} + ${ip.map(l => `${esc(l.name.split(' (')[0])} ${fmt(l.remaining)}`).join(' + ')}</div>
    ${c.limit ? `<div class="bar"><i style="width:${Math.min(100, c.total / c.limit * 100)}%"></i></div><div class="sub">Using ${Math.round(c.total / c.limit * 100)}% of ${fmt(c.limit)}</div>` : ''}</div>
   <div class="grid2"><div class="card"><div class="lbl">Available credit</div><div class="mid num ${sg(c.available)}">${c.available == null ? 'Not set' : fmt(c.available)}</div></div>
    <div class="card"><div class="lbl">Next payment due</div><div class="mid">${c.due ? niceDate(c.due) : 'Not set'}</div><div class="sub">${c.daysToDue === 0 ? '⚠ Due today' : c.daysToDue != null ? c.daysToDue + ' days left' : ''}</div></div></div>
   <div class="btns"><button class="btn" data-act="addCardExp">+ Card expense</button><button class="btn sec" data-act="addCardPay">+ Payment</button></div>
   <h2>📊 Owing by category</h2><div class="card"><table><tr><th>Category</th><th>This month</th><th>Owing</th></tr>
    ${c.rows.map(r => { const st2 = +r.cap ? (r.month > r.cap ? '<span class="pill neg">Over</span>' : r.month >= .8 * r.cap ? '<span class="pill warn">Near</span>' : '') : ''; return `<tr><td>${esc(r.name)} ${st2}</td><td class="num">${r.month ? fmt(r.month) : '–'}${+r.cap ? `<span class="mute"> / ${fmt(r.cap)}</span>` : ''}</td><td class="num"><b>${r.owing > 0.0004 ? fmt(r.owing) : '–'}</b></td></tr>`; }).join('')}
    ${ip.map(l => `<tr class="tap" data-act="go" data-p="debts"><td>📱 ${esc(l.name.split(' (')[0])}</td><td></td><td class="num"><b>${fmt(l.remaining)}</b></td></tr>`).join('')}
    <tr><td><b>Total</b></td><td class="num">${fmt(c.rows.reduce((a, r) => a + r.month, 0))}</td><td class="num"><b>${fmt(c.total)}</b></td></tr></table></div>
   <h2>📅 Month view</h2><select data-act="cardMonth">${months.reverse().map(q => `<option value="${q}" ${q === mk ? 'selected' : ''}>${monthLabel(q)}</option>`).join('')}</select>
   <div class="card"><table><tr><th>Category</th><th>Spent</th><th>Paid</th><th>Owing at end</th></tr>${mrows.map(r => `<tr><td>${esc(r.name)}</td><td class="num">${r.spent ? fmt(r.spent) : '–'}</td><td class="num">${r.paid ? fmt(r.paid) : '–'}</td><td class="num">${r.owingEnd > 0.0004 ? fmt(r.owingEnd) : '–'}</td></tr>`).join('')}
    <tr><td><b>Total</b></td><td class="num"><b>${fmt(mrows.reduce((a, r) => a + r.spent, 0))}</b></td><td class="num"><b>${fmt(mrows.reduce((a, r) => a + r.paid, 0))}</b></td><td class="num"><b>${fmt(mrows.reduce((a, r) => a + r.owingEnd, 0))}</b></td></tr></table></div>
   <h2>🧾 Expenses</h2><div class="card">${exps.slice(0, ui.cardAll ? 9999 : 15).map(e => `<div class="row tap" data-act="editItem" data-id="${e.id}"><div class="t"><b>${esc(e.cat)}</b><div class="sub">${niceDateY(e.date)}${e.desc ? ' · ' + esc(e.desc) : ''}</div></div><div class="amt">${m(e.amount)}</div></div>`).join('') || '<div class="sub">None yet</div>'}
    ${exps.length > 15 && !ui.cardAll ? `<button class="btn sec sm" data-act="cardAll">Show all ${exps.length}</button>` : ''}</div>
   <h2>💳 Payments</h2><div class="card">${pays.slice(0, ui.cardAll ? 9999 : 10).map(p => `<div class="row tap" data-act="editItem" data-id="${p.id}"><div class="t"><b>${esc(p.cat)}</b> <span class="pill gray">${p.type}</span><div class="sub">${niceDateY(p.date)}</div></div><div class="amt">${m(p.amount)}</div></div>`).join('') || '<div class="sub">None yet</div>'}</div>`;
}
function cardExpForm(e = {}) {
  openForm({
    title: e.id ? 'Edit card expense' : 'Card expense',
    fields: [{ name: 'date', label: 'Date', type: 'date', value: e.date || E.today, req: true }, { name: 'cat', label: 'Category', type: 'select', options: E.cats().map(c => c.name), value: e.cat },
      { name: 'desc', label: 'Description (optional)', value: e.desc || '' }, { name: 'amount', label: 'Amount (BD)', type: 'money', value: e.amount }],
    onSave: async v => { if (!(v.amount > 0)) { toast('Enter an amount'); return false; } const x = { kind: 'cardExp', date: v.date, cat: v.cat, desc: v.desc.trim(), amount: v.amount }; e.id ? await api.update(e.id, x) : await api.add(x); toast('Saved'); },
    onDelete: e.id ? () => confirmDel('this expense', () => api.remove(e.id)) : null
  });
}
function cardPayForm(p = {}) {
  openForm({
    title: p.id ? 'Edit card payment' : 'Card payment',
    fields: [{ name: 'date', label: 'Date', type: 'date', value: p.date || E.today, req: true },
      { name: 'cat', label: 'Category', type: 'select', options: E.cats().map(c => c.name), value: p.cat || E.cardSummary().rows.find(r => r.owing > 0.0004)?.name },
      { name: 'type', label: 'Full or partial', type: 'select', options: ['Full', 'Partial'], value: p.type || 'Full' },
      { name: 'amount', label: 'Amount (BD)', type: 'money', value: p.amount, req: false, live: v => { const ow = E.catOwing(v.cat, v.date, p.id); hint('cat', `Owing in this category on that date: <b>${fmt(ow)}</b>`); showFld('amount', v.type === 'Partial'); hint('amount', ''); } }],
    extra: '<div class="hint">For iPhone payments use the Liabilities page.</div>',
    onSave: async v => {
      const ow = E.catOwing(v.cat, v.date, p.id), amt = v.type === 'Full' ? r3(ow) : v.amount;
      if (!(amt > 0)) { toast(v.type === 'Full' ? 'Nothing owing in this category on that date' : 'Enter an amount'); return false; }
      const x = { kind: 'cardPay', date: v.date, cat: v.cat, type: v.type, amount: amt }; p.id ? await api.update(p.id, x) : await api.add(x); toast(`Payment of ${fmt(amt)} saved`);
    },
    onDelete: p.id ? () => confirmDel('this payment', () => api.remove(p.id)) : null
  });
}

// ---------- Liabilities ----------
function pgDebts() {
  return E.liabs().map(L => {
    const s = E.liabStatus(L.id);
    const head = `<div class="card ${L.onCard ? 'hero' : ''}"><div class="lbl">${esc(L.name)}</div><div class="big num">${fmt(s.remaining)}</div><div class="sub">left of ${fmt(s.total)} · ${Math.round(s.pct * 100)}% paid</div>
      <div class="bar"><i style="width:${s.pct * 100}%"></i></div><div class="sub">${s.remaining <= 0.0004 ? '🎉 Paid off' : s.payoff ? `Expected payoff: ${s.payoff}` : ''}${!L.auto && s.avg ? ` · average ${fmt(s.avg)} a month` : ''}</div></div>`;
    if (L.auto) {
      return `<h2>${L.onCard ? '💳' : '🤝'} ${esc(L.name)}</h2>${head}<div class="card"><div class="lbl">Schedule · paid automatically on each salary day</div><table><tr><th>#</th><th>Salary</th><th>Amount</th><th>Status</th></tr>
        ${s.sched.map(x => `<tr><td>${x.n}</td><td style="text-align:left">${E.period(x.key).label.replace(' salary', '')}</td><td class="num">${fmt(x.amount)}</td><td>${x.paid ? '<span class="pill">Paid</span>' : '<span class="pill gray">Upcoming</span>'}</td></tr>`).join('')}</table>
        ${s.manual.length ? `<div class="lbl" style="margin-top:10px">Extra payments</div>${s.manual.map(p => `<div class="row tap" data-act="editItem" data-id="${p.id}"><div class="t">${niceDateY(p.date)}</div><div class="amt">${m(p.amount)}</div></div>`).join('')}` : ''}
        <div class="btns"><button class="btn sec sm" data-act="addLiabPay" data-l="${L.id}">+ Extra payment</button><button class="btn sec sm" data-act="editLiab" data-l="${L.id}">Edit</button></div>
        <div class="hint">The installment comes from the "${esc(E.linesFor(E.currentKey).lines.find(l => l.liab === L.id)?.name || 'loan')}" budget. Change it on the Budget page.</div></div>`;
    }
    return `<h2>${L.onCard ? '📱' : '📉'} ${esc(L.name)}</h2>${head}<div class="btns"><button class="btn" data-act="addLiabPay" data-l="${L.id}">+ Payment</button><button class="btn sec" data-act="editLiab" data-l="${L.id}">Edit</button></div>
      <div class="card"><div class="lbl">Payments</div>${[...s.manual].reverse().map(p => `<div class="row tap" data-act="editItem" data-id="${p.id}"><div class="t"><b>${niceDateY(p.date)}</b><div class="sub">${p.fromGoal ? 'From ' + esc(E.goals().find(g => g.id === p.fromGoal)?.name || 'savings') : esc(p.note || '')}</div></div><div class="amt">${m(p.amount)}</div></div>`).join('') || '<div class="sub">No payments yet</div>'}
      ${L.onCard ? '<div class="hint">Linked to the credit card: what is left here is part of "Total owed on card".</div>' : ''}</div>`;
  }).join('') + `<div class="btns"><button class="btn sec" data-act="editLiab" data-l="">+ Add a liability</button></div>`;
}
function liabPayForm(id, p = {}) {
  const L = E.liabs().find(l => l.id === (p.liab || id)), gs = E.goals();
  const def = p.id ? (p.fromGoal || '') : (L.onCard ? (gs.find(g => /emergency/i.test(g.name))?.id || '') : '');
  openForm({
    title: (p.id ? 'Edit payment · ' : 'Payment · ') + L.name,
    fields: [{ name: 'date', label: 'Date', type: 'date', value: p.date || E.today, req: true }, { name: 'amount', label: 'Amount (BD)', type: 'money', value: p.amount },
      { name: 'fromGoal', label: 'Paid from savings', type: 'select', options: [['', 'Not from savings'], ...gs.map(g => [g.id, `${g.name} (has ${fmt(E.goalSim(g, E.today).balance)})`])], value: def, hint: 'If you choose a savings goal, the amount is taken out of that goal.' },
      { name: 'note', label: 'Note (optional)', value: p.note || '' }],
    onSave: async v => { if (!(v.amount > 0)) { toast('Enter an amount'); return false; } const x = { kind: 'liabPay', liab: L.id, date: v.date, amount: v.amount, note: v.note.trim(), fromGoal: v.fromGoal || undefined }; if (!p.id && !v.fromGoal) delete x.fromGoal; p.id ? await api.update(p.id, x) : await api.add(x); toast('Payment saved'); },
    onDelete: p.id ? () => confirmDel('this payment', () => api.remove(p.id)) : null
  });
}
function liabForm(id) {
  const L = E.liabs().find(l => l.id === id) || { id: 'l' + Date.now().toString(36), name: '', total: null, onCard: false, auto: false, start: E.currentKey };
  openForm({
    title: id ? 'Edit liability' : 'New liability',
    fields: [{ name: 'name', label: 'Name', value: L.name, req: true }, { name: 'total', label: 'Total amount (BD)', type: 'money', value: L.total },
      ...(L.auto ? [{ name: 'installments', label: 'Number of installments', type: 'number', value: L.installments }] : []),
      { name: 'onCard', type: 'check', text: 'It is on my credit card (adds to card total)', value: L.onCard }],
    onSave: async v => { const liabs = E.liabs().filter(l => l.id !== L.id).concat({ ...L, name: v.name, total: v.total, onCard: v.onCard, ...(L.auto ? { installments: +v.installments } : {}) }); await api.setConfig('settings', { ...st.settings, liabilities: liabs }); toast('Saved'); },
    onDelete: id && !L.auto ? () => confirmDel(L.name + ' and keep its payments hidden', () => api.setConfig('settings', { ...st.settings, liabilities: E.liabs().filter(l => l.id !== id) })) : null
  });
}

// ---------- Savings ----------
function pgSave() {
  const gs = E.goals(), now = gs.map(g => ({ g, s: E.goalSim(g, E.today) }));
  const pm = ui.projMonth || addMonths(E.today.slice(0, 7), 6);
  const pmEnd = addDays(addMonths(pm, 1) + '-01', -1);
  const proj = gs.map(g => ({ g, s: E.goalSim(g, pmEnd) }));
  const nk = E.today >= E.period(E.currentKey).start ? addMonths(E.currentKey, 1) : E.currentKey;
  const months = []; for (let q = E.today.slice(0, 7); q <= addMonths(E.today.slice(0, 7), 36); q = addMonths(q, 1)) months.push(q);
  return `<div class="card hero"><div class="lbl">Total saved now</div><div class="big num">${fmt(now.reduce((a, x) => a + x.s.balance, 0))}</div><div class="sub">across ${gs.length} goal(s)</div></div>
   <div class="btns"><button class="btn" data-act="goalForm" data-id="">+ New savings goal</button></div>
   ${now.map(({ g, s }) => {
    const next = E.goalContribFor(g, nk), pct = g.mode === 'target' && g.target ? Math.max(0, Math.min(1, s.balance / g.target)) : null;
    return `<div class="card tap" data-act="goalSheet" data-id="${g.id}"><div style="display:flex;gap:8px;align-items:center"><b style="flex:1">${esc(g.name)}</b><span class="pill ${g.mode === 'fixed' ? 'gray' : ''}">${g.mode === 'fixed' ? 'Fixed monthly' : 'Goal'}</span></div>
     <div class="mid num ${sg(s.balance)}">${fmt(s.balance)}</div>
     ${pct != null ? `<div class="bar"><i style="width:${pct * 100}%"></i></div><div class="sub">${fmt(g.target)} needed by ${niceDateY(s.nextDue || g.due)}${g.repeat ? ' · repeats yearly' : ''}</div>` : `<div class="sub">${esc(g.note || '')}</div>`}
     <div class="sub">Next salary (${E.period(nk).label.replace(' salary', '')}): saves <b class="num">${fmt(next)}</b></div></div>`;
  }).join('')}
   <h2>🔮 How much will I have?</h2><select data-act="projMonth">${months.map(q => `<option value="${q}" ${q === pm ? 'selected' : ''}>End of ${monthLabel(q)}</option>`).join('')}</select>
   <div class="card"><table><tr><th>Goal</th><th>Now</th><th>End of ${monthLabel(pm)}</th></tr>${proj.map(({ g, s }, i) => `<tr><td>${esc(g.name)}</td><td class="num">${fmt(now[i].s.balance)}</td><td class="num"><b>${fmt(s.balance)}</b></td></tr>`).join('')}
    <tr><td><b>Total</b></td><td class="num">${fmt(now.reduce((a, x) => a + x.s.balance, 0))}</td><td class="num"><b>${fmt(proj.reduce((a, x) => a + x.s.balance, 0))}</b></td></tr></table>
    <div class="hint">Assumes each salary's savings are put aside as planned, goals are cashed out on their due dates, and payments you recorded from savings are taken out.</div></div>`;
}
function goalSheet(id) { $('#dlgBody').onclick = null; $('#dlgBody').oninput = null;
  const g = E.goals().find(x => x.id === id), s = E.goalSim(g, E.today), fut = E.goalSim(g, addDays(E.today, 400));
  const ev = fut.events.filter(e => e.date > E.today).slice(0, 14);
  $('#dlgBody').innerHTML = `<h3>${esc(g.name)}</h3><div class="k"><span>Saved now</span><b class="num">${fmt(s.balance)}</b></div>
   ${g.mode === 'target' ? `<div class="k"><span>Target</span><span class="num">${fmt(g.target)} by ${niceDateY(s.nextDue || g.due)}</span></div>` : `<div class="k"><span>Saves each salary</span><span class="num">${fmt(E.fixedMonthly(g, E.currentKey))}</span></div>`}
   <div class="lbl" style="margin-top:12px">History</div>${[...s.events].reverse().slice(0, 20).map(e => `<div class="row"><div class="t">${niceDateY(e.date)}<div class="sub">${esc(e.note)}</div></div><div class="amt ${e.amount < 0 ? 'neg' : 'pos'} num">${e.amount > 0 ? '+' : ''}${fmt(e.amount)}</div></div>`).join('')}
   ${(+g.opening) ? `<div class="row"><div class="t">Opening balance<div class="sub">from ${E.period(g.startPeriod).label}</div></div><div class="amt num">${fmt(g.opening)}</div></div>` : ''}
   <div class="lbl" style="margin-top:12px">Coming up</div>${ev.map(e => `<div class="row"><div class="t">${niceDateY(e.date)}<div class="sub">${esc(e.note)}</div></div><div class="amt ${e.amount < 0 ? 'neg' : 'pos'} num">${e.amount > 0 ? '+' : ''}${fmt(e.amount)}</div></div>`).join('') || '<div class="sub">Nothing scheduled</div>'}
   <div class="btns"><button class="btn sec" data-act="goalOut" data-id="${id}">Take money out</button><button class="btn" data-act="goalForm" data-id="${id}">Edit goal</button></div>
   <div class="btns"><button class="btn sec" data-act="close">Close</button></div>`;
  $('#dlg').showModal();
}
function goalForm(id) {
  const g = E.goals().find(x => x.id === id) || { mode: 'target', startPeriod: E.today >= E.period(E.currentKey).start ? addMonths(E.currentKey, 1) : E.currentKey, opening: 0, repeat: false, autoCash: true };
  const opts = []; for (let q = E.firstKey; q <= addMonths(E.currentKey, 24); q = addMonths(q, 1)) opts.push([q, E.period(q).label]);
  openForm({
    title: id ? 'Edit savings goal' : 'New savings goal',
    fields: [
      { name: 'name', label: 'Name', value: g.name, req: true },
      { name: 'mode', label: 'Type', type: 'select', options: [['target', 'Save a total by a date (auto monthly)'], ['fixed', 'Save a fixed amount every salary']], value: g.mode },
      { name: 'target', label: 'Total I want to save (BD)', type: 'money', value: g.target, req: false },
      { name: 'due', label: 'When I need to cash it', type: 'date', value: g.due || '' },
      { name: 'repeat', type: 'check', text: 'Repeats every year (e.g. insurance, birthday)', value: g.repeat },
      { name: 'autoCash', type: 'check', text: 'Take it out automatically on the due date', value: g.autoCash !== false },
      { name: 'monthly', label: 'Amount each salary (BD)', type: 'money', value: g.mode === 'fixed' ? E.fixedMonthly(g, E.currentKey) : g.monthly, req: false },
      { name: 'startPeriod', label: 'Start saving from', type: 'select', options: opts, value: g.startPeriod },
      { name: 'opening', label: 'Already saved before that (BD)', type: 'money', value: g.opening || 0, req: false, live: v => {
        const t = v.mode === 'target'; ['target', 'due', 'repeat', 'autoCash'].forEach(n => showFld(n, t)); showFld('monthly', !t);
        if (t && v.target > 0 && v.due) { let n = 0; for (let q = v.startPeriod; E.period(q).start <= v.due && n < 400; q = addMonths(q, 1)) n++; hint('due', n ? `≈ <b>${fmt(Math.max(0, v.target - (v.opening || 0)) / n)}</b> each salary over ${n} salaries` : 'Due date is before the start salary'); }
        if (!t && id && v.monthly !== E.fixedMonthly(g, E.currentKey)) hint('monthly', 'New amount applies from the next salary; past months keep the old one.'); else hint('monthly', '');
      } }
    ],
    onSave: async v => {
      if (v.mode === 'target' && (!(v.target > 0) || !v.due)) { toast('Enter the total and the due date'); return false; }
      if (v.mode === 'fixed' && !(v.monthly >= 0)) { toast('Enter the amount each salary'); return false; }
      const x = { kind: 'goal', name: v.name.trim(), mode: v.mode, startPeriod: v.startPeriod, opening: v.opening || 0, order: g.order ?? E.goals().length };
      if (v.mode === 'target') Object.assign(x, { target: v.target, due: v.due, repeat: v.repeat, autoCash: v.autoCash });
      else { const nk = E.today >= E.period(E.currentKey).start ? addMonths(E.currentKey, 1) : E.currentKey;
        if (id && g.mode === 'fixed' && v.monthly !== E.fixedMonthly(g, E.currentKey) && nk > g.startPeriod) { x.monthly = g.monthly; x.monthlyHist = (g.monthlyHist || []).filter(h => h.from !== nk).concat({ from: nk, amount: v.monthly }); }
        else { x.monthly = v.monthly; x.monthlyHist = g.monthlyHist || []; } }
      id ? await api.update(id, x) : await api.add(x); toast('Goal saved');
    },
    onDelete: id ? () => confirmDel('this goal', () => api.remove(id)) : null
  });
}
function goalOutForm(id, o = {}) {
  const g = E.goals().find(x => x.id === (o.goal || id));
  openForm({
    title: 'Take money out · ' + g.name,
    fields: [{ name: 'date', label: 'Date', type: 'date', value: o.date || E.today, req: true }, { name: 'amount', label: 'Amount (BD)', type: 'money', value: o.amount, hint: `Saved now: ${fmt(E.goalSim(g, E.today).balance)}` }, { name: 'note', label: 'What for', value: o.note || '' }],
    extra: '<div class="hint">To pay the iPhone or another liability from savings, record it on the Liabilities page instead — it is taken out here automatically.</div>',
    onSave: async v => { if (!(v.amount > 0)) { toast('Enter an amount'); return false; } const x = { kind: 'goalOut', goal: g.id, date: v.date, amount: v.amount, note: v.note.trim() }; o.id ? await api.update(o.id, x) : await api.add(x); toast('Saved'); },
    onDelete: o.id ? () => confirmDel('this withdrawal', () => api.remove(o.id)) : null
  });
}

// ---------- Settings ----------
function pgSettings() {
  const S = st.settings, hd = [...(S.hangoutDays || [])].sort((a, b) => a.from < b.from ? -1 : 1);
  return `<div class="card"><div class="lbl">Account</div><div class="k"><span>Signed in as</span><span>${esc(st.user?.email || '')}</span></div><button class="btn sec sm" data-act="signout">Sign out</button></div>
   <div class="card"><div class="lbl">Bayan's access (Hangouts only)</div><div class="sub">People listed here can only see the Hangouts page.</div>
    ${(st.access?.viewers || []).map(v => `<div class="row"><div class="t">${esc(v)}</div><button class="btn danger sm" data-act="rmViewer" data-v="${esc(v)}">Remove</button></div>`).join('')}
    <div class="btns"><button class="btn sec sm" data-act="addViewer">+ Add Google email</button></div></div>
   <div class="card"><div class="lbl">Pay days</div><div class="k"><span>Salary</span><span>${S.salaryDay}th</span></div><div class="k"><span>Subsidy</span><span>${S.subsidyDay}th</span></div>
    <div class="sub">If it falls on a Friday or Saturday it moves to the Thursday before.</div><button class="btn sec sm" data-act="editPaydays">Change</button></div>
   <div class="card"><div class="lbl">Hangout day</div>${hd.map(h => `<div class="k"><span>From ${niceDateY(h.from)}</span><b>${WEEKDAYS[h.wd]}</b></div>`).join('')}
    <div class="btns"><button class="btn sec sm" data-act="editHangDay">Change hangout day</button></div></div>
   <div class="card"><div class="lbl">Daily tracking</div><div class="k"><span>Tracking started</span><span>${niceDateY(S.trackStart)}</span></div></div>
   <div class="card"><div class="lbl">Credit card</div><div class="k"><span>Credit limit</span><span class="num">${S.card?.limit ? fmt(S.card.limit) : 'Not set'}</span></div><div class="k"><span>Payment due day</span><span>${S.card?.dueDay || 'Not set'}</span></div>
    <div class="k"><span>Categories</span><span style="text-align:right">${E.cats().map(c => esc(c.name) + (+c.cap ? ` (${fmt(c.cap)})` : '')).join(', ')}</span></div>
    <div class="btns"><button class="btn sec sm" data-act="editCard">Edit card</button><button class="btn sec sm" data-act="editCats">Categories & limits</button></div></div>
   <div class="card"><div class="lbl">Data</div><div class="btns"><button class="btn sec sm" data-act="export">Download backup (JSON)</button></div>
    <div class="sub">${st.items.length} records stored.</div></div>
   <div class="sub center">My Money · ${DEMO ? 'demo mode (data saved in this browser only)' : 'synced with Firebase'}</div>`;
}
const saveSettings = p => api.setConfig('settings', { ...st.settings, ...p });
function catsForm() {
  const cats = E.cats().map(c => ({ ...c })); const used = new Set(E.K('cardExp').map(e => e.cat).concat(E.K('cardPay').map(p => p.cat)));
  const html = () => cats.map((c, i) => `<div class="linegrid"><input data-ci="${i}" data-f="name" value="${esc(c.name)}" ${used.has(c.name) ? 'readonly' : ''}><input data-ci="${i}" data-f="cap" type="number" step="0.001" placeholder="no limit" value="${c.cap ?? ''}">${used.has(c.name) ? '<span></span>' : `<button type="button" class="x" data-act="rmCat" data-i="${i}">✕</button>`}</div>`).join('');
  openForm({
    title: 'Card categories & monthly limits',
    fields: [{ type: 'html', html: `<div class="hint">Leave the limit empty for no limit. Categories already used can't be renamed or removed.</div><div id="cats">${html()}</div><button type="button" class="btn sec sm" data-act="addCat">+ Add category</button>` }],
    onSave: async () => { sync(); if (cats.some(c => !c.name.trim())) { toast('Every category needs a name'); return false; } await saveSettings({ card: { ...st.settings.card, categories: cats.map(c => ({ name: c.name.trim(), cap: c.cap === '' || c.cap == null ? null : +c.cap })) } }); toast('Saved'); }
  });
  const sync = () => document.querySelectorAll('[data-ci]').forEach(el => { cats[+el.dataset.ci][el.dataset.f] = el.value; });
  $('#dlgBody').onclick = e => { const a = e.target.closest('[data-act]')?.dataset.act; if (a === 'addCat') { sync(); cats.push({ name: '', cap: null }); $('#cats').innerHTML = html(); } if (a === 'rmCat') { sync(); cats.splice(+e.target.dataset.i, 1); $('#cats').innerHTML = html(); } };
}

// ======================= EVENTS =======================
document.addEventListener('click', async e => {
  const t = e.target.closest('[data-act]'); if (!t) return;
  const a = t.dataset.act, d = t.dataset;
  const byId = id => st.items.find(x => x.id === id);
  switch (a) {
    case 'signin': return signIn();
    case 'signout': return api.signOut();
    case 'claim': await api.setAccess({ owner: st.user.uid, ownerEmail: st.user.email, viewers: [] }); return location.reload();
    case 'seed': case 'seedEmpty': {
      t.disabled = true; t.textContent = 'Loading…';
      const { SEED_SETTINGS, SEED_PLANS, SEED_GOALS } = await import('./seedconfig.js');
      const items = a === 'seed' ? (await import('./seed.js')).SEED_ITEMS : [];
      if (st.items.length) await api.wipe();
      await api.batchAdd([...items, ...SEED_GOALS]); await api.setConfig('plans', SEED_PLANS); await api.setConfig('settings', SEED_SETTINGS);
      return toast('Setup loaded');
    }
    case 'go': ui.page = d.p; localStorage.setItem('mm-page', d.p); scrollTo(0, 0); return render();
    case 'per': { const cur = selKey(d.page); ui.sel[d.page] = addMonths(cur, +d.d); return render(); }
    case 'close': return $('#dlg').close();
    case 'del': return formCtx?.onDelete?.();
    case 'chk': return api.setCheck(d.k, t.checked);
    case 'editPlan': return editPlan();
    case 'addDaily': return dailyForm();
    case 'addDailyOn': return dailyForm({ date: d.d });
    case 'addRepay': return repayForm();
    case 'repayP': return repayForm({}, d.n);
    case 'person': return personSheet(d.n);
    case 'dayEntries': return dayEntries(d.d);
    case 'addHang': return hangForm();
    case 'addCardExp': return cardExpForm();
    case 'addCardPay': return cardPayForm();
    case 'cardAll': ui.cardAll = true; return render();
    case 'addLiabPay': return liabPayForm(d.l);
    case 'editLiab': return liabForm(d.l);
    case 'goalForm': return goalForm(d.id);
    case 'goalSheet': return goalSheet(d.id);
    case 'goalOut': return goalOutForm(d.id);
    case 'editItem': {
      const it = byId(d.id); if (!it) return;
      const f = { daily: dailyForm, repay: repayForm, hangout: hangForm, cardExp: cardExpForm, cardPay: cardPayForm, liabPay: x => liabPayForm(x.liab, x), goalOut: x => goalOutForm(x.goal, x) }[it.kind];
      return f && f(it);
    }
    case 'addViewer': return openForm({ title: 'Share Hangouts with', fields: [{ name: 'email', label: "Bayan's Google email", type: 'email', req: true }], onSave: async v => { const vs = [...new Set([...(st.access.viewers || []), v.email.trim().toLowerCase()])]; await api.setAccess({ ...st.access, viewers: vs }); lastShared = ''; toast('Shared'); } });
    case 'rmViewer': if (confirm(`Stop sharing with ${d.v}?`)) await api.setAccess({ ...st.access, viewers: st.access.viewers.filter(x => x !== d.v) }); return;
    case 'editPaydays': return openForm({ title: 'Pay days', fields: [{ name: 'salaryDay', label: 'Salary day of month', type: 'number', value: st.settings.salaryDay }, { name: 'subsidyDay', label: 'Subsidy day of month', type: 'number', value: st.settings.subsidyDay }], onSave: v => saveSettings({ salaryDay: +v.salaryDay, subsidyDay: +v.subsidyDay }) });
    case 'editHangDay': return openForm({ title: 'Change hangout day', fields: [{ name: 'wd', label: 'Hangout day', type: 'select', options: WEEKDAYS.map((w, i) => [i, w]), value: E.hangWd(E.today) }, { name: 'from', label: 'Starting from', type: 'date', value: E.today, req: true, hint: 'Earlier days keep the old hangout day.' }], onSave: v => saveSettings({ hangoutDays: (st.settings.hangoutDays || []).filter(h => h.from !== v.from).concat({ from: v.from, wd: +v.wd }) }) });
    case 'editCard': return openForm({ title: 'Credit card', fields: [{ name: 'limit', label: 'Credit limit (BD)', type: 'money', value: st.settings.card?.limit, req: false }, { name: 'dueDay', label: 'Payment due day (1–31)', type: 'number', value: st.settings.card?.dueDay }], onSave: v => saveSettings({ card: { ...st.settings.card, limit: v.limit, dueDay: +v.dueDay || null } }) });
    case 'editCats': return catsForm();
    case 'export': { const blob = new Blob([JSON.stringify({ exported: new Date().toISOString(), settings: st.settings, plans: st.plans, checks: st.checks, items: st.items }, null, 1)], { type: 'application/json' }); const u = URL.createObjectURL(blob); const l = document.createElement('a'); l.href = u; l.download = `my-money-backup-${E.today}.json`; l.click(); return; }
  }
});
document.addEventListener('change', e => {
  const t = e.target, a = t.dataset?.act;
  if (a === 'perSel') { ui.sel[t.dataset.page] = t.value; render(); }
  if (a === 'cardMonth') { ui.cardMonth = t.value; render(); }
  if (a === 'projMonth') { ui.projMonth = t.value; render(); }
});
$('#dlg').addEventListener('click', e => { if (e.target.id === 'dlg') $('#dlg').close(); });

(DEMO ? initDemo() : initFirebase()).catch(e => { $('#app').innerHTML = `<div class="login"><div class="banner bad">Could not start: ${esc(e.message)}</div></div>`; });
