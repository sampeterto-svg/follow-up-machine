// Follow-up Machine — Cloudflare Worker version
// Cron Trigger (every minute) + D1 database + static assets from ../public

const DAY = 24 * 60 * 60 * 1000;
const LIVE_CALL = ['queued', 'ringing', 'in-progress', 'initiated'];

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
  const b = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(b).map(x => x.toString(16).padStart(2, '0')).join('');
}

function defaultSettings() {
  return {
    brevoKey: '', senderEmail: '', senderName: '', myName: '', productDefault: '',
    twilioSid: '', twilioToken: '', twilioFrom: '', agentPhone: '', callMode: 'message', callLang: 'en-IN'
  };
}

// ---------- storage ----------

async function loadDb(env) {
  const [s, t, l] = await env.DB.batch([
    env.DB.prepare('SELECT data FROM settings WHERE id = 1'),
    env.DB.prepare('SELECT data FROM templates ORDER BY pos'),
    env.DB.prepare('SELECT data FROM leads ORDER BY created_at DESC LIMIT 500')
  ]);
  const db = { settings: defaultSettings(), templates: [], leads: [] };
  let seed = false;

  const sRow = (s.results || [])[0];
  if (sRow) {
    try { Object.assign(db.settings, JSON.parse(sRow.data)); } catch (e) { /* keep defaults */ }
  } else {
    seed = true;
  }

  const tRows = (t.results || []).map(r => { try { return JSON.parse(r.data); } catch (e) { return null; } }).filter(Boolean);
  db.templates = tRows.length ? tRows : DEFAULT_TEMPLATES.map(x => ({ ...x }));

  db.leads = (l.results || []).map(r => { try { return JSON.parse(r.data); } catch (e) { return null; } }).filter(Boolean);
  db.leads.forEach(lead => { if (!Array.isArray(lead.tasks)) lead.tasks = []; });

  if (seed) {
    await saveSettings(env, db);
    await saveTemplates(env, db);
  }
  return db;
}

function saveSettings(env, db) {
  return env.DB.prepare('INSERT INTO settings (id, data) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data')
    .bind(JSON.stringify(db.settings)).run();
}

function saveTemplates(env, db) {
  const stmts = db.templates.map((t, i) => env.DB
    .prepare('INSERT INTO templates (id, pos, data) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET pos = excluded.pos, data = excluded.data')
    .bind(t.id, i, JSON.stringify(t)));
  return env.DB.batch(stmts);
}

function saveLead(env, lead) {
  return env.DB.prepare('INSERT INTO leads (id, created_at, data) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data')
    .bind(lead.id, lead.createdAt || new Date().toISOString(), JSON.stringify(lead)).run();
}

// ---------- config helpers ----------

function emailConfig(env, db) {
  return {
    key: env.BREVO_API_KEY || db.settings.brevoKey || '',
    senderEmail: db.settings.senderEmail || '',
    senderName: db.settings.senderName || db.settings.myName || 'Sales Team'
  };
}

function render(db, text, lead) {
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

function callConfig(env, db) {
  const s = db.settings;
  return {
    sid: env.TWILIO_ACCOUNT_SID || s.twilioSid || '',
    token: env.TWILIO_AUTH_TOKEN || s.twilioToken || '',
    from: toE164(env.TWILIO_FROM || s.twilioFrom || ''),
    agentPhone: toE164(s.agentPhone || ''),
    mode: s.callMode === 'bridge' ? 'bridge' : 'message',
    lang: s.callLang === 'hi-IN' ? 'hi-IN' : 'en-IN'
  };
}

function callReady(env, db) {
  const c = callConfig(env, db);
  return !!(c.sid && c.token && c.from && (c.mode !== 'bridge' || c.agentPhone));
}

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

// ---------- providers ----------

async function sendEmail(env, db, to, toName, subject, bodyText) {
  const cfg = emailConfig(env, db);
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
    try { detail = await res.text(); } catch (e) { /* ignore */ }
    throw new Error('Brevo error ' + res.status + ': ' + detail.slice(0, 240));
  }
}

async function twilioFetch(cfg, path, opts = {}) {
  const url = 'https://api.twilio.com/2010-04-01/Accounts/' + encodeURIComponent(cfg.sid) + path;
  const headers = Object.assign({
    authorization: 'Basic ' + btoa(cfg.sid + ':' + cfg.token),
    accept: 'application/json'
  }, opts.headers || {});
  const res = await fetch(url, { method: opts.method || 'GET', headers, body: opts.body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error('Twilio error ' + res.status + ': ' + (data.message || 'request fail') + (data.code ? ' (' + data.code + ')' : ''));
  }
  return data;
}

async function placeCall(env, db, lead, task) {
  const cfg = callConfig(env, db);
  if (!cfg.sid || !cfg.token || !cfg.from) throw new Error('Twilio setup adhoora hai. Settings me Account SID, Auth Token aur Twilio number daalo.');
  if (cfg.mode === 'bridge' && !cfg.agentPhone) throw new Error('Bridge mode ke liye apna phone number settings me daalo.');
  const to = toE164(lead.phone);
  if (!to) throw new Error('Lead ka phone number sahi nahi hai.');
  const tpl = db.templates[task.stepIndex] || {};
  const fallback = 'Hello ' + (lead.contact || '') + ', this is ' + (db.settings.myName || 'your sales team') +
    '. I am following up about ' + (lead.product || db.settings.productDefault || 'our service') +
    ' for ' + (lead.company || 'your company') + '. Please check my email and reply. Thank you.';
  const script = render(db, tpl.body && String(tpl.body).trim() ? tpl.body : fallback, lead);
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

async function refreshCalls(env, db) {
  const cfg = callConfig(env, db);
  if (!cfg.sid || !cfg.token) return;
  const now = Date.now();
  for (const lead of db.leads) {
    let changed = false;
    for (const task of lead.tasks || []) {
      if (!task.callSid || !LIVE_CALL.includes(task.callStatus || '')) continue;
      if (task.sentAt && now - new Date(task.sentAt).getTime() > 2 * 60 * 60 * 1000) {
        if (task.status === 'sent') { task.status = 'failed'; task.error = 'Call ka status nahi mila'; }
        changed = true;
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
      changed = true;
    }
    if (changed) await saveLead(env, lead);
  }
}

// ---------- tasks ----------

function buildTasks(db, lead) {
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

async function processDue(env, db) {
  const out = { emails: 0, calls: 0 };
  const now = Date.now();
  const cfg = emailConfig(env, db);
  const callsOk = callReady(env, db);
  for (const lead of db.leads) {
    if (lead.status !== 'active') continue;
    let changed = false;
    for (const task of lead.tasks) {
      if (task.status !== 'pending') continue;
      if (new Date(task.dueDate).getTime() > now) continue;
      if (task.type === 'email') {
        if (!cfg.key || !cfg.senderEmail || !lead.email) continue;
        const tpl = db.templates[task.stepIndex] || { subject: task.title, body: '' };
        const subject = render(db, tpl.subject || tpl.title || 'Follow up', lead);
        const bodyText = render(db, tpl.body, lead);
        try {
          await sendEmail(env, db, lead.email, lead.contact || lead.company, subject, bodyText);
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
        changed = true;
      } else if (task.type === 'call') {
        if (!callsOk || !lead.phone) continue;
        try {
          await placeCall(env, db, lead, task);
          out.calls++;
        } catch (e) {
          task.status = 'failed';
          task.error = e.message;
          task.triedAt = new Date().toISOString();
        }
        changed = true;
      }
    }
    if (changed) await saveLead(env, lead);
  }
  return out;
}

function publicState(env, db) {
  const cfg = emailConfig(env, db);
  const cc = callConfig(env, db);
  return {
    settings: {
      brevoKeySet: !!cfg.key,
      brevoKeySource: env.BREVO_API_KEY ? 'env' : (db.settings.brevoKey ? 'app' : ''),
      senderEmail: db.settings.senderEmail || '',
      senderName: db.settings.senderName || '',
      myName: db.settings.myName || '',
      productDefault: db.settings.productDefault || '',
      callReady: callReady(env, db),
      callMode: cc.mode,
      callLang: cc.lang,
      twilioSidSet: !!cc.sid,
      twilioSidSource: env.TWILIO_ACCOUNT_SID ? 'env' : (db.settings.twilioSid ? 'app' : ''),
      twilioTokenSet: !!cc.token,
      twilioTokenSource: env.TWILIO_AUTH_TOKEN ? 'env' : (db.settings.twilioToken ? 'app' : ''),
      twilioFrom: db.settings.twilioFrom || '',
      agentPhone: db.settings.agentPhone || ''
    },
    templates: db.templates,
    leads: db.leads,
    now: new Date().toISOString()
  };
}

// ---------- http ----------

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
  });
}

async function readJson(req) {
  try { return await req.json(); } catch (e) { return {}; }
}

async function handleApi(req, env, url) {
  const p = url.pathname;
  const method = req.method;
  const db = await loadDb(env);

  if (p === '/api/state' && method === 'GET') return json(publicState(env, db));

  if (p === '/api/settings' && method === 'PUT') {
    const b = await readJson(req);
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
    await saveSettings(env, db);
    return json(publicState(env, db));
  }

  if (p === '/api/test-email' && method === 'POST') {
    const b = await readJson(req);
    const to = (b.to || db.settings.senderEmail || '').trim();
    if (!to) return json({ error: 'Koi email address do ya pehle sender email save karo.' }, 400);
    try {
      await sendEmail(env, db, to, db.settings.myName || 'Test', 'Follow-up Machine test email',
        'Ye test email hai. Aapka email setup chal raha hai.\n\nThanks,\n' + (db.settings.myName || 'Team'));
      return json({ ok: true, to });
    } catch (e) {
      return json({ error: e.message }, 400);
    }
  }

  if (p === '/api/test-call' && method === 'POST') {
    const b = await readJson(req);
    const to = toE164((b.to || db.settings.agentPhone || '').trim());
    if (!to) return json({ error: 'Kis number pe test call karni hai? Number daalo, jaise +91 98765 43210.' }, 400);
    const cfg = callConfig(env, db);
    if (!cfg.sid || !cfg.token || !cfg.from) {
      return json({ error: 'Pehle Twilio Account SID, Auth Token aur Twilio number settings me daalo.' }, 400);
    }
    try {
      const text = 'This is a test call from Follow up Machine. Your call setup is working. Thank you.';
      const twiml = '<Response><Say language="' + cfg.lang + '" voice="Polly.Aditi">' + xmlEsc(text) + '</Say><Hangup/></Response>';
      const data = await twilioFetch(cfg, '/Calls.json', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ To: to, From: cfg.from, Twiml: twiml, Timeout: '25' }).toString()
      });
      return json({ ok: true, to, sid: data.sid, status: data.status });
    } catch (e) {
      return json({ error: e.message }, 400);
    }
  }

  if (p === '/api/send-due' && method === 'POST') {
    const r = await processDue(env, db);
    await refreshCalls(env, db);
    return json({ sent: r.emails, called: r.calls, state: publicState(env, db) });
  }

  if (p === '/api/leads' && method === 'POST') {
    const b = await readJson(req);
    const company = String(b.company || '').trim();
    if (!company) return json({ error: 'Company ka naam likho.' }, 400);
    const email = String(b.email || '').trim();
    const phone = String(b.phone || '').trim();
    if (!email && !phone) return json({ error: 'Email ya phone me se ek to do.' }, 400);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: 'Email sahi nahi lag raha.' }, 400);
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
    lead.tasks = buildTasks(db, lead);
    await saveLead(env, lead);
    db.leads.unshift(lead);
    return json({ lead, state: publicState(env, db) });
  }

  const leadMatch = p.match(/^\/api\/leads\/([^/]+)$/);
  if (leadMatch && (method === 'PUT' || method === 'DELETE')) {
    const id = decodeURIComponent(leadMatch[1]);
    const lead = db.leads.find(l => l.id === id);
    if (!lead) return json({ error: 'Lead nahi mila.' }, 404);
    if (method === 'DELETE') {
      await env.DB.prepare('DELETE FROM leads WHERE id = ?').bind(id).run();
      return json({ state: publicState(env, { ...db, leads: db.leads.filter(l => l.id !== id) }) });
    }
    const b = await readJson(req);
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
    if (lead.status === 'active' && typeof b.status !== 'string') {
      for (const t of lead.tasks) {
        if (t.status === 'skipped' && t.error === 'Email nahi hai' && lead.email) { t.status = 'pending'; t.error = ''; }
        if (t.status === 'skipped' && t.error === 'Phone nahi hai' && lead.phone) { t.status = 'pending'; t.error = ''; }
      }
    }
    await saveLead(env, lead);
    return json({ lead, state: publicState(env, db) });
  }

  const taskMatch = p.match(/^\/api\/leads\/([^/]+)\/tasks\/([^/]+)\/(done|retry|call)$/);
  if (taskMatch && method === 'POST') {
    const lead = db.leads.find(l => l.id === decodeURIComponent(taskMatch[1]));
    if (!lead) return json({ error: 'Lead nahi mila.' }, 404);
    const task = lead.tasks.find(t => t.id === decodeURIComponent(taskMatch[2]));
    if (!task) return json({ error: 'Task nahi mila.' }, 404);
    const action = taskMatch[3];

    if (action === 'done') {
      task.status = 'done';
      task.doneAt = new Date().toISOString();
      task.error = '';
      await saveLead(env, lead);
      return json({ state: publicState(env, db) });
    }

    if (action === 'retry') {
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
      await saveLead(env, lead);
      return json({ state: publicState(env, db) });
    }

    // action === 'call'
    if (task.type !== 'call') return json({ error: 'Call task nahi mila.' }, 404);
    if (lead.status !== 'active') return json({ error: 'Lead band hai. Pehle usko chalu karo.' }, 400);
    if (!lead.phone) return json({ error: 'Lead ka phone number nahi hai.' }, 400);
    if (!callReady(env, db)) return json({ error: 'Auto call setup adhoora hai. Settings me Twilio details daalo.' }, 400);
    if (task.callSid && LIVE_CALL.includes(task.callStatus || '')) {
      return json({ error: 'Is lead ko call abhi ja rahi hai.' }, 400);
    }
    try {
      await placeCall(env, db, lead, task);
      await saveLead(env, lead);
      return json({ state: publicState(env, db) });
    } catch (e) {
      task.status = 'failed';
      task.error = e.message;
      task.triedAt = new Date().toISOString();
      await saveLead(env, lead);
      return json({ error: e.message, state: publicState(env, db) }, 400);
    }
  }

  if (p === '/api/templates' && method === 'PUT') {
    const b = await readJson(req);
    const list = Array.isArray(b.templates) ? b.templates : null;
    if (!list) return json({ error: 'Templates list chahiye.' }, 400);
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
    await saveTemplates(env, db);
    return json(publicState(env, db));
  }

  return json({ error: 'Route nahi mila' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env, url);
      } catch (e) {
        console.error('Request error:', e && e.message);
        return json({ error: 'Server error: ' + (e && e.message ? e.message : 'unknown') }, 500);
      }
    }
    return env.ASSETS.fetch(request);
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      try {
        const db = await loadDb(env);
        const r = await processDue(env, db);
        await refreshCalls(env, db);
        if (r.emails || r.calls) console.log('Cron: ' + r.emails + ' email, ' + r.calls + ' call');
      } catch (e) {
        console.error('Cron error:', e && e.message);
      }
    })());
  }
};
