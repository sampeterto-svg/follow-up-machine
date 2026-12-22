const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const DAY = 24 * 60 * 60 * 1000;
const CHECK_INTERVAL = 60 * 1000;

const DEFAULT_TEMPLATES = [
  {
    id: 't1', day: 0, type: 'email', title: 'Intro email',
    subject: 'Quick question for {{company}}',
    body: 'Hi {{contact}},\n\nI am {{myName}}. We help companies with {{product}}.\n\nIs this something {{company}} is looking at right now?\n\nIf yes, I can share a short 10 minute demo.\n\nThanks,\n{{myName}}'
  },
  {
    id: 't2', day: 2, type: 'email', title: 'Follow-up email 1',
    subject: 'Re: {{product}} for {{company}}',
    body: 'Hi {{contact}},\n\nJust checking in on my last email about {{product}}.\n\nWould a short call this week help?\n\nThanks,\n{{myName}}'
  },
  {
    id: 't3', day: 2, type: 'call', title: 'Call karo — pehla follow-up',
    subject: '',
    body: 'Hello {{contact}}, this is {{myName}}. I sent you an email about {{product}} for {{company}}. Please check it and reply when you have a minute. Thank you.'
  },
  {
    id: 't4', day: 5, type: 'email', title: 'Value email',
    subject: 'One idea for {{company}}',
    body: 'Hi {{contact}},\n\nOne quick idea: teams like {{company}} use {{product}} to save time and follow up faster.\n\nCan I send you a 2 minute overview?\n\nThanks,\n{{myName}}'
  },
  {
    id: 't5', day: 7, type: 'call', title: 'Call karo — dusra follow-up',
    subject: '',
    body: 'Hello {{contact}}, this is {{myName}} again about {{product}}. I wanted to check if it is useful for {{company}}. Please reply to my email when you get time. Thank you.'
  },
  {
    id: 't6', day: 10, type: 'email', title: 'Last email',
    subject: 'Should I close this?',
    body: 'Hi {{contact}},\n\nI have not heard back, so I will assume the timing is not right.\n\nIf {{product}} is still on your list, just reply "yes" and I will get back to you.\n\nThanks,\n{{myName}}'
  }
];

function uid() {
  return crypto.randomBytes(6).toString('hex');
}

function defaultDb() {
  return {
    settings: {
      brevoKey: '', senderEmail: '', senderName: '', myName: '', productDefault: '',
      twilioSid: '', twilioToken: '', twilioFrom: '', agentPhone: '', callMode: 'message', callLang: 'en-IN'
    },
    templates: DEFAULT_TEMPLATES.map(t => ({ ...t })),
    leads: []
  };
}

let db;
function loadDb() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    db = defaultDb();
    saveDb();
    return;
  }
  try {
    db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    db.settings = Object.assign(defaultDb().settings, db.settings || {});
    if (!Array.isArray(db.templates) || !db.templates.length) db.templates = defaultDb().templates;
    for (const def of DEFAULT_TEMPLATES) {
      const tpl = db.templates.find(t => t.id === def.id);
      if (tpl && def.type === 'call' && !String(tpl.body || '').trim()) tpl.body = def.body;
    }
    if (!Array.isArray(db.leads)) db.leads = [];
  } catch (e) {
    console.error('DB read failed, starting fresh:', e.message);
    db = defaultDb();
  }
}

function saveDb() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

function emailConfig() {
  return {
    key: process.env.BREVO_API_KEY || db.settings.brevoKey || '',
    senderEmail: db.settings.senderEmail || '',
    senderName: db.settings.senderName || db.settings.myName || 'Sales Team'
  };
}

function render(text, lead) {
  const map = {
    company: lead.company || '',
    contact: lead.contact || lead.company || '',
    product: lead.product || db.settings.productDefault || 'our service',
    myName: db.settings.myName || 'Team',
    senderName: db.settings.senderName || db.settings.myName || 'Team'
  };
  return String(text || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => (k in map ? map[k] : m));
}

function textToHtml(text) {
  const safe = String(text || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return '<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#1f2937">' +
    safe.replace(/\r?\n/g, '<br>') + '</div>';
}

async function sendEmail(to, toName, subject, bodyText) {
  const cfg = emailConfig();
  if (!cfg.key) throw new Error('Brevo API key set nahi hai. Settings me daalo.');
  if (!cfg.senderEmail) throw new Error('Sender email set nahi hai. Settings me daalo.');
  if (!to) throw new Error('Lead ka email nahi hai.');
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': cfg.key, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      sender: { name: cfg.senderName, email: cfg.senderEmail },
      to: [{ email: to, name: toName || to }],
      subject,
      htmlContent: textToHtml(bodyText),
      textContent: bodyText
    })
  });
  if (!res.ok) {
    let detail = '';
    try { detail = await res.text(); } catch (e) {}
    throw new Error('Brevo error ' + res.status + ': ' + detail.slice(0, 240));
  }
}

function xmlEsc(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function toE164(raw) {
  const p = String(raw || '').trim();
  if (!p) return '';
  const plus = p.startsWith('+');
  let d = p.replace(/\D/g, '');
  if (!d) return '';
  if (plus) return '+' + d;
  if (d.startsWith('00')) d = d.slice(2);
  else if (d.startsWith('0')) d = d.slice(1);
  if (d.length === 10) return '+91' + d;
  return '+' + d;
}

function callConfig() {
  const s = db.settings;
  return {
    sid: process.env.TWILIO_ACCOUNT_SID || s.twilioSid || '',
    token: process.env.TWILIO_AUTH_TOKEN || s.twilioToken || '',
    from: toE164(process.env.TWILIO_FROM || s.twilioFrom || ''),
    agentPhone: toE164(s.agentPhone || ''),
    mode: s.callMode === 'bridge' ? 'bridge' : 'message',
    lang: s.callLang === 'hi-IN' ? 'hi-IN' : 'en-IN'
  };
}

function callReady() {
  const c = callConfig();
  return !!(c.sid && c.token && c.from && (c.mode !== 'bridge' || c.agentPhone));
}

const LIVE_CALL = ['queued', 'ringing', 'in-progress', 'initiated'];

function callFailText(status) {
  if (status === 'no-answer') return 'Call nahi utha (no-answer)';
  if (status === 'busy') return 'Number busy tha (busy)';
  if (status === 'canceled') return 'Call cancel ho gaya (canceled)';
  return 'Call fail ho gaya (' + (status || 'failed') + ')';
}

function buildTwiml(text, cfg) {
  if (cfg.mode === 'bridge') {
    return '<Response><Dial timeout="25" answerOnBridge="true"><Number>' + xmlEsc(cfg.agentPhone) + '</Number></Dial></Response>';
  }
  return '<Response><Say language="' + cfg.lang + '" voice="Polly.Aditi">' + xmlEsc(text) + '</Say><Hangup/></Response>';
}

async function twilioFetch(cfg, path, opts = {}) {
  const url = 'https://api.twilio.com/2010-04-01/Accounts/' + encodeURIComponent(cfg.sid) + path;
  const res = await fetch(url, {
    method: opts.method || 'GET',
    headers: Object.assign({
      authorization: 'Basic ' + Buffer.from(cfg.sid + ':' + cfg.token).toString('base64'),
      accept: 'application/json'
    }, opts.headers || {}),
    body: opts.body
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error('Twilio error ' + res.status + ': ' + (data.message || 'request fail') + (data.code ? ' (' + data.code + ')' : ''));
  }
  return data;
}

async function placeCall(lead, task) {
  const cfg = callConfig();
  if (!cfg.sid || !cfg.token || !cfg.from) throw new Error('Twilio setup adhoora hai. Settings me Account SID, Auth Token aur Twilio number daalo.');
  if (cfg.mode === 'bridge' && !cfg.agentPhone) throw new Error('Bridge mode ke liye apna phone number settings me daalo.');
  const to = toE164(lead.phone);
  if (!to) throw new Error('Lead ka phone number sahi nahi hai.');
  const tpl = db.templates[task.stepIndex] || {};
  const fallback = 'Hello ' + (lead.contact || '') + ', this is ' + (db.settings.myName || 'your sales team') +
    '. I am following up about ' + (lead.product || db.settings.productDefault || 'our service') +
    ' for ' + (lead.company || 'your company') + '. Please check my email and reply. Thank you.';
  const script = render(tpl.body && String(tpl.body).trim() ? tpl.body : fallback, lead);
  const body = new URLSearchParams({ To: to, From: cfg.from, Twiml: buildTwiml(script, cfg), Timeout: '25' });
  const data = await twilioFetch(cfg, '/Calls.json', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  });
  task.autoCall = true;
  task.callMode = cfg.mode;
  task.callSid = data.sid || '';
  task.callStatus = data.status || 'queued';
  task.callDuration = null;
  task.callEndedAt = null;
  task.script = cfg.mode === 'bridge' ? '' : script;
  task.status = 'sent';
  task.sentAt = new Date().toISOString();
  task.triedAt = task.sentAt;
  task.error = '';
  return data;
}

let checkingCalls = false;
async function refreshCalls() {
  if (checkingCalls) return;
  const cfg = callConfig();
  if (!cfg.sid || !cfg.token) return;
  checkingCalls = true;
  try {
    const now = Date.now();
    for (const lead of db.leads) {
      for (const task of lead.tasks || []) {
        if (!task.callSid || !LIVE_CALL.includes(task.callStatus || '')) continue;
        if (task.sentAt && now - new Date(task.sentAt).getTime() > 2 * 60 * 60 * 1000) {
          if (task.status === 'sent') { task.status = 'failed'; task.error = 'Call ka status nahi mila'; }
          saveDb();
          continue;
        }
        let data;
        try { data = await twilioFetch(cfg, '/Calls/' + encodeURIComponent(task.callSid) + '.json'); }
        catch (e) { continue; }
        const st = data.status || task.callStatus;
        task.callStatus = st;
        if (data.duration != null && data.duration !== '') task.callDuration = Number(data.duration) || 0;
        if (!LIVE_CALL.includes(st)) {
          task.callEndedAt = new Date().toISOString();
          if (task.status === 'sent') {
            if (st === 'completed') task.error = '';
            else { task.status = 'failed'; task.error = callFailText(st); }
          }
        }
        saveDb();
      }
    }
  } catch (e) {
    console.error('Call status check failed:', e.message);
  } finally {
    checkingCalls = false;
  }
}

async function tick() {
  await processDue();
  await refreshCalls();
}

function buildTasks(lead) {
  const base = lead.startDate ? new Date(lead.startDate + 'T09:00:00') : new Date();
  const now = new Date();
  return db.templates.map((t, i) => {
    const day = Number(t.day || 0);
    const due = day === 0 ? now : new Date(base.getTime() + day * DAY);
    const task = {
      id: uid(), stepIndex: i, type: t.type, title: t.title || '',
      dueDate: due.toISOString(), status: 'pending', sentAt: null, error: ''
    };
    if (t.type === 'email' && !lead.email) { task.status = 'skipped'; task.error = 'Email nahi hai'; }
    if (t.type === 'call' && !lead.phone) { task.status = 'skipped'; task.error = 'Phone nahi hai'; }
    return task;
  });
}

function skipPending(lead, reason) {
  for (const t of lead.tasks) {
    if (t.status === 'pending' || t.status === 'failed') {
      t.status = 'skipped';
      t.error = reason;
    }
  }
}

function restoreSkipped(lead) {
  for (const t of lead.tasks) {
    if (t.status !== 'skipped') continue;
    if (t.type === 'email' && !lead.email) continue;
    if (t.type === 'call' && !lead.phone) continue;
    t.status = 'pending';
    t.error = '';
  }
}

let running = false;
async function processDue() {
  const out = { emails: 0, calls: 0 };
  if (running) return out;
  running = true;
  try {
    const now = Date.now();
    const cfg = emailConfig();
    const callsOk = callReady();
    for (const lead of db.leads) {
      if (lead.status !== 'active') continue;
      for (const task of lead.tasks) {
        if (task.status !== 'pending') continue;
        if (new Date(task.dueDate).getTime() > now) continue;
        if (task.type === 'email') {
          if (!cfg.key || !cfg.senderEmail || !lead.email) continue;
          const tpl = db.templates[task.stepIndex] || { subject: task.title, body: '' };
          const subject = render(tpl.subject || tpl.title || 'Follow up', lead);
          const bodyText = render(tpl.body, lead);
          try {
            await sendEmail(lead.email, lead.contact || lead.company, subject, bodyText);
            task.subject = subject;
            task.bodyText = bodyText;
            task.status = 'sent';
            task.sentAt = new Date().toISOString();
            task.error = '';
            out.emails++;
          } catch (e) {
            task.status = 'failed';
            task.error = e.message;
            task.triedAt = new Date().toISOString();
          }
          saveDb();
        } else if (task.type === 'call') {
          if (!callsOk || !lead.phone) continue;
          try {
            await placeCall(lead, task);
            out.calls++;
          } catch (e) {
            task.status = 'failed';
            task.error = e.message;
            task.triedAt = new Date().toISOString();
          }
          saveDb();
        }
      }
    }
  } catch (e) {
    console.error('Scheduler error:', e);
  } finally {
    running = false;
  }
  return out;
}

function publicState() {
  const cfg = emailConfig();
  const cc = callConfig();
  return {
    settings: {
      brevoKeySet: !!cfg.key,
      brevoKeySource: process.env.BREVO_API_KEY ? 'env' : (db.settings.brevoKey ? 'app' : ''),
      senderEmail: db.settings.senderEmail || '',
      senderName: db.settings.senderName || '',
      myName: db.settings.myName || '',
      productDefault: db.settings.productDefault || '',
      callReady: callReady(),
      callMode: cc.mode,
      callLang: cc.lang,
      twilioSidSet: !!cc.sid,
      twilioSidSource: process.env.TWILIO_ACCOUNT_SID ? 'env' : (db.settings.twilioSid ? 'app' : ''),
      twilioTokenSet: !!cc.token,
      twilioTokenSource: process.env.TWILIO_AUTH_TOKEN ? 'env' : (db.settings.twilioToken ? 'app' : ''),
      twilioFrom: db.settings.twilioFrom || '',
      agentPhone: db.settings.agentPhone || ''
    },
    templates: db.templates,
    leads: db.leads,
    now: new Date().toISOString()
  };
}

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/state', (req, res) => res.json(publicState()));

app.put('/api/settings', (req, res) => {
  const b = req.body || {};
  const s = db.settings;
  if (typeof b.senderEmail === 'string') s.senderEmail = b.senderEmail.trim();
  if (typeof b.senderName === 'string') s.senderName = b.senderName.trim();
  if (typeof b.myName === 'string') s.myName = b.myName.trim();
  if (typeof b.productDefault === 'string') s.productDefault = b.productDefault.trim();
  if (typeof b.brevoKey === 'string' && b.brevoKey.trim()) s.brevoKey = b.brevoKey.trim();
  if (b.clearKey === true) s.brevoKey = '';
  if (typeof b.twilioSid === 'string' && b.twilioSid.trim()) s.twilioSid = b.twilioSid.trim();
  if (b.clearTwilioSid === true) s.twilioSid = '';
  if (typeof b.twilioToken === 'string' && b.twilioToken.trim()) s.twilioToken = b.twilioToken.trim();
  if (b.clearTwilioToken === true) s.twilioToken = '';
  if (typeof b.twilioFrom === 'string') s.twilioFrom = b.twilioFrom.trim();
  if (typeof b.agentPhone === 'string') s.agentPhone = b.agentPhone.trim();
  if (b.callMode === 'bridge' || b.callMode === 'message') s.callMode = b.callMode;
  if (b.callLang === 'hi-IN' || b.callLang === 'en-IN') s.callLang = b.callLang;
  saveDb();
  res.json(publicState());
});

app.post('/api/test-email', async (req, res) => {
  const b = req.body || {};
  const to = (b.to || db.settings.senderEmail || '').trim();
  if (!to) return res.status(400).json({ error: 'Koi email address do ya pehle sender email save karo.' });
  try {
    await sendEmail(to, db.settings.myName || 'Test', 'Follow-up Machine test email',
      'Ye test email hai. Aapka email setup chal raha hai.\n\nThanks,\n' + (db.settings.myName || 'Team'));
    res.json({ ok: true, to });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/test-call', async (req, res) => {
  const b = req.body || {};
  const raw = (b.to || db.settings.agentPhone || '').trim();
  const to = toE164(raw);
  if (!to) return res.status(400).json({ error: 'Kis number pe test call karni hai? Number daalo, jaise +91 98765 43210.' });
  const cfg = callConfig();
  if (!cfg.sid || !cfg.token || !cfg.from) {
    return res.status(400).json({ error: 'Pehle Twilio Account SID, Auth Token aur Twilio number settings me daalo.' });
  }
  try {
    const text = 'This is a test call from Follow up Machine. Your call setup is working. Thank you.';
    const twiml = '<Response><Say language="' + cfg.lang + '" voice="Polly.Aditi">' + xmlEsc(text) + '</Say><Hangup/></Response>';
    const data = await twilioFetch(cfg, '/Calls.json', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ To: to, From: cfg.from, Twiml: twiml, Timeout: '25' }).toString()
    });
    res.json({ ok: true, to, sid: data.sid, status: data.status });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/send-due', async (req, res) => {
  const r = await processDue();
  await refreshCalls();
  res.json({ sent: r.emails, called: r.calls, state: publicState() });
});

app.post('/api/leads', (req, res) => {
  const b = req.body || {};
  const company = String(b.company || '').trim();
  if (!company) return res.status(400).json({ error: 'Company ka naam likho.' });
  const email = String(b.email || '').trim();
  const phone = String(b.phone || '').trim();
  if (!email && !phone) return res.status(400).json({ error: 'Email ya phone me se ek to do.' });
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Email sahi nahi lag raha.' });
  const lead = {
    id: uid(),
    company,
    contact: String(b.contact || '').trim(),
    email,
    phone,
    product: String(b.product || '').trim() || db.settings.productDefault || '',
    notes: String(b.notes || '').trim(),
    startDate: /^\d{4}-\d{2}-\d{2}$/.test(String(b.startDate || '')) ? b.startDate : new Date().toISOString().slice(0, 10),
    status: 'active',
    createdAt: new Date().toISOString()
  };
  lead.tasks = buildTasks(lead);
  db.leads.unshift(lead);
  saveDb();
  res.json({ lead, state: publicState() });
});

app.put('/api/leads/:id', (req, res) => {
  const lead = db.leads.find(l => l.id === req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead nahi mila.' });
  const b = req.body || {};
  const wasActive = lead.status === 'active';
  for (const key of ['company', 'contact', 'email', 'phone', 'product', 'notes']) {
    if (typeof b[key] === 'string') lead[key] = b[key].trim();
  }
  if (typeof b.status === 'string' && ['active', 'replied', 'won', 'lost', 'cold'].includes(b.status)) {
    lead.status = b.status;
    lead.statusChangedAt = new Date().toISOString();
    if (b.status !== 'active' && wasActive) skipPending(lead, 'Lead band: ' + b.status);
    if (b.status === 'active' && !wasActive) restoreSkipped(lead);
  }
  if (b.status !== 'active' || !wasActive) { /* nothing more */ }
  if (lead.status === 'active' && typeof b.status !== 'string') {
    // contact details changed; keep skipped tasks in line with new contact info
    for (const t of lead.tasks) {
      if (t.status === 'skipped' && t.error === 'Email nahi hai' && lead.email) { t.status = 'pending'; t.error = ''; }
      if (t.status === 'skipped' && t.error === 'Phone nahi hai' && lead.phone) { t.status = 'pending'; t.error = ''; }
    }
  }
  saveDb();
  res.json({ lead, state: publicState() });
});

app.delete('/api/leads/:id', (req, res) => {
  const i = db.leads.findIndex(l => l.id === req.params.id);
  if (i === -1) return res.status(404).json({ error: 'Lead nahi mila.' });
  db.leads.splice(i, 1);
  saveDb();
  res.json({ state: publicState() });
});

app.post('/api/leads/:id/tasks/:tid/done', (req, res) => {
  const lead = db.leads.find(l => l.id === req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead nahi mila.' });
  const task = lead.tasks.find(t => t.id === req.params.tid);
  if (!task) return res.status(404).json({ error: 'Task nahi mila.' });
  task.status = 'done';
  task.doneAt = new Date().toISOString();
  task.error = '';
  saveDb();
  res.json({ state: publicState() });
});

app.post('/api/leads/:id/tasks/:tid/retry', (req, res) => {
  const lead = db.leads.find(l => l.id === req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead nahi mila.' });
  const task = lead.tasks.find(t => t.id === req.params.tid);
  if (!task) return res.status(404).json({ error: 'Task nahi mila.' });
  task.status = 'pending';
  task.error = '';
  if (task.type === 'call') {
    task.autoCall = false;
    task.callSid = '';
    task.callStatus = '';
    task.callDuration = null;
    task.callEndedAt = null;
    task.sentAt = null;
    task.script = '';
  }
  saveDb();
  res.json({ state: publicState() });
});

app.post('/api/leads/:id/tasks/:tid/call', async (req, res) => {
  const lead = db.leads.find(l => l.id === req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead nahi mila.' });
  const task = lead.tasks.find(t => t.id === req.params.tid);
  if (!task || task.type !== 'call') return res.status(404).json({ error: 'Call task nahi mila.' });
  if (lead.status !== 'active') return res.status(400).json({ error: 'Lead band hai. Pehle usko chalu karo.' });
  if (!lead.phone) return res.status(400).json({ error: 'Lead ka phone number nahi hai.' });
  if (!callReady()) return res.status(400).json({ error: 'Auto call setup adhoora hai. Settings me Twilio details daalo.' });
  if (task.callSid && LIVE_CALL.includes(task.callStatus || '')) {
    return res.status(400).json({ error: 'Is lead ko call abhi ja rahi hai.' });
  }
  try {
    await placeCall(lead, task);
    saveDb();
    res.json({ state: publicState() });
  } catch (e) {
    task.status = 'failed';
    task.error = e.message;
    task.triedAt = new Date().toISOString();
    saveDb();
    res.status(400).json({ error: e.message, state: publicState() });
  }
});

app.put('/api/templates', (req, res) => {
  const list = Array.isArray(req.body && req.body.templates) ? req.body.templates : null;
  if (!list) return res.status(400).json({ error: 'Templates list chahiye.' });
  for (const incoming of list) {
    const tpl = db.templates.find(t => t.id === incoming.id);
    if (!tpl) continue;
    const day = Number(incoming.day);
    if (Number.isFinite(day) && day >= 0 && day <= 60) tpl.day = Math.round(day);
    if (typeof incoming.title === 'string') tpl.title = incoming.title.trim();
    if (tpl.type === 'email') {
      if (typeof incoming.subject === 'string') tpl.subject = incoming.subject.trim();
      if (typeof incoming.body === 'string') tpl.body = incoming.body;
    }
    if (tpl.type === 'call' && typeof incoming.body === 'string') tpl.body = incoming.body;
  }
  saveDb();
  res.json(publicState());
});

app.use((err, req, res, next) => {
  console.error('Request error:', err);
  res.status(500).json({ error: 'Server error: ' + err.message });
});

loadDb();
app.listen(PORT, '0.0.0.0', () => {
  console.log('Follow-up Machine running on http://localhost:' + PORT);
  setTimeout(async () => {
    const r = await processDue();
    if (r.emails || r.calls) console.log('Startup check: ' + r.emails + ' email, ' + r.calls + ' call');
    await refreshCalls();
  }, 1500);
  setInterval(() => { tick().catch(e => console.error(e)); }, CHECK_INTERVAL);
});
