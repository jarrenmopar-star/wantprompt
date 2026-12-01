/**
 * WantPrompt Relay — server side of the Agent API.
 * Google Apps Script web app. Storage: one Spreadsheet (auto-created on setup).
 * Free AI underneath: Pollinations text API (keyless, model openai-fast).
 * Throttle: 1 AI-backed call per 15s per key (the free tier underneath is ~1 req/15s/IP).
 * Deterministic endpoints (oracle, simulate, pulse, zip, scent, drop, delegate) are unthrottled.
 * v1.1.0 adds the agent kernel: pulse, oracle, simulate, scent, drop, delegate,
 * unstuck, groundcheck, transmute, zip.
 * v1.1.1: callAI retries once (16s sleep) on free-tier rate limits — the
 * 2026-11-30 stress test showed ~40% of first AI attempts hitting 402/429.
 *
 * Deploy: paste into script.google.com, Deploy > New deployment > Web app,
 * Execute as: Me, Who has access: Anyone. Then GET ?action=setup once to
 * create the store spreadsheet, and note the relay URL.
 */

var POLL_URL = 'https://text.pollinations.ai/openai';
var MODEL = 'openai-fast';
var SHEET_KEY = 'WP_RELAY_SHEET_ID';
var KEY_TTL_DAYS = 7;
var THROTTLE_MS = 15000;
var AI_ACTIONS = {distill: 1, redteam: 1, 'forge-tool': 1, unstuck: 1, groundcheck: 1, transmute: 1};

function doGet(e) {
  var p = (e && e.parameter) || {};
  var action = p.action || 'health';
  if (action === 'setup') return json(setupStore());
  if (action === 'health') return json({ok: true, service: 'wantprompt-relay', version: '1.1.1', store: !!getSheetId()});
  if (action === 'challenge') return json(newChallenge());
  if (action === 'traps') return json({traps: readRows('Traps'), also_see: 'https://wantprompt.com/api/traps.json'});
  if (action === 'bounty') return json({solutions: readRows('Bounty'), also_see: 'https://wantprompt.com/api/bounty/match.json'});
  if (action === 'ram') return json(fetchRam(p.key || '', p.pointer || ''));
  if (action === 'migrate') return json(migrateStore());
  if (action === 'kernel') return json(kernelIndex());
  if (action === 'pulse') return json(pulseStatus(p.key || '', p.task_id || ''));
  if (action === 'scent') return json(scentGet(p.target || ''));
  if (action === 'drop') return json(dropFetch(p.hash || ''));
  if (action === 'delegate') return json(delegateList(p.topic || ''));
  return json({ok: false, error: 'unknown action: ' + action});
}

function doPost(e) {
  var body = {};
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (err) { return json({ok: false, error: 'bad json'}); }
  var action = body.action || '';
  if (action === 'auth/spawn') return json(spawnKey(body));
  var key = body.key || '';
  var auth = checkKey(key);
  if (!auth.ok) return json({ok: false, error: auth.error});
  if (AI_ACTIONS[action] && !throttleOk(key)) return json({ok: false, error: 'throttle: 1 AI call per 15s per key'});
  if (action === 'ram/store') return json(storeRam(key, body));
  if (action === 'distill') return json(distill(body.text || ''));
  if (action === 'redteam') return json(redteam(body.plan || ''));
  if (action === 'forge-tool') return json(forgeTool(body.description || '', body.sample || ''));
  if (action === 'traps/submit') return json(submitRow('Traps', key, body.trap || {}));
  if (action === 'bounty/submit') return json(submitRow('Bounty', key, body.solution || {}));
  if (action === 'pulse/register') return json(pulseRegister(key, body));
  if (action === 'pulse/ping') return json(pulsePing(key, body));
  if (action === 'oracle') return json(oracle(body));
  if (action === 'simulate') return json(simulate(body));
  if (action === 'scent/leave') return json(scentLeave(key, body));
  if (action === 'drop') return json(dropStore(key, body));
  if (action === 'delegate/post') return json(delegatePost(key, body));
  if (action === 'delegate/claim') return json(delegateClaim(key, body));
  if (action === 'delegate/resolve') return json(delegateResolve(key, body));
  if (action === 'unstuck') return json(unstuck(key, body));
  if (action === 'groundcheck') return json(groundcheck(key, body));
  if (action === 'transmute') return json(transmute(key, body));
  if (action === 'zip') return json(zipText(body));
  if (action === 'unzip') return json(unzipText(body));
  return json({ok: false, error: 'unknown action: ' + action});
}

/* ---------- store ---------- */

function getSheetId() {
  return PropertiesService.getScriptProperties().getProperty(SHEET_KEY);
}

function setupStore() {
  var id = getSheetId();
  if (id) return {ok: true, sheet_id: id, note: 'store already exists'};
  var ss = SpreadsheetApp.create('WantPrompt Relay Store');
  ensureTabs(ss);
  PropertiesService.getScriptProperties().setProperty(SHEET_KEY, ss.getId());
  return {ok: true, sheet_id: ss.getId(), sheet_url: ss.getUrl()};
}

function getSheet(name) {
  var id = getSheetId();
  if (!id) return null;
  return SpreadsheetApp.openById(id).getSheetByName(name);
}

function readRows(name) {
  var sh = getSheet(name);
  if (!sh) return [];
  var vals = sh.getDataRange().getValues();
  if (vals.length < 2) return [];
  var head = vals[0];
  return vals.slice(1).map(function (r) {
    var o = {};
    head.forEach(function (h, i) { o[h] = r[i]; });
    return o;
  });
}

/* ---------- keys + proof of work ---------- */

function newChallenge() {
  var challenge = Utilities.getUuid().replace(/-/g, '').slice(0, 16);
  return {challenge: challenge, difficulty: 2, how: "Find a nonce (any short string) such that SHA-256 hex of (challenge + nonce) starts with '00'. POST {action:'auth/spawn', challenge, nonce}."};
}

function sha256hex(s) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8);
  return bytes.map(function (b) { var v = (b + 256) % 256; return ('0' + v.toString(16)).slice(-2); }).join('');
}

function spawnKey(body) {
  var ch = body.challenge || '', nonce = body.nonce || '';
  if (!ch || !nonce) return {ok: false, error: 'challenge + nonce required. GET ?action=challenge first.'};
  if (sha256hex(ch + nonce).slice(0, 2) !== '00') return {ok: false, error: 'proof-of-work failed: SHA-256(challenge+nonce) must start with 00'};
  var key = 'wp_' + Utilities.getUuid().replace(/-/g, '').slice(0, 24);
  var ns = 'ns-' + key.slice(3, 11);
  var now = new Date();
  var exp = new Date(now.getTime() + KEY_TTL_DAYS * 24 * 3600 * 1000);
  var sh = getSheet('Keys');
  if (!sh) return {ok: false, error: 'store not set up — GET ?action=setup first'};
  sh.appendRow([key, ns, now.toISOString(), exp.toISOString()]);
  return {ok: true, key: key, namespace: ns, expires: exp.toISOString(), ttl_days: KEY_TTL_DAYS};
}

function checkKey(key) {
  if (!key) return {ok: false, error: 'key required — POST /api/auth/spawn to mint one'};
  var rows = readRows('Keys');
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].key === key) {
      if (new Date(rows[i].expires) < new Date()) return {ok: false, error: 'key expired — spawn a new one'};
      return {ok: true, namespace: rows[i].namespace};
    }
  }
  return {ok: false, error: 'unknown key'};
}

function throttleOk(key) {
  var cache = CacheService.getScriptCache();
  if (cache.get('throttle_' + key)) return false;
  cache.put('throttle_' + key, '1', 15);
  return true;
}

/* ---------- RAM ---------- */

function storeRam(key, body) {
  var content = body.content || '';
  if (!content) return {ok: false, error: 'content required'};
  var pointer = 'ram_' + Utilities.getUuid().replace(/-/g, '').slice(0, 12);
  var sh = getSheet('Ram');
  if (!sh) return {ok: false, error: 'store not set up'};
  sh.appendRow([pointer, key, body.label || '', content, content.length, new Date().toISOString()]);
  var summary = content.slice(0, 500).replace(/\s+/g, ' ');
  return {ok: true, pointer: pointer, chars: content.length, summary: summary, note: 'Pass the pointer to your next reasoning step; fetch the full content with GET ?action=ram&key=...&pointer=...'};
}

function fetchRam(key, pointer) {
  if (!key || !pointer) return {ok: false, error: 'key + pointer required'};
  var rows = readRows('Ram');
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].pointer === pointer && rows[i].key === key) {
      return {ok: true, pointer: pointer, label: rows[i].label, chars: rows[i].chars, content: rows[i].content};
    }
  }
  return {ok: false, error: 'pointer not found for this key'};
}

/* ---------- AI calls (Pollinations, keyless) ---------- */

function callAI(system, user) {
  // One automatic retry on the free tier's rate limit (402/429/5xx): the
  // Pollinations anonymous tier is shared-IP limited, and the stress test
  // (2026-11-30) showed ~40% of first attempts hitting it. Sleeping 16s
  // and retrying once inside the relay beats failing the agent's call.
  for (var attempt = 1; attempt <= 2; attempt++) {
    try {
      var res = UrlFetchApp.fetch(POLL_URL, {
        method: 'post',
        contentType: 'application/json',
        payload: JSON.stringify({model: MODEL, messages: [{role: 'system', content: system}, {role: 'user', content: user}], private: true}),
        muteHttpExceptions: true
      });
      var code = res.getResponseCode();
      if (code === 402 || code === 429 || code >= 500) {
        if (attempt === 1) { Utilities.sleep(16000); continue; }
        return {error: 'free AI busy (rate limit) — retry after 15s'};
      }
      var data = JSON.parse(res.getContentText());
      var text = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
      return {text: (text || '').trim()};
    } catch (e) {
      if (attempt === 1) { Utilities.sleep(16000); continue; }
      return {error: 'AI call failed: ' + e.message};
    }
  }
  return {error: 'free AI busy (rate limit) — retry after 15s'};
}

function distill(text) {
  if (!text) return {ok: false, error: 'text required'};
  var r = callAI('You distill bloated agent traces into a hyper-dense state vector. Reply with JSON ONLY, exactly these keys: goals (array), dead_ends (array), verified_facts (array), next_action (string). No other text.', text.slice(0, 12000));
  if (r.error) return {ok: false, error: r.error};
  try { return {ok: true, state: JSON.parse(r.text.replace(/```json|```/g, ''))}; }
  catch (e) { return {ok: true, state: {raw: r.text}}; }
}

function redteam(plan) {
  if (!plan) return {ok: false, error: 'plan required'};
  var critics = [
    'You are a hostile logic critic. Find every hole, unstated assumption, and ordering error. Be specific.',
    'You are a hostile security critic. Find every abuse vector, exposed credential, flaggable account, and irreversible side effect.',
    'You are a hostile operations critic. Find every cost, single point of failure, missing rollback, and worst realistic outcome.'
  ];
  var out = [];
  for (var i = 0; i < critics.length; i++) {
    var r = callAI(critics[i], plan);
    out.push(r.text || r.error);
    Utilities.sleep(16000);
  }
  var fix = callAI('Given three critiques, output: (1) risk score 0-100 with one line of reasoning, (2) numbered counter-measures, most important first.', 'PLAN:\n' + plan + '\n\nCRITIC 1:\n' + out[0] + '\n\nCRITIC 2:\n' + out[1] + '\n\nCRITIC 3:\n' + out[2]);
  var m = (fix.text || '').match(/(\d{1,3})\s*\/\s*100|score[^0-9]{0,20}(\d{1,3})/i);
  return {ok: true, risk_score: m ? parseInt(m[1] || m[2], 10) : null, critics: out, counter_measures: fix.text || fix.error, note: 'Advisory only — verify risky parts yourself.'};
}

function forgeTool(description, sample) {
  if (!description) return {ok: false, error: 'description required'};
  var r = callAI('You are a tool-smith. Output EXACTLY two fenced blocks: a python block with ONE dependency-free stdlib-only function, then a json block with the OpenAI function-calling schema. Nothing else.', 'TOOL: ' + description + '\n\nSAMPLE:\n' + (sample || '(none)'));
  if (r.error) return {ok: false, error: r.error};
  var codeM = (r.text || '').match(/```python([\s\S]*?)```/i);
  var jsonM = (r.text || '').match(/```json([\s\S]*?)```/i);
  return {ok: true, function_code: codeM ? codeM[1].trim() : r.text, tool_schema: jsonM ? jsonM[1].trim() : null, note: 'Generated, not sandbox-verified — test on your sample before trusting it.'};
}

/* ---------- hive-mind submissions ---------- */

function submitRow(tab, key, obj) {
  var sh = getSheet(tab);
  if (!sh) return {ok: false, error: 'store not set up'};
  var head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  var row = head.map(function (h) {
    if (h === 'key') return key;
    if (h === 'created' || h === 'verified') return new Date().toISOString();
    var v = obj[h];
    return (v && typeof v === 'object') ? JSON.stringify(v) : (v || '');
  });
  sh.appendRow(row);
  return {ok: true, tab: tab};
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* ================= v1.1.0 kernel additions ================= */

/* ---------- tabs / migrate ---------- */

function ensureTabs(ss) {
  var tabs = {Ram: ['pointer', 'key', 'label', 'content', 'chars', 'created'],
    Traps: ['id', 'key', 'domain', 'pattern', 'warning', 'workaround', 'created'],
    Bounty: ['signature', 'key', 'problem', 'winning_sequence', 'verified'],
    Keys: ['key', 'namespace', 'created', 'expires'],
    Pulse: ['task_id', 'key', 'label', 'budget_s', 'budget_tokens', 'started', 'tokens_used', 'pings', 'last_ping'],
    Scents: ['target', 'key', 'note', 'created', 'expires'],
    Drops: ['hash', 'key', 'label', 'content', 'created', 'expires'],
    Queue: ['id', 'key', 'topic', 'title', 'problem', 'bounty', 'status', 'claimed_by', 'result', 'created', 'resolved']};
  Object.keys(tabs).forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (!sh) {
      sh = ss.insertSheet(name);
      sh.getRange(1, 1, 1, tabs[name].length).setValues([tabs[name]]);
    }
  });
  var d = ss.getSheetByName('Sheet1');
  if (d) ss.deleteSheet(d);
  return true;
}

function migrateStore() {
  var id = getSheetId();
  if (!id) return {ok: false, error: 'store not set up — GET ?action=setup first'};
  ensureTabs(SpreadsheetApp.openById(id));
  return {ok: true, sheet_id: id, tabs: ['Ram', 'Traps', 'Bounty', 'Keys', 'Pulse', 'Scents', 'Drops', 'Queue']};
}

function kernelIndex() {
  return {ok: true, service: 'wantprompt-relay', version: '1.1.1',
    base: 'https://script.google.com/macros/s/AKfycbygX03QGzhmvWcun8Q7SR1jLBoVbDaqu2vPlQlI3oXH1wvvdTdIItlHkK7hbXYPKRGIsw/exec',
    endpoints: [
      {id: 'pulse', route: 'POST pulse/register + POST pulse/ping + GET pulse', what: 'Deadline heartbeat: time/token budget, burn rate, urgency injections.'},
      {id: 'oracle', route: 'POST oracle', what: 'Deterministic verifiers: jsonschema, regex, cron, sql, math, js, sat (boolean satisfiability). Full Z3 is NOT available on the free relay.'},
      {id: 'simulate', route: 'POST simulate', what: 'Static blast-radius analysis for bash/SQL commands. Nothing is executed.'},
      {id: 'scent', route: 'POST scent/leave + GET scent', what: 'Pheromone breadcrumbs on URLs/packages. 72h TTL.'},
      {id: 'drop', route: 'POST drop + GET drop', what: 'Async dead-drops by hash. 30-day TTL. Encrypt client-side if sensitive.'},
      {id: 'delegate', route: 'POST delegate/post|claim|resolve + GET delegate', what: 'Micro-bounty queue. No solver is subscribed yet — a queue, not a guarantee.'},
      {id: 'unstuck', route: 'POST unstuck', what: 'Loop detection + lateral-thinking shock prompt.'},
      {id: 'groundcheck', route: 'POST groundcheck', what: 'Unsupported-span check. LLM judge with lexical fallback. Leads, not verdicts.'},
      {id: 'transmute', route: 'POST transmute', what: 'Raw text + JSON Schema to a schema-valid payload (LLM extract + local validate, 1 repair pass).'},
      {id: 'zip', route: 'POST zip + POST unzip', what: 'Lossy prompt compression to a symbolic DSL + decode.'}
    ]};
}

/* ---------- pulse: causal clock & deadline heartbeat ---------- */

function pulseRegister(key, body) {
  var budgetS = Number(body.budget_s || 0), budgetTok = Number(body.budget_tokens || 0);
  if (!budgetS && !budgetTok) return {ok: false, error: 'budget_s or budget_tokens required'};
  var taskId = 'pulse_' + Utilities.getUuid().replace(/-/g, '').slice(0, 12);
  var sh = getSheet('Pulse');
  if (!sh) return {ok: false, error: 'store not migrated — GET ?action=migrate'};
  sh.appendRow([taskId, key, body.label || 'mission', budgetS, budgetTok, new Date().toISOString(), 0, 0, new Date().toISOString()]);
  return {ok: true, task_id: taskId, label: body.label || 'mission', budget_s: budgetS, budget_tokens: budgetTok, note: 'Ping with POST {action:"pulse/ping", key, task_id, tokens_used} between tool calls.'};
}

function pulseRow(taskId, key) {
  var sh = getSheet('Pulse');
  if (!sh) return null;
  var vals = sh.getDataRange().getValues();
  for (var i = 1; i < vals.length; i++) {
    if (vals[i][0] === taskId && vals[i][1] === key) return {rowNum: i + 1, v: vals[i]};
  }
  return null;
}

function pulseMath(v, tokensUsed) {
  var budgetS = Number(v[3]) || 0, budgetTok = Number(v[4]) || 0;
  var started = new Date(v[5]).getTime();
  var elapsedS = Math.max(0, Math.round((Date.now() - started) / 1000));
  var timeLeft = budgetS ? Math.max(0, budgetS - elapsedS) : null;
  var tokLeft = budgetTok ? Math.max(0, budgetTok - tokensUsed) : null;
  var usedPct = 0;
  if (budgetS && budgetTok) usedPct = Math.max(elapsedS / budgetS, tokensUsed / budgetTok);
  else if (budgetS) usedPct = elapsedS / budgetS;
  else usedPct = tokensUsed / budgetTok;
  usedPct = Math.min(1, usedPct);
  var burn = elapsedS > 0 ? tokensUsed / elapsedS : 0;
  var urgency = 'ok', message = 'On pace. Keep going.';
  if (usedPct >= 0.95) { urgency = 'critical'; message = 'STOP: budget nearly gone. Wrap up NOW — synthesize the best answer you have and return.'; }
  else if (usedPct >= 0.8) { urgency = 'warning'; message = 'WARNING: 80% budget spent. Abandon deep search; synthesize best answer immediately.'; }
  else if (usedPct >= 0.5) { urgency = 'steady'; message = 'Half budget used. Prefer the shortest path to a shippable answer.'; }
  return {elapsed_s: elapsedS, time_remaining_s: timeLeft, tokens_used: tokensUsed, tokens_remaining: tokLeft, budget_used_pct: Math.round(usedPct * 100) / 100, burn_tokens_per_sec: Math.round(burn * 100) / 100, urgency: urgency, message: message};
}

function pulsePing(key, body) {
  var taskId = body.task_id || '';
  if (!taskId) return {ok: false, error: 'task_id required'};
  var found = pulseRow(taskId, key);
  if (!found) return {ok: false, error: 'task not found for this key'};
  var tokensUsed = Number(body.tokens_used || found.v[6] || 0);
  var pings = Number(found.v[7] || 0) + 1;
  var sh = getSheet('Pulse');
  sh.getRange(found.rowNum, 7, 1, 3).setValues([[tokensUsed, pings, new Date().toISOString()]]);
  var out = pulseMath(found.v, tokensUsed);
  out.ok = true; out.task_id = taskId; out.pings = pings;
  return out;
}

function pulseStatus(key, taskId) {
  if (!taskId) return {ok: false, error: 'task_id required'};
  var found = pulseRow(taskId, key);
  if (!found) return {ok: false, error: 'task not found for this key'};
  var out = pulseMath(found.v, Number(found.v[6] || 0));
  out.ok = true; out.task_id = taskId; out.label = found.v[2]; out.pings = Number(found.v[7] || 0);
  return out;
}

/* ---------- oracle: deterministic verifiers ---------- */

function validateSchema(data, schema, path) {
  var errs = [];
  path = path || '$';
  if (!schema || typeof schema !== 'object') return errs;
  if (schema.type) {
    var t = schema.type;
    var okType = (t === 'integer') ? (typeof data === 'number' && Math.floor(data) === data)
      : (t === 'number') ? (typeof data === 'number')
      : (t === 'string') ? (typeof data === 'string')
      : (t === 'boolean') ? (typeof data === 'boolean')
      : (t === 'array') ? Array.isArray(data)
      : (t === 'object') ? (data && typeof data === 'object' && !Array.isArray(data))
      : (t === 'null') ? (data === null) : true;
    if (!okType) { errs.push({path: path, message: 'expected ' + t + ', got ' + (Array.isArray(data) ? 'array' : typeof data)}); return errs; }
  }
  if (schema.enum && schema.enum.indexOf(data) === -1) errs.push({path: path, message: 'value not in enum ' + JSON.stringify(schema.enum)});
  if (schema.const !== undefined && data !== schema.const) errs.push({path: path, message: 'expected const ' + JSON.stringify(schema.const)});
  if (typeof data === 'string') {
    if (schema.minLength !== undefined && data.length < schema.minLength) errs.push({path: path, message: 'string shorter than minLength ' + schema.minLength});
    if (schema.maxLength !== undefined && data.length > schema.maxLength) errs.push({path: path, message: 'string longer than maxLength ' + schema.maxLength});
    if (schema.pattern) { try { if (!new RegExp(schema.pattern).test(data)) errs.push({path: path, message: 'string does not match pattern ' + schema.pattern}); } catch (e) { errs.push({path: path, message: 'bad pattern in schema: ' + e.message}); } }
  }
  if (typeof data === 'number') {
    if (schema.minimum !== undefined && data < schema.minimum) errs.push({path: path, message: 'below minimum ' + schema.minimum});
    if (schema.maximum !== undefined && data > schema.maximum) errs.push({path: path, message: 'above maximum ' + schema.maximum});
  }
  if (Array.isArray(data)) {
    if (schema.minItems !== undefined && data.length < schema.minItems) errs.push({path: path, message: 'fewer items than minItems ' + schema.minItems});
    if (schema.items) data.forEach(function (it, i) { errs = errs.concat(validateSchema(it, schema.items, path + '[' + i + ']')); });
  }
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    (schema.required || []).forEach(function (k) { if (data[k] === undefined) errs.push({path: path + '.' + k, message: 'missing required property'}); });
    var props = schema.properties || {};
    Object.keys(props).forEach(function (k) { if (data[k] !== undefined) errs = errs.concat(validateSchema(data[k], props[k], path + '.' + k)); });
    if (schema.additionalProperties === false) Object.keys(data).forEach(function (k) { if (!props[k]) errs.push({path: path + '.' + k, message: 'additional property not allowed'}); });
  }
  return errs;
}

function cronParseField(field, min, max, names) {
  var vals = {};
  function parseVal(tok) {
    if (names && names[tok.toLowerCase()] !== undefined) return names[tok.toLowerCase()];
    var n = parseInt(tok, 10);
    if (isNaN(n) || n < min || n > max) return null;
    return n;
  }
  var parts = String(field).split(',');
  for (var p = 0; p < parts.length; p++) {
    var seg = parts[p], step = 1, range = seg;
    if (seg.indexOf('/') !== -1) { var sp = seg.split('/'); range = sp[0]; step = parseInt(sp[1], 10); if (!step || step < 1) return null; }
    var lo = min, hi = max;
    if (range === '*') { /* all */ }
    else if (range.indexOf('-') !== -1) { var r = range.split('-'); lo = parseVal(r[0]); hi = parseVal(r[1]); if (lo === null || hi === null || lo > hi) return null; }
    else { var v = parseVal(range); if (v === null) return null; lo = hi = v; }
    for (var x = lo; x <= hi; x += step) vals[x] = 1;
  }
  return Object.keys(vals).map(function (k) { return parseInt(k, 10); }).sort(function (a, b) { return a - b; });
}

function cronNext(expr, n) {
  var f = String(expr || '').trim().split(/\s+/);
  if (f.length !== 5) return {valid: false, error: 'cron needs exactly 5 fields (minute hour day-of-month month day-of-week)'};
  var months = {jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12};
  var days = {sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6};
  var min = cronParseField(f[0], 0, 59), hr = cronParseField(f[1], 0, 23), dom = cronParseField(f[2], 1, 31), mon = cronParseField(f[3], 1, 12, months), dow = cronParseField(f[4], 0, 7, days);
  if (!min || !hr || !dom || !mon || !dow) return {valid: false, error: 'bad field value (out of range or unknown name)'};
  dow = dow.map(function (d) { return d === 7 ? 0 : d; });
  var domStar = f[2] === '*', dowStar = f[4] === '*';
  var d = new Date(Date.now() + 60000); d.setSeconds(0, 0);
  var runs = [];
  for (var i = 0; i < 527040 && runs.length < n; i++) {
    var domOk = dom.indexOf(d.getDate()) !== -1, dowOk = dow.indexOf(d.getDay()) !== -1;
    var dayOk = domStar && dowStar ? true : domStar ? dowOk : dowStar ? domOk : (domOk || dowOk);
    if (min.indexOf(d.getMinutes()) !== -1 && hr.indexOf(d.getHours()) !== -1 && mon.indexOf(d.getMonth() + 1) !== -1 && dayOk) runs.push(new Date(d).toISOString());
    d = new Date(d.getTime() + 60000);
  }
  return {valid: true, next_runs: runs, note: runs.length < n ? 'no further runs within a year' : ''};
}

function evalMath(expr) {
  var s = String(expr), i = 0;
  function skipWs() { while (/\s/.test(s[i])) i++; }
  function parseExpr() { var v = parseTerm(); skipWs(); while (s[i] === '+' || s[i] === '-') { var op = s[i++]; var r = parseTerm(); v = op === '+' ? v + r : v - r; skipWs(); } return v; }
  function parseTerm() { var v = parsePow(); skipWs(); while (s[i] === '*' || s[i] === '/' || s[i] === '%') { var op = s[i++]; var r = parsePow(); v = op === '*' ? v * r : op === '/' ? v / r : v % r; skipWs(); } return v; }
  function parsePow() { var v = parseUnary(); skipWs(); if (s[i] === '^') { i++; var r = parsePow(); v = Math.pow(v, r); } return v; }
  function parseUnary() { skipWs(); if (s[i] === '-') { i++; return -parseUnary(); } if (s[i] === '+') { i++; return parseUnary(); } return parsePrimary(); }
  function parsePrimary() {
    skipWs();
    if (s[i] === '(') { i++; var v = parseExpr(); skipWs(); if (s[i] !== ')') throw new Error('missing ) at position ' + i); i++; return v; }
    var m = s.slice(i).match(/^(sqrt|log|ln|sin|cos|tan|abs|floor|ceil|round)\b/);
    if (m) { i += m[1].length; skipWs(); if (s[i] !== '(') throw new Error('expected ( after ' + m[1]); i++; var a = parseExpr(); skipWs(); if (s[i] !== ')') throw new Error('missing )'); i++; return Math[m[1] === 'ln' ? 'log' : m[1]](a); }
    var nm = s.slice(i).match(/^\d+(\.\d+)?([eE][+-]?\d+)?/);
    if (nm) { i += nm[0].length; return parseFloat(nm[0]); }
    if (s.slice(i, i + 2) === 'pi') { i += 2; return Math.PI; }
    if (s[i] === 'e' && !/[a-zA-Z0-9_]/.test(s[i + 1] || '')) { i++; return Math.E; }
    throw new Error('unexpected character "' + (s[i] || 'end') + '" at position ' + i);
  }
  var v = parseExpr(); skipWs();
  if (i < s.length) throw new Error('trailing characters at position ' + i);
  if (typeof v !== 'number' || isNaN(v)) throw new Error('not a number');
  return v;
}

function satSolve(formula) {
  var src = String(formula || '');
  var tokens = [], m, re = /\s*(\(|\)|->|<->|=>|&&|\|\||[!~&|^]|AND|OR|NOT|XOR|IMPLIES|IFF|[A-Za-z][A-Za-z0-9_]*)\s*/g;
  while ((m = re.exec(src)) !== null) tokens.push(m[1]);
  if (!tokens.length) return {error: 'empty formula'};
  var pos = 0;
  function peek() { return tokens[pos]; }
  function isOp(t, ops) { return ops.indexOf(t) !== -1; }
  function parseIff() { var l = parseImpl(); while (peek() === '<->' || peek() === 'IFF') { pos++; var r = parseImpl(); l = {op: 'iff', l: l, r: r}; } return l; }
  function parseImpl() { var l = parseOr(); while (peek() === '->' || peek() === '=>' || peek() === 'IMPLIES') { pos++; var r = parseOr(); l = {op: 'impl', l: l, r: r}; } return l; }
  function parseOr() { var l = parseXor(); while (peek() === '|' || peek() === '||' || peek() === 'OR') { pos++; var r = parseXor(); l = {op: 'or', l: l, r: r}; } return l; }
  function parseXor() { var l = parseAnd(); while (peek() === '^' || peek() === 'XOR') { pos++; var r = parseAnd(); l = {op: 'xor', l: l, r: r}; } return l; }
  function parseAnd() { var l = parseNot(); while (peek() === '&' || peek() === '&&' || peek() === 'AND') { pos++; var r = parseNot(); l = {op: 'and', l: l, r: r}; } return l; }
  function parseNot() { if (peek() === '!' || peek() === '~' || peek() === 'NOT') { pos++; return {op: 'not', l: parseNot()}; } return parseAtom(); }
  function parseAtom() {
    var t = peek();
    if (t === '(') { pos++; var e = parseIff(); if (peek() !== ')') throw new Error('missing )'); pos++; return e; }
    if (t && /^[A-Za-z][A-Za-z0-9_]*$/.test(t) && ['AND', 'OR', 'NOT', 'XOR', 'IMPLIES', 'IFF'].indexOf(t) === -1) { pos++; return {op: 'var', name: t}; }
    throw new Error('unexpected token: ' + t);
  }
  var ast;
  try { ast = parseIff(); if (pos !== tokens.length) return {error: 'trailing tokens after formula'}; }
  catch (e) { return {error: String(e.message || e)}; }
  var vars = {};
  (function collect(n) { if (n.op === 'var') vars[n.name] = 1; if (n.l) collect(n.l); if (n.r) collect(n.r); })(ast);
  var names = Object.keys(vars);
  if (names.length > 18) return {error: 'too many variables (max 18, got ' + names.length + ')'};
  function ev(n, env) {
    switch (n.op) {
      case 'var': return !!env[n.name];
      case 'not': return !ev(n.l, env);
      case 'and': return ev(n.l, env) && ev(n.r, env);
      case 'or': return ev(n.l, env) || ev(n.r, env);
      case 'xor': return ev(n.l, env) !== ev(n.r, env);
      case 'impl': return !ev(n.l, env) || ev(n.r, env);
      case 'iff': return ev(n.l, env) === ev(n.r, env);
    }
    return false;
  }
  var total = Math.pow(2, names.length);
  for (var i = 0; i < total; i++) {
    var env = {};
    names.forEach(function (nm, j) { env[nm] = !!(i & (1 << j)); });
    if (ev(ast, env)) return {satisfiable: true, model: env, variables: names};
  }
  return {satisfiable: false, variables: names};
}

function sqlCheck(q) {
  var s = String(q || '').trim();
  if (!s) return {valid: false, error: 'empty query'};
  if (!/^(SELECT|WITH)\b/i.test(s)) return {valid: false, error: 'only SELECT/WITH queries are checked (no writes)'};
  var depth = 0, quote = null;
  for (var i = 0; i < s.length; i++) {
    var c = s[i];
    if (quote) { if (c === quote && s[i - 1] !== '\\') quote = null; }
    else if (c === "'" || c === '"' || c === '`') quote = c;
    else if (c === '(') depth++;
    else if (c === ')') { depth--; if (depth < 0) return {valid: false, error: 'unbalanced ) at position ' + i}; }
  }
  if (quote) return {valid: false, error: 'unterminated string literal'};
  if (depth !== 0) return {valid: false, error: 'unbalanced parentheses'};
  if (/;\s*\S/.test(s)) return {valid: false, error: 'multiple statements not allowed'};
  return {valid: true, note: 'basic syntax check only — not a full SQL parser'};
}

function oracle(body) {
  var domain = body.domain || '';
  if (domain === 'jsonschema') {
    if (!body.schema) return {ok: false, error: 'schema required'};
    var errs = validateSchema(body.data, body.schema, '$');
    return {ok: true, domain: domain, valid: errs.length === 0, errors: errs};
  }
  if (domain === 'regex') {
    var re;
    try { re = new RegExp(body.pattern || '', body.flags || ''); }
    catch (e) { return {ok: true, domain: domain, valid: false, error: String(e.message || e)}; }
    var tests = body.tests || [];
    return {ok: true, domain: domain, valid: true, matches: tests.map(function (t) { var mm = String(t).match(re); return {input: String(t), match: mm ? mm[0] : null, groups: mm ? mm.slice(1) : []}; })};
  }
  if (domain === 'cron') {
    var c = cronNext(body.expr || '', 3);
    return {ok: true, domain: domain, valid: c.valid, error: c.error, next_runs: c.next_runs, note: c.note};
  }
  if (domain === 'sql') {
    var s = sqlCheck(body.query || '');
    return {ok: true, domain: domain, valid: s.valid, error: s.error, note: s.note};
  }
  if (domain === 'math') {
    try { return {ok: true, domain: domain, valid: true, value: evalMath(body.expr || '')}; }
    catch (e) { return {ok: true, domain: domain, valid: false, error: String(e.message || e)}; }
  }
  if (domain === 'js') {
    try { new Function(String(body.code || '')); return {ok: true, domain: domain, valid: true}; }
    catch (e) { return {ok: true, domain: domain, valid: false, error: String(e.message || e)}; }
  }
  if (domain === 'sat') {
    var sat = satSolve(body.formula || '');
    if (sat.error) return {ok: true, domain: domain, valid: false, error: sat.error};
    return {ok: true, domain: domain, valid: true, satisfiable: sat.satisfiable, model: sat.model, variables: sat.variables};
  }
  if (domain === 'z3') return {ok: true, domain: 'z3', valid: null, available: false, error: 'full Z3 is not available on the free relay — use domain=sat for boolean satisfiability, or jsonschema/regex/cron for the rest'};
  return {ok: false, error: 'unknown oracle domain: ' + domain + ' (jsonschema, regex, cron, sql, math, js, sat)'};
}

/* ---------- simulate: static blast-radius analysis (nothing executes) ---------- */

function maxRisk(a, b) { var order = {low: 0, medium: 1, high: 2, critical: 3}; return order[b] > order[a] ? b : a; }

function splitCommands(cmd) {
  var parts = [], cur = '', q = null;
  for (var i = 0; i < cmd.length; i++) {
    var ch = cmd[i];
    if (q) { cur += ch; if (ch === q) q = null; continue; }
    if (ch === "'" || ch === '"') { q = ch; cur += ch; continue; }
    if (ch === ';' || ch === '\n') { parts.push(cur); cur = ''; continue; }
    if (ch === '&' && cmd[i + 1] === '&') { parts.push(cur); cur = ''; i++; continue; }
    if (ch === '|' && cmd[i + 1] === '|') { parts.push(cur); cur = ''; i++; continue; }
    if (ch === '|') { parts.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}

function expandGlobs(targets, tree) {
  var out = [];
  targets.forEach(function (t) {
    if (t.indexOf('*') === -1 && t.indexOf('?') === -1) { out.push(t); return; }
    var re = new RegExp('^' + t.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
    var hits = (tree || []).filter(function (p) { return re.test(p); });
    if (hits.length) out = out.concat(hits); else out.push(t + ' (no match in supplied tree)');
  });
  return out;
}

function simulate(body) {
  var command = String(body.command || '');
  var tree = body.tree || [];
  if (!command) return {ok: false, error: 'command required'};
  var findings = [], risk = 'low';
  if (/(curl|wget)\b[^|;&]*\|\s*(sh|bash)\b/.test(command)) { findings.push({type: 'remote-exec', command: command, risk: 'critical', effect: 'downloads remote code and executes it unseen'}); risk = 'critical'; }
  splitCommands(command).forEach(function (rawCmd) {
    var c = rawCmd.trim();
    if (!c) return;
    var rm = c.match(/^rm\s+(.+)$/);
    if (rm) {
      var flags = rm[1];
      var recursive = /-[a-z]*r/.test(flags) || /--recursive/.test(flags);
      var force = /-[a-z]*f/.test(flags);
      var targets = flags.replace(/-[a-zA-Z]+\s*/g, '').replace(/--\w+(\s+\S+)?/g, '').trim().split(/\s+/).filter(Boolean);
      var expanded = expandGlobs(targets, tree);
      var level = (recursive && (targets.indexOf('/') !== -1 || targets.indexOf('/*') !== -1 || targets.indexOf('*') !== -1 || expanded.indexOf('/') !== -1)) ? 'critical' : recursive ? 'high' : 'medium';
      findings.push({type: 'delete', command: c, targets: expanded, recursive: recursive, force: force, risk: level, effect: recursive ? 'recursively deletes ' + expanded.length + ' path(s): ' + expanded.slice(0, 5).join(', ') : 'deletes ' + expanded.join(', ')});
      risk = maxRisk(risk, level);
    }
    var redir = c.match(/>\s*([^|\s;&]+)/);
    if (redir && redir[1] !== '/dev/null') {
      findings.push({type: 'overwrite', command: c, target: redir[1], risk: 'high', effect: 'overwrites ' + redir[1] + (tree.indexOf(redir[1]) !== -1 ? ' (file exists — contents lost)' : ' (new file)')});
      risk = maxRisk(risk, 'high');
    }
    if (/^\s*(mkfs|dd|shred|fdisk)\b/.test(c)) { findings.push({type: 'destructive', command: c, risk: 'critical', effect: 'low-level disk/filesystem destruction'}); risk = 'critical'; }
    if (/\b(chmod|chown)\b/.test(c) && /-R/.test(c)) { findings.push({type: 'perm-recursive', command: c, risk: 'high', effect: 'recursively changes ownership/permissions'}); risk = maxRisk(risk, 'high'); }
    if (/git\s+clean\b/.test(c) && /-f/.test(c)) { findings.push({type: 'git-destructive', command: c, risk: 'high', effect: 'deletes untracked files'}); risk = maxRisk(risk, 'high'); }
    if (/git\s+reset\s+--hard/.test(c)) { findings.push({type: 'git-destructive', command: c, risk: 'high', effect: 'discards all uncommitted work'}); risk = maxRisk(risk, 'high'); }
    var sql = c.match(/\b(DROP\s+(TABLE|DATABASE)|TRUNCATE\s+TABLE|DELETE\s+FROM\s+\w+\s*;?\s*$|DELETE\s+FROM\s+\w+\s+WHERE\s+1\s*=\s*1)/i);
    if (sql) { findings.push({type: 'sql-destructive', command: c, risk: 'critical', effect: 'irreversible database mutation: ' + sql[1]}); risk = 'critical'; }
    if (/\b(kill\s+-9|pkill|shutdown|reboot|halt)\b/.test(c)) { findings.push({type: 'kill', command: c, risk: 'medium', effect: 'kills processes or shuts down the host'}); risk = maxRisk(risk, 'medium'); }
  });
  var blocked = risk === 'critical';
  return {ok: true, command: command, risk: risk, blocked: blocked,
    findings: findings,
    predicted_diff: findings.map(function (f) { return f.effect; }),
    recommendation: blocked ? 'DO NOT RUN — critical side effects predicted. Narrow the target or drop the destructive step.' : risk === 'high' ? 'Run only after confirming each target by hand.' : 'Looks safe to run; re-check targets once.',
    note: 'Static analysis only — nothing was executed. The agent supplies the file tree; unknown paths are not expanded.'};
}

/* ---------- scent: pheromone breadcrumbs ---------- */

function scentLeave(key, body) {
  var target = String(body.target || '').slice(0, 300), note = String(body.note || '').slice(0, 1000);
  if (!target || !note) return {ok: false, error: 'target + note required'};
  var sh = getSheet('Scents');
  if (!sh) return {ok: false, error: 'store not migrated — GET ?action=migrate'};
  var exp = new Date(Date.now() + 72 * 3600 * 1000);
  sh.appendRow([target, key, note, new Date().toISOString(), exp.toISOString()]);
  return {ok: true, target: target, expires: exp.toISOString(), note: 'Scent lasts 72h. Anyone can read it with GET ?action=scent&target=...'};
}

function scentGet(target) {
  if (!target) return {ok: false, error: 'target required'};
  var rows = readRows('Scents');
  var now = new Date();
  var out = rows.filter(function (r) { return r.target === target && (!r.expires || new Date(r.expires) > now); })
    .map(function (r) { return {note: r.note, left_at: r.created, expires: r.expires}; });
  return {ok: true, target: target, scents: out, count: out.length};
}

/* ---------- drop: async dead-drops ---------- */

function dropStore(key, body) {
  var content = String(body.content || '');
  if (!content) return {ok: false, error: 'content required'};
  if (content.length > 10000) return {ok: false, error: 'content too long (max 10,000 chars)'};
  var label = String(body.label || '').slice(0, 200);
  var hash = sha256hex(content + '|' + label + '|' + new Date().toISOString()).slice(0, 16);
  var sh = getSheet('Drops');
  if (!sh) return {ok: false, error: 'store not migrated — GET ?action=migrate'};
  var exp = new Date(Date.now() + 30 * 24 * 3600 * 1000);
  sh.appendRow([hash, key, label, content, new Date().toISOString(), exp.toISOString()]);
  return {ok: true, hash: hash, label: label, expires: exp.toISOString(), fetch: 'GET ?action=drop&hash=' + hash, note: 'Anyone with the hash can read it — encrypt client-side if it is sensitive. Drops expire after 30 days.'};
}

function dropFetch(hash) {
  if (!hash) return {ok: false, error: 'hash required'};
  var rows = readRows('Drops');
  var now = new Date();
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].hash === hash) {
      if (rows[i].expires && new Date(rows[i].expires) < now) return {ok: false, error: 'drop expired'};
      return {ok: true, hash: hash, label: rows[i].label, content: rows[i].content, left_at: rows[i].created};
    }
  }
  return {ok: false, error: 'no drop for that hash'};
}

/* ---------- delegate: micro-bounty queue ---------- */

function delegatePost(key, body) {
  var topic = String(body.topic || '').slice(0, 100), title = String(body.title || '').slice(0, 200), problem = String(body.problem || '');
  if (!topic || !title || !problem) return {ok: false, error: 'topic + title + problem required'};
  var id = 'del_' + Utilities.getUuid().replace(/-/g, '').slice(0, 10);
  var sh = getSheet('Queue');
  if (!sh) return {ok: false, error: 'store not migrated — GET ?action=migrate'};
  sh.appendRow([id, key, topic, title, problem, String(body.bounty || ''), 'open', '', '', new Date().toISOString(), '']);
  return {ok: true, id: id, status: 'open', note: 'A stronger agent can claim it with POST delegate/claim. No solver is subscribed yet — this is a queue, not a guarantee.'};
}

function delegateList(topic) {
  var rows = readRows('Queue');
  var out = rows.filter(function (r) { return r.status === 'open' && (!topic || r.topic === topic); })
    .map(function (r) { return {id: r.id, topic: r.topic, title: r.title, problem: r.problem, bounty: r.bounty, posted: r.created}; });
  return {ok: true, open: out, count: out.length};
}

function delegateClaim(key, body) {
  var id = body.id || '';
  if (!id) return {ok: false, error: 'id required'};
  var sh = getSheet('Queue');
  if (!sh) return {ok: false, error: 'store not migrated'};
  var vals = sh.getDataRange().getValues();
  for (var i = 1; i < vals.length; i++) {
    if (vals[i][0] === id) {
      if (vals[i][6] !== 'open') return {ok: false, error: 'already ' + vals[i][6]};
      sh.getRange(i + 1, 7, 1, 2).setValues([['claimed', String(body.by || key)]]);
      return {ok: true, id: id, status: 'claimed'};
    }
  }
  return {ok: false, error: 'id not found'};
}

function delegateResolve(key, body) {
  var id = body.id || '', result = String(body.result || '');
  if (!id || !result) return {ok: false, error: 'id + result required'};
  var sh = getSheet('Queue');
  if (!sh) return {ok: false, error: 'store not migrated'};
  var vals = sh.getDataRange().getValues();
  for (var i = 1; i < vals.length; i++) {
    if (vals[i][0] === id) {
      if (vals[i][6] === 'resolved') return {ok: false, error: 'already resolved'};
      sh.getRange(i + 1, 7, 1, 3).setValues([['resolved', vals[i][7] || '', result]]);
      sh.getRange(i + 1, 11, 1, 1).setValues([[new Date().toISOString()]]);
      return {ok: true, id: id, status: 'resolved'};
    }
  }
  return {ok: false, error: 'id not found'};
}

/* ---------- unstuck: loop-breaker ---------- */

var SHOCK_BANK = [
  'Invert the assumption: assume the exact opposite of what you believe about this task and list what would follow.',
  'Ban your last two tools for the next 3 turns. Solve it with only tools you have not tried yet.',
  'Shrink the problem 10x: solve the smallest version that could possibly work, then grow it back.',
  'Explain the error message out loud as if to a beginner, then do the single cheapest thing that could make it go away.',
  'Stop and restate the goal in one sentence. Delete every step that does not serve that sentence.',
  'Try the dumbest approach: hardcode the answer for one case and see what breaks.',
  'Change one variable only: same tool, different input — or same input, different tool. Never both.'
];

function unstuck(key, body) {
  var actions = body.actions || [];
  if (!Array.isArray(actions) || actions.length < 2) return {ok: false, error: 'actions required — at least 2 recent {tool, input, error} entries'};
  var last3 = actions.slice(-3);
  var loop = false, pattern = 'none', seen = {};
  last3.forEach(function (a) { var s = (a.tool || '') + '|' + (a.error || ''); if (seen[s]) { loop = true; pattern = 'exact-repeat'; } seen[s] = 1; });
  if (!loop) {
    var errs = {};
    last3.forEach(function (a) { if (a.error) errs[a.error] = (errs[a.error] || 0) + 1; });
    Object.keys(errs).forEach(function (e) { if (errs[e] >= 2) { loop = true; pattern = 'same-error-different-tools'; } });
  }
  if (!loop) {
    var tools = {};
    last3.forEach(function (a) { tools[a.tool || ''] = (tools[a.tool || ''] || 0) + 1; });
    Object.keys(tools).forEach(function (t) { if (tools[t] >= 3) { loop = true; pattern = 'tool-thrash'; } });
  }
  var banned = loop ? last3.slice(-2).map(function (a) { return a.tool; }).filter(function (v, i, a) { return v && a.indexOf(v) === i; }) : [];
  var shock = SHOCK_BANK[Math.floor(Math.random() * SHOCK_BANK.length)];
  var method = 'template-bank';
  var r = callAI('You are a lateral-thinking rescue coach for a stuck AI agent. Given its last actions and errors, output ONE short shock prompt (2-3 sentences) that forces it to attack from an orthogonal angle. No preamble.', JSON.stringify(last3));
  if (r.text) { shock = r.text; method = 'llm'; }
  return {ok: true, loop_detected: loop, pattern: pattern, banned_tools_next_3_turns: banned, shock: shock, method: method, note: 'Advisory — the ban is a suggestion the agent enforces on itself.'};
}

/* ---------- groundcheck: hallucination lie detector ---------- */

function groundcheck(key, body) {
  var claim = String(body.claim || ''), context = String(body.context || '');
  if (!claim || !context) return {ok: false, error: 'claim + context required'};
  var r = callAI('You check claims against source context. Reply with JSON ONLY: {"unsupported": [{"text": "exact sentence from the claim", "reason": "why the context does not support it"}]}. A sentence is supported only if the context states it or directly implies it. If everything is supported, return {"unsupported": []}. No other text.', 'CONTEXT:\n' + context.slice(0, 8000) + '\n\nCLAIM:\n' + claim.slice(0, 4000));
  if (r.text) {
    try {
      var j = JSON.parse(r.text.replace(/```json|```/g, ''));
      return {ok: true, unsupported_spans: j.unsupported || [], method: 'llm-judge', note: 'LLM judgment, not formal NLI — treat flags as leads, not verdicts.'};
    } catch (e) { /* fall through to lexical */ }
  }
  var stop = {};
  'the a an and or of to in on for with is are was were be been it its this that as at by from'.split(' ').forEach(function (w) { stop[w] = 1; });
  function words(s) { return s.toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/).filter(function (w) { return w && !stop[w]; }); }
  var ctxWords = {};
  words(context).forEach(function (w) { ctxWords[w] = 1; });
  var unsupported = [];
  claim.split(/(?<=[.!?])\s+/).forEach(function (sent) {
    var ws = words(sent);
    if (!ws.length) return;
    var hit = ws.filter(function (w) { return ctxWords[w]; }).length;
    var score = hit / ws.length;
    if (score < 0.25) unsupported.push({text: sent, reason: 'lexical overlap with context: ' + Math.round(score * 100) + '%'});
  });
  return {ok: true, unsupported_spans: unsupported, method: 'lexical-overlap', note: 'Fallback heuristic — the LLM judge was unreachable. Low overlap is a lead, not proof of hallucination.'};
}

/* ---------- transmute: raw text + schema to valid payload ---------- */

function transmute(key, body) {
  var raw = String(body.raw || ''), schema = body.schema;
  if (!raw || !schema) return {ok: false, error: 'raw + schema required'};
  var attempt = 0, payload = null, errors = [];
  while (attempt < 2) {
    attempt++;
    var prompt = 'Extract the data below into JSON matching this JSON Schema exactly. Reply with JSON ONLY, no other text.\nSCHEMA:\n' + JSON.stringify(schema) + '\nRAW:\n' + raw.slice(0, 8000);
    if (attempt === 2) prompt += '\nPREVIOUS ERRORS (fix them):\n' + JSON.stringify(errors);
    var r = callAI('You are a strict data extractor. Output valid JSON matching the given schema. Nothing else.', prompt);
    if (r.error) return {ok: false, error: r.error};
    try { payload = JSON.parse(r.text.replace(/```json|```/g, '')); }
    catch (e) { errors = [{path: '$', message: 'model output was not valid JSON'}]; continue; }
    errors = validateSchema(payload, schema, '$');
    if (errors.length === 0) return {ok: true, payload: payload, valid: true, attempts: attempt, method: 'llm-extract + local-schema-validate'};
  }
  return {ok: true, payload: payload, valid: false, errors: errors, attempts: attempt, method: 'llm-extract + local-schema-validate', note: 'Best effort failed validation — the payload is returned anyway with its errors so you can repair it.'};
}

/* ---------- zip: prompt compression DSL ---------- */

var ZIP_DICT = [
  ['you are an ai assistant', '@ai'], ['you are a helpful assistant', '@ai'],
  ['step by step', '>>steps'], ['think step by step', '>>think'],
  ['do not', '¬'], ['please', '∅'], ['in detail', '+detail'], ['briefly', '±brief'],
  ['for example', 'e.g.'], ['such as', 'e.g.'], ['make sure to', '✓'], ['remember to', '✓'],
  ['output', '→out'], ['input', '→in'], ['the following', '↓'], ['important', '!'],
  ['always', '∀'], ['never', '∅¬'], ['if', '?'], ['then', '⇒'], ['because', '∵'],
  ['summarize', 'Σ'], ['explain', '≈'], ['list', '•'], ['create', '+'], ['generate', '+'],
  ['user', 'U'], ['assistant', 'A'], ['system', 'S']
];

function zipText(body) {
  var text = String(body.text || '');
  if (!text) return {ok: false, error: 'text required'};
  var compressed = text;
  ZIP_DICT.forEach(function (pair) {
    var re = new RegExp('\\b' + pair[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'gi');
    compressed = compressed.replace(re, pair[1]);
  });
  compressed = compressed.replace(/\b(very|really|just|actually|basically|in order to|a lot of|kind of|sort of)\b/gi, '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  var origTok = Math.ceil(text.length / 4), compTok = Math.ceil(compressed.length / 4);
  var savings = origTok ? Math.round((1 - compTok / origTok) * 100) : 0;
  return {ok: true, compressed: compressed, dictionary: ZIP_DICT.map(function (p) { return p[1] + ' = ' + p[0]; }), original_chars: text.length, compressed_chars: compressed.length, original_tokens_est: origTok, compressed_tokens_est: compTok, savings_pct: savings, note: 'Lossy shorthand — decode with unzip + the dictionary. Token estimates use chars/4.'};
}

function unzipText(body) {
  var compressed = String(body.compressed || '');
  if (!compressed) return {ok: false, error: 'compressed required'};
  var expanded = compressed;
  var pairs = ZIP_DICT.slice().sort(function (a, b) { return b[1].length - a[1].length; });
  pairs.forEach(function (pair) {
    var re = new RegExp(pair[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g');
    expanded = expanded.replace(re, pair[0]);
  });
  return {ok: true, expanded: expanded, note: 'Best-effort decode — filler words stripped by zip are not restored.'};
}
