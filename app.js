// Every file is loaded with the current version number so iPhone never shows an old copy.
const V = new URL(import.meta.url).search;
const { makeEngine, r3, fmt, todayStr, niceDate, niceDateY, monthLabel, addMonths, addDays, dayDiff, WEEKDAYS } = await import('./engine.js' + V);
const { FIREBASE_CONFIG } = await import('./config.js' + V);

// ============ STORE (Firebase, or a local demo with ?demo) ============
const DEMO = !FIREBASE_CONFIG.apiKey || new URLSearchParams(location.search).has('demo');
const st = { role: null, user: null, items: [], settings: null, plans: null, checks: {}, access: null, shared: null, ready: false };
let api = null, fb = null;
const clone = x => JSON.parse(JSON.stringify(x));

async function initDemo() {
  const key = 'mymoney-demo';
  let db = JSON.parse(localStorage.getItem(key) || 'null') || { items: [], settings: null, plans: null, checks: {}, access: { owner: 'demo', viewers: [] } };
  const save = () => { localStorage.setItem(key, JSON.stringify(db)); Object.assign(st, { items: db.items, settings: db.settings, plans: db.plans, checks: db.checks, access: db.access }); render(); };
  const id = () => Math.random().toString(36).slice(2, 12);
  api = {
    add: async x => { db.items.push({ id: id(), ...clone(x) }); save(); },
    batchAdd: async xs => { xs.forEach(x => db.items.push({ id: id(), ...clone(x) })); save(); },
    update: async (i, p) => { const it = db.items.find(x => x.id === i); Object.assign(it, p); for (const k in p) if (p[k] === undefined) delete it[k]; save(); },
    remove: async i => { db.items = db.items.filter(x => x.id !== i); save(); },
    batchRemove: async ids => { const s = new Set(ids); db.items = db.items.filter(x => !s.has(x.id)); save(); },
    setConfig: async (n, v) => { db[n] = clone(v); save(); },
    setCheck: async (k, v) => { db.checks[k] = v; save(); },
    setAccess: async v => { db.access = v; save(); },
    writeShared: async () => {},
    wipe: async () => { db.items = []; save(); },
    signOut: async () => { localStorage.removeItem(key); location.reload(); }
  };
  st.role = 'owner'; st.user = { email: 'demo', displayName: 'Ahmed Radhi' }; st.ready = true; save();
}

async function initFirebase() {
  const B = 'https://www.gstatic.com/firebasejs/10.12.2/';
  const [{ initializeApp }, A, F] = await Promise.all([import(B + 'firebase-app.js'), import(B + 'firebase-auth.js'), import(B + 'firebase-firestore.js')]);
  const app = initializeApp(FIREBASE_CONFIG);
  const auth = A.getAuth(app);
  let db; try { db = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) }); } catch { db = F.getFirestore(app); }
  fb = { A, F, auth, db };
  const c = n => F.doc(db, 'config', n);
  api = {
    add: x => F.addDoc(F.collection(db, 'items'), clone(x)),
    batchAdd: async xs => { for (let i = 0; i < xs.length; i += 400) { const b = F.writeBatch(db); xs.slice(i, i + 400).forEach(x => b.set(F.doc(F.collection(db, 'items')), clone(x))); await b.commit(); } },
    batchUpdate: async ups => { for (let i = 0; i < ups.length; i += 400) { const b = F.writeBatch(db); ups.slice(i, i + 400).forEach(([id, p]) => b.update(F.doc(db, 'items', id), p)); await b.commit(); } },
    update: (i, p) => F.updateDoc(F.doc(db, 'items', i), Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v === undefined ? F.deleteField() : v]))),
    remove: i => F.deleteDoc(F.doc(db, 'items', i)),
    batchRemove: async ids => { for (let i = 0; i < ids.length; i += 400) { const b = F.writeBatch(db); ids.slice(i, i + 400).forEach(x => b.delete(F.doc(db, 'items', x))); await b.commit(); } },
    setConfig: (n, v) => F.setDoc(c(n), clone(v)),
    setCheck: (k, v) => F.setDoc(c('checks'), { [k]: v }, { merge: true }),
    setAccess: v => F.setDoc(c('access'), clone(v)),
    writeShared: v => F.setDoc(F.doc(db, 'shared', 'hangouts'), clone(v)),
    wipe: async () => { const s = await F.getDocs(F.collection(db, 'items')); const ids = s.docs.map(d => d.id); for (let i = 0; i < ids.length; i += 400) { const b = F.writeBatch(db); ids.slice(i, i + 400).forEach(x => b.delete(F.doc(db, 'items', x))); await b.commit(); } },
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
    } catch {
      try { await F.getDoc(F.doc(db, 'shared', 'hangouts')); st.role = 'viewer'; subscribeViewer(); }
      catch { st.role = 'none'; st.ready = true; render(); }
    }
  });
}
let unsubs = [];
const unsubAll = () => { unsubs.forEach(u => u()); unsubs = []; };
function subscribeOwner() {
  const { F, db } = fb; const got = new Set();
  const done = n => { got.add(n); if (got.size >= 5) st.ready = true; render(); };
  unsubs.push(F.onSnapshot(F.collection(db, 'items'), s => { st.items = s.docs.map(d => ({ id: d.id, ...d.data() })); done('items'); }, syncErr));
  for (const n of ['settings', 'plans', 'checks', 'access']) unsubs.push(F.onSnapshot(F.doc(db, 'config', n), s => { st[n] = s.exists() ? s.data() : (n === 'checks' ? {} : null); done(n); }, syncErr));
}
function subscribeViewer() {
  const { F, db } = fb;
  unsubs.push(F.onSnapshot(F.doc(db, 'shared', 'hangouts'), s => { st.shared = s.exists() ? s.data() : null; st.ready = true; render(); }, syncErr));
}
const syncErr = e => toast('Sync problem: ' + e.message);
async function signIn() {
  const { A, auth } = fb; const p = new A.GoogleAuthProvider(); p.setCustomParameters({ prompt: 'select_account' });
  try { await A.signInWithPopup(auth, p); } catch (e) { if (/popup/.test(e.code || '')) await A.signInWithRedirect(auth, p); else toast(e.message); }
}

// One-time fix: hangouts are tracked on their own from the Dec 2026 salary. Before that, all spending sat in daily (as in the Excel).
let migrating = false, cleaning = false;
async function migrate() {
  if (migrating || !st.settings || st.settings.schema >= 4) return; migrating = true;
  try {
    let S = { ...st.settings };
    if (!(S.schema >= 2)) { // hangouts tracked on their own from the Dec 2026 salary
      const split = '2026-12-24';
      const ups = st.items.filter(i => i.kind === 'hangout' && i.date < split).map(i => [i.id, { kind: 'daily' }]);
      if (ups.length) { if (api.batchUpdate) await api.batchUpdate(ups); else for (const [id, p] of ups) await api.update(id, p); }
      S = { ...S, schema: 2, hangSplitFrom: split };
    }
    // Emergencies is a normal budget again, not a savings pot
    for (const g of st.items.filter(i => i.kind === 'goal' && /^emergency fund$/i.test(i.name))) {
      for (const p of st.items.filter(i => i.kind === 'liabPay' && i.fromGoal === g.id)) await api.update(p.id, { fromGoal: undefined });
      await api.remove(g.id);
    }
    if (!(S.schema >= 4)) { // Daily and Outings start fresh from the Dec 2026 salary
      const start = '2026-12-24';
      const old = st.items.filter(i => ['daily', 'hangout', 'repay'].includes(i.kind) && i.date < start).map(i => i.id);
      if (old.length) await api.batchRemove(old);
      S = { ...S, trackStart: start, dailyOpening: 0, hangOpening: 0 };
    }
    const vs = clone(st.plans?.versions || []);
    if (!(st.settings.schema >= 3)) vs.forEach(v => { if (!v.lines.some(l => l.id === 'emerg')) v.lines.splice(v.lines.findIndex(l => l.id === 'card') + 1 || v.lines.length, 0, { id: 'emerg', name: 'Emergencies', group: 'Savings & debts', amount: 30, type: 'normal', subsidyFixed: 30 }); });
    if (!(st.settings.schema >= 3)) await api.setConfig('plans', { versions: vs });
    await api.setConfig('settings', { ...S, schema: 4 });
  } finally { migrating = false; }
}
// ============ HELPERS ============
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nt = x => (x || '').replace(/^Imported from .*$/, '');
const N = (n, cls = '') => `<span class="n ${cls}">${fmt(n)}</span>`;
const neg = n => r3(n) < 0 ? 'neg' : '';
function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('on'), 2200); }
const ui = { page: localStorage.getItem('mm-page') || 'home', budgetKey: null, budgetView: 'plan', cardView: 'owe', cardMonth: null, projMonth: null, dailyTable: false, dailyKey: null };
let E = null;
const TABS = [['home', '🏠', 'Home'], ['budget', '🧮', 'Budget'], ['daily', '☕️', 'Daily'], ['out', '🌙', 'Outings'], ['more', '☰', 'More']];
const GROUPS = [['Living costs', '🏠', '#2f6fde'], ['Spending', '🛍️', '#8a4fd8'], ['Savings & debts', '🏦', '#1d9a68']];
const LINE_IC = { fixed: '🚗', groc: '🛒', fuel: '⛽️', wash: '🧽', mobile: '📱', barber: '💈', gym: '🏋️', daily: '☕️', bdaily: '👛', forme: '🙋‍♂️', forbayan: '💐', friends: '🧑‍🤝‍🧑', travel: '✈️', bayanloan: '🤝', card: '💳', emerg: '🛟', annual: '📆' };
const CAT_IC = { Needs: '🛒', Hangouts: '🌙', Emergencies: '🛟', Shopping: '🛍️', Barber: '💈', Fuel: '⛽️', Bills: '🧾', Gym: '🏋️', Others: '📦' };
const lineIcon = l => l.type === 'goal' ? '💰' : LINE_IC[l.id] || '•';
const go = p => { ui.page = p; localStorage.setItem('mm-page', p); scrollTo(0, 0); render(); };
const firstName = () => (st.user?.displayName || '').split(' ')[0];
const nextKeyAfterSalary = () => E.today >= E.period(E.currentKey).start ? addMonths(E.currentKey, 1) : E.currentKey;
const daysWord = n => n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`;

// ============ SHEETS (bottom sheet forms) ============
let fx = null;
let lockY = 0;
const lock = () => { lockY = scrollY; Object.assign(document.body.style, { position: 'fixed', top: `-${lockY}px`, left: '0', right: '0', overflow: 'hidden' }); };
const unlock = () => { Object.assign(document.body.style, { position: '', top: '', left: '', right: '', overflow: '' }); scrollTo(0, lockY); };
function sheet(html) { $('#sheet').innerHTML = `<div class="grab"></div>${html}`; $('#sheet').scrollTop = 0; $('#sheet').onclick = null; $('#sheet').oninput = null; if (!$('#dlg').open) { lock(); $('#dlg').showModal(); } }
const closeSheet = () => $('#dlg').open && $('#dlg').close();
function form({ title, lead = '', fields, onSave, onDelete, saveLabel = 'Save', color = '' }) {
  fx = { fields, onSave, onDelete };
  sheet(`<h3>${esc(title)}</h3>${lead ? `<p class="lead">${lead}</p>` : ''}<form id="frm" autocomplete="off">${fields.map(fieldHtml).join('')}
    <div class="row2"><button type="button" class="btn soft" data-a="close">Cancel</button><button class="btn ${color}" type="submit">${saveLabel}</button></div>
    ${onDelete ? `<button type="button" class="btn danger" data-a="del">Delete</button>` : ''}</form>`);
  $('#frm').onsubmit = async e => { e.preventDefault(); const v = readForm(); try { const r = await fx.onSave(v); if (r !== false) closeSheet(); } catch (x) { toast(x.message); } };
  const live = () => { const v = readForm(); fields.forEach(f => f.live && f.live(v)); };
  $('#frm').addEventListener('input', live); $('#frm').addEventListener('change', live); live();
  const first = fields.find(f => f.type === 'money' && f.big); if (first && first.value == null) setTimeout(() => document.getElementById('f_' + first.name)?.focus(), 250);
}
function fieldHtml(f) {
  if (f.type === 'html') return f.html;
  const id = 'f_' + f.name, v = f.value ?? '';
  if (f.type === 'check') return `<label class="fld check" id="w_${f.name}"><input type="checkbox" id="${id}" ${v ? 'checked' : ''}><span>${esc(f.text)}</span></label>`;
  if (f.type === 'seg') return `<div class="fld segf" id="w_${f.name}">${f.label ? `<label class="l" style="margin:0 4px 6px">${esc(f.label)}</label>` : ''}<div class="seg" style="margin:0">${f.options.map(([val, lab]) => `<label><input type="radio" name="${f.name}" value="${esc(val)}" ${String(val) === String(v) ? 'checked' : ''}><span>${esc(lab)}</span></label>`).join('')}</div><div class="h" id="h_${f.name}">${f.hint || ''}</div></div>`;
  let inp;
  if (f.type === 'select') inp = `<select id="${id}">${f.options.map(o => { const [val, lab] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(val)}" ${String(val) === String(v) ? 'selected' : ''}>${esc(lab)}</option>`; }).join('')}</select>`;
  else if (f.type === 'money') inp = `<input id="${id}" type="text" inputmode="decimal" placeholder="0.000" value="${v === '' || v == null ? '' : r3(v)}">`;
  else inp = `<input id="${id}" type="${f.type || 'text'}" value="${esc(v)}" ${f.ph ? `placeholder="${esc(f.ph)}"` : ''} ${f.type === 'email' ? 'autocapitalize="off"' : ''}>`;
  return `<div class="fld ${f.big ? 'big' : ''}" id="w_${f.name}"><label class="l" for="${id}">${esc(f.label)}</label>${inp}<div class="h" id="h_${f.name}">${f.hint || ''}</div></div>`;
}
function readForm() {
  const o = {};
  for (const f of fx.fields) {
    if (f.type === 'html') continue;
    if (f.type === 'seg') { o[f.name] = document.querySelector(`input[name="${f.name}"]:checked`)?.value; continue; }
    const el = document.getElementById('f_' + f.name); if (!el) continue;
    o[f.name] = f.type === 'check' ? el.checked : f.type === 'money' ? (el.value.trim() === '' ? null : +el.value.replace(',', '.')) : el.value;
  }
  return o;
}
const hint = (n, h) => { const el = document.getElementById('h_' + n); if (el) el.innerHTML = h; };
const show = (n, on) => { const el = document.getElementById('w_' + n); if (el) el.style.display = on ? '' : 'none'; };
const askDel = async (what, fn, btn) => {
  btn = btn || document.querySelector('#sheet [data-a="del"]');
  if (btn && !btn.dataset.armed) { btn.dataset.armed = '1'; const old = btn.textContent; btn.textContent = 'Tap again to delete'; btn.style.background = 'var(--neg)'; btn.style.color = '#fff'; setTimeout(() => { if (btn.isConnected) { delete btn.dataset.armed; btn.textContent = old; btn.style.background = ''; btn.style.color = ''; } }, 4000); return; }
  await fn(); closeSheet(); toast('Deleted ✓');
};
const need = (ok, msg) => { if (!ok) { toast(msg); return true; } return false; };

// ============ RENDER ============
function render() {
  const app = $('#app');
  if (st.user && !st.ready) { app.innerHTML = `<div class="splash"><div class="logo">BD</div><p>Loading your money…</p></div>`; return; }
  if (!DEMO && !st.user) { app.innerHTML = `<div class="splash"><div class="logo">BD</div><h1 style="margin:0">My Money</h1><p>Your budgets, daily spending, outings, card and savings — in one place.</p><button class="btn" style="max-width:320px" data-a="signin">Continue with Google</button></div>`; return; }
  if (st.role === 'unclaimed') { app.innerHTML = `<div class="splash"><div class="logo">BD</div><h2 style="margin:0">Welcome!</h2><p>You're signed in as <b>${esc(st.user.email)}</b>. Make this your app? Only you will be able to see and change everything.</p><button class="btn" style="max-width:320px" data-a="claim">Yes, make it mine</button><button class="btn soft" style="max-width:320px" data-a="signout">Use another account</button></div>`; return; }
  if (st.role === 'none') { app.innerHTML = `<div class="splash"><div class="logo">BD</div><h2 style="margin:0">No access</h2><p><b>${esc(st.user.email)}</b> hasn't been given access.</p><button class="btn soft" style="max-width:320px" data-a="signout">Sign out</button></div>`; return; }
  if (st.role === 'viewer') return renderViewer();
  if (!st.settings || !st.plans) { app.innerHTML = `<div class="splash"><div class="logo">BD</div><h2 style="margin:0">Let's set you up</h2><p>Bring in your budget plan and everything from your two Excel trackers.</p><button class="btn" style="max-width:320px" data-a="seed">Load my setup and history</button><button class="btn soft" style="max-width:320px" data-a="seedEmpty">Setup only, no history</button></div>`; return; }
  if (!(st.settings.schema >= 4)) { migrate(); }
  else if (!cleaning) { const old = st.items.filter(i => ['daily', 'hangout', 'repay', 'writeoff'].includes(i.kind) && i.date < st.settings.trackStart).map(i => i.id); if (old.length) { cleaning = true; api.batchRemove(old).finally(() => { cleaning = false; }); } }
  E = makeEngine({ settings: st.settings, plans: st.plans, items: st.items });
  const pages = { records: pgRecords, home: pgHome, budget: pgBudget, daily: pgDaily, out: pgOut, more: pgMore, card: pgCard, debts: pgDebts, save: pgSave, settings: pgSettings };
  const pg = (pages[ui.page] || pgHome)();
  const tab = ['card', 'debts', 'save', 'settings', 'records'].includes(ui.page) ? 'more' : ui.page;
  app.innerHTML = `<div class="top"><div class="ttl">${pg.eyebrow ? `<div class="eyebrow">${pg.eyebrow}</div>` : ''}<h1>${pg.title}</h1></div>${pg.back ? `<button class="round" data-a="go" data-p="more" aria-label="Back">‹</button>` : ''}${DEMO ? '<span class="pill warn">Demo</span>' : ''}</div>
   <main>${pg.html}</main>
   ${ui.page === 'home' ? '' : '<button class="fab" data-a="add" aria-label="Add">+</button>'}
   <nav>${TABS.map(([k, e, l]) => `<button class="${tab === k ? 'on' : ''}" data-a="go" data-p="${k}"><span class="e">${e}</span>${l}</button>`).join('')}</nav>`;
  queueShared();
}

// ---------- HOME ----------
function cashBox() {
  const p = E.period(E.currentKey), inP = e => e.date >= p.start && e.date <= p.end;
  const owed = E.owedTotal(), cash = E.dailyLeft() + E.hangLeft() - owed;
  const out = [...E.K('daily'), ...E.K('hangout')].filter(inP).reduce((s, e) => s + +e.amount, 0), back = E.K('repay').filter(inP).reduce((s, e) => s + +e.amount, 0);
  const total = cash + out - back, pct = total > 0 ? Math.max(0, Math.min(100, cash / total * 100)) : 0;
  const who = E.owedPeople().filter(x => x.outstanding > 0.0004);
  return `<div class="card" style="margin:12px 0;padding:16px 18px">
   <div class="mute" style="font-size:14px;font-weight:600">💵 Cash in hand · daily & outings</div>
   <div style="display:flex;align-items:baseline;gap:8px;margin-top:4px"><b class="n ${neg(cash)}" style="font-size:30px">${fmt(cash)}</b><span class="mute n" style="font-size:16px">of ${fmt(total)}</span></div>
   <div style="height:8px;border-radius:4px;background:rgba(127,127,127,.18);margin:10px 0 8px;overflow:hidden"><div style="height:100%;width:${pct}%;background:#22a05a;border-radius:4px"></div></div>
   <div class="mute" style="font-size:13px">${owed > 0.0004 ? `Waiting for <b class="n">${fmt(owed)}</b> from ${who.map(x => esc(x.name)).join(', ')}. Goes up when they pay you.` : 'Nobody owes you anything right now.'}</div></div>`;
}
function pgHome() {
  const k = E.currentKey, p = E.period(k), np = E.period(addMonths(k, 1));
  const dLeft = E.dailyLeft(), oLeft = E.hangLeft(), dToday = E.dailyBal(), oToday = E.hangBal(), c = E.cardSummary();
  const toPay = dayDiff(E.today, np.start), notYet = E.today < E.S.trackStart;
  const L = E.linesFor(k), keys = [...L.lines.filter(l => l.fromSal > 0.0004).map(l => `${k}|${l.id}|sal`), ...(E.today >= p.subsidy ? L.lines.filter(l => l.fromSub > 0.0004).map(l => `${k}|${l.id}|sub`) : [])];
  const undone = keys.filter(x => !st.checks[x]).length;
  const alerts = [];
  if (undone && (dayDiff(p.start, E.today) <= 3 || (E.today >= p.subsidy && dayDiff(p.subsidy, E.today) <= 3))) alerts.push(`<div class="note good tap" data-a="go" data-p="budget" data-v="check">💼 <b>Payday:</b> ${undone} budget${undone === 1 ? '' : 's'} still to move →</div>`);
  if (c.due && c.daysToDue <= 3 && c.catTotal > 0.0004) alerts.push(`<div class="note tap" data-a="go" data-p="card">💳 <b>Card payment due ${c.daysToDue === 0 ? 'today' : daysWord(c.daysToDue)}</b> (${niceDate(c.due)}) →</div>`);
  const recent = [...E.K('daily').map(e => ({ ...e, ic: '☕️', t: nt(e.note) || 'Daily spending' })), ...E.K('hangout').map(e => ({ ...e, ic: '🌙', t: nt(e.note) || 'Outing' }))]
    .filter(e => e.date >= p.start).sort((a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : 0).slice(0, 5);
  const nh = E.nextHangDay(addDays(E.today, 1)), tb = E.budgetOn(addDays(E.today, 1)).daily;
  const pot = (cls, pg, ic, name, today, hint, add, addLabel) => `
   <div class="hero ${cls}" style="margin:0;padding:16px 14px 14px;display:flex;flex-direction:column">
    <div class="tap" data-a="go" data-p="${pg}" style="flex:1"><div class="k">${ic} ${name}</div><div class="v n" style="font-size:30px;margin-top:6px">${fmt(today)}</div>
    <div class="s" style="font-size:13px;line-height:1.3">${hint}</div></div>
    <button class="btn" style="margin-top:12px;background:rgba(255,255,255,.22);color:#fff;padding:11px;font-size:15px" data-a="${add}">＋ ${addLabel}</button></div>`;
  const owedNow = E.owedTotal();
  const dHint = notYet ? `Starts ${niceDate(E.S.trackStart)}` : dToday < 0 ? `Over by ${fmt(-dToday)}, carries to tomorrow` : tb ? `+${fmt(tb)} tomorrow` : 'Carries over';
  const oHint = notYet ? `Starts ${niceDate(E.S.trackStart)}` : nh ? `+${fmt(E.periodSplit(E.periodKeyFor(nh)).share)} on ${niceDate(nh)}` : 'Carries over';
  return { eyebrow: `${niceDateY(E.today)} · payday ${daysWord(toPay)}`, title: `Hi${firstName() ? ' ' + esc(firstName()) : ''}`, html: `
  ${alerts.join('')}
  ${notYet ? '' : cashBox()}
  <div class="eyebrow" style="margin:18px 4px 8px">Today</div>
  <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
  ${pot('c-daily', 'daily', '☕️', 'Daily', dToday, dHint, 'addDaily', 'Spending')}
  ${pot('c-out', 'out', '🌙', 'Outings', oToday, oHint, 'addOut', 'Outing')}</div>
  <div class="eyebrow" style="margin:22px 4px 8px">At a glance</div>
  ${glance(c)}
  <div style="height:40px"></div>` };
}
function glance(c) {
  const saved = E.goals().reduce((s, g) => s + E.goalSim(g, E.today).balance, 0);
  const debts = E.liabs().filter(L => !L.onCard).map(L => E.liabStatus(L.id).remaining).reduce((s, x) => s + x, 0);
  const t = (pg, ic, label, v, sub, col) => `<div class="tile tap" data-a="go" data-p="${pg}" style="padding:14px 12px"><div style="font-size:22px">${ic}</div><div class="tl" style="margin-top:6px">${label}</div><div class="tv n" style="font-size:19px;color:${col}">${fmt(v)}</div><div class="ts">${sub}</div></div>`;
  return `<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px">
   ${t('card', '💳', 'Card', c.total, c.due ? `due ${niceDate(c.due)}` : 'nothing due', '#e8750a')}
   ${t('save', '💰', 'Saved', saved, 'as of today', '#1f9d55')}
   ${t('debts', '📉', 'I owe', debts, E.liabs().filter(L => !L.onCard).map(L => esc(L.name)).join(', ') || 'nothing', '#d93b3b')}</div>`;
}
const shortName = l => l.name.replace(/\s*\(.*\)/, '');

// ---------- BUDGET ----------
function pgBudget() {
  const k = ui.budgetKey || E.currentKey, p = E.period(k), L = E.linesFor(k);
  if (!L.plan) return { title: 'Budget', html: '<div class="card">No plan yet.</div>' };
  const un = r3(L.unassigned), sp = E.periodSplit(k);
  const gTot = GROUPS.map(([g, ic, col]) => ({ g, ic, col, t: L.lines.filter(l => l.group === g).reduce((a, l) => a + l.amount, 0) }));
  const persw = `<div class="persw"><button data-a="bper" data-d="-1">‹</button><div class="pc"><b>${monthLabel(k)} salary${k === E.currentKey ? ' · now' : ''}</b><span>${niceDate(p.start)} → ${niceDate(p.end)}</span></div><button data-a="bper" data-d="1">›</button></div>`;
  const status = un === 0 ? `<span class="pill ok">✓ Every dinar has a job</span>` : un > 0 ? `<span class="pill warn">${fmt(un)} not given a job yet</span>` : `<span class="pill bad">Over by ${fmt(-un)}</span>`;
  const lineNote = l => l.type === 'daily' ? `${fmt(sp.rate)}/day + outings ${fmt(sp.share)} each ${WEEKDAYS[E.hangWd(p.end)]}` : l.type === 'loan' ? 'Paid automatically' : l.type === 'goal' ? 'Savings pot · set on Savings' : '';
  let body;
  if (ui.budgetView === 'check') {
    const ck = (id, w) => !!st.checks[`${k}|${id}|${w}`];
    const block = (w, title, date, lines) => { const d = lines.filter(l => ck(l.id, w)).length; return `<div class="sec"><h2>${title}</h2><span class="pill ${d === lines.length ? 'ok' : ''}">${d}/${lines.length}</span></div><div class="mute" style="margin:0 4px 6px;font-size:14px">${niceDateY(date)}${E.today === date ? ' · today' : ''}</div>
      <div class="list">${lines.map(l => `<div class="item tap" data-a="chk" data-k="${k}|${l.id}|${w}"><button class="chk ${ck(l.id, w) ? 'on' : ''}">${ck(l.id, w) ? '✓' : ''}</button><div class="tx"><div class="t1" style="${ck(l.id, w) ? 'text-decoration:line-through;color:var(--mute)' : ''}">${lineIcon(l)} ${esc(l.name)}</div></div><div class="am">${N(w === 'sal' ? l.fromSal : l.fromSub)}</div></div>`).join('') || '<div class="empty">Nothing</div>'}</div>`; };
    body = `<p class="mute" style="margin:4px 4px 0;font-size:14.5px">When the money arrives, move each amount where it belongs and tick it.</p>
      ${block('sal', '💼 From salary', p.start, L.lines.filter(l => l.fromSal > 0.0004))}${block('sub', '🏛 From subsidy', p.subsidy, L.lines.filter(l => l.fromSub > 0.0004))}`;
  } else {
    body = gTot.map(G => `<div class="sec"><h2>${G.ic} ${G.g}</h2><b class="n" style="font-size:17px">${fmt(G.t)}</b></div>
      <div class="list">${L.lines.filter(l => l.group === G.g).map(l => `<div class="item tap" data-a="editLine" data-id="${l.id}"><div class="ic">${lineIcon(l)}</div><div class="tx"><div class="t1">${esc(l.name)}</div>${lineNote(l) ? `<div class="t2">${lineNote(l)}</div>` : ''}</div><div class="am">${N(l.amount)}</div><span class="chev">›</span></div>`).join('')}
      <div class="item tap" data-a="addLine" data-g="${G.g}"><div class="ic" style="background:none;color:var(--plan);font-size:22px">＋</div><div class="tx"><div class="t1" style="color:var(--plan)">Add a budget</div></div></div></div>`).join('');
  }
  return { title: 'Budget', html: `${persw}
   <div class="card tap" data-a="editIncome">
    <div style="display:flex;justify-content:space-between;align-items:center"><div class="mute" style="font-weight:600;font-size:14px">Money coming in</div><span class="mute" style="font-size:14px">Edit ›</span></div>
    <div style="font-size:36px;font-weight:800;letter-spacing:-1px" class="n">${fmt(L.income)}</div>
    <div class="mute" style="font-size:14px">Salary ${fmt(L.plan.salary)} · ${niceDate(p.start)} &nbsp;|&nbsp; Subsidy ${fmt(L.plan.subsidy)} · ${niceDate(p.subsidy)}</div>
    <div class="stack">${gTot.map(G => `<i style="width:${Math.max(0, G.t / L.income * 100)}%;background:${G.col}"></i>`).join('')}</div>
    <div class="legend">${gTot.map(G => `<div class="lg"><span class="dot" style="background:${G.col}"></span><span>${G.g}</span><b class="n">${fmt(G.t)}</b><span class="mute" style="width:42px;text-align:right">${Math.round(G.t / L.income * 100)}%</span></div>`).join('')}</div>
    <div style="margin-top:10px">${status}</div></div>
   ${un < 0 ? `<div class="note bad">Your budgets add up to <b>${fmt(L.total)}</b> but only <b>${fmt(L.income)}</b> comes in. Lower a budget or a savings pot by <b>${fmt(-un)}</b>.</div>` : ''}
   ${L.subShort > 0.0004 ? `<div class="note bad">🏛 Savings pots are paid from the subsidy only. This subsidy (<b>${fmt(L.plan.subsidy)}</b>) is <b>${fmt(L.subShort)}</b> short for Emergencies and the pots. Lower Emergencies or a savings pot by that amount.</div>` : L.subUnassigned > 0.0004 ? `<div class="note">🏛 <b>${fmt(L.subUnassigned)}</b> of the subsidy is not given a job yet.</div>` : ''}
   <div class="seg"><button class="${ui.budgetView !== 'check' ? 'on' : ''}" data-a="bview" data-v="plan">My budgets</button><button class="${ui.budgetView === 'check' ? 'on' : ''}" data-a="bview" data-v="check">Payday checklist</button></div>
   ${body}
   <p class="mute center" style="font-size:13px;margin-top:18px">Tap any budget to change it.</p>` };
}
// apply a change to the plan from period `from` onwards
async function changePlan(from, mutate) {
  const vs = clone(st.plans.versions || []);
  if (!vs.find(v => v.from === from)) vs.push({ ...clone(E.planFor(from)), from });
  vs.forEach(v => { if (v.from >= from) mutate(v); });
  await api.setConfig('plans', { versions: vs });
}
const fromField = k => ({ name: 'from', type: 'seg', label: 'Starting from', value: k, options: [[k, `${monthLabel(k)} salary`], [addMonths(k, 1), `${monthLabel(addMonths(k, 1))} salary`]], hint: 'Earlier months keep their old amounts.' });
function editIncome() {
  const k = ui.budgetKey || E.currentKey, pl = E.planFor(k);
  form({ title: 'Money coming in', fields: [
    { name: 'salary', label: 'Net salary', type: 'money', value: pl.salary, big: true },
    { name: 'subsidy', label: 'Government subsidy', type: 'money', value: pl.subsidy }, fromField(k)],
    onSave: async v => { if (need(v.salary >= 0 && v.subsidy >= 0, 'Enter both amounts')) return false; await changePlan(v.from, p => { p.salary = v.salary; p.subsidy = v.subsidy; }); toast('Income updated'); } });
}
function editLine(id) {
  const k = ui.budgetKey || E.currentKey, L = E.linesFor(k), l = L.lines.find(x => x.id === id);
  if (l.type === 'goal') { closeSheet(); go('save'); return; }
  const raw = E.planFor(k).lines.find(x => x.id === id);
  const sp = E.periodSplit(k);
  const fields = [
    { name: 'amount', label: l.type === 'loan' ? 'Monthly installment' : 'Amount each month', type: 'money', value: raw.amount, big: true },
    ...(l.type === 'daily' ? [{ name: 'rate', label: 'Daily allowance (every day except outing days)', type: 'money', value: E.planFor(k).dailyRate, live: v => { const sh = sp.hangDays ? (v.amount - v.rate * sp.normalDays) / sp.hangDays : 0; hint('rate', `This salary: ${fmt(v.rate)} × ${sp.normalDays} days = ${fmt(v.rate * sp.normalDays)} for daily, and <b>${fmt(sh)}</b> for each of ${sp.hangDays} outing days.`); } }] : []),
    ...(l.type === 'normal' ? [{ name: 'name', label: 'Name', value: l.name }, { name: 'group', label: 'Group', type: 'select', options: GROUPS.map(g => g[0]), value: l.group }] : []),
    fromField(k)];
  form({ title: `${lineIcon(l)} ${l.name}`, lead: l.type === 'loan' ? 'Marked as paid automatically on each salary day until the loan is cleared.' : '', fields,
    onSave: async v => {
      if (need(v.amount >= 0, 'Enter an amount')) return false;
      await changePlan(v.from, p => { const x = p.lines.find(y => y.id === id); if (x) { x.amount = v.amount; if (v.name != null) x.name = v.name.trim() || x.name; if (v.group) x.group = v.group; } if (l.type === 'daily') p.dailyRate = v.rate; });
      toast('Budget updated');
    },
    onDelete: l.type === 'normal' ? () => { const fk = readForm().from; return askDel(`"${l.name}" from ${monthLabel(fk)} salary onwards`, () => changePlan(fk, p => { p.lines = p.lines.filter(y => y.id !== id); })); } : null });
}
function addLine(group) {
  const k = ui.budgetKey || E.currentKey;
  form({ title: 'New budget', fields: [{ name: 'name', label: 'Name', ph: 'e.g. Internet' }, { name: 'amount', label: 'Amount each month', type: 'money', big: true }, { name: 'group', label: 'Group', type: 'select', options: GROUPS.map(g => g[0]), value: group }, fromField(k)],
    onSave: async v => { if (need(v.name.trim() && v.amount > 0, 'Enter a name and an amount')) return false; const id = 'l' + Date.now().toString(36); await changePlan(v.from, p => { p.lines.push({ id, name: v.name.trim(), group: v.group, amount: v.amount, type: 'normal' }); }); toast('Budget added'); } });
}

// ---------- DAILY ----------
function balTable(rows, cols, tapAct) {
  return `<div class="card" style="padding:6px 10px"><table><tr>${cols.map(c => `<th>${c}</th>`).join('')}</tr>${rows.join('') || `<tr><td colspan="${cols.length}" class="mute">Nothing yet</td></tr>`}</table></div>`;
}
function pgDaily() {
  const notYet = E.today < E.S.trackStart, sk = E.periodKeyFor(E.S.trackStart);
  const today = E.today, bal = E.dailyBal(); let left = E.dailyLeft(); const days = E.dailyDaysLeft(), owed = E.owedTotal();
  const b = E.budgetOn(today).daily, spentToday = E.spentDaily(today, today);
  const tomorrow = addDays(today, 1), tb = E.budgetOn(tomorrow).daily;
  const allPeople = E.owedPeople(), people = allPeople.filter(p => p.outstanding > 0.0004), settled = allPeople.filter(p => p.outstanding <= 0.0004);
  const k = ui.dailyKey || (notYet ? sk : E.currentKey), rows = E.dailyRows(k);
  if (notYet) { left = E.periodSplit(sk).dailyTotal; }
  const sentence = notYet ? `Daily tracking starts with your December salary on <b>${niceDate(E.S.trackStart)}</b>.` : bal >= 0 ? `You can still spend this today. Whatever is left carries to tomorrow${tb ? `, which adds ${fmt(tb)} → <b>${fmt(bal + tb)}</b>` : ''}.`
    : `You're <b>${fmt(-bal)}</b> over today. It carries to tomorrow${tb ? `, which adds ${fmt(tb)} → <b>${fmt(bal + tb)}</b>` : ''}.`;
  const tr = rows.map(r => `<tr class="${r.date === today ? 'today' : ''} tap" data-a="day" data-d="${r.date}"><td>${niceDate(r.date)}${r.hang ? ' 🌙' : ''}</td><td class="n">${r.budget ? fmt(r.budget) : '–'}</td><td class="n">${r.actual ? fmt(r.actual) : (r.bal == null ? '' : '–')}</td><td class="n ${neg(r.bal)}"><b>${r.bal == null ? '' : fmt(r.bal)}</b></td></tr>`);
  return { title: 'Daily', eyebrow: 'My daily spending', html: `
  <div class="hero c-daily"><div class="two">
    <div><div class="k">Today · ${niceDate(today)}</div><div class="v2 n">${fmt(bal)}</div><div class="s" style="font-size:13px">total you can spend today</div></div>
    <div><div class="k">Whole period</div><div class="v2 n">${fmt(left)}</div><div class="s" style="font-size:13px">${notYet ? 'for the December salary' : `left until payday ${niceDate(E.period(addMonths(E.currentKey, 1)).start)}`}</div></div></div>
   <div class="s" style="margin-top:12px">${sentence}</div></div>
  <div class="tiles">
   ${notYet ? `<div class="tile wide"><div class="tl">Starts ${niceDateY(E.S.trackStart)}</div><div class="ts" style="margin-top:6px">December salary: ${fmt(E.periodSplit(sk).rate)} a day for ${E.periodSplit(sk).normalDays} days = ${fmt(left)} for daily spending.</div></div>` : `<div class="tile"><div class="tl">Spent today</div><div class="tv n ${spentToday > b + 0.0004 ? 'neg' : ''}">${fmt(spentToday)}</div><div class="ts">${E.isHangSplit(today) ? 'Outing day — no daily allowance' : `today's allowance ${fmt(b)}`}</div></div>
   <div class="tile"><div class="tl">Per day until payday</div><div class="tv n ${neg(left)}">${left >= 0 && days ? fmt(left / days) : '–'}</div><div class="ts">${days} day${days === 1 ? '' : 's'} left incl. today</div></div>`}
  </div>
  <button class="btn c-daily" data-a="addDaily">＋ Add daily spending</button>
  ${people.length ? `<div class="sec"><h2>🤝 Waiting to be paid back</h2><b class="n" style="font-size:17px">${fmt(owed)}</b></div>
   <div class="list">${people.map(p => `<div class="item tap" data-a="person" data-n="${esc(p.name)}"><div class="ic bg-daily">${esc(p.name[0].toUpperCase())}</div><div class="tx"><div class="t1">${esc(p.name)}</div><div class="t2">Tap when they pay you back</div></div><div class="am">${N(p.outstanding)}</div><span class="chev">›</span></div>`).join('')}</div>` : ''}
  ${settled.length ? `<p class="center" style="margin:8px 0"><button class="lnk" style="border:0;background:none;color:var(--mute);font-size:14px" data-a="settled">Settled (${settled.length}) ›</button></p>` : ''}
  <div class="sec"><h2>📅 Day by day</h2></div>
  <div class="persw"><button data-a="dper" data-d="-1">‹</button><div class="pc"><b>${monthLabel(k)} salary</b><span>${niceDate(E.period(k).start)} → ${niceDate(E.period(k).end)}</span></div><button data-a="dper" data-d="1">›</button></div>
  ${balTable(tr, ['Day', 'Allowance', 'Spent', 'Balance'])}
  <p class="mute" style="font-size:13px;margin:4px 6px">Balance carries from day to day, even below zero. Tap a day to see or add spending. 🌙 = outing day (its money goes to Outings).</p>` };
}
function dailyForm(e = {}) {
  const people = [...new Set(E.owedPeople().map(p => p.name))];
  form({ title: e.id ? 'Edit daily spending' : 'Daily spending', color: 'c-daily', fields: [
    { name: 'amount', label: 'How much did you pay?', type: 'money', value: e.amount, big: true },
    { name: 'note', label: 'What for? (optional)', value: e.note || '', ph: 'Coffee, lunch…' },
    { name: 'date', label: 'Date', type: 'date', value: e.date || E.today },
    { name: 'owes', type: 'check', text: 'Someone owes me for part of this', value: !!e.owedBy, live: v => { show('owedBy', v.owes); show('owedAmt', v.owes); hint('owedAmt', v.owes && v.amount > 0 && v.owedAmt >= 0 ? `Only your share, <b>${fmt(Math.max(0, v.amount - (v.owedAmt || 0)))}</b>, comes off your daily balance.` : ''); } },
    { name: 'owedBy', label: 'Who?', value: e.owedBy || '', ph: people.join(', ') || 'Name' },
    { name: 'owedAmt', label: 'How much do they owe you?', type: 'money', value: e.owedAmt }],
    onSave: async v => {
      if (need(v.amount > 0, 'Enter the amount')) return false;
      const x = { kind: 'daily', date: v.date || E.today, amount: v.amount, note: v.note.trim() };
      if (v.owes) { if (need(v.owedBy.trim() && v.owedAmt > 0, 'Enter who owes you and how much')) return false; x.owedBy = v.owedBy.trim(); x.owedAmt = v.owedAmt; }
      else if (e.id) { x.owedBy = undefined; x.owedAmt = undefined; }
      e.id ? await api.update(e.id, x) : await api.add(x); toast('Saved ✓');
    }, onDelete: e.id ? () => askDel('this spending', () => api.remove(e.id)) : null });
}
function repayForm(r = {}, person) {
  const people = E.owedPeople().filter(p => p.outstanding > 0.0004 || p.name === r.person);
  if (!people.length) return toast('Nobody owes you right now');
  const who = r.person || person || people[0].name;
  form({ title: 'Got money back', color: 'c-daily', lead: 'Your daily balance stays the same (it never counted). Your cash in hand goes back up.', fields: [
    { name: 'amount', label: 'How much did you get?', type: 'money', value: r.amount ?? people.find(p => p.name === who)?.outstanding, big: true },
    { name: 'person', label: 'From', type: 'select', options: people.map(p => [p.name, `${p.name} (owes ${fmt(p.outstanding)})`]), value: who },
    { name: 'date', label: 'Date', type: 'date', value: r.date || E.today }],
    onSave: async v => { if (need(v.amount > 0, 'Enter the amount')) return false; const x = { kind: 'repay', person: v.person, date: v.date || E.today, amount: v.amount }; r.id ? await api.update(r.id, x) : await api.add(x); toast('Saved ✓'); },
    onDelete: r.id ? () => askDel('this repayment', () => api.remove(r.id)) : null });
}
function writeoffForm(w = {}, person) {
  const p = E.owedPeople().find(x => x.name === (w.person || person));
  form({ title: "They won't pay", color: 'c-daily', lead: `The amount becomes your own daily spending on that day.`, fields: [
    { name: 'amount', label: 'Amount to count as my spending', type: 'money', value: w.amount ?? p?.outstanding, big: true },
    { name: 'date', label: 'Date', type: 'date', value: w.date || E.today }],
    onSave: async v => { if (need(v.amount > 0, 'Enter the amount')) return false; const x = { kind: 'writeoff', person: w.person || person, date: v.date || E.today, amount: v.amount }; w.id ? await api.update(w.id, x) : await api.add(x); toast('Saved ✓'); },
    onDelete: w.id ? () => askDel('this', () => api.remove(w.id)) : null });
}
function personSheet(name) {
  const p = E.owedPeople().find(x => x.name === name); if (!p) { closeSheet(); return; }
  const mini = (act, id, label) => `<button class="pill bad" style="border:0;padding:7px 11px;font-size:13px" data-a="${act}" data-id="${id}">${label}</button>`;
  sheet(`<h3>${esc(name)}</h3><p class="lead">${p.outstanding > 0.0004 ? `Owes you <b class="n">${fmt(p.outstanding)}</b>` : 'Settled ✓'}</p>
   <div class="sec" style="margin-top:4px"><h2 style="font-size:16px">You paid for them</h2></div>
   <div class="list">${p.entries.map(e => `<div class="item"><div class="ic">☕️</div><div class="tx tap" data-a="edit" data-id="${e.id}"><div class="t1">${fmt(e.owedAmt)} owed</div><div class="t2">${niceDate(e.date)} · ${esc(nt(e.note) || 'Daily spending')} (${fmt(e.amount)})</div></div>${mini('unowe', e.id, 'Cancel')}</div>`).join('') || '<div class="empty">Nothing</div>'}</div>
   ${p.repays.length ? `<div class="sec"><h2 style="font-size:16px">They paid you back</h2></div><div class="list">${p.repays.map(r => `<div class="item"><div class="ic">↩︎</div><div class="tx tap" data-a="edit" data-id="${r.id}"><div class="t1">${fmt(r.amount)}</div><div class="t2">${niceDate(r.date)}</div></div>${mini('rmItem', r.id, 'Delete')}</div>`).join('')}</div>` : ''}
   <p class="mute" style="font-size:13px;margin:6px">What they owe isn't counted in your daily balance. "Cancel" makes the whole amount your own spending. Tap a line to edit it.</p>
   ${(p.writeoffs || []).length ? `<div class="sec"><h2 style="font-size:16px">Counted as my spending</h2></div><div class="list">${p.writeoffs.map(w => `<div class="item"><div class="ic">✖️</div><div class="tx tap" data-a="edit" data-id="${w.id}"><div class="t1">${fmt(w.amount)}</div><div class="t2">${niceDate(w.date)} · they won't pay</div></div>${mini('rmItem', w.id, 'Delete')}</div>`).join('')}</div>` : ''}
   ${p.outstanding > 0.0004 ? `<div class="row2"><button class="btn soft" data-a="writeoff" data-n="${esc(name)}">They won't pay</button><button class="btn c-daily" data-a="repayP" data-n="${esc(name)}">They paid me</button></div>` : ''}
   <div class="row2" style="margin-top:0"><button class="btn soft" data-a="close">Close</button><button class="btn danger" data-a="clearPerson" data-n="${esc(name)}">Clear all for ${esc(name)}</button></div>`);
}
function daySheet(d) {
  const ds = E.K('daily').filter(e => e.date === d), hs = E.K('hangout').filter(e => e.date === d);
  sheet(`<h3>${niceDateY(d)}</h3><div class="list">${[...ds.map(e => ['☕️', e]), ...hs.map(e => ['🌙', e])].map(([ic, e]) => `<div class="item tap" data-a="edit" data-id="${e.id}"><div class="ic">${ic}</div><div class="tx"><div class="t1">${esc(e.note || (ic === '🌙' ? 'Outing' : 'Daily spending'))}</div></div><div class="am">${N(e.amount)}</div></div>`).join('') || '<div class="empty">Nothing spent</div>'}</div>
   <div class="row2"><button class="btn soft" data-a="close">Close</button><button class="btn c-daily" data-a="addDailyOn" data-d="${d}">＋ Add</button></div>`);
}

// ---------- OUTINGS ----------
function outBody(s, owner) {
  const bal = s.balance, today = E ? E.today : todayStr();
  const nxt = s.nextDay && s.nextDay > today ? s.nextDay : null;
  const sentence = E && today < E.S.trackStart ? `Outings start with your December salary on <b>${niceDate(E.S.trackStart)}</b>, which adds <b>${fmt(s.nextShare)}</b>.` : (bal >= 0 ? `Available for outings today.` : `You've spent <b>${fmt(-bal)}</b> ahead.`) + (s.nextDay ? ` ${s.nextDay === today ? 'Today' : niceDate(s.nextDay)} adds <b>${fmt(s.nextShare)}</b>${s.nextDay === today ? ' (already included)' : ` → <b>${fmt(bal + s.nextShare)}</b>`}.` : '');
  const rows = (s.rows || []).map(r => `<tr class="${r.date === today ? 'today' : ''}"><td>${niceDate(r.date)}${r.added ? ' 🌙' : ''}</td><td class="n">${r.added ? fmt(r.added) : '–'}</td><td class="n">${r.spent ? fmt(r.spent) : (r.bal == null ? '' : '–')}</td><td class="n ${neg(r.bal)}"><b>${r.bal == null ? '' : fmt(r.bal)}</b></td></tr>`);
  return `<div class="hero c-out"><div class="two">
    <div><div class="k">Today</div><div class="v2 n">${fmt(bal)}</div><div class="s" style="font-size:13px">total for outings today</div></div>
    <div><div class="k">Whole period</div><div class="v2 n">${fmt(s.periodLeft ?? bal)}</div><div class="s" style="font-size:13px">${E && E.today < E.S.trackStart ? 'for the December salary' : 'left until payday'}</div></div></div>
   <div class="s" style="margin-top:12px">${sentence}</div>
    ${s.periodTotal ? `<div class="s" style="font-size:13.5px;margin-top:10px;opacity:.85">This salary: ${fmt(s.periodTotal)} over ${s.periodDays} ${esc(s.weekday)}s · ${fmt(s.spentPeriod)} spent</div>` : ''}</div>
   ${owner ? '<button class="btn c-out" data-a="addOut">＋ Add an outing</button>' : ''}
   <div class="sec"><h2>📅 Day by day</h2><span class="mute" style="font-size:14px">${esc(s.period || '')}</span></div><!--PER-->
   ${s.rows?.length ? balTable(rows, ['Day', 'Added', 'Spent', 'Balance']) : `<div class="list"><div class="empty">Outings get their own money from the next salary. Each ${esc(s.weekday)} adds ${fmt(s.nextShare)}.</div></div>`}
   <p class="mute" style="font-size:13px;margin:4px 6px">Each ${esc(s.weekday)} adds its share. The balance carries over, even below zero, so you can go out mid-week or take an advance.</p>
   <div class="sec"><h2>Recent outings</h2></div>
   <div class="list">${s.recent.map(e => `<div class="item ${owner ? 'tap' : ''}" ${owner ? `data-a="edit" data-id="${e.id}"` : ''}><div class="ic bg-out">🌙</div><div class="tx"><div class="t1">${esc(nt(e.note) || 'Outing')}</div><div class="t2">${niceDate(e.date)}</div></div><div class="am">${N(e.amount)}</div></div>`).join('') || '<div class="empty">No outings recorded yet.</div>'}</div>`;
}
function pgOut() {
  const s = E.sharedHangouts(); s.recent = E.K('hangout').sort((a, b) => a.date < b.date ? 1 : -1).slice(0, 30);
  const outNotYet = E.today < E.S.trackStart; const hk = ui.outKey || (outNotYet ? E.periodKeyFor(E.S.trackStart) : E.currentKey); if (hk !== E.currentKey) { s.rows = E.hangRows(hk); s.period = E.period(hk).label; }
  if (outNotYet) { const spx = E.periodSplit(E.periodKeyFor(E.S.trackStart)); s.periodLeft = r3(spx.hangTotal); }
  const outPer = `<div class="persw"><button data-a="oper" data-d="-1">‹</button><div class="pc"><b>${monthLabel(hk)} salary</b><span>${niceDate(E.period(hk).start)} → ${niceDate(E.period(hk).end)}</span></div><button data-a="oper" data-d="1">›</button></div>`;
  const sp = E.periodSplit(nextKeyAfterSalary() === E.currentKey ? E.currentKey : E.periodKeyFor(s.nextDay || E.today));
  return { title: 'Outings', eyebrow: 'Our time out together', html: `${outBody(s, true).replace('<!--PER-->', outPer)}
   <div class="card" style="font-size:14.5px;color:var(--ink2)"><b style="color:var(--ink)">How it's worked out</b><br>Your daily budget is ${fmt(sp.alloc)}. Every normal day gets ${fmt(sp.rate)} (${sp.normalDays} days = ${fmt(sp.dailyTotal)}). What's left, <b>${fmt(sp.hangTotal)}</b>, is shared across the ${sp.hangDays} ${WEEKDAYS[E.hangWd(E.today)]}s = <b>${fmt(sp.share)}</b> each.</div>
   <p class="mute center" style="font-size:13px">${(st.access?.viewers || []).length ? `Bayan can see this page (${st.access.viewers.map(esc).join(', ')})` : 'Share this page with Bayan from More → Settings'}</p>` };
}
function outForm(e = {}) {
  form({ title: e.id ? 'Edit outing' : 'Outing', color: 'c-out', fields: [
    { name: 'amount', label: 'How much did it cost?', type: 'money', value: e.amount, big: true },
    { name: 'note', label: 'Where / what (Bayan can see this)', value: e.note || '', ph: 'Dinner, cinema…' },
    { name: 'date', label: 'Date', type: 'date', value: e.date || E.today }],
    onSave: async v => { if (need(v.amount > 0, 'Enter the amount')) return false; const x = { kind: 'hangout', date: v.date || E.today, amount: v.amount, note: v.note.trim() }; e.id ? await api.update(e.id, x) : await api.add(x); toast('Saved ✓'); },
    onDelete: e.id ? () => askDel('this outing', () => api.remove(e.id)) : null });
}
function renderViewer() {
  // roll the shared numbers forward to today, so they stay right even if Ahmed hasn't opened the app since
  let s = st.shared && { ...st.shared };
  if (s && s.updatedAt && s.ahead) {
    const d = new Date(s.updatedAt), upd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, t = todayStr();
    if (t > upd) {
      const per = s.ahead.find(p => p.start <= t && t <= p.end);
      let b = s.balance; // balance at the end of the last update day
      s.ahead.forEach(p => p.rows.forEach(r => { if (r.date > upd && r.date <= t) b += r.added - r.spent; }));
      s.balance = r3(b);
      if (per) {
        let rb = s.balance - per.rows.filter(r => r.date > upd && r.date <= t).reduce((x, r) => x + r.added - r.spent, 0);
        // rebuild the day-by-day table for the current salary
        const before = per.rows.filter(r => r.date <= upd);
        const startBal = s.balance - per.rows.filter(r => r.date <= t).reduce((x, r) => x + r.added - r.spent, 0);
        let run = startBal;
        s.rows = per.rows.map(r => { if (r.date <= t) { run += r.added - r.spent; return { ...r, bal: r3(run) }; } return { ...r, bal: null }; });
        s.period = per.label; s.periodTotal = r3(per.rows.reduce((x, r) => x + r.added, 0)); s.periodDays = per.rows.filter(r => r.added).length;
        s.spentPeriod = r3(per.rows.filter(r => r.date <= t).reduce((x, r) => x + r.spent, 0));
        s.periodLeft = r3(s.balance + per.rows.filter(r => r.date > t).reduce((x, r) => x + r.added, 0));
      }
      const nx = s.ahead.flatMap(p => p.rows).find(r => r.date > t && r.added); s.nextDay = nx ? nx.date : null; if (nx) s.nextShare = nx.added;
    }
  }
  $('#app').innerHTML = `<div class="top"><div class="ttl"><div class="eyebrow">Shared with you</div><h1>Our outings</h1></div><button class="round" data-a="signout" aria-label="Sign out">⎋</button></div>
   <main>${s ? outBody(s, false) + `<p class="mute center" style="font-size:13px">Updated ${s.updatedAt ? new Date(s.updatedAt).toLocaleString() : ''}</p>` : '<div class="card">Nothing shared yet.</div>'}</main>`;
}
let shTimer = null, lastShared = '';
function queueShared() {
  if (DEMO || st.role !== 'owner') return;
  clearTimeout(shTimer);
  shTimer = setTimeout(() => { const s = E.sharedHangouts(); const j = JSON.stringify(s); if (j === lastShared) return; lastShared = j; api.writeShared({ ...s, updatedAt: Date.now() }).catch(syncErr); }, 800);
}

// ---------- MORE ----------
function pgMore() {
  const c = E.cardSummary(), saved = E.goals().reduce((a, g) => a + E.goalSim(g, E.today).balance, 0);
  const owe = E.liabs().filter(l => !l.onCard).reduce((a, l) => a + E.liabStatus(l.id).remaining, 0);
  const it = (p, ic, bg, t, s, v) => `<div class="item tap" data-a="go" data-p="${p}"><div class="ic ${bg}">${ic}</div><div class="tx"><div class="t1">${t}</div><div class="t2">${s}</div></div>${v != null ? `<div class="am">${N(v)}</div>` : ''}<span class="chev">›</span></div>`;
  return { title: 'More', html: `<div class="list">${it('card', '💳', 'bg-card', 'Credit card', c.due ? `Due ${niceDate(c.due)}` : 'Purchases and payments', c.total)}${it('debts', '📉', 'bg-debt', 'What I owe', 'Loan from Bayan', owe)}${it('save', '💰', 'bg-save', 'Savings', 'Pots and how much you will have', saved)}</div>
   <div class="list">${it('records', '🗂️', '', 'All my entries', 'Find, edit or delete anything', null)}${it('settings', '⚙️', '', 'Settings', 'Sharing, pay days, card, backup', null)}</div>` };
}

// ---------- ALL RECORDS ----------
const REC = { daily: ['☕️', 'Daily'], hangout: ['🌙', 'Outing'], repay: ['🤝', 'Paid back'], writeoff: ['✖️', 'Won\'t pay'], cardExp: ['💳', 'Card purchase'], cardPay: ['✅', 'Card payment'], liabPay: ['📉', 'Debt payment'], goalOut: ['💰', 'Savings out'] };
function recTitle(e) {
  if (e.kind === 'daily') return (nt(e.note) || 'Daily spending') + (e.owedBy ? ` · ${e.owedBy} owes ${fmt(e.owedAmt)}` : '');
  if (e.kind === 'hangout') return nt(e.note) || 'Outing';
  if (e.kind === 'repay') return `${e.person} paid back`;
  if (e.kind === 'writeoff') return `${e.person} won't pay`;
  if (e.kind === 'cardExp') return e.desc ? `${e.desc} · ${e.cat}` : e.cat;
  if (e.kind === 'cardPay') return `Paid off ${e.cat} (${e.type})`;
  if (e.kind === 'liabPay') return shortName(E.liabs().find(l => l.id === e.liab) || { name: 'Debt' });
  if (e.kind === 'goalOut') return `${E.goals().find(g => g.id === e.goal)?.name || 'Savings'}${e.note ? ' · ' + e.note : ''}`;
  return e.kind;
}
function pgRecords() {
  const f = ui.recFilter || 'all', q = (ui.recQ || '').toLowerCase();
  const from = E.S.trackStart;
  let rs = st.items.filter(i => REC[i.kind] && (f === 'all' || i.kind === f) && (ui.recOld || i.date >= from));
  const older = st.items.filter(i => REC[i.kind] && i.date < from).length;
  if (q) rs = rs.filter(i => (recTitle(i) + ' ' + i.amount).toLowerCase().includes(q));
  rs.sort((x, y) => x.date < y.date ? 1 : x.date > y.date ? -1 : 0);
  const lim = ui.recAll ? rs.length : 60;
  const chips = [['all', 'All'], ...Object.entries(REC).map(([k, [ic, l]]) => [k, `${ic} ${l}`])];
  return { title: 'All entries', back: true, html: `
   <div class="fld"><input id="recQ" placeholder="Search…" value="${esc(ui.recQ || '')}" data-a="recQ"></div>
   <div class="chips" style="padding-bottom:10px">${chips.map(([k, l]) => `<button class="chip" style="border:0;min-width:auto;${f === k ? 'background:var(--ink);color:var(--bg)' : ''}" data-a="recF" data-v="${k}"><b style="font-size:14px">${l}</b></button>`).join('')}</div>
   <div class="list">${rs.slice(0, lim).map(e => `<div class="item tap" data-a="edit" data-id="${e.id}"><div class="ic">${REC[e.kind][0]}</div><div class="tx"><div class="t1">${esc(recTitle(e))}</div><div class="t2">${niceDateY(e.date)} · ${REC[e.kind][1]}</div></div><div class="am">${N(e.amount)}</div><span class="chev">›</span></div>`).join('') || '<div class="empty">Nothing found</div>'}</div>
   ${rs.length > lim ? `<button class="btn soft" data-a="recAll">Show all ${rs.length}</button>` : ''}
   ${older && !ui.recOld ? `<button class="btn soft" data-a="recOld">Show ${older} older card & debt records (before ${niceDate(from)})</button>` : ''}
   <p class="mute center" style="font-size:13px">Showing entries from ${ui.recOld ? 'all time' : niceDateY(from)}. Tap any entry to edit or delete it.</p>` };
}

// ---------- CARD ----------
function pgCard() {
  const c = E.cardSummary(), owing = c.rows.filter(r => r.owing > 0.0004), clear = c.rows.filter(r => r.owing <= 0.0004);
  let body = '';
  if (ui.cardView === 'owe') {
    body = `<div class="list">${owing.map(r => `<div class="item"><div class="ic bg-card">${CAT_IC[r.name] || '💳'}</div><div class="tx"><div class="t1">${esc(r.name)}</div><div class="t2">${r.month ? `${fmt(r.month)} spent this month` : 'Nothing new this month'}${+r.cap ? ` · limit ${fmt(r.cap)}` : ''}</div></div><div class="am">${N(r.owing)}</div></div>`).join('')}
     ${c.cardLiabs.map(l => { const s = E.liabStatus(l.id); return `<div class="item tap" data-a="cardLiab" data-l="${l.id}"><div class="ic bg-debt">📱</div><div class="tx"><div class="t1">${esc(shortName(l))}</div><div class="t2">${Math.round(s.pct * 100)}% paid${s.payoff ? ` · done by ${s.payoff}` : ''} · tap to pay</div></div><div class="am">${N(l.remaining)}</div><span class="chev">›</span></div>`; }).join('')}</div>
     ${clear.length ? `<p class="mute" style="font-size:14px;margin:8px 6px">✓ Nothing owed for ${clear.map(r => esc(r.name)).join(', ')}</p>` : ''}`;
  } else if (ui.cardView === 'act') {
    const act = [...E.K('cardExp').map(e => ({ ...e, pay: false })), ...E.K('cardPay').map(p => ({ ...p, pay: true }))].sort((a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : 0);
    body = `<div class="list">${act.slice(0, ui.cardAll ? 9999 : 25).map(e => `<div class="item tap" data-a="edit" data-id="${e.id}"><div class="ic ${e.pay ? 'bg-save' : 'bg-card'}">${e.pay ? '✓' : CAT_IC[e.cat] || '💳'}</div><div class="tx"><div class="t1">${e.pay ? `Paid off ${esc(e.cat)}` : esc(e.desc || e.cat)}</div><div class="t2">${niceDateY(e.date)}${e.pay ? ` · ${e.type}` : e.desc ? ' · ' + esc(e.cat) : ''}</div></div><div class="am ${e.pay ? 'ok' : ''}">${e.pay ? '−' : ''}${N(e.amount)}</div></div>`).join('') || '<div class="empty">Nothing yet</div>'}</div>
     ${act.length > 25 && !ui.cardAll ? '<button class="btn soft" data-a="cardAll">Show all</button>' : ''}`;
  } else {
    const mk = ui.cardMonth || E.today.slice(0, 7), rows = E.cardMonth(mk).filter(r => r.spent || r.paid || r.owingEnd > 0.0004);
    const fm = (E.K('cardExp').map(e => e.date).sort()[0] || E.today).slice(0, 7), ms = []; for (let q = fm; q <= E.today.slice(0, 7); q = addMonths(q, 1)) ms.unshift(q);
    body = `<div class="fld"><select data-a="cardMonth">${ms.map(q => `<option value="${q}" ${q === mk ? 'selected' : ''}>${monthLabel(q)}</option>`).join('')}</select></div>
     <div class="card" style="padding:8px 12px"><table><tr><th>Category</th><th>Spent</th><th>Paid</th><th>Owing</th></tr>${rows.map(r => `<tr><td>${CAT_IC[r.name] || ''} ${esc(r.name)}</td><td class="n">${r.spent ? fmt(r.spent) : '–'}</td><td class="n">${r.paid ? fmt(r.paid) : '–'}</td><td class="n">${r.owingEnd > 0.0004 ? fmt(r.owingEnd) : '–'}</td></tr>`).join('')}
     <tr><td><b>Total</b></td><td class="n"><b>${fmt(rows.reduce((a, r) => a + r.spent, 0))}</b></td><td class="n"><b>${fmt(rows.reduce((a, r) => a + r.paid, 0))}</b></td><td class="n"><b>${fmt(rows.reduce((a, r) => a + r.owingEnd, 0))}</b></td></tr></table></div>`;
  }
  return { title: 'Credit card', back: true, html: `
   <div class="hero c-card"><div class="k">You owe on the card</div><div class="v n">${fmt(c.total)}<small>BD</small></div>
    <div class="s">${c.due ? `Next payment due <b>${niceDate(c.due)}</b> (${c.daysToDue === 0 ? 'today!' : daysWord(c.daysToDue)})` : ''}</div>
    ${c.limit ? `<div class="meter"><i style="width:${Math.min(100, c.total / c.limit * 100)}%"></i></div><div class="s" style="font-size:13.5px">${fmt(c.available)} of ${fmt(c.limit)} limit still free</div>` : ''}</div>
   <div class="row2"><button class="btn c-card" data-a="addCardExp">＋ Purchase</button><button class="btn soft" data-a="addCardPay">Pay off</button></div>
   <div class="seg">${[['owe', 'What I owe'], ['act', 'Activity'], ['month', 'By month']].map(([v, l]) => `<button class="${ui.cardView === v ? 'on' : ''}" data-a="cview" data-v="${v}">${l}</button>`).join('')}</div>${body}` };
}
function cardExpForm(e = {}) {
  form({ title: e.id ? 'Edit card purchase' : 'Card purchase', color: 'c-card', fields: [
    { name: 'amount', label: 'Amount', type: 'money', value: e.amount, big: true },
    { name: 'cat', label: 'Category', type: 'select', options: E.cats().map(c => [c.name, `${CAT_IC[c.name] || '💳'} ${c.name}`]), value: e.cat },
    { name: 'desc', label: 'Description (optional)', value: e.desc || '' },
    { name: 'date', label: 'Date', type: 'date', value: e.date || E.today }],
    onSave: async v => { if (need(v.amount > 0, 'Enter the amount')) return false; const x = { kind: 'cardExp', date: v.date || E.today, cat: v.cat, desc: v.desc.trim(), amount: v.amount }; e.id ? await api.update(e.id, x) : await api.add(x); toast('Saved ✓'); },
    onDelete: e.id ? () => askDel('this purchase', () => api.remove(e.id)) : null });
}
function cardPayForm(p = {}) {
  const def = p.cat || E.cardSummary().rows.find(r => r.owing > 0.0004)?.name || E.cats()[0]?.name;
  form({ title: p.id ? 'Edit card payment' : 'Pay off the card', color: 'c-card', lead: 'For the iPhone, use What I owe → iPhone.', fields: [
    { name: 'cat', label: 'Which category?', type: 'select', options: E.cats().map(c => [c.name, `${CAT_IC[c.name] || '💳'} ${c.name} — owes ${fmt(E.catOwing(c.name, E.today, p.id))}`]), value: def },
    { name: 'type', type: 'seg', label: 'How much?', options: [['Full', 'All of it'], ['Partial', 'Part of it']], value: p.type || 'Full' },
    { name: 'amount', label: 'Amount', type: 'money', value: p.amount },
    { name: 'date', label: 'Date', type: 'date', value: p.date || E.today, live: v => { show('amount', v.type === 'Partial'); hint('type', v.type === 'Full' ? `Pays <b>${fmt(E.catOwing(v.cat, v.date || E.today, p.id))}</b>` : ''); } }],
    onSave: async v => {
      const ow = E.catOwing(v.cat, v.date || E.today, p.id), amt = v.type === 'Full' ? r3(ow) : v.amount;
      if (need(amt > 0, v.type === 'Full' ? 'Nothing owed in this category' : 'Enter the amount')) return false;
      const x = { kind: 'cardPay', date: v.date || E.today, cat: v.cat, type: v.type, amount: amt }; p.id ? await api.update(p.id, x) : await api.add(x); toast(`Paid ${fmt(amt)} ✓`);
    }, onDelete: p.id ? () => askDel('this payment', () => api.remove(p.id)) : null });
}

// ---------- WHAT I OWE ----------
function pgDebts() {
  return { title: 'What I owe', back: true, html: E.liabs().filter(L => !L.onCard).map(liabBlock).join('') + `<button class="btn soft" data-a="editLiab" data-l="">＋ Add something I owe</button>` };
}
function liabBlock(L) { {
    const s = E.liabStatus(L.id), left = s.sched.filter(x => !x.paid).length;
    const sentence = s.remaining <= 0.0004 ? '🎉 All paid off!' : L.auto ? `${left} payment${left === 1 ? '' : 's'} of ${fmt(s.sched.find(x => !x.paid)?.amount || 0)} left · done with the ${s.payoff}` : `Paid ${fmt(s.paid)} so far${s.payoff ? ` · at your average pace, done by ${s.payoff}` : ''}`;
    return `<div class="hero ${L.onCard ? 'c-card' : 'c-debt'}"><div class="k">${L.onCard ? '📱' : '🤝'} ${esc(L.name)}</div><div class="v n">${fmt(s.remaining)}<small>BD left</small></div>
      <div class="meter"><i style="width:${s.pct * 100}%"></i></div><div class="s">${Math.round(s.pct * 100)}% of ${fmt(s.total)} paid · ${sentence}</div></div>
     ${L.auto ? `<div class="list">${s.sched.map(x => `<div class="item"><button class="chk ${x.paid ? 'on' : ''}" style="pointer-events:none">${x.paid ? '✓' : ''}</button><div class="tx"><div class="t1">${monthLabel(x.key)} salary</div><div class="t2">${x.paid ? 'Paid' : niceDateY(x.date)}</div></div><div class="am">${N(x.amount)}</div></div>`).join('')}
        ${s.manual.map(p => `<div class="item tap" data-a="edit" data-id="${p.id}"><div class="ic">➕</div><div class="tx"><div class="t1">Extra payment</div><div class="t2">${niceDateY(p.date)}</div></div><div class="am">${N(p.amount)}</div></div>`).join('')}</div>
        <div class="row2"><button class="btn soft" data-a="addLiabPay" data-l="${L.id}">＋ Extra payment</button><button class="btn soft" data-a="editLiab" data-l="${L.id}">Edit</button></div>`
      : `<div class="row2"><button class="btn ${L.onCard ? 'c-card' : 'c-debt'}" data-a="addLiabPay" data-l="${L.id}">＋ Payment</button><button class="btn soft" data-a="editLiab" data-l="${L.id}">Edit</button></div>
        <div class="list">${[...s.manual].reverse().map(p => `<div class="item tap" data-a="edit" data-id="${p.id}"><div class="ic">✓</div><div class="tx"><div class="t1">${monthLabel(p.date.slice(0, 7))}</div><div class="t2">${p.fromGoal ? '💰 From ' + esc(E.goals().find(g => g.id === p.fromGoal)?.name || 'savings') : esc(nt(p.note) || niceDateY(p.date))}</div></div><div class="am">${N(p.amount)}</div></div>`).join('') || '<div class="empty">No payments yet</div>'}</div>`}
     <div style="height:14px"></div>`;
  } }
function liabPayForm(id, p = {}) {
  const L = E.liabs().find(l => l.id === (p.liab || id)), gs = E.goals();
  const def = p.id ? (p.fromGoal || '') : '';
  form({ title: shortName(L), color: L.onCard ? 'c-card' : 'c-debt', lead: p.id ? 'Edit payment' : 'Record a payment', fields: [
    { name: 'amount', label: 'Amount paid', type: 'money', value: p.amount, big: true },
    { name: 'fromGoal', label: 'Paid from', type: 'select', options: [['', 'My normal money'], ...gs.map(g => [g.id, `💰 ${g.name} (has ${fmt(E.goalSim(g, E.today).balance)})`])], value: def, hint: 'If you pick a savings pot, the amount comes out of it.' },
    { name: 'date', label: 'Date', type: 'date', value: p.date || E.today }],
    onSave: async v => { if (need(v.amount > 0, 'Enter the amount')) return false; const x = { kind: 'liabPay', liab: L.id, date: v.date || E.today, amount: v.amount, note: p.note || '' }; if (v.fromGoal) x.fromGoal = v.fromGoal; else if (p.id) x.fromGoal = undefined; p.id ? await api.update(p.id, x) : await api.add(x); toast('Payment saved ✓'); },
    onDelete: p.id ? () => askDel('this payment', () => api.remove(p.id)) : null });
}
function liabForm(id) {
  const L = E.liabs().find(l => l.id === id) || { id: 'l' + Date.now().toString(36), name: '', total: null, onCard: false, auto: false, start: E.currentKey };
  form({ title: id ? 'Edit' : 'Something I owe', fields: [
    { name: 'name', label: 'Name', value: L.name }, { name: 'total', label: 'Total amount', type: 'money', value: L.total, big: true },
    ...(L.auto ? [{ name: 'installments', label: 'Number of payments', type: 'number', value: L.installments }] : []),
    { name: 'onCard', type: 'check', text: 'It is on my credit card', value: L.onCard }],
    onSave: async v => { if (need(v.name.trim() && v.total > 0, 'Enter a name and the total')) return false; const ls = E.liabs().filter(l => l.id !== L.id).concat({ ...L, name: v.name.trim(), total: v.total, onCard: v.onCard, ...(L.auto ? { installments: +v.installments } : {}) }); await saveSettings({ liabilities: ls }); toast('Saved ✓'); },
    onDelete: id && !L.auto ? () => askDel(L.name, () => saveSettings({ liabilities: E.liabs().filter(l => l.id !== id) })) : null });
}

// ---------- SAVINGS ----------
function pgSave() {
  const gs = E.goals(), now = gs.map(g => ({ g, s: E.goalSim(g, E.today) })), nk = nextKeyAfterSalary();
  const pm = ui.projMonth || addMonths(E.today.slice(0, 7), 6), pmEnd = addDays(addMonths(pm, 1) + '-01', -1);
  const proj = gs.map(g => E.goalSim(g, pmEnd).balance), tot = now.reduce((a, x) => a + x.s.balance, 0);
  const ms = []; for (let q = E.today.slice(0, 7); q <= addMonths(E.today.slice(0, 7), 36); q = addMonths(q, 1)) ms.push(q);
  // money from this salary that has not arrived yet (the subsidy part)
  const nextSal = E.period(addMonths(E.currentKey, 1)).start;
  const pending = s => (s.future || []).filter(e => e.amount > 0 && e.date < nextSal);
  const byDate = {}; now.forEach(({ s }) => pending(s).forEach(e => byDate[e.date] = (byDate[e.date] || 0) + e.amount));
  const pendTot = Object.values(byDate).reduce((x, y) => x + y, 0), pendTxt = Object.entries(byDate).map(([d, v]) => `${fmt(v)} with the ${d === E.period(E.currentKey).subsidy ? 'subsidy' : 'salary'} on ${niceDate(d)}`).join(', ');
  return { title: 'Savings', back: true, html: `
   <div class="hero c-save"><div class="k">Saved as of today</div><div class="v n">${fmt(tot)}<small>BD</small></div><div class="s">What is in your savings today.${pendTot > 0.0004 ? ` <b>${fmt(pendTot)}</b> more is on its way: ${pendTxt}.` : ''}</div></div>
   ${now.map(({ g, s }) => {
    const nxt = E.goalContribFor(g, E.currentKey) || E.goalContribFor(g, nk), pend = pending(s), due = s.nextDue || g.due, pct = g.mode === 'target' ? Math.max(0, Math.min(1, s.balance / g.target)) : null;
    const line = g.mode === 'target' ? `Saving <b>${fmt(nxt)}</b> each salary to have <b>${fmt(g.target)}</b> by ${niceDateY(due)}${g.repeat ? ' (every year)' : ''}` : `Saving <b>${fmt(nxt)}</b> every salary${g.note ? ' · ' + esc(g.note) : ''}`;
    return `<div class="card tap" data-a="goal" data-id="${g.id}"><div style="display:flex;align-items:center;gap:10px"><div class="ic bg-save" style="width:36px;height:36px;border-radius:12px;display:grid;place-items:center">💰</div><b style="flex:1;font-size:17px">${esc(g.name)}</b><b class="n ${neg(s.balance)}" style="font-size:20px">${fmt(s.balance)}</b></div>
     ${pct != null ? `<div class="bar"><i style="width:${pct * 100}%;background:var(--save)"></i></div>` : '<div style="height:8px"></div>'}<div style="font-size:14px;color:var(--ink2)">${line}</div>${pend.length ? `<div style="font-size:13px;color:var(--mute);margin-top:4px">⏳ ${pend.map(e => `+${fmt(e.amount)} on ${niceDate(e.date)}`).join(', ')}</div>` : ''}</div>`;
  }).join('')}
   <button class="btn c-save" data-a="goalForm" data-id="">＋ New savings pot</button>
   <div class="sec"><h2>🔮 How much will I have?</h2></div>
   <div class="fld"><select data-a="projMonth">${ms.map(q => `<option value="${q}" ${q === pm ? 'selected' : ''}>At the end of ${monthLabel(q)}</option>`).join('')}</select></div>
   <div class="list">${gs.map((g, i) => `<div class="item"><div class="tx"><div class="t1">${esc(g.name)}</div><div class="t2">now ${fmt(now[i].s.balance)}</div></div><div class="am n">${fmt(proj[i])}</div></div>`).join('')}
    <div class="item"><div class="tx"><div class="t1">Total</div></div><div class="am n" style="font-size:18px">${fmt(proj.reduce((a, b) => a + b, 0))}</div></div></div>
   <p class="mute" style="font-size:13px;margin:6px">Assumes you put each salary's savings aside, and pots are spent on their due dates.</p>` };
}
function goalSheet(id) {
  const g = E.goals().find(x => x.id === id), s = E.goalSim(g, E.today), fut = E.goalSim(g, addDays(E.today, 400)).events.filter(e => e.date > E.today).slice(0, 12);
  const row = e => `<div class="item"><div class="tx"><div class="t1">${esc(e.note)}</div><div class="t2">${niceDateY(e.date)}</div></div><div class="am ${e.amount < 0 ? 'neg' : 'ok'} n">${e.amount > 0 ? '+' : ''}${fmt(e.amount)}</div></div>`;
  sheet(`<h3>💰 ${esc(g.name)}</h3><p class="lead">Has <b class="n">${fmt(s.balance)}</b> now</p>
   <div class="sec" style="margin-top:8px"><h2 style="font-size:17px">Coming up</h2></div><div class="list">${fut.map(row).join('') || '<div class="empty">Nothing planned</div>'}</div>
   <div class="sec"><h2 style="font-size:17px">So far</h2></div><div class="list">${[...s.events].reverse().slice(0, 12).map(row).join('')}${+g.opening ? `<div class="item"><div class="tx"><div class="t1">Already saved before</div><div class="t2">${monthLabel(g.startPeriod)} salary</div></div><div class="am n">${fmt(g.opening)}</div></div>` : ''}</div>
   <div class="row2"><button class="btn soft" data-a="goalOut" data-id="${id}">Take money out</button><button class="btn c-save" data-a="goalForm" data-id="${id}">Edit pot</button></div>
   <button class="btn soft" data-a="close">Close</button>`);
}
function goalForm(id) {
  const g = E.goals().find(x => x.id === id) || { mode: 'target', startPeriod: nextKeyAfterSalary(), opening: 0, repeat: false, autoCash: true };
  const opts = []; for (let q = E.firstKey; q <= addMonths(E.currentKey, 24); q = addMonths(q, 1)) opts.push([q, `${monthLabel(q)} salary`]);
  form({ title: id ? 'Edit savings pot' : 'New savings pot', color: 'c-save', fields: [
    { name: 'name', label: 'Name', value: g.name, ph: 'e.g. New car' },
    { name: 'mode', type: 'seg', label: 'How do you want to save?', options: [['target', 'Reach a total'], ['fixed', 'Same amount monthly']], value: g.mode },
    { name: 'target', label: 'Total I need', type: 'money', value: g.target, big: true },
    { name: 'due', label: 'When I need it', type: 'date', value: g.due || '' },
    { name: 'repeat', type: 'check', text: 'Every year (insurance, birthday…)', value: g.repeat },
    { name: 'monthly', label: 'Amount each salary', type: 'money', value: g.mode === 'fixed' ? E.fixedMonthly(g, E.currentKey) : g.monthly, big: true },
    { name: 'startPeriod', label: 'Start saving from', type: 'select', options: opts, value: g.startPeriod },
    { name: 'opening', label: 'Already saved for it', type: 'money', value: g.opening || 0, live: v => {
      const t = v.mode === 'target'; ['target', 'due', 'repeat'].forEach(n => show(n, t)); show('monthly', !t);
      if (t && v.target > 0 && v.due) { let n = 0; for (let q = v.startPeriod; E.period(q).start <= v.due && n < 400; q = addMonths(q, 1)) n++; hint('due', n ? `That's <b>${fmt(Math.max(0, v.target - (v.opening || 0)) / n)}</b> from each of the next ${n} salaries.` : 'This date is before the first salary.'); } else hint('due', '');
    } }],
    onSave: async v => {
      if (need(v.name.trim(), 'Give it a name')) return false;
      if (v.mode === 'target' && need(v.target > 0 && v.due, 'Enter the total and the date')) return false;
      if (v.mode === 'fixed' && need(v.monthly >= 0, 'Enter the amount each salary')) return false;
      const x = { kind: 'goal', name: v.name.trim(), mode: v.mode, startPeriod: v.startPeriod, opening: v.opening || 0, order: g.order ?? E.goals().length, note: g.note || '' };
      if (v.mode === 'target') Object.assign(x, { target: v.target, due: v.due, repeat: v.repeat, autoCash: true });
      else { const nk = nextKeyAfterSalary();
        if (id && g.mode === 'fixed' && v.monthly !== E.fixedMonthly(g, E.currentKey) && nk > g.startPeriod) { x.monthly = g.monthly; x.monthlyHist = (g.monthlyHist || []).filter(h => h.from !== nk).concat({ from: nk, amount: v.monthly }); }
        else { x.monthly = v.monthly; x.monthlyHist = g.monthlyHist || []; } }
      id ? await api.update(id, x) : await api.add(x); toast('Saved ✓');
    }, onDelete: id ? () => askDel('this savings pot', () => api.remove(id)) : null });
}
function goalOutForm(id, o = {}) {
  const g = E.goals().find(x => x.id === (o.goal || id));
  form({ title: 'Take money out', color: 'c-save', lead: `From ${esc(g.name)} (has ${fmt(E.goalSim(g, E.today).balance)})`, fields: [
    { name: 'amount', label: 'Amount', type: 'money', value: o.amount, big: true }, { name: 'note', label: 'What for', value: o.note || '' }, { name: 'date', label: 'Date', type: 'date', value: o.date || E.today }],
    onSave: async v => { if (need(v.amount > 0, 'Enter the amount')) return false; const x = { kind: 'goalOut', goal: g.id, date: v.date || E.today, amount: v.amount, note: v.note.trim() }; o.id ? await api.update(o.id, x) : await api.add(x); toast('Saved ✓'); },
    onDelete: o.id ? () => askDel('this withdrawal', () => api.remove(o.id)) : null });
}

// ---------- SETTINGS ----------
const saveSettings = p => api.setConfig('settings', { ...st.settings, ...p });
function pgSettings() {
  const S = st.settings, hd = [...(S.hangoutDays || [])].sort((a, b) => a.from < b.from ? -1 : 1);
  const it = (a, ic, t, s) => `<div class="item tap" data-a="${a}"><div class="ic">${ic}</div><div class="tx"><div class="t1">${t}</div><div class="t2">${s}</div></div><span class="chev">›</span></div>`;
  return { title: 'Settings', back: true, html: `
   <div class="sec"><h2>Sharing</h2></div><div class="list">${(st.access?.viewers || []).map(v => `<div class="item"><div class="ic bg-out">🌙</div><div class="tx"><div class="t1">${esc(v)}</div><div class="t2">Can see Outings only</div></div><button class="btn danger" style="width:auto;padding:8px 12px;font-size:14px" data-a="rmViewer" data-v="${esc(v)}">Remove</button></div>`).join('')}
    ${it('addViewer', '➕', 'Share Outings with Bayan', 'She signs in with this Google email')}</div>
   <div class="sec"><h2>Money</h2></div><div class="list">
    ${it('editPaydays', '💼', 'Pay days', `Salary ${S.salaryDay}th · Subsidy ${S.subsidyDay}th (Fri/Sat → Thursday before)`)}
    ${it('editHangDay', '🌙', 'Outing day', `${WEEKDAYS[E.hangWd(E.today)]}${hd.length > 1 ? ` since ${niceDateY(hd[hd.length - 1].from)}` : ''}`)}
    ${it('editCard', '💳', 'Credit card', `Limit ${S.card?.limit ? fmt(S.card.limit) : 'not set'} · due on the ${S.card?.dueDay || '–'}`)}
    ${it('editCats', '🏷️', 'Card categories', E.cats().map(c => c.name).join(', '))}</div>
   <div class="sec"><h2>Account</h2></div><div class="list">${it('export', '⬇️', 'Download a backup', `${st.items.length} records`)}${it('signout', '⎋', 'Sign out', esc(st.user?.email || ''))}</div>` };
}
function catsForm() {
  const cats = E.cats().map(c => ({ ...c })), used = new Set(E.K('cardExp').map(e => e.cat).concat(E.K('cardPay').map(p => p.cat)));
  const html = () => cats.map((c, i) => `<div class="fld" style="display:flex;gap:10px;align-items:center"><input data-ci="${i}" data-f="name" value="${esc(c.name)}" placeholder="Name" ${used.has(c.name) ? 'readonly' : ''} style="flex:1"><input data-ci="${i}" data-f="cap" inputmode="decimal" placeholder="No limit" value="${c.cap ?? ''}" style="width:96px;text-align:right">${used.has(c.name) ? '' : `<button type="button" class="chk" style="border-color:var(--neg);color:var(--neg)" data-a="rmCat" data-i="${i}">✕</button>`}</div>`).join('');
  form({ title: 'Card categories', lead: 'Monthly limit is optional. Categories already used can\'t be renamed.', fields: [{ type: 'html', html: `<div id="cats">${html()}</div><button type="button" class="btn soft" data-a="addCat">＋ Add category</button>` }],
    onSave: async () => { sync(); if (need(cats.every(c => c.name.trim()), 'Every category needs a name')) return false; await saveSettings({ card: { ...st.settings.card, categories: cats.map(c => ({ name: c.name.trim(), cap: c.cap === '' || c.cap == null ? null : +c.cap })) } }); toast('Saved ✓'); } });
  const sync = () => document.querySelectorAll('[data-ci]').forEach(el => { cats[+el.dataset.ci][el.dataset.f] = el.value; });
  $('#sheet').onclick = e => { const a = e.target.closest('[data-a]')?.dataset.a; if (a === 'addCat') { sync(); cats.push({ name: '', cap: null }); $('#cats').innerHTML = html(); } if (a === 'rmCat') { sync(); cats.splice(+e.target.closest('[data-i]').dataset.i, 1); $('#cats').innerHTML = html(); } };
}

// ---------- ADD (+) ----------
function addSheet() {
  const p = (a, ic, bg, t, s) => `<button class="pick" data-a="${a}"><div class="ic ${bg}">${ic}</div><b>${t}</b><span>${s}</span></button>`;
  sheet(`<h3>Add</h3><p class="lead">What happened?</p><div class="picker">
   ${p('addDaily', '☕️', 'bg-daily', 'Daily spending', 'Coffee, lunch, bits')}${p('addOut', '🌙', 'bg-out', 'Outing', 'With Bayan')}
   ${p('addCardExp', '💳', 'bg-card', 'Card purchase', 'Bought on the card')}${p('addCardPay', '✅', 'bg-card', 'Paid the card', 'Clear a category')}
   ${p('addIphone', '📱', 'bg-debt', 'iPhone payment', 'Pay off the phone')}${p('addRepay', '🤝', 'bg-daily', 'Got money back', 'Someone paid me')}</div>
   <button class="btn soft" data-a="close">Cancel</button>`);
}

// ============ EVENTS ============
document.addEventListener('click', async e => {
  const t = e.target.closest('[data-a]'); if (!t) return;
  const a = t.dataset.a, d = t.dataset, byId = id => st.items.find(x => x.id === id);
  switch (a) {
    case 'signin': return signIn();
    case 'signout': return api.signOut();
    case 'claim': await api.setAccess({ owner: st.user.uid, ownerEmail: st.user.email, viewers: [] }); return location.reload();
    case 'seed': case 'seedEmpty': {
      t.disabled = true; t.textContent = 'Loading…';
      const { SEED_SETTINGS, SEED_PLANS, SEED_GOALS } = await import('./seedconfig.js' + V);
      const items = a === 'seed' ? (await import('./seed.js' + V)).SEED_ITEMS : [];
      if (st.items.length) await api.wipe();
      await api.batchAdd([...items, ...SEED_GOALS]); await api.setConfig('plans', SEED_PLANS); await api.setConfig('settings', SEED_SETTINGS);
      return toast('All set ✓');
    }
    case 'go': if (d.v) ui.budgetView = d.v; return go(d.p);
    case 'close': return closeSheet();
    case 'del': return fx?.onDelete?.();
    case 'add': return addSheet();
    case 'bper': ui.budgetKey = addMonths(ui.budgetKey || E.currentKey, +d.d); return render();
    case 'unowe': await api.update(d.id, { owedBy: undefined, owedAmt: undefined }); toast('Cancelled ✓'); { const n = $('#sheet h3')?.textContent; return n && E.owedPeople().some(p => p.name === n) ? personSheet(n) : closeSheet(); }
    case 'rmItem': return askDel('', async () => { await api.remove(d.id); }, t);
    case 'clearPerson': return askDel('', async () => { const p = E.owedPeople().find(x => x.name === d.n); for (const e of p.entries) await api.update(e.id, { owedBy: undefined, owedAmt: undefined }); for (const r of p.repays) await api.remove(r.id); }, t);
    case 'recF': ui.recFilter = d.v; return render();
    case 'recAll': ui.recAll = true; return render();
    case 'recOld': ui.recOld = true; return render();
    case 'oper': ui.outKey = addMonths(ui.outKey || E.currentKey, +d.d); return render();
    case 'dper': ui.dailyKey = addMonths(ui.dailyKey || E.currentKey, +d.d); return render();
    case 'bview': ui.budgetView = d.v; return render();
    case 'cview': ui.cardView = d.v; return render();
    case 'chk': { const k = d.k; return api.setCheck(k, !st.checks[k]); }
    case 'editIncome': return editIncome();
    case 'editLine': return editLine(d.id);
    case 'addLine': return addLine(d.g);
    case 'addDaily': return dailyForm();
    case 'addDailyOn': return dailyForm({ date: d.d });
    case 'addRepay': return repayForm();
    case 'repayP': return repayForm({}, d.n);
    case 'person': return personSheet(d.n);
    case 'writeoff': return writeoffForm({}, d.n);
    case 'settled': { const ps = E.owedPeople().filter(p => p.outstanding <= 0.0004); return sheet(`<h3>Settled</h3><div class="list">${ps.map(p => `<div class="item tap" data-a="person" data-n="${esc(p.name)}"><div class="ic">✓</div><div class="tx"><div class="t1">${esc(p.name)}</div><div class="t2">Owed ${fmt(p.owed)} · paid back ${fmt(p.repaid)}</div></div><span class="chev">›</span></div>`).join('')}</div><button class="btn soft" style="margin-top:12px" data-a="close">Close</button>`); }
    case 'day': return daySheet(d.d);
    case 'addOut': return outForm();
    case 'addCardExp': return cardExpForm();
    case 'addCardPay': return cardPayForm();
    case 'cardLiab': { const L = E.liabs().find(x => x.id === d.l); return L ? sheet(`<h3>📱 ${esc(shortName(L))}</h3><p class="lead">Part of what you owe on the card.</p>${liabBlock(L)}<button class="btn soft" data-a="close">Close</button>`) : null; }
    case 'addIphone': return liabPayForm(E.liabs().find(l => l.onCard)?.id || E.liabs()[0].id);
    case 'cardAll': ui.cardAll = true; return render();
    case 'addLiabPay': return liabPayForm(d.l);
    case 'editLiab': return liabForm(d.l);
    case 'goal': return goalSheet(d.id);
    case 'goalForm': return goalForm(d.id);
    case 'goalOut': return goalOutForm(d.id);
    case 'edit': {
      const it = byId(d.id); if (!it) return;
      const f = { daily: dailyForm, repay: repayForm, writeoff: writeoffForm, hangout: outForm, cardExp: cardExpForm, cardPay: cardPayForm, liabPay: x => liabPayForm(x.liab, x), goalOut: x => goalOutForm(x.goal, x) }[it.kind];
      return f && f(it);
    }
    case 'addViewer': return form({ title: 'Share Outings', lead: 'Bayan will only see the Outings page.', fields: [{ name: 'email', label: "Bayan's Google email", type: 'email' }], onSave: async v => { if (need(/@/.test(v.email), 'Enter an email')) return false; await api.setAccess({ ...st.access, viewers: [...new Set([...(st.access.viewers || []), v.email.trim().toLowerCase()])] }); lastShared = ''; toast('Shared ✓'); } });
    case 'rmViewer': if (confirm(`Stop sharing with ${d.v}?`)) await api.setAccess({ ...st.access, viewers: st.access.viewers.filter(x => x !== d.v) }); return;
    case 'editPaydays': return form({ title: 'Pay days', lead: 'If the day is a Friday or Saturday, the money comes the Thursday before.', fields: [{ name: 'salaryDay', label: 'Salary day of the month', type: 'number', value: st.settings.salaryDay }, { name: 'subsidyDay', label: 'Subsidy day of the month', type: 'number', value: st.settings.subsidyDay }], onSave: v => saveSettings({ salaryDay: +v.salaryDay, subsidyDay: +v.subsidyDay }) });
    case 'editHangDay': return form({ title: 'Outing day', lead: 'The day that gets the outings money.', fields: [{ name: 'wd', label: 'Day', type: 'select', options: WEEKDAYS.map((w, i) => [i, w]), value: E.hangWd(E.today) }, { name: 'from', label: 'Starting from', type: 'date', value: E.today, hint: 'Earlier weeks keep the old day.' }], onSave: v => saveSettings({ hangoutDays: (st.settings.hangoutDays || []).filter(h => h.from !== v.from).concat({ from: v.from || E.today, wd: +v.wd }) }) });
    case 'editCard': return form({ title: 'Credit card', fields: [{ name: 'limit', label: 'Credit limit', type: 'money', value: st.settings.card?.limit }, { name: 'dueDay', label: 'Payment due day (1–31)', type: 'number', value: st.settings.card?.dueDay }], onSave: v => saveSettings({ card: { ...st.settings.card, limit: v.limit, dueDay: +v.dueDay || null } }) });
    case 'editCats': return catsForm();
    case 'export': { const b = new Blob([JSON.stringify({ exported: new Date().toISOString(), settings: st.settings, plans: st.plans, checks: st.checks, items: st.items }, null, 1)], { type: 'application/json' }); const l = document.createElement('a'); l.href = URL.createObjectURL(b); l.download = `my-money-backup-${E.today}.json`; l.click(); return; }
  }
});
let recT = null;
document.addEventListener('input', e => { if (e.target.dataset?.a === 'recQ') { clearTimeout(recT); recT = setTimeout(() => { ui.recQ = e.target.value; render(); const el = $('#recQ'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }, 350); } });
document.addEventListener('change', e => {
  const a = e.target.dataset?.a;
  if (a === 'cardMonth') { ui.cardMonth = e.target.value; render(); }
  if (a === 'projMonth') { ui.projMonth = e.target.value; render(); }
});
$('#dlg').addEventListener('click', e => { if (e.target.id === 'dlg') closeSheet(); });
$('#dlg').addEventListener('close', unlock);

document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible') return;
  try { const v = (await (await fetch('version.txt?' + Date.now(), { cache: 'no-store' })).text()).trim(); if (v && '?v=' + v !== V) location.reload(); } catch {}
});
(DEMO ? initDemo() : initFirebase()).catch(e => { $('#app').innerHTML = `<div class="splash"><div class="note bad">Could not start: ${esc(e.message)}</div></div>`; });
