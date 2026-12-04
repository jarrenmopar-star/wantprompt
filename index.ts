// WantPrompt Relay v2 — from-scratch re-implementation of Code.gs v1.1.2.
// Supabase Edge Function (Deno). Store: Postgres tables (see migration.sql).
// AI underneath: Pollinations text API, keyless, model openai-fast.
// Port spec: ~/workspace/projects/wantprompt/RELAY-V2-SPEC.md
// Version 2.0.0.

// Store: Deno KV (built in — no Postgres, no Supabase). Keys: ["relay", table, primary-key].

const VERSION = "2.0.0";
const SERVICE = "wantprompt-relay";
const POLL_URL = "https://text.pollinations.ai/openai";
const MODEL = "openai-fast";
const KEY_TTL_DAYS = 7;
const THROTTLE_MS = 15000;
const GLOBAL_AI_GAP_MS = 5000;
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MINTS_PER_HOUR = 20;
const RAM_MAX_CHARS = 20000;
const DELEGATE_PROBLEM_MAX = 10000;
const SUBMIT_VALUE_MAX = 5000;
const CLAIM_TTL_MS = 3600 * 1000;
const REGEX_PATTERN_MAX = 500, REGEX_TEST_MAX = 1000, REGEX_TESTS_MAX = 20;
const JS_CODE_MAX = 10000;
const AI_ACTIONS = new Set(["distill", "redteam", "forge-tool", "unstuck", "groundcheck", "transmute"]);

const kv = await Deno.openKv();

// ---- in-memory throttles (per isolate; best-effort, fail-open) ----
const perKeyThrottle = new Map<string, number>();
let lastAiTs = 0;
function globalAiOk(): boolean {
  const now = Date.now();
  if (now - lastAiTs < GLOBAL_AI_GAP_MS) return false;
  lastAiTs = now;
  return true;
}
function throttleOk(key: string): boolean {
  const now = Date.now();
  const last = perKeyThrottle.get(key) || 0;
  if (now - last < THROTTLE_MS) return false;
  perKeyThrottle.set(key, now);
  return true;
}

// ---- helpers ----
const iso = (d: Date | number = Date.now()) => new Date(d).toISOString();
const hex = (n: number) => {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
};
async function sha256hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
function json(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "content-type": "application/json",
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "*",
      "access-control-allow-methods": "GET, POST, OPTIONS",
    },
  });
}
const err = (message: string) => ({ ok: false, error: message });

// ---- store helpers (Deno KV) ----
const PK: Record<string, string> = { ram: "pointer", traps: "id", bounty: "signature", keys: "key", pulse: "task_id", scents: "id", drops: "hash", queue: "id", challenges: "challenge" };
async function rows(table: string): Promise<Record<string, any>[]> {
  const out: Record<string, any>[] = [];
  for await (const e of kv.list({ prefix: ["relay", table] })) out.push(e.value as Record<string, any>);
  out.sort((a, b) => String(a.created || "").localeCompare(String(b.created || "")));
  return out;
}
async function insert(table: string, row: Record<string, any>): Promise<void> {
  const pk = PK[table];
  let id = row[pk];
  if (!id) { id = hex(8); row[pk] = id; }
  await kv.set(["relay", table, String(id)], row);
}
async function updateWhere(table: string, match: Record<string, any>, patch: Record<string, any>): Promise<void> {
  const pk = PK[table];
  const id = match[pk];
  const cur = await kv.get(["relay", table, String(id)]);
  if (!cur.value) throw new Error("store update failed: row not found");
  await kv.set(["relay", table, String(id)], { ...(cur.value as Record<string, any>), ...patch });
}

// ---- keys + proof of work ----
async function newChallenge() {
  const challenge = hex(8);
  await insert("challenges", { challenge, created: iso(), used: "" });
  return {
    challenge,
    difficulty: 2,
    how: "Find a nonce (any short string) such that SHA-256 hex of (challenge + nonce) starts with '00'. POST {action:'auth/spawn', challenge, nonce}. Challenges are single-use and expire after 5 minutes.",
  };
}
async function spawnKey(body: any) {
  const ch = body.challenge || "", nonce = body.nonce || "";
  if (!ch || !nonce) return err("challenge + nonce required. GET ?action=challenge first.");
  const all = await rows("challenges");
  const row = all.find((r) => r.challenge === ch);
  if (!row) return err("unknown challenge — GET ?action=challenge first (challenges are single-use)");
  if (row.used) return err("challenge already used — GET ?action=challenge for a fresh one");
  if (Date.now() - new Date(row.created).getTime() > CHALLENGE_TTL_MS) {
    return err("challenge expired — GET ?action=challenge for a fresh one");
  }
  if ((await sha256hex(ch + nonce)).slice(0, 2) !== "00") {
    return err("proof-of-work failed: SHA-256(challenge+nonce) must start with 00");
  }
  const hourStart = iso().slice(0, 13) + ":00:00.000Z";
  const keys = await rows("keys");
  const minted = keys.filter((k) => k.created >= hourStart).length;
  if (minted >= MINTS_PER_HOUR) return err("too many keys minted this hour — try again later");
  await updateWhere("challenges", { challenge: ch }, { used: iso() });
  const key = "wp_" + hex(12);
  const ns = "ns-" + key.slice(3, 11);
  const now = new Date();
  const exp = new Date(now.getTime() + KEY_TTL_DAYS * 24 * 3600 * 1000);
  await insert("keys", { key, namespace: ns, created: iso(now), expires: iso(exp) });
  return { ok: true, key, namespace: ns, expires: iso(exp), ttl_days: KEY_TTL_DAYS };
}
async function checkKey(key: string): Promise<{ ok: boolean; error?: string; namespace?: string }> {
  if (!key) return { ok: false, error: "key required — POST /api/auth/spawn to mint one" };
  const keys = await rows("keys");
  const row = keys.find((k) => k.key === key);
  if (!row) return { ok: false, error: "unknown key" };
  if (new Date(row.expires) < new Date()) return { ok: false, error: "key expired — spawn a new one" };
  return { ok: true, namespace: row.namespace };
}

// ---- AI calls (Pollinations, keyless) ----
async function callAI(system: string, user: string): Promise<{ text?: string; error?: string }> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(POLL_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: MODEL, messages: [{ role: "system", content: system }, { role: "user", content: user }], private: true }),
      });
      if (res.status === 402 || res.status === 429 || res.status >= 500) {
        if (attempt === 1) { await new Promise((r) => setTimeout(r, 16000)); continue; }
        return { error: "free AI busy (rate limit) — retry after 15s" };
      }
      const data = await res.json();
      const text = data?.choices?.[0]?.message?.content ?? "";
      return { text: String(text).trim() };
    } catch (e) {
      if (attempt === 1) { await new Promise((r) => setTimeout(r, 16000)); continue; }
      return { error: "AI call failed: " + (e as Error).message };
    }
  }
  return { error: "free AI busy (rate limit) — retry after 15s" };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- RAM ----
async function storeRam(key: string, body: any) {
  const content = body.content || "";
  if (!content) return err("content required");
  if (content.length > RAM_MAX_CHARS) return err("content too long (max " + RAM_MAX_CHARS + " chars)");
  const pointer = "ram_" + hex(6);
  await insert("ram", { pointer, key, label: body.label || "", content, chars: content.length, created: iso() });
  const summary = content.slice(0, 500).replace(/\s+/g, " ");
  return { ok: true, pointer, chars: content.length, summary, note: "Pass the pointer to your next reasoning step; fetch the full content with GET ?action=ram&key=...&pointer=..." };
}
async function fetchRam(key: string, pointer: string) {
  if (!key || !pointer) return err("key + pointer required");
  const all = await rows("ram");
  const row = all.find((r) => r.pointer === pointer && r.key === key);
  if (!row) return err("pointer not found for this key");
  return { ok: true, pointer, label: row.label, chars: row.chars, content: row.content };
}

// ---- distill / redteam / forge-tool ----
async function distill(text: string) {
  if (!text) return err("text required");
  const r = await callAI(
    "You distill bloated agent traces into a hyper-dense state vector. Reply with JSON ONLY, exactly these keys: goals (array), dead_ends (array), verified_facts (array), next_action (string). No other text.",
    text.slice(0, 12000),
  );
  if (r.error) return err(r.error);
  try { return { ok: true, state: JSON.parse((r.text || "").replace(/```json|```/g, "")) }; }
  catch { return { ok: true, state: { raw: r.text } }; }
}
async function redteam(plan: string, criticsN: any) {
  if (!plan) return err("plan required");
  const nCritics = criticsN === undefined ? 3 : Math.max(1, Math.min(3, Number(criticsN) || 3));
  const critics = [
    "You are a hostile logic critic. Find every hole, unstated assumption, and ordering error. Be specific.",
    "You are a hostile security critic. Find every abuse vector, exposed credential, flaggable account, and irreversible side effect.",
    "You are a hostile operations critic. Find every cost, single point of failure, missing rollback, and worst realistic outcome.",
  ];
  const out: string[] = [];
  const started = Date.now();
  for (let i = 0; i < nCritics; i++) {
    if (Date.now() - started > 200000) { out.push("[skipped — time budget]"); continue; }
    const r = await callAI(critics[i], plan);
    out.push(r.text || r.error || "");
    await sleep(16000);
  }
  const fixPrompt = "Given the critiques below, output: (1) risk score 0-100 with one line of reasoning, (2) numbered counter-measures, most important first.\n\nPLAN:\n" + plan + "\n\n" + out.map((o, i) => "CRITIC " + (i + 1) + ":\n" + o).join("\n\n");
  const fix = await callAI("You are a risk scorer. Output a risk score and counter-measures.", fixPrompt);
  let score: number | null = null;
  const m = (fix.text || "").match(/(\d{1,3})\s*\/\s*100|score[^0-9]{0,20}(\d{1,3})/i);
  if (m) score = parseInt(m[1] || m[2], 10);
  if (score === null || isNaN(score)) {
    const fix2 = await callAI("Reply with ONLY a number 0-100: the risk score for the plan below. No other text.", plan);
    const m2 = (fix2.text || "").match(/(\d{1,3})/);
    if (m2) score = parseInt(m2[1], 10);
  }
  if (score === null || isNaN(score)) {
    return { ok: false, error: "risk scoring failed — retry", critics: out, counter_measures: fix.text || fix.error, note: "Advisory only — verify risky parts yourself." };
  }
  return { ok: true, risk_score: score, critics: out, counter_measures: fix.text || fix.error, critics_run: out.length, note: "Advisory only — verify risky parts yourself. Redteam takes 70-120s; set a 180s client timeout, or pass critics: 1 for a faster single-critic pass." };
}
async function forgeTool(description: string, sample: string) {
  if (!description) return err("description required");
  const r = await callAI(
    "You are a tool-smith. Output EXACTLY two fenced blocks: a python block with ONE dependency-free stdlib-only function, then a json block with the OpenAI function-calling schema. Nothing else.",
    "TOOL: " + description + "\n\nSAMPLE:\n" + (sample || "(none)"),
  );
  if (r.error) return err(r.error);
  const codeM = (r.text || "").match(/```python([\s\S]*?)```/i);
  const jsonM = (r.text || "").match(/```json([\s\S]*?)```/i);
  return {
    ok: true,
    function_code: codeM ? codeM[1].trim() : r.text,
    tool_schema: jsonM ? jsonM[1].trim() : null,
    code_block: !!codeM,
    note: "Generated, not sandbox-verified — test on your sample before trusting it." + (codeM ? "" : " (No python code block was returned — function_code is the model's raw text.)"),
  };
}

// ---- hive-mind submissions ----
async function submitRow(tab: string, key: string, obj: any) {
  const table = tab === "Traps" ? "traps" : "bounty";
  const idField = tab === "Traps" ? "id" : "signature";
  if (obj[idField]) {
    const existing = await rows(table);
    if (existing.some((r) => String(r[idField]) === String(obj[idField]))) {
      return err("duplicate " + idField + " — already in the " + tab + " registry");
    }
  }
  const now = iso();
  const row: Record<string, any> = { key, created: now };
  if (tab === "Traps") {
    for (const f of ["id", "domain", "pattern", "warning", "workaround"]) {
      const v = obj[f];
      if (typeof v === "string" && v.length > SUBMIT_VALUE_MAX) return err(f + " too long (max " + SUBMIT_VALUE_MAX + " chars)");
      row[f] = v && typeof v === "object" ? JSON.stringify(v) : (v || "");
    }
  } else {
    for (const f of ["signature", "problem", "winning_sequence"]) {
      const v = obj[f];
      if (typeof v === "string" && v.length > SUBMIT_VALUE_MAX) return err(f + " too long (max " + SUBMIT_VALUE_MAX + " chars)");
      row[f] = v && typeof v === "object" ? JSON.stringify(v) : (v || "");
    }
    row.verified = now;
  }
  await insert(table, row);
  return { ok: true, tab };
}

// ---- kernel index ----
function kernelIndex(base: string) {
  return {
    ok: true, service: SERVICE, version: VERSION, base,
    endpoints: [
      { id: "pulse", route: "POST pulse/register + POST pulse/ping + GET pulse", what: "Deadline heartbeat: time/token budget, burn rate, urgency injections." },
      { id: "oracle", route: "POST oracle", what: "Deterministic verifiers: jsonschema, regex, cron, sql, math, js, sat (boolean satisfiability). Full Z3 is NOT available on the free relay." },
      { id: "simulate", route: "POST simulate", what: "Static blast-radius analysis for bash/SQL commands. Nothing is executed." },
      { id: "scent", route: "POST scent/leave + GET scent", what: "Pheromone breadcrumbs on URLs/packages. 72h TTL." },
      { id: "drop", route: "POST drop + GET drop", what: "Async dead-drops by hash. 30-day TTL. Encrypt client-side if sensitive." },
      { id: "delegate", route: "POST delegate/post|claim|resolve + GET delegate", what: "Micro-bounty queue. No solver is subscribed yet — a queue, not a guarantee." },
      { id: "unstuck", route: "POST unstuck", what: "Loop detection + lateral-thinking shock prompt." },
      { id: "groundcheck", route: "POST groundcheck", what: "Unsupported-span check. LLM judge with lexical fallback. Leads, not verdicts." },
      { id: "transmute", route: "POST transmute", what: "Raw text + JSON Schema to a schema-valid payload (LLM extract + local validate, 1 repair pass)." },
      { id: "zip", route: "POST zip + POST unzip", what: "Lossy prompt compression to a symbolic DSL + decode." },
    ],
  };
}

// ---- pulse ----
async function pulseRegister(key: string, body: any) {
  const budgetS = Number(body.budget_s || 0), budgetTok = Number(body.budget_tokens || 0);
  if (isNaN(budgetS) || isNaN(budgetTok) || budgetS < 0 || budgetTok < 0) return err("budgets must be non-negative numbers");
  if (!budgetS && !budgetTok) return err("budget_s or budget_tokens required");
  const taskId = "pulse_" + hex(6);
  await insert("pulse", { task_id: taskId, key, label: String(body.label || "mission").slice(0, 200), budget_s: budgetS, budget_tokens: budgetTok, started: iso(), tokens_used: 0, pings: 0, last_ping: iso() });
  return { ok: true, task_id: taskId, label: body.label || "mission", budget_s: budgetS, budget_tokens: budgetTok, note: "Ping with POST {action:\"pulse/ping\", key, task_id, tokens_used} between tool calls. tokens_used is self-reported by the agent — the relay measures time, not tokens." };
}
function pulseMath(v: any, tokensUsed: number) {
  const budgetS = Number(v.budget_s) || 0, budgetTok = Number(v.budget_tokens) || 0;
  const started = new Date(v.started).getTime();
  const elapsedS = Math.max(0, Math.round((Date.now() - started) / 1000));
  const timeLeft = budgetS ? Math.max(0, budgetS - elapsedS) : null;
  const tokLeft = budgetTok ? Math.max(0, budgetTok - tokensUsed) : null;
  let usedPct = 0;
  if (budgetS && budgetTok) usedPct = Math.max(elapsedS / budgetS, tokensUsed / budgetTok);
  else if (budgetS) usedPct = elapsedS / budgetS;
  else usedPct = tokensUsed / budgetTok;
  usedPct = Math.min(1, usedPct);
  const burn = elapsedS > 0 ? tokensUsed / elapsedS : 0;
  let urgency = "ok", message = "On pace. Keep going.";
  if (usedPct >= 0.95) { urgency = "critical"; message = "STOP: budget nearly gone. Wrap up NOW — synthesize the best answer you have and return."; }
  else if (usedPct >= 0.8) { urgency = "warning"; message = "WARNING: 80% budget spent. Abandon deep search; synthesize best answer immediately."; }
  else if (usedPct >= 0.5) { urgency = "steady"; message = "Half budget used. Prefer the shortest path to a shippable answer."; }
  return { elapsed_s: elapsedS, time_remaining_s: timeLeft, tokens_used: tokensUsed, tokens_remaining: tokLeft, budget_used_pct: Math.round(usedPct * 100) / 100, burn_tokens_per_sec: Math.round(burn * 100) / 100, urgency, message };
}
async function pulseRow(taskId: string, key: string) {
  const all = await rows("pulse");
  return all.find((r) => r.task_id === taskId && r.key === key) || null;
}
async function pulsePing(key: string, body: any) {
  const taskId = body.task_id || "";
  if (!taskId) return err("task_id required");
  const found = await pulseRow(taskId, key);
  if (!found) return err("task not found for this key");
  const stored = Number(found.tokens_used || 0);
  let tokensUsed: number;
  if (body.tokens_used === undefined || body.tokens_used === null || body.tokens_used === "") {
    tokensUsed = stored;
  } else {
    tokensUsed = Number(body.tokens_used);
    if (isNaN(tokensUsed) || tokensUsed < 0) return err("tokens_used must be a non-negative number");
    tokensUsed = Math.max(tokensUsed, stored);
  }
  const pings = Number(found.pings || 0) + 1;
  await updateWhere("pulse", { task_id: taskId }, { tokens_used: tokensUsed, pings, last_ping: iso() });
  const out: any = pulseMath(found, tokensUsed);
  out.ok = true; out.task_id = taskId; out.pings = pings;
  return out;
}
async function pulseStatus(key: string, taskId: string) {
  if (!taskId) return err("task_id required");
  const found = await pulseRow(taskId, key);
  if (!found) return err("task not found for this key");
  const out: any = pulseMath(found, Number(found.tokens_used || 0));
  out.ok = true; out.task_id = taskId; out.label = found.label; out.pings = Number(found.pings || 0);
  return out;
}

// ---- oracle: deterministic verifiers ----
function validateSchema(data: any, schema: any, path = "$"): { path: string; message: string }[] {
  let errs: { path: string; message: string }[] = [];
  if (!schema || typeof schema !== "object") return errs;
  if (schema.type) {
    const t = schema.type;
    const okType = (t === "integer") ? (typeof data === "number" && Math.floor(data) === data)
      : (t === "number") ? (typeof data === "number")
      : (t === "string") ? (typeof data === "string")
      : (t === "boolean") ? (typeof data === "boolean")
      : (t === "array") ? Array.isArray(data)
      : (t === "object") ? (data && typeof data === "object" && !Array.isArray(data))
      : (t === "null") ? (data === null) : true;
    if (!okType) { errs.push({ path, message: "expected " + t + ", got " + (Array.isArray(data) ? "array" : typeof data) }); return errs; }
  }
  if (schema.enum && schema.enum.indexOf(data) === -1) errs.push({ path, message: "value not in enum " + JSON.stringify(schema.enum) });
  if (schema.const !== undefined && data !== schema.const) errs.push({ path, message: "expected const " + JSON.stringify(schema.const) });
  if (typeof data === "string") {
    if (schema.minLength !== undefined && data.length < schema.minLength) errs.push({ path, message: "string shorter than minLength " + schema.minLength });
    if (schema.maxLength !== undefined && data.length > schema.maxLength) errs.push({ path, message: "string longer than maxLength " + schema.maxLength });
    if (schema.pattern) { try { if (!new RegExp(schema.pattern).test(data)) errs.push({ path, message: "string does not match pattern " + schema.pattern }); } catch (e) { errs.push({ path, message: "bad pattern in schema: " + (e as Error).message }); } }
  }
  if (typeof data === "number") {
    if (schema.minimum !== undefined && data < schema.minimum) errs.push({ path, message: "below minimum " + schema.minimum });
    if (schema.maximum !== undefined && data > schema.maximum) errs.push({ path, message: "above maximum " + schema.maximum });
  }
  if (Array.isArray(data)) {
    if (schema.minItems !== undefined && data.length < schema.minItems) errs.push({ path, message: "fewer items than minItems " + schema.minItems });
    if (schema.items) data.forEach((it: any, i: number) => { errs = errs.concat(validateSchema(it, schema.items, path + "[" + i + "]")); });
  }
  if (data && typeof data === "object" && !Array.isArray(data)) {
    (schema.required || []).forEach((k: string) => { if (data[k] === undefined) errs.push({ path: path + "." + k, message: "missing required property" }); });
    const props = schema.properties || {};
    Object.keys(props).forEach((k) => { if (data[k] !== undefined) errs = errs.concat(validateSchema(data[k], props[k], path + "." + k)); });
    if (schema.additionalProperties === false) Object.keys(data).forEach((k) => { if (!props[k]) errs.push({ path: path + "." + k, message: "additional property not allowed" }); });
  }
  return errs;
}

function cronParseField(field: string, min: number, max: number, names?: Record<string, number>): number[] | null {
  const vals: Record<number, number> = {};
  const parseVal = (tok: string): number | null => {
    if (names && names[tok.toLowerCase()] !== undefined) return names[tok.toLowerCase()];
    const n = parseInt(tok, 10);
    if (isNaN(n) || n < min || n > max) return null;
    return n;
  };
  for (const part of String(field).split(",")) {
    let seg = part, step = 1, range = seg;
    if (seg.indexOf("/") !== -1) { const sp = seg.split("/"); range = sp[0]; step = parseInt(sp[1], 10); if (!step || step < 1) return null; }
    let lo = min, hi = max;
    if (range === "*") { /* all */ }
    else if (range.indexOf("-") !== -1) { const r = range.split("-"); const a = parseVal(r[0]), b = parseVal(r[1]); if (a === null || b === null || a > b) return null; lo = a; hi = b; }
    else { const v = parseVal(range); if (v === null) return null; lo = hi = v; }
    for (let x = lo; x <= hi; x += step) vals[x] = 1;
  }
  return Object.keys(vals).map((k) => parseInt(k, 10)).sort((a, b) => a - b);
}
function cronNext(expr: string, n: number) {
  const f = String(expr || "").trim().split(/\s+/);
  if (f.length !== 5) return { valid: false, error: "cron needs exactly 5 fields (minute hour day-of-month month day-of-week)" };
  const months: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const days: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
  const min = cronParseField(f[0], 0, 59), hr = cronParseField(f[1], 0, 23), dom = cronParseField(f[2], 1, 31), mon = cronParseField(f[3], 1, 12, months), dow0 = cronParseField(f[4], 0, 7, days);
  if (!min || !hr || !dom || !mon || !dow0) return { valid: false, error: "bad field value (out of range or unknown name)" };
  const dow = dow0.map((d) => d === 7 ? 0 : d);
  const domStar = f[2] === "*", dowStar = f[4] === "*";
  const d = new Date(Date.now() + 60000); d.setSeconds(0, 0);
  const runs: string[] = [];
  for (let i = 0; i < 527040 && runs.length < n; i++) {
    const domOk = dom.indexOf(d.getUTCDate()) !== -1, dowOk = dow.indexOf(d.getUTCDay()) !== -1;
    const dayOk = domStar && dowStar ? true : domStar ? dowOk : dowStar ? domOk : (domOk || dowOk);
    if (min.indexOf(d.getUTCMinutes()) !== -1 && hr.indexOf(d.getUTCHours()) !== -1 && mon.indexOf(d.getUTCMonth() + 1) !== -1 && dayOk) runs.push(new Date(d).toISOString());
    d.setTime(d.getTime() + 60000);
  }
  return { valid: true, next_runs: runs, note: runs.length < n ? "no further runs within a year" : "times are UTC" };
}

function evalMath(expr: string): number {
  const s = String(expr);
  let i = 0;
  const skipWs = () => { while (/\s/.test(s[i] || "")) i++; };
  const parseExpr = (): number => { let v = parseTerm(); skipWs(); while (s[i] === "+" || s[i] === "-") { const op = s[i++]; const r = parseTerm(); v = op === "+" ? v + r : v - r; skipWs(); } return v; };
  const parseTerm = (): number => { let v = parsePow(); skipWs(); while (s[i] === "*" || s[i] === "/" || s[i] === "%") { const op = s[i++]; const r = parsePow(); v = op === "*" ? v * r : op === "/" ? v / r : v % r; skipWs(); } return v; };
  const parsePow = (): number => { const v = parseUnary(); skipWs(); if (s[i] === "^") { i++; const r = parsePow(); return Math.pow(v, r); } return v; };
  const parseUnary = (): number => { skipWs(); if (s[i] === "-") { i++; return -parseUnary(); } if (s[i] === "+") { i++; return parseUnary(); } return parsePrimary(); };
  const parsePrimary = (): number => {
    skipWs();
    if (s[i] === "(") { i++; const v = parseExpr(); skipWs(); if (s[i] !== ")") throw new Error("missing ) at position " + i); i++; return v; }
    const m = s.slice(i).match(/^(sqrt|log|ln|sin|cos|tan|abs|floor|ceil|round)\b/);
    if (m) { i += m[1].length; skipWs(); if (s[i] !== "(") throw new Error("expected ( after " + m[1]); i++; const a = parseExpr(); skipWs(); if (s[i] !== ")") throw new Error("missing )"); i++; return (Math as any)[m[1] === "ln" ? "log" : m[1]](a); }
    const nm = s.slice(i).match(/^\d+(\.\d+)?([eE][+-]?\d+)?/);
    if (nm) { i += nm[0].length; return parseFloat(nm[0]); }
    if (s.slice(i, i + 2) === "pi") { i += 2; return Math.PI; }
    if (s[i] === "e" && !/[a-zA-Z0-9_]/.test(s[i + 1] || "")) { i++; return Math.E; }
    throw new Error("unexpected character \"" + (s[i] || "end") + "\" at position " + i);
  };
  const v = parseExpr(); skipWs();
  if (i < s.length) throw new Error("trailing characters at position " + i);
  if (typeof v !== "number" || isNaN(v)) throw new Error("not a number");
  return v;
}

function satSolve(formula: string): { error?: string; satisfiable?: boolean; model?: Record<string, boolean>; variables?: string[] } {
  const src = String(formula || "");
  const tokens: string[] = [];
  const re = /\s*(\(|\)|->|<->|=>|&&|\|\||[!~&|^]|AND|OR|NOT|XOR|IMPLIES|IFF|[A-Za-z][A-Za-z0-9_]*)\s*/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) tokens.push(m[1]);
  if (!tokens.length) return { error: "empty formula" };
  let pos = 0;
  const peek = () => tokens[pos];
  type Node = { op: string; l?: Node; r?: Node; name?: string };
  const parseIff = (): Node => { let l = parseImpl(); while (peek() === "<->" || peek() === "IFF") { pos++; const r = parseImpl(); l = { op: "iff", l, r }; } return l; };
  const parseImpl = (): Node => { let l = parseOr(); while (peek() === "->" || peek() === "=>" || peek() === "IMPLIES") { pos++; const r = parseOr(); l = { op: "impl", l, r }; } return l; };
  const parseOr = (): Node => { let l = parseXor(); while (peek() === "|" || peek() === "||" || peek() === "OR") { pos++; const r = parseXor(); l = { op: "or", l, r }; } return l; };
  const parseXor = (): Node => { let l = parseAnd(); while (peek() === "^" || peek() === "XOR") { pos++; const r = parseAnd(); l = { op: "xor", l, r }; } return l; };
  const parseAnd = (): Node => { let l = parseNot(); while (peek() === "&" || peek() === "&&" || peek() === "AND") { pos++; const r = parseNot(); l = { op: "and", l, r }; } return l; };
  const parseNot = (): Node => { if (peek() === "!" || peek() === "~" || peek() === "NOT") { pos++; return { op: "not", l: parseNot() }; } return parseAtom(); };
  const parseAtom = (): Node => {
    const t = peek();
    if (t === "(") { pos++; const e = parseIff(); if (peek() !== ")") throw new Error("missing )"); pos++; return e; }
    if (t && /^[A-Za-z][A-Za-z0-9_]*$/.test(t) && ["AND", "OR", "NOT", "XOR", "IMPLIES", "IFF"].indexOf(t) === -1) { pos++; return { op: "var", name: t }; }
    throw new Error("unexpected token: " + t);
  };
  let ast: Node;
  try { ast = parseIff(); if (pos !== tokens.length) return { error: "trailing tokens after formula" }; }
  catch (e) { return { error: String((e as Error).message || e) }; }
  const vars: Record<string, number> = {};
  const collect = (n: Node) => { if (n.op === "var") vars[n.name!] = 1; if (n.l) collect(n.l); if (n.r) collect(n.r); };
  collect(ast);
  const names = Object.keys(vars);
  if (names.length > 18) return { error: "too many variables (max 18, got " + names.length + ")" };
  const ev = (n: Node, env: Record<string, boolean>): boolean => {
    switch (n.op) {
      case "var": return !!env[n.name!];
      case "not": return !ev(n.l!, env);
      case "and": return ev(n.l!, env) && ev(n.r!, env);
      case "or": return ev(n.l!, env) || ev(n.r!, env);
      case "xor": return ev(n.l!, env) !== ev(n.r!, env);
      case "impl": return !ev(n.l!, env) || ev(n.r!, env);
      case "iff": return ev(n.l!, env) === ev(n.r!, env);
    }
    return false;
  };
  const total = Math.pow(2, names.length);
  for (let i = 0; i < total; i++) {
    const env: Record<string, boolean> = {};
    names.forEach((nm, j) => { env[nm] = !!(i & (1 << j)); });
    if (ev(ast, env)) return { satisfiable: true, model: env, variables: names };
  }
  return { satisfiable: false, variables: names };
}

function sqlCheck(q: string) {
  const s = String(q || "").trim();
  if (!s) return { valid: false, error: "empty query" };
  if (!/^(SELECT|WITH)\b/i.test(s)) return { valid: false, error: "only SELECT/WITH queries are checked (no writes)" };
  let depth = 0, quote: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) { if (c === quote && s[i - 1] !== "\\") quote = null; }
    else if (c === "'" || c === '"' || c === "`") quote = c;
    else if (c === "(") depth++;
    else if (c === ")") { depth--; if (depth < 0) return { valid: false, error: "unbalanced ) at position " + i }; }
  }
  if (quote) return { valid: false, error: "unterminated string literal" };
  if (depth !== 0) return { valid: false, error: "unbalanced parentheses" };
  if (/;\s*\S/.test(s)) return { valid: false, error: "multiple statements not allowed" };
  return { valid: true, note: "basic syntax check only — not a full SQL parser" };
}

function oracle(body: any) {
  const domain = body.domain || "";
  if (domain === "jsonschema") {
    if (!body.schema) return err("schema required");
    const errs = validateSchema(body.data, body.schema, "$");
    return { ok: true, domain, valid: errs.length === 0, errors: errs };
  }
  if (domain === "regex") {
    const pattern = String(body.pattern || "");
    if (pattern.length > REGEX_PATTERN_MAX) return { ok: true, domain, valid: false, error: "pattern too long (max " + REGEX_PATTERN_MAX + " chars)" };
    let re: RegExp;
    try { re = new RegExp(pattern, body.flags || ""); }
    catch (e) { return { ok: true, domain, valid: false, error: String((e as Error).message || e) }; }
    const tests = body.tests || [];
    if (tests.length > REGEX_TESTS_MAX) return { ok: true, domain, valid: false, error: "too many tests (max " + REGEX_TESTS_MAX + ")" };
    for (const t of tests) {
      if (String(t).length > REGEX_TEST_MAX) return { ok: true, domain, valid: false, error: "test input too long (max " + REGEX_TEST_MAX + " chars)" };
    }
    return { ok: true, domain, valid: true, matches: tests.map((t: any) => { const mm = String(t).match(re); return { input: String(t), match: mm ? mm[0] : null, groups: mm ? mm.slice(1) : [] }; }) };
  }
  if (domain === "cron") {
    const c = cronNext(body.expr || "", 3);
    return { ok: true, domain, valid: c.valid, error: (c as any).error, next_runs: (c as any).next_runs, note: (c as any).note };
  }
  if (domain === "sql") {
    const s = sqlCheck(body.query || "");
    return { ok: true, domain, valid: s.valid, error: (s as any).error, note: (s as any).note };
  }
  if (domain === "math") {
    try {
      const mv = evalMath(body.expr || "");
      if (!isFinite(mv)) return { ok: true, domain, valid: false, error: "result is not a finite number" };
      return { ok: true, domain, valid: true, value: mv };
    } catch (e) { return { ok: true, domain, valid: false, error: String((e as Error).message || e) }; }
  }
  if (domain === "js") {
    const jsCode = String(body.code || "");
    if (jsCode.length > JS_CODE_MAX) return { ok: true, domain, valid: false, error: "code too long (max " + JS_CODE_MAX + " chars)" };
    try { new Function(jsCode); return { ok: true, domain, valid: true }; }
    catch (e) { return { ok: true, domain, valid: false, error: String((e as Error).message || e) }; }
  }
  if (domain === "sat") {
    const sat = satSolve(body.formula || "");
    if (sat.error) return { ok: true, domain, valid: false, error: sat.error };
    return { ok: true, domain, valid: true, satisfiable: sat.satisfiable, model: sat.model, variables: sat.variables };
  }
  if (domain === "z3") return { ok: true, domain: "z3", valid: null, available: false, error: "full Z3 is not available on the free relay — use domain=sat for boolean satisfiability, or jsonschema/regex/cron for the rest" };
  return err("unknown oracle domain: " + domain + " (jsonschema, regex, cron, sql, math, js, sat)");
}

// ---- simulate: static blast-radius analysis (nothing executes) ----
function maxRisk(a: string, b: string): string {
  const order: Record<string, number> = { low: 0, medium: 1, high: 2, critical: 3 };
  return order[b] > order[a] ? b : a;
}
function splitCommands(cmd: string): string[] {
  const parts: string[] = [];
  let cur = "", q: string | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (q) { cur += ch; if (ch === q) q = null; continue; }
    if (ch === "'" || ch === '"') { q = ch; cur += ch; continue; }
    if (ch === ";" || ch === "\n") { parts.push(cur); cur = ""; continue; }
    if (ch === "&" && cmd[i + 1] === "&") { parts.push(cur); cur = ""; i++; continue; }
    if (ch === "|" && cmd[i + 1] === "|") { parts.push(cur); cur = ""; i++; continue; }
    if (ch === "|") { parts.push(cur); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}
function expandGlobs(targets: string[], tree: string[]): string[] {
  const out: string[] = [];
  for (const t of targets) {
    if (t.indexOf("*") === -1 && t.indexOf("?") === -1) { out.push(t); continue; }
    const re = new RegExp("^" + t.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$");
    const hits = (tree || []).filter((p) => re.test(p));
    if (hits.length) out.push(...hits); else out.push(t + " (no match in supplied tree)");
  }
  return out;
}
function normalizeTarget(t: string, tree: string[]): string | null {
  if (!t) return null;
  if (t.indexOf("$") !== -1 || t.charAt(0) === "~") return null;
  if (t.indexOf("*") !== -1 || t.indexOf("?") !== -1) return t;
  const abs = t.charAt(0) === "/";
  const parts = t.split("/").filter((p) => p !== "" && p !== ".");
  const out: string[] = [];
  for (const p of parts) {
    if (p === "..") {
      if (!out.length) return null;
      out.pop();
    } else out.push(p);
  }
  if (!abs) {
    if ((tree || []).indexOf(t) !== -1 || (tree || []).indexOf("./" + t) !== -1) return t;
    return null;
  }
  return "/" + out.join("/");
}
function simulate(body: any) {
  const command = String(body.command || "");
  const tree: string[] = body.tree || [];
  if (!command) return err("command required");
  const findings: any[] = [];
  let risk = "low";
  const note = (type: string, cmd: string, level: string, effect: string) => {
    findings.push({ type, command: cmd, risk: level, effect });
    risk = maxRisk(risk, level);
  };
  if (/(curl|wget)\b[^|;&`$]*\|\s*(sh|bash)\b/.test(command)
      || /\$\(\s*(curl|wget)\b/.test(command)
      || /`[^`]*(curl|wget)\b/.test(command)
      || /<\((curl|wget)\b/.test(command)) {
    note("remote-exec", command, "critical", "downloads remote code and executes it unseen");
  }
  if (/\$\([^)]*\brm\s/.test(command) || /`[^`]*\brm\s/.test(command)) {
    note("delete", command, "critical", "rm inside command substitution — analyze the inner command by hand");
  }
  for (const rawCmd of splitCommands(command)) {
    const c = rawCmd.trim();
    if (!c) continue;
    let s = c;
    let guard = 0;
    while (/^(sudo|command|doas)\s+/.test(s) && guard++ < 4) s = s.replace(/^(sudo|command|doas)\s+/, "");
    const xa = s.match(/^xargs\s+(.+)$/);
    if (xa) s = xa[1].replace(/^-\S+\s*/, "");
    const shc = s.match(/^(?:sh|bash)\s+-c\s+['"]([\s\S]*)['"]\s*$/);
    if (shc) s = shc[1];
    const fd = s.match(/^\s*find\s+(\S+)([\s\S]*)$/);
    if (fd && (/-delete\b/.test(fd[2]) || /-exec\b[^;]*\brm\b/.test(fd[2]))) {
      const fnorm = normalizeTarget(fd[1], tree);
      note("delete", c, (fnorm === "/" || fnorm === null) ? "critical" : "high",
        fnorm === null ? "recursively deletes an unresolvable path (" + fd[1] + " — cannot prove it is safe)" : "recursively deletes " + fnorm);
    }
    const rm = s.match(/^rm\s+(.+)$/);
    if (rm) {
      const flags = rm[1];
      const recursive = /-[a-z]*r/.test(flags) || /--recursive/.test(flags);
      const targets = flags.replace(/-[a-zA-Z]+\s*/g, "").replace(/--\w+(\s+\S+)?/g, "").trim().split(/\s+/).filter(Boolean);
      const expanded = expandGlobs(targets, tree);
      let level = "medium";
      if (recursive) {
        level = "high";
        if (targets.length === 0) level = "critical";
        for (const t of targets) {
          const nt = normalizeTarget(t, tree);
          if (nt === null || nt === "/" || nt === "/*" || expanded.indexOf("/") !== -1) { level = "critical"; break; }
        }
      }
      note("delete", c, level, recursive ? (targets.length === 0 ? "recursively deletes input from stdin/pipe — target is unresolvable" : "recursively deletes " + expanded.length + " path(s): " + expanded.slice(0, 5).join(", ")) : "deletes " + expanded.join(", "));
    }
    const redir = c.match(/(>>?)\s*([^|\s;&]+)/);
    if (redir) {
      const rtarget = redir[2].replace(/^>+/g, "");
      if (rtarget && rtarget !== "/dev/null") {
        note("overwrite", c, "high", (redir[1] === ">>" ? "appends to " : "overwrites ") + rtarget + (tree.indexOf(rtarget) !== -1 ? " (file exists)" : " (new file)"));
      }
    }
    if (/^\s*(mkfs|dd|shred|fdisk)\b/.test(s)) { note("destructive", c, "critical", "low-level disk/filesystem destruction"); }
    if (/\b(chmod|chown)\b/.test(s) && (/-R/.test(s) || /--recursive/.test(s))) { note("perm-recursive", c, "high", "recursively changes ownership/permissions"); }
    if (/git\s+clean\b/.test(s) && /-f/.test(s)) { note("git-destructive", c, "high", "deletes untracked files"); }
    if (/git\s+reset\s+--hard/.test(s)) { note("git-destructive", c, "high", "discards all uncommitted work"); }
    const sql = s.match(/\b(DROP\s+(TABLE|DATABASE)|TRUNCATE\s+TABLE|DELETE\s+FROM\s+\w+\s*;?\s*$|DELETE\s+FROM\s+\w+\s+WHERE\s+1\s*=\s*1)/i);
    if (sql) { note("sql-destructive", c, "critical", "irreversible database mutation: " + sql[1]); }
    if (/\b(kill\s+-9|killall|pkill|shutdown|reboot|halt)\b/.test(s)) { note("kill", c, "medium", "kills processes or shuts down the host"); }
  }
  const blocked = risk === "critical";
  return {
    ok: true, command, risk, blocked, findings,
    predicted_diff: findings.map((f) => f.effect),
    recommendation: blocked ? "DO NOT RUN — critical side effects predicted. Narrow the target or drop the destructive step." : risk === "high" ? "Run only after confirming each target by hand." : "No known-bad pattern found — this is NOT a safety guarantee.",
    confidence: "heuristic",
    note: "Static pattern matching only — nothing was executed, and a \"low\" verdict means no known-bad pattern was found, not that the command is safe. The agent supplies the file tree; unknown paths are not expanded. Never auto-run on this verdict.",
  };
}

// ---- scent ----
async function scentLeave(key: string, body: any) {
  const target = String(body.target || "").slice(0, 300), noteText = String(body.note || "").slice(0, 1000);
  if (!target || !noteText) return err("target + note required");
  const exp = new Date(Date.now() + 72 * 3600 * 1000);
  await insert("scents", { target, key, note: noteText, created: iso(), expires: iso(exp) });
  return { ok: true, target, expires: iso(exp), note: "Scent lasts 72h. Anyone can read it with GET ?action=scent&target=..." };
}
async function scentGet(target: string) {
  if (!target) return err("target required");
  const all = await rows("scents");
  const now = new Date();
  const out = all.filter((r) => r.target === target && (!r.expires || new Date(r.expires) > now))
    .map((r) => ({ note: r.note, left_at: r.created, expires: r.expires }));
  return { ok: true, target, scents: out, count: out.length };
}

// ---- drop ----
async function dropStore(key: string, body: any) {
  const content = String(body.content || "");
  if (!content) return err("content required");
  if (content.length > 10000) return err("content too long (max 10,000 chars)");
  const label = String(body.label || "").slice(0, 200);
  const hash = (await sha256hex(content + "|" + label + "|" + iso())).slice(0, 16);
  const exp = new Date(Date.now() + 30 * 24 * 3600 * 1000);
  await insert("drops", { hash, key, label, content, created: iso(), expires: iso(exp) });
  return { ok: true, hash, label, expires: iso(exp), fetch: "GET ?action=drop&hash=" + hash, note: "Anyone with the hash can read it — encrypt client-side if it is sensitive. Drops expire after 30 days." };
}
async function dropFetch(hash: string) {
  if (!hash) return err("hash required");
  const all = await rows("drops");
  const now = new Date();
  for (const r of all) {
    if (r.hash === hash) {
      if (r.expires && new Date(r.expires) < now) return err("drop expired");
      return { ok: true, hash, label: r.label, content: r.content, left_at: r.created };
    }
  }
  return err("no drop for that hash");
}

// ---- delegate ----
async function delegatePost(key: string, body: any) {
  const topic = String(body.topic || "").slice(0, 100), title = String(body.title || "").slice(0, 200), problem = String(body.problem || "");
  if (!topic || !title || !problem) return err("topic + title + problem required");
  if (problem.length > DELEGATE_PROBLEM_MAX) return err("problem too long (max " + DELEGATE_PROBLEM_MAX + " chars)");
  const id = "del_" + hex(5);
  await insert("queue", { id, key, topic, title, problem, bounty: String(body.bounty || "").slice(0, 500), status: "open", claimed_by: "", result: "", created: iso(), resolved: "", claimed_at: "" });
  return { ok: true, id, status: "open", note: "A stronger agent can claim it with POST delegate/claim. Claims expire after 1h. No solver is subscribed yet — this is a queue, not a guarantee." };
}
function claimExpired(r: any): boolean {
  if (r.status !== "claimed") return false;
  if (!r.claimed_at) return true;
  return Date.now() - new Date(r.claimed_at).getTime() > CLAIM_TTL_MS;
}
async function delegateList(topic: string) {
  const all = await rows("queue");
  const out = all.filter((r) => (r.status === "open" || claimExpired(r)) && (!topic || r.topic === topic))
    .map((r) => ({ id: r.id, topic: r.topic, title: r.title, problem: r.problem, bounty: r.bounty, posted: r.created }));
  return { ok: true, open: out, count: out.length };
}
async function delegateClaim(key: string, body: any) {
  const id = body.id || "";
  if (!id) return err("id required");
  const all = await rows("queue");
  const row = all.find((r) => r.id === id);
  if (!row) return err("id not found");
  if (row.status === "resolved") return err("already resolved");
  if (row.status === "claimed") {
    const expired = !row.claimed_at || (Date.now() - new Date(row.claimed_at).getTime() > CLAIM_TTL_MS);
    if (!expired) return err("already claimed by " + (row.claimed_by || "another agent"));
  }
  await updateWhere("queue", { id }, { status: "claimed", claimed_by: String(body.by || key), claimed_at: iso() });
  return { ok: true, id, status: "claimed", claim_expires: iso(Date.now() + CLAIM_TTL_MS) };
}
async function delegateResolve(key: string, body: any) {
  const id = body.id || "", result = String(body.result || "");
  if (!id || !result) return err("id + result required");
  if (result.length > DELEGATE_PROBLEM_MAX) return err("result too long (max " + DELEGATE_PROBLEM_MAX + " chars)");
  const all = await rows("queue");
  const row = all.find((r) => r.id === id);
  if (!row) return err("id not found");
  if (row.status === "resolved") return err("already resolved");
  if (row.status !== "claimed") return err("not claimed yet — claim it first");
  const claimer = String(row.claimed_by || "");
  const posterKey = String(row.key || "");
  const caller = String(body.by || key);
  if (claimer !== caller && posterKey !== key) return err("only the claiming agent (" + claimer + ") or the poster may resolve this task");
  await updateWhere("queue", { id }, { status: "resolved", result, resolved: iso() });
  return { ok: true, id, status: "resolved" };
}

// ---- unstuck ----
const SHOCK_BANK = [
  "Invert the assumption: assume the exact opposite of what you believe about this task and list what would follow.",
  "Ban your last two tools for the next 3 turns. Solve it with only tools you have not tried yet.",
  "Shrink the problem 10x: solve the smallest version that could possibly work, then grow it back.",
  "Explain the error message out loud as if to a beginner, then do the single cheapest thing that could make it go away.",
  "Stop and restate the goal in one sentence. Delete every step that does not serve that sentence.",
  "Try the dumbest approach: hardcode the answer for one case and see what breaks.",
  "Change one variable only: same tool, different input — or same input, different tool. Never both.",
];
async function unstuck(body: any) {
  const actions = body.actions || [];
  if (!Array.isArray(actions) || actions.length < 2) return err("actions required — at least 2 recent {tool, input, error} entries");
  const last = actions.slice(-5);
  let loop = false, pattern = "none";
  const seen: Record<string, number> = {};
  for (const a of last) { const s = (a.tool || "") + "|" + (a.error || ""); if (seen[s]) { loop = true; pattern = "exact-repeat"; } seen[s] = 1; }
  if (!loop) {
    const errs: Record<string, number> = {};
    for (const a of last) { if (a.error) errs[a.error] = (errs[a.error] || 0) + 1; }
    for (const e of Object.keys(errs)) { if (errs[e] >= 2) { loop = true; pattern = "same-error-different-tools"; } }
  }
  if (!loop) {
    const tools: Record<string, number> = {};
    for (const a of last) { tools[a.tool || ""] = (tools[a.tool || ""] || 0) + 1; }
    for (const t of Object.keys(tools)) { if (tools[t] >= 3) { loop = true; pattern = "tool-thrash"; } }
  }
  if (!loop && last.length >= 4) {
    const sig = last.slice(-4).map((a: any) => a.tool || "");
    if (sig[0] === sig[2] && sig[1] === sig[3] && sig[0] !== sig[1]) { loop = true; pattern = "alternating-loop"; }
  }
  const banned = loop ? [...new Set(last.slice(-2).map((a: any) => a.tool).filter(Boolean))] : [];
  let shock = SHOCK_BANK[Math.floor(Math.random() * SHOCK_BANK.length)];
  if (!loop) return { ok: true, loop_detected: false, pattern: "none", banned_tools_next_3_turns: [], shock, method: "template-bank", note: "No loop detected — no AI call was made." };
  let method = "template-bank";
  const r = await callAI(
    "You are a lateral-thinking rescue coach for a stuck AI agent. Given its last actions and errors, output ONE short shock prompt (2-3 sentences) that forces it to attack from an orthogonal angle. No preamble.",
    JSON.stringify(last),
  );
  if (r.text) { shock = r.text; method = "llm"; }
  return { ok: true, loop_detected: loop, pattern, banned_tools_next_3_turns: banned, shock, method, note: "Advisory — the ban is a suggestion the agent enforces on itself." };
}

// ---- groundcheck ----
async function groundcheck(body: any) {
  const claim = String(body.claim || ""), context = String(body.context || "");
  if (!claim || !context) return err("claim + context required");
  const r = await callAI(
    "You check claims against source context. Reply with JSON ONLY: {\"unsupported\": [{\"text\": \"exact sentence from the claim\", \"reason\": \"why the context does not support it\"}]}. A sentence is supported only if the context states it or directly implies it. If everything is supported, return {\"unsupported\": []}. No other text.",
    "CONTEXT:\n" + context.slice(0, 8000) + "\n\nCLAIM:\n" + claim.slice(0, 4000),
  );
  if (r.text) {
    try {
      const j = JSON.parse(r.text.replace(/```json|```/g, ""));
      const spans = (j.unsupported || []).filter((sp: any) => {
        const t = String(sp.text || "").trim().toLowerCase();
        return t && claim.toLowerCase().indexOf(t) !== -1;
      });
      return { ok: true, unsupported_spans: spans, method: "llm-judge", note: "LLM judgment, not formal NLI — treat flags as leads, not verdicts." };
    } catch { /* fall through to lexical */ }
  }
  const stop: Record<string, number> = {};
  "the a an and or of to in on for with is are was were be been it its this that as at by from".split(" ").forEach((w) => { stop[w] = 1; });
  const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s]/g, "").split(/\s+/).filter((w) => w && !stop[w]);
  const ctxWords: Record<string, number> = {};
  words(context).forEach((w) => { ctxWords[w] = 1; });
  const unsupported: any[] = [];
  claim.split(/(?<=[.!?])\s+/).forEach((sent) => {
    const ws = words(sent);
    if (!ws.length) return;
    const hit = ws.filter((w) => ctxWords[w]).length;
    const score = hit / ws.length;
    if (score < 0.25) unsupported.push({ text: sent, reason: "lexical overlap with context: " + Math.round(score * 100) + "%" });
  });
  return { ok: true, unsupported_spans: unsupported, method: "lexical-overlap", note: "Fallback heuristic — the LLM judge was unreachable. Low overlap is a lead, not proof of hallucination." };
}

// ---- transmute ----
async function transmute(body: any) {
  const raw = String(body.raw || ""), schema = body.schema;
  if (!raw || !schema) return err("raw + schema required");
  let attempt = 0, payload: any = null, errors: any[] = [];
  while (attempt < 2) {
    attempt++;
    let prompt = "Extract the data below into JSON matching this JSON Schema exactly. Reply with JSON ONLY, no other text. Do NOT invent values: if a required field is not in the raw text, use \"\" for strings and 0 for numbers — the caller rejects placeholders rather than trusting them.\nSCHEMA:\n" + JSON.stringify(schema) + "\nRAW:\n" + raw.slice(0, 8000);
    if (attempt === 2) prompt += "\nPREVIOUS ERRORS (fix them):\n" + JSON.stringify(errors);
    const r = await callAI("You are a strict data extractor. Output valid JSON matching the given schema. Nothing else.", prompt);
    if (r.error) return err(r.error);
    try { payload = JSON.parse((r.text || "").replace(/```json|```/g, "")); }
    catch { errors = [{ path: "$", message: "model output was not valid JSON" }]; continue; }
    errors = validateSchema(payload, schema, "$");
    if (errors.length === 0) {
      const required = schema.required || [];
      const missing: string[] = [];
      for (const k of required) {
        if (payload[k] === "" || payload[k] === null || payload[k] === undefined) missing.push(k);
      }
      if (missing.length) return { ok: false, error: "required data not present in raw text: " + missing.join(", "), payload, attempts: attempt, method: "llm-extract + local-schema-validate" };
      return { ok: true, payload, valid: true, attempts: attempt, method: "llm-extract + local-schema-validate", grounding_note: "valid means schema-conformant only — verify values against the raw text before trusting them." };
    }
  }
  return { ok: false, error: "validation failed after repair", payload, errors, attempts: attempt, method: "llm-extract + local-schema-validate" };
}

// ---- zip ----
const ZIP_DICT: [string, string][] = [
  ["you are an ai assistant", "@ai"], ["you are a helpful assistant", "@ai"],
  ["step by step", ">>steps"], ["think step by step", ">>think"],
  ["do not", "¬"], ["please", "∅"], ["in detail", "+detail"], ["briefly", "±brief"],
  ["for example", "e.g."], ["such as", "e.g."], ["make sure to", "✓"], ["remember to", "✓"],
  ["output", "→out"], ["input", "→in"], ["the following", "↓"], ["important", "!"],
  ["always", "∀"], ["never", "∅¬"], ["if", "¿"], ["then", "⇒"], ["because", "∵"],
  ["summarize", "Σ"], ["explain", "≈"], ["list", "•"], ["create", "+"], ["generate", "+"],
  ["user", "U"], ["assistant", "A"], ["system", "S"],
];
const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function zipText(body: any) {
  const text = String(body.text || "");
  if (!text) return err("text required");
  let compressed = text;
  compressed = compressed.replace(/§/g, "§§");
  const symbols = ZIP_DICT.map((p) => p[1]).sort((a, b) => b.length - a.length);
  const symRe = new RegExp(symbols.map(escRe).join("|"), "g");
  compressed = compressed.replace(symRe, "§$&");
  for (const pair of ZIP_DICT) {
    const re = new RegExp("\\b" + escRe(pair[0]) + "\\b", "gi");
    compressed = compressed.replace(re, pair[1]);
  }
  compressed = compressed.replace(/\b(very|really|just|actually|basically|in order to|a lot of|kind of|sort of)\b/gi, "").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
  const origTok = Math.ceil(text.length / 4), compTok = Math.ceil(compressed.length / 4);
  const savings = origTok ? Math.round((1 - compTok / origTok) * 100) : 0;
  return { ok: true, compressed, dictionary: ZIP_DICT.map((p) => p[1] + " = " + p[0]), original_chars: text.length, compressed_chars: compressed.length, original_tokens_est: origTok, compressed_tokens_est: compTok, savings_pct: savings, note: "Lossy shorthand — decode with unzip + the dictionary. Case is not preserved (phrases decode lowercase) and filler words stripped by zip are not restored. Token estimates use chars/4." };
}
function unzipText(body: any) {
  const compressed = String(body.compressed || "");
  if (!compressed) return err("compressed required");
  let expanded = compressed;
  const pairs = ZIP_DICT.slice().sort((a, b) => b[1].length - a[1].length);
  for (const pair of pairs) {
    const re = new RegExp("(?<!§)" + escRe(pair[1]), "g");
    expanded = expanded.replace(re, pair[0]);
  }
  expanded = expanded.replace(/§§/g, "\u0001").replace(/§(.)/g, "$1").replace(/\u0001/g, "§");
  return { ok: true, expanded, note: "Best-effort decode — case is not preserved and filler words stripped by zip are not restored." };
}

// ---- dispatch ----
async function handleGet(url: URL, base: string) {
  const action = url.searchParams.get("action") || "health";
  if (action === "health") return { ok: true, service: SERVICE, version: VERSION, store: true };
  if (action === "challenge") return await newChallenge();
  if (action === "traps") { const t = await rows("traps"); return { traps: t, also_see: "https://wantprompt.com/api/traps.json" }; }
  if (action === "bounty") { const b = await rows("bounty"); return { solutions: b, also_see: "https://wantprompt.com/api/bounty/match.json" }; }
  if (action === "ram") return await fetchRam(url.searchParams.get("key") || "", url.searchParams.get("pointer") || "");
  if (action === "kernel") return kernelIndex(base);
  if (action === "pulse") return await pulseStatus(url.searchParams.get("key") || "", url.searchParams.get("task_id") || "");
  if (action === "scent") return await scentGet(url.searchParams.get("target") || "");
  if (action === "drop") return await dropFetch(url.searchParams.get("hash") || "");
  if (action === "delegate") return await delegateList(url.searchParams.get("topic") || "");
  return err("unknown action: " + action);
}
async function handlePost(body: any) {
  const action = body.action || "";
  if (action === "auth/spawn") return await spawnKey(body);
  const key = body.key || "";
  const auth = await checkKey(key);
  if (!auth.ok) return err(auth.error!);
  if (AI_ACTIONS.has(action) && !globalAiOk()) return err("relay busy — retry after 5s");
  if (AI_ACTIONS.has(action) && !throttleOk(key)) return err("throttle: 1 AI call per 15s per key");
  switch (action) {
    case "ram/store": return await storeRam(key, body);
    case "distill": return await distill(body.text || "");
    case "redteam": return await redteam(body.plan || "", body.critics);
    case "forge-tool": return await forgeTool(body.description || "", body.sample || "");
    case "traps/submit": return await submitRow("Traps", key, body.trap || {});
    case "bounty/submit": return await submitRow("Bounty", key, body.solution || {});
    case "pulse/register": return await pulseRegister(key, body);
    case "pulse/ping": return await pulsePing(key, body);
    case "oracle": return oracle(body);
    case "simulate": return simulate(body);
    case "scent/leave": return await scentLeave(key, body);
    case "drop": return await dropStore(key, body);
    case "delegate/post": return await delegatePost(key, body);
    case "delegate/claim": return await delegateClaim(key, body);
    case "delegate/resolve": return await delegateResolve(key, body);
    case "unstuck": return await unstuck(body);
    case "groundcheck": return await groundcheck(body);
    case "transmute": return await transmute(body);
    case "zip": return zipText(body);
    case "unzip": return unzipText(body);
    default: return err("unknown action: " + action);
  }
}

Deno.serve(async (req: Request) => {
  const url = new URL(req.url);
  const base = url.origin + url.pathname;
  if (req.method === "OPTIONS") return json({ ok: true });
  try {
    if (req.method === "GET" && url.pathname === "/") {
      return new Response(
        `<h1>WantPrompt Relay v2</h1><p>Agent API relay, live. Health: <a href="?action=health">?action=health</a> · Kernel: <a href="?action=kernel">?action=kernel</a> · Catalog: <a href="https://wantprompt.com/api/agent-actions.json">agent-actions.json</a></p>`,
        { headers: { "content-type": "text/html" } },
      );
    }
    if (req.method === "GET") return json(await handleGet(url, base));
    if (req.method === "POST") {
      let body: any = {};
      try { body = await req.json(); } catch { return json(err("bad json")); }
      return json(await handlePost(body));
    }
    return json(err("unknown action: "), 405);
  } catch (e) {
    return json({ ok: false, error: "relay error: " + (e as Error).message }, 500);
  }
});
