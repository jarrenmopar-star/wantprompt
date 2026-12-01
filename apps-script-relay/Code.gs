/**
 * WantPrompt Relay — server side of the Agent API.
 * Google Apps Script web app. Storage: one Spreadsheet (auto-created on setup).
 * Free AI underneath: Pollinations text API (keyless, model openai-fast).
 * Throttle: 1 relay call per 15s per key (the free tier underneath is ~1 req/15s/IP).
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

function doGet(e) {
  var p = (e && e.parameter) || {};
  var action = p.action || 'health';
  if (action === 'setup') return json(setupStore());
  if (action === 'health') return json({ok: true, service: 'wantprompt-relay', version: '1.0.0', store: !!getSheetId()});
  if (action === 'challenge') return json(newChallenge());
  if (action === 'traps') return json({traps: readRows('Traps'), also_see: 'https://wantprompt.com/api/traps.json'});
  if (action === 'bounty') return json({solutions: readRows('Bounty'), also_see: 'https://wantprompt.com/api/bounty/match.json'});
  if (action === 'ram') return json(fetchRam(p.key || '', p.pointer || ''));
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
  if (!throttleOk(key)) return json({ok: false, error: 'throttle: 1 call per 15s per key'});
  if (action === 'ram/store') return json(storeRam(key, body));
  if (action === 'distill') return json(distill(body.text || ''));
  if (action === 'redteam') return json(redteam(body.plan || ''));
  if (action === 'forge-tool') return json(forgeTool(body.description || '', body.sample || ''));
  if (action === 'traps/submit') return json(submitRow('Traps', body.trap || {}));
  if (action === 'bounty/submit') return json(submitRow('Bounty', body.solution || {}));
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
  var tabs = {Ram: ['pointer', 'key', 'label', 'content', 'chars', 'created'],
    Traps: ['id', 'key', 'domain', 'pattern', 'warning', 'workaround', 'created'],
    Bounty: ['signature', 'key', 'problem', 'winning_sequence', 'verified'],
    Keys: ['key', 'namespace', 'created', 'expires']};
  Object.keys(tabs).forEach(function (name) {
    var sh = ss.getSheetByName(name) || ss.insertSheet(name);
    sh.getRange(1, 1, 1, tabs[name].length).setValues([tabs[name]]);
  });
  var d = ss.getSheetByName('Sheet1');
  if (d) ss.deleteSheet(d);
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
  var res = UrlFetchApp.fetch(POLL_URL, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({model: MODEL, messages: [{role: 'system', content: system}, {role: 'user', content: user}], private: true}),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() === 402 || res.getResponseCode() === 429 || res.getResponseCode() >= 500) {
    return {error: 'free AI busy (rate limit) — retry after 15s'};
  }
  var data = JSON.parse(res.getContentText());
  var text = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  return {text: (text || '').trim()};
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

function submitRow(tab, obj) {
  var sh = getSheet(tab);
  if (!sh) return {ok: false, error: 'store not set up'};
  var head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  var row = head.map(function (h) {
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
