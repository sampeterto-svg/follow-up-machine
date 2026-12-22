const appEl = document.getElementById('app');
const toastEl = document.getElementById('toast');
const tabsEl = document.getElementById('tabs');

let state = null;
let tab = 'dashboard';
let openLeadId = null;
let resetLeadDraft = false;

const STATUS_LABEL = { active: 'Chal raha hai', replied: 'Reply aaya', won: 'Deal done', lost: 'Not interested', cold: 'Cold' };
const TASK_LABEL = { pending: 'Wait', sent: 'Bhej diya', done: 'Ho gaya', skipped: 'Skip', failed: 'Fail' };

function esc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmt(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) + ', ' +
    d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
}

function todayStr() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function toast(msg, ok = true) {
  toastEl.textContent = msg;
  toastEl.className = 'toast show' + (ok ? '' : ' err');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { toastEl.className = 'toast'; }, 3500);
}

async function api(url, opts = {}) {
  const r = await fetch(url, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { 'content-type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || ('Error ' + r.status));
  return data;
}

function isTyping() {
  const a = document.activeElement;
  return a && appEl.contains(a) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName);
}

async function refresh(force = false) {
  try {
    state = await api('/api/state');
  } catch (e) {
    toast(e.message, false);
    return;
  }
  render(force);
}

function captureDraft() {
  const form = document.getElementById('lead-form');
  if (!form) return null;
  const d = {};
  form.querySelectorAll('input[name], textarea[name]').forEach(el => {
    if (el.name !== 'startDate') d[el.name] = el.value;
  });
  return d;
}

function restoreDraft(d) {
  const form = document.getElementById('lead-form');
  if (!form || !d) return;
  Object.entries(d).forEach(([k, v]) => {
    const el = form.querySelector('[name="' + k + '"]');
    if (el && !el.value) el.value = v;
  });
}

function render(force = false) {
  if (!state) return;
  if (!force && isTyping()) return;
  const draft = tab === 'leads' && !resetLeadDraft ? captureDraft() : null;
  let html = '';
  if (tab === 'dashboard') html = dashboardHtml();
  else if (tab === 'leads') html = leadsHtml();
  else if (tab === 'templates') html = templatesHtml();
  else if (tab === 'settings') html = settingsHtml();
  appEl.innerHTML = html;
  if (draft) restoreDraft(draft);
  resetLeadDraft = false;
}

function setTab(name) {
  tab = name;
  [...tabsEl.querySelectorAll('button')].forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  render(true);
}

/* ---------- shared bits ---------- */

function allTasks() {
  const out = [];
  for (const lead of state.leads) for (const t of lead.tasks || []) out.push({ lead, t });
  return out;
}

function tplFor(t) {
  return state.templates[t.stepIndex] || { day: 0, title: t.title, type: t.type };
}

function autoCallReady() {
  return !!(state && state.settings && state.settings.callReady);
}

function taskLabel(t) {
  if (t.type === 'call' && t.status === 'sent' && t.callStatus && t.callStatus !== 'completed') return 'Call ja rahi hai';
  if (t.type === 'call' && t.status === 'sent') return 'Call hua';
  return TASK_LABEL[t.status] || t.status;
}

function callInfo(t) {
  const map = { queued: 'Call line me hai', ringing: 'Phone ring ho raha hai', 'in-progress': 'Call chal rahi hai', completed: 'Call hua' };
  let s = map[t.callStatus] || ('Call status: ' + (t.callStatus || ''));
  if (t.callStatus === 'completed' && t.callDuration != null) s += ' · ' + t.callDuration + ' sec';
  if (t.callMode === 'bridge') s += ' · Aapke phone pe aayi';
  return s;
}

function callButtons(lead, t, overdue) {
  const ready = autoCallReady();
  const attrs = 'data-lead="' + lead.id + '" data-task="' + t.id + '"';
  if (t.status === 'failed') {
    return ready
      ? '<button class="btn-sm btn-primary" data-action="call-now" ' + attrs + '>Dobara call karo</button>'
      : '<button class="btn-sm" data-action="go-call-settings">Call setup karo</button>';
  }
  if (t.status === 'pending' && overdue) {
    const auto = ready
      ? '<button class="btn-sm btn-primary" data-action="call-now" ' + attrs + '>Abhi call karo</button>'
      : '<button class="btn-sm" data-action="go-call-settings">Call setup karo</button>';
    const tel = lead.phone ? '<a class="btn btn-sm btn-green" href="tel:' + esc(lead.phone) + '">Phone se call karo</a>' : '';
    const done = '<button class="btn-sm" data-action="done" ' + attrs + '>Call ho gaya</button>';
    return auto + tel + done;
  }
  return '';
}

function taskItem(x) {
  const { lead, t } = x;
  const now = Date.now();
  const overdue = new Date(t.dueDate).getTime() <= now;
  const tpl = tplFor(t);
  const who = esc(lead.company) + (lead.contact ? ' · ' + esc(lead.contact) : '');
  let actions = '';
  let extra = '';
  const typeBadge = t.type === 'email' ? '<span class="badge email">Email</span>' : '<span class="badge call">Call</span>';
  let meta = '';
  if (t.type === 'email') {
    meta = who + (lead.email ? ' · ' + esc(lead.email) : '') + ' · Due: ' + fmt(t.dueDate);
    if (t.status === 'failed') {
      extra = '<div class="small" style="color:var(--red);margin-top:4px">' + esc(t.error || 'Send fail') + '</div>';
      actions = '<button class="btn-sm btn-primary" data-action="retry" data-lead="' + lead.id + '" data-task="' + t.id + '">Dobara bhejo</button>';
    } else if (overdue) {
      if (state.settings.brevoKeySet && state.settings.senderEmail) {
        actions = '<button class="btn-sm btn-primary" data-action="send-due">Abhi bhejo</button>';
      } else {
        actions = '<button class="btn-sm" data-action="go-settings">Setup karo</button>';
      }
    }
  } else {
    meta = who + (lead.phone ? ' · ' + esc(lead.phone) : '') + ' · Due: ' + fmt(t.dueDate);
    if (t.status === 'failed') {
      extra = '<div class="small" style="color:var(--red);margin-top:4px">' + esc(t.error || 'Call fail') + '</div>';
    }
    if (t.autoCall && t.status === 'sent') {
      extra = '<div class="small muted" style="margin-top:4px">' + esc(callInfo(t)) + '</div>';
    }
    actions = callButtons(lead, t, overdue);
  }
  return '<div class="task"><div class="task-main"><div class="task-title">' + typeBadge + ' Day ' + esc(tpl.day) + ' · ' + esc(t.title || tpl.title || '') +
    (overdue ? ' <span class="badge due">Due</span>' : '') +
    '</div><div class="task-meta">' + meta + '</div>' + extra + '</div>' +
    (actions ? '<div class="task-actions">' + actions + '</div>' : '') + '</div>';
}

/* ---------- dashboard ---------- */

function dashboardHtml() {
  const s = state.settings;
  const now = Date.now();
  const all = allTasks();
  const pending = all.filter(x => x.lead.status === 'active' && (x.t.status === 'pending' || x.t.status === 'failed'));
  const due = pending.filter(x => new Date(x.t.dueDate).getTime() <= now)
    .sort((a, b) => new Date(a.t.dueDate) - new Date(b.t.dueDate));
  const upcoming = pending.filter(x => new Date(x.t.dueDate).getTime() > now)
    .sort((a, b) => new Date(a.t.dueDate) - new Date(b.t.dueDate)).slice(0, 8);
  const sentCount = all.filter(x => x.t.status === 'sent').length;
  const callDue = due.filter(x => x.t.type === 'call').length;
  const activeLeads = state.leads.filter(l => l.status === 'active').length;
  const positive = state.leads.filter(l => l.status === 'replied' || l.status === 'won').length;
  const setupNeeded = !s.brevoKeySet || !s.senderEmail;

  let html = '';
  if (setupNeeded) {
    const missing = [];
    if (!s.brevoKeySet) missing.push('Brevo API key');
    if (!s.senderEmail) missing.push('sender email');
    html += '<div class="banner"><div><b>Email setup adhoora hai.</b> ' + missing.join(' aur ') +
      ' add karo, tabhi email jaayenge. Call reminders abhi bhi chalenge.</div>' +
      '<button class="btn-primary" data-action="go-settings">Settings kholo</button></div>';
  }
  if (!s.callReady && state.leads.some(l => l.status === 'active' && l.phone)) {
    html += '<div class="banner" style="background:var(--accent-soft);border-color:#c7d2fe;color:#312e81"><div><b>Auto call setup adhoora hai.</b> ' +
      'Twilio details daalo, tabhi due hone par call khud jaayegi. Abhi "Phone se call karo" aur "Call ho gaya" button chalenge.</div>' +
      '<button class="btn-primary" data-action="go-call-settings">Call setup kholo</button></div>';
  }
  html += '<div class="stats">' +
    stat(activeLeads, 'Active leads') +
    stat(due.filter(x => x.t.type === 'email').length, 'Aaj ke email baaki') +
    stat(callDue, 'Aaj ke call baaki') +
    stat(sentCount, 'Total email bheje') +
    '</div>';
  html += '<div class="card"><div class="row" style="justify-content:space-between"><h2>Aaj ke kaam</h2>' +
    '<span class="muted small">App har minute check karta hai.</span></div>';
  if (!due.length) {
    html += '<div class="empty">Aaj koi kaam baaki nahi hai. ' + (positive ? positive + ' leads ne reply/deal ki hai.' : '') + '</div>';
  } else {
    for (const x of due) html += taskItem(x);
  }
  html += '</div>';

  html += '<div class="card"><h2>Aage ke follow-ups</h2>';
  if (!upcoming.length) {
    html += '<div class="empty">Aage ke liye koi step plan nahi hai.</div>';
  } else {
    for (const x of upcoming) {
      const tpl = tplFor(x.t);
      html += '<div class="task"><div class="task-main"><div class="task-title">' +
        (x.t.type === 'email' ? '<span class="badge email">Email</span>' : '<span class="badge call">Call</span>') +
        ' Day ' + esc(tpl.day) + ' · ' + esc(x.t.title || tpl.title || '') + '</div>' +
        '<div class="task-meta">' + esc(x.lead.company) + ' · ' + fmt(x.t.dueDate) + '</div></div></div>';
    }
  }
  html += '</div>';
  return html;
}

function stat(num, label) {
  return '<div class="stat"><div class="num">' + num + '</div><div class="lbl">' + esc(label) + '</div></div>';
}

/* ---------- leads ---------- */

function leadsHtml() {
  const list = state.leads;
  let html = '<div class="card"><h2>Naya lead / company add karo</h2>' +
    '<form id="lead-form" autocomplete="off"><div class="form-grid">' +
    '<div><label>Company ka naam *</label><input name="company" placeholder="Jaise: Sharma Traders"></div>' +
    '<div><label>Contact person</label><input name="contact" placeholder="Jaise: Ravi Sharma"></div>' +
    '<div><label>Email</label><input name="email" type="email" placeholder="ravi@sharmatraders.com"></div>' +
    '<div><label>Phone</label><input name="phone" placeholder="+91 98765 43210"></div>' +
    '<div><label>Product / Service</label><input name="product" placeholder="' + esc(state.settings.productDefault || 'Jo aap bech rahe ho') + '"></div>' +
    '<div><label>Follow-up shuru kab se</label><input name="startDate" type="date" value="' + todayStr() + '"></div>' +
    '<div class="full"><label>Notes</label><textarea name="notes" style="min-height:70px" placeholder="Kahan se lead aayi, kya baat hui..."></textarea></div>' +
    '<div class="full"><button type="submit" class="btn-primary">Lead add karo</button> <span class="muted small">Add karte hi poora follow-up plan ban jaata hai.</span></div>' +
    '</div></form></div>';

  html += '<div class="card"><h2>Leads (' + list.length + ')</h2>';
  if (!list.length) {
    html += '<div class="empty">Abhi koi lead nahi hai. Upar se pehla lead add karo.</div>';
  } else {
    for (const lead of list) html += leadCard(lead);
  }
  html += '</div>';
  return html;
}

function leadCard(lead) {
  const now = Date.now();
  const pending = (lead.tasks || []).filter(t => t.status === 'pending')
    .sort((a, b) => new Date(a.dueDate) - new Date(b.dueDate));
  const next = pending[0];
  const open = openLeadId === lead.id;
  const contactLine = [lead.contact, lead.email, lead.phone].filter(Boolean).map(esc).join(' · ') || 'Koi contact detail nahi';
  const nextLine = lead.status === 'active'
    ? (next ? 'Agla step: ' + esc(next.title || tplFor(next).title || '') + ' — ' + fmt(next.dueDate) : 'Sab steps poore ho gaye')
    : 'Plan band: ' + esc(STATUS_LABEL[lead.status] || lead.status);

  let html = '<div class="lead"><div class="lead-head"><div class="lead-info">' +
    '<div class="lead-company">' + esc(lead.company) + '</div>' +
    '<div class="muted small">' + contactLine + '</div>' +
    '<div class="small mt">' + (lead.product ? 'Product: <b>' + esc(lead.product) + '</b> · ' : '') + nextLine + '</div>' +
    '</div><div class="lead-actions">' +
    '<select data-action="status" data-id="' + lead.id + '">' +
    Object.entries(STATUS_LABEL).map(([k, v]) => '<option value="' + k + '"' + (k === lead.status ? ' selected' : '') + '>' + v + '</option>').join('') +
    '</select>' +
    '<button class="btn-sm" data-action="toggle-lead" data-id="' + lead.id + '">' + (open ? 'Band karo' : 'Plan dekho') + '</button>' +
    '<button class="btn-sm btn-danger" data-action="delete-lead" data-id="' + lead.id + '">Delete</button>' +
    '</div></div>';

  if (open) {
    html += '<div class="timeline">';
    if (lead.notes) html += '<div class="small muted" style="margin-bottom:8px">Notes: ' + esc(lead.notes) + '</div>';
    for (const t of lead.tasks || []) {
      const tpl = tplFor(t);
      const overdue = new Date(t.dueDate).getTime() <= now;
      let actions = '';
      if (t.type === 'call') {
        actions = callButtons(lead, t, overdue);
      }
      if (t.status === 'pending' && t.type === 'email' && overdue) {
        actions = (state.settings.brevoKeySet && state.settings.senderEmail)
          ? '<button class="btn-sm btn-primary" data-action="send-due">Abhi bhejo</button>'
          : '<button class="btn-sm" data-action="go-settings">Setup karo</button>';
      }
      if (t.status === 'failed') {
        actions = '<button class="btn-sm btn-primary" data-action="retry" data-lead="' + lead.id + '" data-task="' + t.id + '">Dobara bhejo</button>';
      }
      const meta = 'Due: ' + fmt(t.dueDate) +
        (t.sentAt ? (t.type === 'call' ? ' · Call kiya: ' : ' · Bheja: ') + fmt(t.sentAt) : '') +
        (t.type === 'call' && t.autoCall && t.status === 'sent' ? ' · ' + esc(callInfo(t)) : '') +
        (t.doneAt ? ' · Kiya: ' + fmt(t.doneAt) : '') +
        (t.error ? ' · ' + esc(t.error) : '');
      html += '<div class="step ' + t.status + '"><span class="dot"></span><div class="step-body">' +
        '<div><span class="badge ' + (t.type === 'email' ? 'email' : 'call') + '">' + (t.type === 'email' ? 'Email' : 'Call') + '</span> ' +
        '<b>Day ' + esc(tpl.day) + '</b> · ' + esc(t.title || tpl.title || '') + ' <span class="badge ' + (t.status === 'sent' && t.type === 'call' && t.callStatus && t.callStatus !== 'completed' ? 'pending' : t.status) + '">' + esc(taskLabel(t)) + '</span></div>' +
        '<div class="small muted">' + meta + '</div>' +
        (t.status === 'sent' && t.bodyText ? '<details class="small"><summary>Bheja hua email dekho</summary><pre style="white-space:pre-wrap;font-family:inherit;background:var(--bg);padding:10px;border-radius:8px;margin-top:6px">' + esc(t.bodyText) + '</pre></details>' : '') +
        (actions ? '<div class="step-actions">' + actions + '</div>' : '') +
        '</div></div>';
    }
    html += '</div>';
  }
  html += '</div>';
  return html;
}

/* ---------- templates ---------- */

function templatesHtml() {
  let html = '<div class="banner" style="background:var(--accent-soft);border-color:#c7d2fe;color:#312e81"><div>' +
    'Ye plan har naye lead pe lagta hai. Day 0 matlab lead add karne ka din. Badlav naye leads aur pending emails pe lagenge. ' +
    'Variables: <code>{{company}}</code>, <code>{{contact}}</code>, <code>{{product}}</code>, <code>{{myName}}</code>.</div></div>';
  for (const tpl of state.templates) {
    html += '<div class="card tpl-card" data-tpl="' + tpl.id + '">' +
      '<div class="tpl-meta">' +
      '<span class="badge ' + (tpl.type === 'email' ? 'email' : 'call') + '">' + (tpl.type === 'email' ? 'Email' : 'Call reminder') + '</span>' +
      '<label style="margin:0">Day</label><input type="number" min="0" max="60" data-f="day" value="' + (Number(tpl.day) || 0) + '" style="width:76px">' +
      '<input type="text" data-f="title" value="' + esc(tpl.title) + '" placeholder="Step ka naam">' +
      '</div>';
    if (tpl.type === 'email') {
      html += '<div style="margin-bottom:10px"><label>Subject</label><input type="text" data-f="subject" value="' + esc(tpl.subject) + '"></div>' +
        '<div><label>Email body</label><textarea data-f="body">' + esc(tpl.body) + '</textarea></div>';
    } else {
      html += '<div><label>Robot call me kya bolega</label><textarea data-f="body" style="min-height:100px">' + esc(tpl.body || '') + '</textarea>' +
        '<div class="small muted mt">Ye tab bajta hai jab call mode "Robot message" ho. Bridge mode me lead ke uthate hi aapke phone pe call jaata hai.</div></div>';
    }
    html += '</div>';
  }
  html += '<button class="btn-primary" data-action="save-templates">Templates save karo</button>';
  return html;
}

/* ---------- settings ---------- */

function settingsHtml() {
  const s = state.settings;
  const keyPh = s.brevoKeySource === 'env'
    ? 'Project secret (BREVO_API_KEY) se set hai'
    : (s.brevoKeySet ? 'Key set hai — badalne ke liye nayi key daalo' : 'xkeysib-... yahan paste karo');
  const keyNote = s.brevoKeySource === 'env'
    ? 'Key project secret se aa rahi hai. Yahan nayi key daalne ki zaroorat nahi.'
    : 'Brevo.com → Settings → SMTP & API → API Keys → Create a new key. Free plan me 300 email/day milte hain.';

  let html = '<div class="card"><h2>Email bhejne ki settings</h2>' +
    '<div class="form-grid">' +
    '<div><label>Aapka naam (emails me aayega)</label><input id="set-myName" value="' + esc(s.myName) + '" placeholder="Jaise: Ravi Kumar"></div>' +
    '<div><label>Sender name</label><input id="set-senderName" value="' + esc(s.senderName) + '" placeholder="Jaise: Ravi from ABC"></div>' +
    '<div><label>Sender email (Brevo me verified ho)</label><input id="set-senderEmail" type="email" value="' + esc(s.senderEmail) + '" placeholder="ravi@yourcompany.com"></div>' +
    '<div><label>Default product / service</label><input id="set-productDefault" value="' + esc(s.productDefault) + '" placeholder="Jaise: accounting software"></div>' +
    '<div class="full"><label>Brevo API key</label><input id="set-brevoKey" type="password" autocomplete="off" placeholder="' + esc(keyPh) + '">' +
    '<div class="small muted mt">' + keyNote + '</div></div>' +
    '<div class="full"><button class="btn-primary" data-action="save-settings">Settings save karo</button></div>' +
    '</div></div>';

  const sidPh = s.twilioSidSource === 'env' ? 'Project secret (TWILIO_ACCOUNT_SID) se set hai'
    : (s.twilioSidSet ? 'Set hai — badalne ke liye naya SID daalo' : 'ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
  const tokPh = s.twilioTokenSource === 'env' ? 'Project secret (TWILIO_AUTH_TOKEN) se set hai'
    : (s.twilioTokenSet ? 'Set hai — badalne ke liye naya token daalo' : 'Auth token yahan paste karo');
  const bridge = s.callMode === 'bridge';

  html += '<div class="card" id="call-card"><h2>Auto call ki settings (Twilio)</h2>' +
    '<div class="small muted">Twilio.com pe account banao, ek phone number lo, aur Account SID + Auth Token yahan daalo. Trial account sirf verified numbers pe call karta hai. India me call Twilio ke international number se jaati hai (approx $0.05 per minute).</div>' +
    '<div class="form-grid">' +
    '<div><label>Call mode</label><select id="set-callMode">' +
      '<option value="message"' + (!bridge ? ' selected' : '') + '>Robot message bole (aap baat nahi karte)</option>' +
      '<option value="bridge"' + (bridge ? ' selected' : '') + '>Lead uthate hi aapke phone pe call aaye (aap baat karo)</option>' +
    '</select></div>' +
    '<div><label>Robot ki bhaasha</label><select id="set-callLang">' +
      '<option value="en-IN"' + (s.callLang !== 'hi-IN' ? ' selected' : '') + '>Indian English (en-IN)</option>' +
      '<option value="hi-IN"' + (s.callLang === 'hi-IN' ? ' selected' : '') + '>Hindi (hi-IN)</option>' +
    '</select></div>' +
    '<div><label>Twilio Account SID</label><input id="set-twilioSid" autocomplete="off" placeholder="' + esc(sidPh) + '"></div>' +
    '<div><label>Twilio Auth Token</label><input id="set-twilioToken" type="password" autocomplete="off" placeholder="' + esc(tokPh) + '"></div>' +
    '<div><label>Twilio number (isse call jaayegi)</label><input id="set-twilioFrom" value="' + esc(s.twilioFrom) + '" placeholder="+1 555 123 4567"></div>' +
    '<div><label>Aapka phone (bridge mode ke liye)</label><input id="set-agentPhone" value="' + esc(s.agentPhone) + '" placeholder="+91 98765 43210"></div>' +
    '<div class="full"><button class="btn-primary" data-action="save-call-settings">Call settings save karo</button> ' +
    '<span class="small muted">' + (s.callReady ? 'Auto call taiyar hai.' : 'Abhi auto call taiyar nahi hai.') + '</span></div>' +
    '</div></div>';

  html += '<div class="card"><h2>Test karo</h2><div class="row">' +
    '<input id="test-to" type="email" style="max-width:280px" placeholder="' + esc(s.senderEmail || 'test@example.com') + '">' +
    '<button data-action="test-email">Test email bhejo</button>' +
    '<button data-action="send-due">Due emails/calls abhi chalao</button>' +
    '</div><div class="row mt">' +
    '<input id="test-call-to" style="max-width:280px" placeholder="' + esc(s.agentPhone || 'Apna number: +91 98765 43210') + '">' +
    '<button data-action="test-call">Test call karo</button>' +
    '</div><div class="small muted mt">Test email apne aap ko bhejo aur inbox me check karo (spam folder bhi dekho). Test call pe robot bolta hai ki setup chal raha hai.</div></div>';
  return html;
}

/* ---------- events ---------- */

tabsEl.addEventListener('click', e => {
  const btn = e.target.closest('button[data-tab]');
  if (btn) setTab(btn.dataset.tab);
});

appEl.addEventListener('submit', async e => {
  if (e.target.id !== 'lead-form') return;
  e.preventDefault();
  const f = e.target;
  const body = {
    company: f.company.value.trim(),
    contact: f.contact.value.trim(),
    email: f.email.value.trim(),
    phone: f.phone.value.trim(),
    product: f.product.value.trim(),
    notes: f.notes.value.trim(),
    startDate: f.startDate.value
  };
  try {
    await api('/api/leads', { body });
    resetLeadDraft = true;
    toast('Lead add ho gaya. Follow-up plan ban gaya.');
  } catch (err) {
    toast(err.message, false);
  }
  await refresh(true);
});

appEl.addEventListener('change', async e => {
  const el = e.target.closest('select[data-action="status"]');
  if (!el) return;
  const status = el.value;
  try {
    await api('/api/leads/' + el.dataset.id, { method: 'PUT', body: { status } });
    toast(status === 'active' ? 'Lead wapas chalu ho gaya.' : 'Lead band: ' + STATUS_LABEL[status] + '. Baaki follow-ups ruk gaye.');
  } catch (err) {
    toast(err.message, false);
  }
  await refresh(true);
});

appEl.addEventListener('click', async e => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;
  try {
    if (action === 'go-settings') { setTab('settings'); return; }
    if (action === 'go-call-settings') {
      setTab('settings');
      const card = document.getElementById('call-card');
      if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    if (action === 'toggle-lead') {
      openLeadId = openLeadId === el.dataset.id ? null : el.dataset.id;
      render(true);
      return;
    }
    if (action === 'send-due') {
      el.disabled = true;
      const r = await api('/api/send-due', { method: 'POST', body: {} });
      const parts = [];
      if (r.sent) parts.push(r.sent + ' email');
      if (r.called) parts.push(r.called + ' auto call');
      toast(parts.length ? parts.join(' aur ') + ' chala diye.' : 'Koi email ya call due nahi tha, ya setup adhoora hai.');
      await refresh(true);
      return;
    }
    if (action === 'call-now') {
      el.disabled = true;
      try {
        await api('/api/leads/' + el.dataset.lead + '/tasks/' + el.dataset.task + '/call', { method: 'POST', body: {} });
        toast('Call lag rahi hai. Phone uthao.');
      } finally {
        await refresh(true);
      }
      return;
    }
    if (action === 'done') {
      await api('/api/leads/' + el.dataset.lead + '/tasks/' + el.dataset.task + '/done', { method: 'POST', body: {} });
      toast('Call reminder ho gaya.');
      await refresh(true);
      return;
    }
    if (action === 'retry') {
      await api('/api/leads/' + el.dataset.lead + '/tasks/' + el.dataset.task + '/retry', { method: 'POST', body: {} });
      toast('Retry ke liye taiyar. Agle check me bhejna hoga.');
      await refresh(true);
      return;
    }
    if (action === 'delete-lead') {
      if (!confirm('Is lead ko delete karna hai? Iska poora follow-up plan bhi hat jaayega.')) return;
      await api('/api/leads/' + el.dataset.id, { method: 'DELETE' });
      if (openLeadId === el.dataset.id) openLeadId = null;
      toast('Lead delete ho gaya.');
      await refresh(true);
      return;
    }
    if (action === 'save-templates') {
      const templates = [...appEl.querySelectorAll('[data-tpl]')].map(card => {
        const get = f => { const n = card.querySelector('[data-f="' + f + '"]'); return n ? n.value : ''; };
        return { id: card.dataset.tpl, day: Number(get('day')), title: get('title'), subject: get('subject'), body: get('body') };
      });
      const r = await api('/api/templates', { method: 'PUT', body: { templates } });
      state = r;
      toast('Templates save ho gaye.');
      render(true);
      return;
    }
    if (action === 'save-settings') {
      const body = {
        myName: document.getElementById('set-myName').value,
        senderName: document.getElementById('set-senderName').value,
        senderEmail: document.getElementById('set-senderEmail').value,
        productDefault: document.getElementById('set-productDefault').value
      };
      const key = document.getElementById('set-brevoKey').value.trim();
      if (key) body.brevoKey = key;
      const r = await api('/api/settings', { method: 'PUT', body });
      state = r;
      toast('Settings save ho gayi.');
      render(true);
      return;
    }
    if (action === 'test-email') {
      el.disabled = true;
      const to = document.getElementById('test-to').value.trim();
      const r = await api('/api/test-email', { method: 'POST', body: { to } });
      el.disabled = false;
      toast('Test email bhej diya: ' + r.to + '. Inbox check karo.');
      return;
    }
    if (action === 'save-call-settings') {
      const body = {
        callMode: document.getElementById('set-callMode').value,
        callLang: document.getElementById('set-callLang').value,
        twilioFrom: document.getElementById('set-twilioFrom').value,
        agentPhone: document.getElementById('set-agentPhone').value
      };
      const sid = document.getElementById('set-twilioSid').value.trim();
      if (sid) body.twilioSid = sid;
      const tok = document.getElementById('set-twilioToken').value.trim();
      if (tok) body.twilioToken = tok;
      const r = await api('/api/settings', { method: 'PUT', body });
      state = r;
      toast('Call settings save ho gayi.');
      render(true);
      return;
    }
    if (action === 'test-call') {
      el.disabled = true;
      const to = document.getElementById('test-call-to').value.trim();
      const r = await api('/api/test-call', { method: 'POST', body: { to } });
      el.disabled = false;
      toast('Test call ja rahi hai: ' + r.to + '. Phone uthao.');
      return;
    }
  } catch (err) {
    if (el) el.disabled = false;
    toast(err.message, false);
  }
});

refresh(true);
setInterval(() => {
  if (tab === 'dashboard' && !isTyping()) refresh(false);
}, 20000);
