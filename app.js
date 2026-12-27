/* WantPrompt — prompt library + built-in free AI + agent mode */
const state = { prompts: [], mine: [], cat: "All", q: "", favsOnly: false, favs: new Set(), openId: null, tab: "prompt", sort: "default", votes: {}, voted: new Set(), goal: null, varCache: {}, sharedVars: {} };
const $ = id => document.getElementById(id);
const grid = $("grid"), catsEl = $("cats");

/* ---------- backend API (Cloudflare Worker; blank = offline mode) ---------- */
const API_BASE = ""; // filled with the deployed Worker URL, e.g. https://wantprompt-api.<account>.workers.dev
async function apiGet(path) {
  if (!API_BASE) return null;
  try { const r = await fetch(API_BASE + path); return r.ok ? await r.json() : null; } catch (e) { return null; }
}
async function apiPost(path, body) {
  if (!API_BASE) return null;
  try { const r = await fetch(API_BASE + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); return r.ok ? await r.json() : null; } catch (e) { return null; }
}
function allPrompts() { return [...state.prompts, ...state.mine]; }
async function fetchVotes() {
  const data = await apiGet("/api/votes");
  if (data && data.votes) { state.votes = data.votes; render(); }
}
async function vote(id, btn) {
  if (state.voted.has(id)) return;
  const res = await apiPost("/api/vote", { id });
  if (res && typeof res.count === "number") {
    state.votes[id] = res.count;
  } else {
    // No backend: keep the vote on this device so the count and the
    // "Most upvoted" sort still work. Counts are per-browser for now.
    try {
      const local = JSON.parse(localStorage.getItem("wp_vote_counts") || "{}");
      local[id] = (local[id] || 0) + 1;
      localStorage.setItem("wp_vote_counts", JSON.stringify(local));
      state.votes[id] = (state.votes[id] || 0) + 1;
    } catch (e) { state.votes[id] = (state.votes[id] || 0) + 1; }
  }
  state.voted.add(id);
  try { localStorage.setItem("wp_voted", JSON.stringify([...state.voted])); } catch (e) {}
  render();
}

/* ---------- favorites ---------- */
function loadFavs() { try { state.favs = new Set(JSON.parse(localStorage.getItem("wp_favs") || "[]")); } catch (e) {} }
function saveFavs() { try { localStorage.setItem("wp_favs", JSON.stringify([...state.favs])); return true; } catch (e) { return false; } }
function updateFavCount() { const fc = $("favCount"); fc.textContent = state.favs.size; fc.hidden = state.favs.size === 0; const vc = $("vaultCount"); if (vc) { const n = state.favs.size + state.mine.length; vc.textContent = n; vc.hidden = n === 0; } }
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }

/* ---------- markdown-lite: render AI output cleanly, copy clean text ---------- */
function stripMarkdown(s) {
  return String(s == null ? "" : s)
    .replace(/```[a-zA-Z]*\n?/g, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/(^|[^*])\*([^\n*]+)\*/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
}
function renderMarkdown(s) {
  return esc(String(s == null ? "" : s))
    .replace(/```[a-zA-Z]*\n?/g, "")
    .replace(/^\s{0,3}#{1,6}\s+(.+)$/gm, "<strong>$1</strong>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_]+)__/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^\n*]+)\*/g, "$1<em>$2</em>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
}

/* ---------- my prompts (saved in this browser) ---------- */
function loadMine() { try { state.mine = JSON.parse(localStorage.getItem("wp_mine") || "[]"); } catch (e) { state.mine = []; } }
function saveMine() { try { localStorage.setItem("wp_mine", JSON.stringify(state.mine)); return true; } catch (e) { return false; } }
function deleteMine(id) { state.mine = state.mine.filter(p => p.id !== id); saveMine(); render(); }

/* ---------- display prefs: theme, layout, text size ---------- */
function applyPrefs() {
  const theme = localStorage.getItem("wp_theme") || "dark";
  const layout = localStorage.getItem("wp_layout") || "grid";
  const text = localStorage.getItem("wp_text") || "m";
  document.body.classList.toggle("light", theme === "light");
  document.body.classList.toggle("list", layout === "list");
  document.body.classList.toggle("text-s", text === "s");
  document.body.classList.toggle("text-l", text === "l");
  $("themeBtn").textContent = theme === "light" ? "🌙 Dark" : "☀️ Light"; $("themeBtn").setAttribute("aria-pressed", theme === "light" ? "true" : "false"); $("layoutBtn").setAttribute("aria-pressed", layout === "list" ? "true" : "false"); $("layoutBtn").setAttribute("aria-label",(layout==="list"?"▦ Grid":"☰ List")+" — toggle grid or list layout"); $("textBtn").setAttribute("aria-label",(text==="s"?"A·":text==="l"?"A·A·A":"A·A")+" — change text size, current "+text);
  $("layoutBtn").textContent = layout === "list" ? "▦ Grid" : "☰ List";
  $("textBtn").textContent = text === "s" ? "A·" : text === "l" ? "A·A·A" : "A·A";
}

/* ---------- free AI backend ---------- */
// Pollinations' anonymous tier allows roughly 1 request per 15s per IP.
// A 402/429 means the shared free quota is tapped out right now —
// so we throttle client-side and retry with backoff instead of failing fast.
const AI_MIN_GAP = 15000;                    // ms between AI calls
const AI_RETRY_DELAYS = [12000, 20000, 30000]; // backoff between retries
let lastAiAt = 0;

function aiWait(ms, onStatus, label) {
  return new Promise(resolve => {
    let left = Math.ceil(ms / 1000);
    if (onStatus) onStatus(label + " (" + left + "s)…");
    const iv = setInterval(() => {
      left--;
      if (left <= 0) { clearInterval(iv); resolve(); }
      else if (onStatus) onStatus(label + " (" + left + "s)…");
    }, 1000);
  });
}

async function aiChatStream(messages, onToken) {
  const res = await fetch("https://text.pollinations.ai/openai", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: "openai", messages, private: true, stream: true })
  });
  if (res.status === 402 || res.status === 429 || res.status >= 500) throw new Error("busy");
  if (!res.ok) throw new Error("hard:" + res.status);
  if (!res.body || typeof res.body.getReader !== "function") throw new Error("nostream");
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "", out = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, idx); buf = buf.slice(idx + 2);
      for (const line of block.split("\n")) {
        const t = line.trim();
        if (!t.startsWith("data:")) continue;
        const payload = t.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        try {
          const j = JSON.parse(payload);
          const c = j && j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content;
          if (c) { out += c; if (onToken) onToken(out); }
        } catch (e) { /* ignore partial SSE lines */ }
      }
    }
  }
  return out.trim();
}

async function aiChatOnce(messages, onToken) {
  try {
    const out = await aiChatStream(messages, onToken);
    if (out) return out;
    // Stream ended with no content — fall through to non-streaming.
  } catch (err) {
    if (err.message !== "nostream") throw err;
    // No streaming support — fall through to non-streaming.
  }
  const res = await fetch("https://text.pollinations.ai/openai", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: "openai", messages, private: true })
  });
  if (res.status === 402 || res.status === 429 || res.status >= 500) throw new Error("busy");
  if (!res.ok) throw new Error("hard:" + res.status);
  const data = await res.json();
  const c = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  return c ? c.trim() : "";
}

async function aiChat(messages, onStatus, onToken) {
  // BYOK / Chrome built-in AI bypass the free tier entirely (wp-ai.js).
  if (window.WPAI) { const b = WPAI.getBYOK(); if (b.enabled && (b.key || b.provider === "windowai")) {
    const out = await WPAI.chat(messages, onStatus); if (onToken) onToken(out); return out; } }
  // Stay inside the free tier's rate limit instead of hammering it.
  const gap = AI_MIN_GAP - (Date.now() - lastAiAt);
  if (gap > 0) await aiWait(gap, onStatus, "Waiting for the free AI");
  let lastErr = new Error("unreachable");
  for (let attempt = 0; ; attempt++) {
    try {
      lastAiAt = Date.now();
      const out = await aiChatOnce(messages, onToken);
      if (out) return out;
      throw new Error("busy");
    } catch (err) {
      lastErr = err;
      const retryable = err instanceof TypeError || err.message === "busy";
      if (retryable && attempt < AI_RETRY_DELAYS.length) {
        await aiWait(AI_RETRY_DELAYS[attempt], onStatus, "Free AI is busy, retrying");
        continue;
      }
      break;
    }
  }
  if (window.WPAI && WPAI.windowAIAvailable()) {
    if (onStatus) onStatus("Free AI busy — trying Chrome built-in AI…");
    const out = await WPAI.chat(messages, onStatus); if (onToken) onToken(out); return out;
  }
  throw lastErr;
}
function aiErrorHTML(filled) {
  let links = "";
  if (filled) links = "<br>" + aiLinksHTML(filled);
  return "⚠️ The free AI stayed busy after several tries. " +
    "Wait a minute and tap Run again — or run it in your own AI instead." + links;
}

/* ---------- run it in your own AI (deep links, pre-filled) ---------- */
function aiLinksHTML(text) {
  const l = window.WPAI ? WPAI.openInLinks(text)
    : { chatgpt: "https://chatgpt.com/?q=" + encodeURIComponent(text), claude: "https://claude.ai/new?q=" + encodeURIComponent(text), perplexity: "https://www.perplexity.ai/search?q=" + encodeURIComponent(text), truncated: false };
  return 'Open in: <a class="btn ghost" style="min-height:44px;display:inline-flex;align-items:center" href="' + l.chatgpt + '" target="_blank" rel="noopener">ChatGPT ↗</a> ' +
    '<a class="btn ghost" style="min-height:44px;display:inline-flex;align-items:center" href="' + l.claude + '" target="_blank" rel="noopener">Claude ↗</a> ' +
    '<a class="btn ghost" style="min-height:44px;display:inline-flex;align-items:center" href="' + l.perplexity + '" target="_blank" rel="noopener">Perplexity ↗</a>' +
    (l.truncated ? ' <span class="fine">(truncated to 6,000 chars for the link — Copy prompt keeps the full text)</span>' : '');
}
function syncAiLinks() {
  const p = getPrompt(); if (!p) return;
  $("modalAiLinks").innerHTML = aiLinksHTML(guardedText(p));
}

/* ---------- free image generation (Images prompts) ---------- */
function imgGenURL(text, startUrl) {
  let url = "https://image.pollinations.ai/prompt/" + encodeURIComponent(text) +
    "?width=1024&height=1024&model=flux&nologo=true&seed=" + Math.floor(Math.random() * 1000000);
  if (startUrl) url += "&image=" + encodeURIComponent(startUrl);
  return url;
}
function generateImage() {
  const p = getPrompt(); if (!p) return;
  const filled = fillVars(p, currentValues(p));
  const img = $("imgOut"), st = $("imgStatus");
  const startUrl = ($("imgStartUrl") && $("imgStartUrl").value || "").trim();
  st.hidden = false; st.textContent = "🎨 Generating your image…"; st.className = "ai-status";
  img.hidden = true; $("imgNew").hidden = true;
  const url = imgGenURL(filled, startUrl);
  img.onload = () => { st.hidden = true; img.hidden = false; $("imgNew").hidden = false; };
  img.onerror = () => { st.textContent = "⚠️ Image generation failed — check the image URL and try again in a moment."; st.className = "ai-error"; st.hidden = false; };
  img.src = url;
}

/* ---------- listen (text-to-speech, browser built-in, free) ---------- */
let speaking = false;
function speakText(text, btn) {
  if (!("speechSynthesis" in window)) {
    if (btn) { const o = btn.textContent; btn.textContent = "🔊 Not supported in this browser"; setTimeout(() => btn.textContent = o, 2500); }
    return;
  }
  if (speaking) { speechSynthesis.cancel(); speaking = false; document.querySelectorAll(".listen-btn").forEach(b => b.textContent = "🔊 Listen"); return; }
  const u = new SpeechSynthesisUtterance(text);
  u.onend = u.onerror = () => { speaking = false; document.querySelectorAll(".listen-btn").forEach(b => b.textContent = "🔊 Listen"); };
  speaking = true; if (btn) btn.textContent = "⏹ Stop";
  speechSynthesis.speak(u);
}

/* ---------- dictate (speech-to-text, browser built-in, free) ---------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
function dictateInto(input, btn) {
  if (!SR) {
    const o = btn.textContent; btn.textContent = "🎤✕";
    btn.title = "Voice input isn't supported in this browser — try Chrome or Edge";
    setTimeout(() => { btn.textContent = o; }, 2500);
    return;
  }
  const rec = new SR();
  rec.lang = "en-US"; rec.interimResults = false; rec.maxAlternatives = 1;
  btn.classList.add("listening"); btn.textContent = "●";
  rec.onresult = e => { input.value = e.results[0][0].transcript; input.dispatchEvent(new Event("input", { bubbles: true })); };
  rec.onend = rec.onerror = () => { btn.classList.remove("listening"); btn.textContent = "🎤"; };
  try { rec.start(); } catch (e) { btn.classList.remove("listening"); btn.textContent = "🎤"; }
}
function micButton(input) {
  const b = document.createElement("button");
  b.type = "button"; b.className = "mic-btn"; b.textContent = "🎤"; b.title = "Dictate";
  b.onclick = () => dictateInto(input, b);
  return b;
}

/* ---------- variables ---------- */
function varsIn(text) {
  const out = []; const re = /\[([^\[\]\n]{1,80})\]/g; let m;
  while ((m = re.exec(text))) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}
/* Example placeholder per fill-in blank, so a first-timer sees what kind of
   answer belongs there (e.g. [CHARACTER LIMIT] -> "e.g. 280"). */
const VAR_EXAMPLES = {
  "AUDIENCE": "e.g. busy parents", "TARGET AUDIENCE": "e.g. first-time home buyers",
  "TARGET CUSTOMER": "e.g. local bakery owners", "CUSTOMER": "e.g. a first-time buyer",
  "CUSTOMER TYPE": "e.g. small shop owners", "TOPIC": "e.g. sourdough for beginners",
  "PRODUCT": "e.g. handmade soy candles", "PRODUCT/SERVICE": "e.g. lawn care service",
  "NUMBER": "e.g. 5", "TONE": "e.g. friendly and funny", "LENGTH": "e.g. 200 words",
  "WORD COUNT": "e.g. 500", "CHARACTER LIMIT": "e.g. 280", "LANGUAGE": "e.g. Spanish",
  "GOAL": "e.g. get more repeat customers", "ROLE": "e.g. a patient math tutor",
  "RECIPIENT ROLE": "e.g. hiring manager", "YOUR NAME": "e.g. Jordan Lee", "COLORS": "e.g. navy and gold",
  "BACKGROUND COLOR": "e.g. plain white", "DATE": "e.g. June 14", "TIME": "e.g. 6 pm",
  "DAY": "e.g. Saturday", "GENRE": "e.g. mystery", "PLATFORM": "e.g. Instagram",
  "DETAILS": "e.g. 3 bed, 2 bath, big yard", "COMPANY": "e.g. Acme Plumbing",
  "COMPANY TYPE": "e.g. a family bakery", "BUSINESS": "e.g. a coffee shop",
  "BUSINESS NAME": "e.g. Sunrise Bakery", "BUSINESS TYPE": "e.g. food truck",
  "SUBJECT": "e.g. following up on my application", "THEME": "e.g. beach wedding",
  "BUDGET": "e.g. $500", "PRICING": "e.g. $29/month", "COMPETITOR PRICING": "e.g. $49/month",
  "LEVEL": "e.g. beginner", "SKILL LEVEL": "e.g. beginner", "DIFFICULTY": "e.g. easy",
  "SETTING": "e.g. a small coastal town", "BOOK TITLE": "e.g. The Great Gatsby",
  "AUTHOR": "e.g. Jane Austen", "POSITION": "e.g. warehouse associate",
  "TARGET JOB": "e.g. customer service rep", "OCCASION": "e.g. a 10th anniversary",
  "WHO": "e.g. my grandmother", "BACKGROUND": "e.g. 5 years in retail",
  "INTERESTS": "e.g. fishing, old cars", "NOTES": "e.g. met Tuesday, wants a quote",
  "DEADLINE": "e.g. Friday", "VOICE": "e.g. warm and plain-spoken",
  "NICHE": "e.g. home coffee brewing", "KEYWORD": "e.g. best dog food",
  "OBJECTION": "e.g. it costs too much", "REVIEW SITE": "e.g. Google",
  "YOUR OFFER": "e.g. 20% off first visit", "DESCRIBE IDEA": "e.g. an app that tracks chores",
  "MEETING PURPOSE": "e.g. plan the spring schedule", "SUMMARY": "e.g. sales rose 10% in May",
  "WHAT": "e.g. a leaky faucet", "STARTUP": "e.g. a meal-kit for busy families",
  "TRACTION": "e.g. 200 paying users", "ASK": "e.g. $50,000", "COMPENSATION": "e.g. $18/hour",
  "KEY REQUIREMENTS": "e.g. must work weekends", "TRAIT": "e.g. patience",
  "EXPECTED": "e.g. total = 100", "ACTUAL": "e.g. total = 90",
  "DATABASE TYPE": "e.g. Postgres", "ANGLE": "e.g. from the side",
  "EMOTION": "e.g. joyful", "ASPECT RATIO": "e.g. 16:9", "MOOD": "e.g. cozy and calm",
  "VIDEO TOPIC": "e.g. how to change a tire", "TEXT": "e.g. Happy Birthday!",
  "DESTINATION": "e.g. Denver, CO", "TRAVELERS": "e.g. 2 adults, 1 kid",
  "HOURS/WEEK": "e.g. 10", "AVAILABLE HOURS": "e.g. 3 hours", "NEW HABIT": "e.g. walk after dinner",
  "TRACKING METHOD": "e.g. a paper calendar", "TASK": "e.g. clean the garage",
  "CRITERIA": "e.g. price, size, battery life", "DESCRIBE": "e.g. a red barn at sunset",
  "DESCRIBE SCENE": "e.g. kids playing in a sprinkler", "DESCRIPTION": "e.g. a vintage pickup truck",
  "CHARACTER DESCRIPTION": "e.g. a tall robot with a bow tie",
  "CHARACTER 1 DESCRIPTION": "e.g. a brave knight", "CHARACTER 2 DESCRIPTION": "e.g. a shy dragon",
  "BEFORE STATE": "e.g. cluttered desk", "AFTER STATE": "e.g. clean, empty desk",
  "WALK-AWAY": "e.g. anything over $200", "PROCESS": "e.g. how we pack orders",
  "WHAT IT DOES": "e.g. sorts photos by date", "INPUTS/OUTPUTS": "e.g. takes a date, returns the weekday",
  "EDGE CASES": "e.g. empty list, huge numbers", "TECHNICAL CONCEPT": "e.g. how Wi-Fi works",
  "USER SCENE": "e.g. checking email on the bus", "VERTICALLY/HORIZONTALLY": "e.g. horizontally",
  "LIST 5-8 ICONS NEEDED": "e.g. home, search, cart, profile, settings",
  "BREAKS/MEALS": "e.g. lunch at noon", "MORNING/EVENING ROUTINES": "e.g. coffee, then a walk",
  "WINS": "e.g. finished the report early", "LESSONS": "e.g. start earlier next time",
  "AGE": "e.g. 9", "CODE": "Paste your code here…", "PRICE": "e.g. $49",
  "STYLE": "e.g. minimalist", "LOCATION": "e.g. Pryor, OK", "INDUSTRY": "e.g. restaurants",
  "MESSAGE": "e.g. thanks for your help yesterday", "PROBLEM": "e.g. the sink keeps clogging",
  "CONCEPT": "e.g. compound interest", "CONTEXT": "e.g. a first date at a coffee shop",
  "EXPERIENCE": "e.g. 3 years of retail", "MINUTES": "e.g. 30", "DISCOUNT": "e.g. 20% off",
  "DISH": "e.g. chicken alfredo", "ERROR": "e.g. it says 'file not found'",
  "CHARACTER": "e.g. a brave knight", "PERSON": "e.g. my dad", "OWNER": "e.g. Sam",
  "OFFER": "e.g. 20% off first visit", "NEEDS": "e.g. a bigger yard",
  "MATERIALS": "e.g. wood, screws, paint", "EQUIPMENT": "e.g. dumbbells only",
  "FEATURES": "e.g. renovated kitchen, big backyard", "LIMITS": "e.g. no weekends",
  "RANGE": "e.g. $100-$200", "ROOM": "e.g. living room", "TASKS": "e.g. email, errands, workout",
  "TYPES": "e.g. oak, pine, maple", "VIBE": "e.g. funny and chill",
  "WAKE TIME": "e.g. 6:30 am", "HOURS/DAY": "e.g. 2", "TIME AVAILABLE": "e.g. 1 hour",
  "WEEKLY GOAL": "e.g. run 10 miles", "LEARNING GOAL": "e.g. hold a basic conversation",
  "GROWTH AREA": "e.g. public speaking", "KEY BENEFIT": "e.g. saves an hour a day",
  "LAUNCH DATE": "e.g. March 1", "BRAND VOICE": "e.g. friendly expert",
  "ARTICLE TOPIC": "e.g. best budget laptops", "BOOK TOPIC": "e.g. a haunted lighthouse",
  "STORY TOPIC": "e.g. a lost dog finds home", "PREMISE": "e.g. a chef who can't taste",
  "CURRENT COUNT": "e.g. 12", "TEST FRAMEWORK": "e.g. pytest",
  "SHARED AUDIENCE": "e.g. busy parents", "MY COMPANY": "e.g. Acme Plumbing",
  "COMPANY NEEDS": "e.g. faster invoicing", "BACKUP SCENARIO": "e.g. the venue cancels",
  "BUG REPORT": "e.g. button does nothing on iPhone", "ENTITIES": "e.g. users, orders, products",
  "EVENT/PERIOD": "e.g. World War II", "HISTORICAL EVENT/PERIOD": "e.g. the Great Depression",
  "EXAM OR SKILL": "e.g. the driving test", "PRIOR KNOWLEDGE": "e.g. basic algebra",
  "STRENGTHS": "e.g. patient, organized", "WHAT IT SHOULD MATCH": "e.g. the blue in our logo",
  "WHAT IT SHOULD SYMBOLIZE": "e.g. freedom", "WHAT THEY BOUGHT": "e.g. a coffee maker",
  "3 QUALITIES": "e.g. kind, funny, loyal", "ARTIST/BAND": "e.g. Johnny Cash",
  "BUSINESS/IDEA": "e.g. a mobile dog wash", "DESCRIBE DREAM": "e.g. flying over my hometown",
  "LIST WHAT HAPPENED": "e.g. the package arrived broken", "LIST WHAT YOU HAVE": "e.g. eggs, spinach, cheese",
  "NON-NEGOTIABLES": "e.g. must allow dogs", "OFF-LIMITS TOPICS": "e.g. politics",
  "ONE STANDOUT FEATURE": "e.g. a huge backyard", "PACKAGING/CONTEXT": "e.g. a gift box",
  "PARTNER DESCRIPTION": "e.g. loves hiking and bad puns", "PROPS AVAILABLE": "e.g. a chair and a hat",
  "RELAXED/PACKED": "e.g. relaxed", "WEEKNIGHT/WEEKEND": "e.g. weekend",
  "WHAT DIDN'T WORK": "e.g. posting every day", "HOW WE MET / KEY MOMENT": "e.g. met at a county fair",
  "EXAMPLE OF HOW YOU TEXT": "e.g. hey!! sounds good lol", "FUNNY FACTS, QUIRKS, STORIES": "e.g. once locked himself out twice in a day"
};

/* Per-prompt overrides where the generic example would mislead: a cover
   letter's [TONE] is not "friendly and funny", an argument's [POSITION]
   is a stance (not a job), an inbox's [TYPES] are email types (not wood). */
const VAR_EXAMPLES_BY_PROMPT = {
  "w1": { "TONE": "e.g. friendly and clear" },
  "w2": { "TONE": "e.g. clear and professional" },
  "w7": { "POSITION": "e.g. remote work beats commuting", "TONE": "e.g. calm and persuasive" },
  "w10": { "ROLE": "e.g. customer service rep", "TONE": "e.g. professional and confident", "WORD COUNT": "e.g. 300" },
  "m1": { "TONE": "e.g. warm and benefit-focused" },
  "m13": { "TONE": "e.g. upbeat and urgent" },
  "m14": { "TONE": "e.g. excited and clear" },
  "b9": { "ROLE": "e.g. customer service rep" },
  "b10": { "ROLE": "e.g. customer service rep", "STRENGTHS": "e.g. reliable and great with customers" },
  "p3": { "NUMBER": "e.g. 40", "TYPES": "e.g. orders, scheduling, complaints", "ROLE": "e.g. office manager", "DESCRIBE": "e.g. order updates and schedule changes" }
};
function placeholderFor(v, promptId) {
  const key = v.trim().toUpperCase();
  const byPrompt = promptId && VAR_EXAMPLES_BY_PROMPT[promptId];
  if (byPrompt && byPrompt[key]) return byPrompt[key];
  if (VAR_EXAMPLES[key]) return VAR_EXAMPLES[key];
  const eg = key.match(/E\.G\.?\s*(.+)$/);
  if (eg) return "e.g. " + eg[1].toLowerCase().replace(/'$/, "");
  if (/^PASTE/.test(key)) return "Paste it here…";
  if (/^OPTION/.test(key)) return "e.g. the cheaper plan";
  if (/TITLE$/.test(key)) return "e.g. My Summer Trip";
  if (/NAME$/.test(key)) return "e.g. Sunrise Bakery";
  if (/TYPE$/.test(key)) return "e.g. the common kind";
  return "Type your " + key.toLowerCase() + "…";
}
function currentValues(p) {
  const values = {};
  const names = varsIn(p.prompt);
  $("modalVars").querySelectorAll(".var-field").forEach((w, i) => { values[names[i]] = w.querySelector("input").value; });
  return values;
}
function missingVars(p) {
  const values = currentValues(p);
  return varsIn(p.prompt).filter(v => !(values[v] || "").trim());
}
function exampleValueFor(v, promptId) {
  return placeholderFor(v, promptId).replace(/^e\.g\.\s*/i, "").replace(/…$/, "").trim();
}
function fillWithExamples() {
  const p = getPrompt(); if (!p) return;
  const names = varsIn(p.prompt);
  $("modalVars").querySelectorAll(".var-field").forEach((w, i) => {
    const inp = w.querySelector("input");
    if (!inp.value.trim()) inp.value = exampleValueFor(names[i], p.id);
  });
  saveVarCache(p);
  $("modalText").textContent = guardedText(p); syncAiLinks();
  if (state.tab === "run") { $("runPromptPreview").textContent = guardedText(p); syncRunWarning(); }
}
function saveVarCache(p) { if (p) state.varCache[p.id] = currentValues(p); }
/* Shared details carry across prompts within a visit (session only, never
   stored): type your role/company/name once — cover letter, interview prep
   and resume prompts reuse it instead of asking again. Whitelist only:
   identical blank names like [TOPIC] mean different things per prompt. */
const SHARED_VAR_KEYS = { "ROLE": "role", "TARGET JOB": "role", "COMPANY": "company", "YOUR NAME": "name" };
function sharedKeyFor(v) { return SHARED_VAR_KEYS[String(v).trim().toUpperCase()] || null; }
function syncRunWarning() {
  const p = getPrompt(); const box = $("runWarn"); if (!p || !box) return;
  const missing = missingVars(p);
  box.hidden = !missing.length;
  if (missing.length) $("runWarnText").textContent = "⚠️ " + missing.length + " blank" + (missing.length === 1 ? "" : "s") + " not filled in: " + missing.map(v => "[" + v + "]").join(", ") + ". Running now would send those brackets as-is. Fill them in on the Prompt tab, or use the example values:";
}
function fillVars(p, values) {
  let t = p.prompt;
  varsIn(p.prompt).forEach(v => {
    const val = (values[v] || "").trim() || "[" + v + "]";
    t = t.split("[" + v + "]").join(val);
  });
  return t;
}
/* ---------- guardrail toggles: append battle-tested rules to the prompt ---------- */
function guardrailSuffix() {
  const rules = [];
  if ($("grFluff").checked) rules.push("No fluff or introduction. Get straight to the answer.");
  if ($("grCite").checked) rules.push("Cite sources for factual claims. If you don't know something, say \"I don't know\" instead of guessing.");
  if ($("grTable").checked) rules.push("Output the result as a Markdown table where that fits.");
  if ($("grClarify").checked) rules.push("Ask clarifying questions first if anything in this request is ambiguous.");
  return rules.length ? "\n\nFollow these rules:\n- " + rules.join("\n- ") : "";
}
function guardedText(p) { return fillVars(p, currentValues(p)) + guardrailSuffix(); }
function b64url(s) { return btoa(unescape(encodeURIComponent(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }

function getPrompt() { return allPrompts().find(x => x.id === state.openId); }

/* ---------- categories / grid ---------- */
function renderCats() {
  const cats = ["All", ...new Set(allPrompts().map(p => p.category))];
  if (state.mine.length) cats.push("My prompts");
  catsEl.innerHTML = "";
  cats.forEach(c => {
    const b = document.createElement("button");
    const n = c === "My prompts" ? state.mine.length : c === "All" ? 0 : allPrompts().filter(p => p.category === c).length;
    b.className = "cat" + (state.cat === c ? " active" : ""); b.setAttribute("aria-pressed", state.cat === c ? "true" : "false"); b.setAttribute("aria-label",c+(c==="All"?"":" · "+n)+" — filter");
    b.textContent = c + (c === "All" ? "" : " · " + n);
    b.onclick = () => { state.cat = c; state.favsOnly = false; state.goal = null; state.q = ""; $("search").value = ""; render(); window.scrollTo(0, 0); };
    catsEl.appendChild(b);
  });
}
/* Plain-word searches that have no exact prompt yet map to the closest
   real prompts, so e.g. a food-truck owner typing "menu" lands on social
   captions / content calendar / food photos instead of a dead end. */
const SEARCH_SYNONYMS = {
  "menu": ["social caption", "content calendar", "food photography", "product description", "ad copy"],
  "restaurant": ["social caption", "content calendar", "food photography", "ad copy", "discount offer"],
  "food truck": ["social caption", "content calendar", "food photography", "ad copy", "discount offer"],
  "cafe": ["social caption", "content calendar", "food photography", "ad copy"],
  "bakery": ["social caption", "content calendar", "food photography", "ad copy"]
};
function searchHay(p) { return (p.title + " " + p.desc + " " + p.prompt).toLowerCase(); }
function exactSearchCount(q) {
  return allPrompts().filter(p => searchHay(p).includes(q)).length;
}
/* Forgiving search: plurals stem down ("captions" -> "caption",
   "stories" -> "story") and platform/shop names map to the prompts
   that actually serve them, so "Instagram captions" and "Etsy" land
   on real prompts instead of zero. */
const SEARCH_TOKEN_SYNONYMS = {
  "etsy": ["product description", "social caption"],
  "shopify": ["product description", "social caption"],
  "amazon": ["product description"],
  "ebay": ["product description"],
  "instagram": ["social caption", "social media"],
  "tiktok": ["social caption", "social media"],
  "facebook": ["social caption", "social media"],
  "reels": ["social caption", "social media"],
  "caption": ["caption"],
  "angry": ["customer review reply","complaint"], "mad": ["customer review reply"], "upset": ["customer review reply"],
  "complaint": ["customer review reply","complaints"], "late": ["customer review reply","delivery"],
  "refund": ["customer review reply"], "review": ["customer review reply","review"], "reviews": ["customer review reply"],
  "shop": ["small business","customer"], "store": ["small business","customer"], "customer": ["customer"],
  "google": ["google or yelp review"], "yelp": ["google or yelp review"], "apology": ["customer review reply"],
  "sorry": ["customer review reply"], "robotic": ["sound like the owner"], "human": ["sound like the owner"]
};
function stemWord(w) {
  if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y";
  if (w.length > 4 && /(ches|shes|xes|ses)$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !/(ss|us)$/.test(w)) return w.slice(0, -1);
  return w;
}
function searchTokens(q) {
  return q.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}
function tokenMatches(hay, tok) {
  if (hay.includes(tok) || hay.includes(stemWord(tok))) return true;
  const syn = SEARCH_TOKEN_SYNONYMS[tok] || SEARCH_TOKEN_SYNONYMS[stemWord(tok)];
  return !!(syn && syn.some(t => hay.includes(t)));
}
function forgivingMatch(p, q) {
  const hay = searchHay(p);
  if (hay.includes(q)) return true;
  const toks = searchTokens(q);
  return toks.length > 0 && toks.every(t => tokenMatches(hay, t));
}
function usedForgiving(q) {
  return searchTokens(q).some(t =>
    SEARCH_TOKEN_SYNONYMS[t] || SEARCH_TOKEN_SYNONYMS[stemWord(t)] || stemWord(t) !== t);
}
function filtered() {
  if (state.goal) {
    const byId = {};
    allPrompts().forEach(p => { byId[p.id] = p; });
    return state.goal.ids.map(id => byId[id]).filter(Boolean);
  }
  const q = state.q.trim().toLowerCase();
  const syn = SEARCH_SYNONYMS[q] || null;
  let list = allPrompts().filter(p => {
    if (state.favsOnly && !state.favs.has(p.id)) return false;
    if (state.cat === "My prompts" && !p.mine) return false;
    if (state.cat !== "All" && state.cat !== "My prompts" && p.category !== state.cat) return false;
    if (q) {
      const hay = searchHay(p);
      if (!forgivingMatch(p, q) && !(syn && syn.some(t => hay.includes(t)))) return false;
    }
    return true;
  });
  if (q && !list.length) { /* messy phrase: never dead-end — best partial matches */
    const toks = searchTokens(q).filter(t => !GOAL_STOP.has(t));
    list = allPrompts().map(p => { const t=p.title.toLowerCase(),d=p.desc.toLowerCase(),h=searchHay(p);
      let s=0; toks.forEach(tok=>{ if(t.includes(tok)||t.includes(stemWord(tok)))s+=5; else if(d.includes(tok))s+=3; else if(tokenMatches(h,tok))s+=1; });
      return {p,s}; }).filter(x=>x.s>0).sort((a,b)=>b.s-a.s).slice(0,6).map(x=>x.p);
  }
  if (q && list.length) { const toks=searchTokens(q);
    list=[...list].sort((a,b)=>{ const sc=p=>toks.reduce((n,tok)=>n+(p.title.toLowerCase().includes(tok)?5:p.desc.toLowerCase().includes(tok)?3:1),0); return sc(b)-sc(a); });
  } else if (!state.sort || state.sort === "default") list = [...list].sort((a,b)=>((a.category==="Fun")-(b.category==="Fun"))); /* Fun prompts de-emphasized: work prompts first, fun at bottom */
  if (state.sort === "az") list = [...list].sort((a, b) => a.title.localeCompare(b.title));
  if (state.sort === "votes") list = [...list].sort((a, b) => (state.votes[b.id] || 0) - (state.votes[a.id] || 0));
  if (window.WPStack && state.sort === "used") { const pf = WPStack.perf(); list = [...list].sort((a,b)=>((pf[b.id]||{}).used||0)-((pf[a.id]||{}).used||0)); }
  if (window.WPStack && state.sort === "rated") { const pf = WPStack.perf(); list = [...list].sort((a,b)=>WPStack.ratingScore(pf[b.id])-WPStack.ratingScore(pf[a.id])); }
  return list;
}

/* ---------- goal matcher: "I want an AI to..." ---------- */
const GOAL_CATS = { write: ["Writing"], code: ["Coding"], design: ["Images"], analyze: ["Business"], brainstorm: ["Marketing"] };
const GOAL_STOP = new Set(["a", "an", "the", "to", "for", "me", "my", "and", "of", "with", "in", "on", "i", "want", "please", "help", "can", "you", "it", "is"]);
function runGoal(text) {
  /* Unified search: the old "I want an AI to..." bar is gone. A goal-style
     query typed into the one search box ("write a cold email to a bakery
     owner") lands here when plain keyword matching finds nothing, and gets
     the top-3 matcher + first-blank prefill the goal bar used to give. */
  const raw = String(text || "").trim();
  const words = raw.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2 && !GOAL_STOP.has(w));
  const verb = words.find(w => GOAL_CATS[w]) || "";
  const cats = GOAL_CATS[verb] || [];
  let pool = cats.length ? allPrompts().filter(p => cats.includes(p.category)) : allPrompts();
  if (!pool.length) pool = allPrompts();
  const scored = pool.map(p => {
    const hay = (p.title + " " + p.desc + " " + p.prompt).toLowerCase();
    let sc = 0; words.forEach(w => { if (hay.includes(w)) sc++; });
    return { p, s: sc };
  });
  scored.sort((a, b) => b.s - a.s);
  state.goal = { verb, text: raw, ids: scored.slice(0, 3).map(x => x.p.id) };
  state.cat = "All"; state.q = raw; state.favsOnly = false;
  render();
}
function clearGoal() { state.goal = null; render(); }

function render() {
  renderCats();
  const list = filtered();
  grid.innerHTML = "";
  $("empty").hidden = list.length > 0;
  $("resultCount").textContent = list.length + " prompt" + (list.length === 1 ? "" : "s");
  /* Search feedback where the visitor is actually looking: live count
     right under the search box (results sit screens below the email /
     testimonial blocks), and "New this week" steps aside while searching. */
  const q = state.q.trim();
  const ntw = $("new-this-week");
  if (ntw) ntw.hidden = !!q || !!state.goal;
  /* While a search is active, Prompt of the Day and both category rows
     step aside so results are not buried under them. */
  const searching = !!q || !!state.goal;
  const potd = $("potd"); if (potd && searching) potd.hidden = true;
  else if (potd && potd.dataset.ready) potd.hidden = false;
  if (catsEl) catsEl.hidden = searching;
  const catBrowse = $("catBrowse"); if (catBrowse) catBrowse.hidden = searching;
  /* Demo box + control row step aside too, so the result is the next
     thing under the search box instead of buried below them. */
  const demoBox = $("demoBox"); if (demoBox) demoBox.hidden = searching;
  const trendsBox = $("trendsBox"); if (trendsBox && trendsBox.dataset.ready) trendsBox.hidden = searching;
  const toolbar = document.querySelector(".toolbar"); if (toolbar) toolbar.hidden = searching;
  ["minePanel", "submitPanel", "contactPanel"].forEach(id => {
    const panel = $(id); if (panel && searching) panel.hidden = true;
  });
  const ss = $("searchStatus");
  if (ss) {
    if (state.goal) {
      ss.hidden = false;
      ss.innerHTML = "<strong>Top 3 for \u201c" + esc(state.goal.text) + "\u201d</strong> \u2014 open one and your goal is already filled into its first blank. Results below \u2193";
    } else if (!q) { ss.hidden = true; ss.textContent = ""; }
    else if (!list.length) {
      ss.hidden = false;
      ss.innerHTML = "No prompts match <strong>“" + esc(q) + "”</strong> yet — try " +
        ["review reply", "email", "resume"].map(w =>
          '<button type="button" class="suggest-chip" data-try-search="' + w + '">' + w + "</button>").join(" ") +
        ' or <a href="requests.html">request it</a>.';
    } else if ((SEARCH_SYNONYMS[q.toLowerCase()] || usedForgiving(q)) && !exactSearchCount(q.toLowerCase())) {
      ss.hidden = false;
      ss.innerHTML = "No exact <strong>“" + esc(q) + "”</strong> prompt yet — <strong>" + list.length + " close match" + (list.length === 1 ? "" : "es") + "</strong> below ↓";
    } else {
      ss.hidden = false;
      ss.innerHTML = "<strong>" + list.length + " prompt" + (list.length === 1 ? "" : "s") + "</strong> " + (list.length === 1 ? "matches" : "match") + " “" + esc(q) + "” — results below ↓";
    }
  }
  const et = $("emptyText");
  if (et && !list.length) et.textContent = q ? "😶 No prompts match “" + q + "” yet." : "😶 No prompts match that search.";
  $("favsBtn").setAttribute("aria-pressed", state.favsOnly ? "true" : "false"); $("activeFilter").textContent = state.favsOnly ? "· ♥ favorites" : (state.cat !== "All" ? "· " + state.cat : "");
  list.forEach(p => {
    const card = document.createElement("div");
    card.className = "card";
    const v = state.votes[p.id] || 0;
    card.innerHTML =
      '<div class="card-top"><span class="badge">' + esc(p.mine ? "My prompt · " + p.category : p.category) + '</span><span>' +
      (p.mine ? '<button class="del-mine" aria-label="✕ Delete my prompt">✕</button>' : "") +
      '<button class="fav' + (state.favs.has(p.id) ? " active" : "") + '" aria-pressed="' + (state.favs.has(p.id) ? "true" : "false") + '" aria-label="' + (state.favs.has(p.id) ? "♥" : "♡") + ' Save ' + p.title.replace(/"/g,"") + ' to favorites">' +
      (state.favs.has(p.id) ? "♥" : "♡") + "</button></span></div>" +
      "<h3>" + esc(p.title) + "</h3><p>" + esc(p.desc) + "</p>" +
      '<div class="card-foot"><span>' +
      (window.WPStack ? '<button class="thumb-up" aria-label="👍 Thumbs up (this browser)" title="Works for me (saved in this browser)">👍' + (((WPStack.perf()[p.id]||{}).up)||"") + '</button><button class="thumb-down" aria-label="👎 Thumbs down (this browser)" title="Did not work (saved in this browser)">👎</button>' +
      '<span class="fine" title="Deterministic lint heuristic"> lint ' + WPStack.lint(p.prompt).score + '</span>' +
      (((WPStack.perf()[p.id]||{}).used) ? '<span class="fine"> · used ' + WPStack.perf()[p.id].used + '×</span>' : '') : '') +
      '</span>' +
      '<span class="card-foot-right"><button class="mini-try" aria-label="▶ Try ' + p.title.replace(/"/g,"") + '">▶ Run free</button><button class="mini-copy" aria-label="📋 Copy ' + p.title.replace(/"/g,"") + ' prompt">📋 Copy</button></span></div>';
    card.querySelector(".fav").onclick = e => { e.stopPropagation(); toggleFav(p.id); };
    const tu = card.querySelector(".thumb-up"), td = card.querySelector(".thumb-down");
    if (tu) tu.onclick = e => { e.stopPropagation(); WPStack.rate(p.id, 1); render(); };
    if (td) td.onclick = e => { e.stopPropagation(); WPStack.rate(p.id, -1); render(); };
    const del = card.querySelector(".del-mine");
    if (del) del.onclick = e => { e.stopPropagation(); deleteMine(p.id); };
    card.querySelector(".mini-copy").onclick = e => { e.stopPropagation(); if (window.WPStack) WPStack.recordUsed(p.id); copyText(fillVars(p, {}), e.target); };
    card.querySelector(".mini-try").onclick = e => { e.stopPropagation(); openModal(p.id, "run", true); };
    card.onclick = () => openModal(p.id, "prompt");
    grid.appendChild(card);
  });
}
function toggleFav(id) {
  state.favs.has(id) ? state.favs.delete(id) : state.favs.add(id);
  saveFavs(); updateFavCount(); render();
  if (state.openId === id) syncModalFav();
}

/* ---------- modal + tabs ---------- */
function setTab(name) {
  state.tab = name;
  document.querySelectorAll(".tab").forEach(t => {
    const on = t.dataset.tab === name;
    t.classList.toggle("active", on);
    t.setAttribute("aria-selected", on ? "true" : "false"); t.tabIndex = on ? 0 : -1;
  });
  ["prompt", "run", "agent"].forEach(n => { $("pane-" + n).hidden = n !== name; });
  if (name === "run" && state.openId) {
    const p = getPrompt();
    if (p) { $("runPromptPreview").textContent = guardedText(p); syncRunWarning(); }
  }
  /* On a phone the visitor may be scrolled deep in the Prompt pane;
     switching panes shrinks the modal and the change happens off-screen,
     which reads as "the tab does nothing". Bring the tabs back into view. */
  const bd = $("modalBackdrop");
  if (bd && !bd.hidden) bd.scrollTop = 0;
}
/* Delegated on the container so taps on the label spans inside a tab
   button always land, even if the buttons are ever re-rendered. */
document.querySelector(".tabs").addEventListener("click", e => {
  const t = e.target.closest(".tab");
  if (t) setTab(t.dataset.tab);
});

let modalReturnFocus=null;
function openModal(id, tab, focusFirst) { modalReturnFocus=document.activeElement;
  const p = allPrompts().find(x => x.id === id);
  if (!p) return;
  if (state.openId && state.openId !== id) saveVarCache(getPrompt());
  state.openId = id;
  $("modalCat").textContent = p.category;
  $("modalTitle").textContent = p.title;
  $("modalDesc").textContent = p.desc;
  const varsBox = $("modalVars"); varsBox.innerHTML = "";
  const cached = state.varCache[id] || {};
  varsIn(p.prompt).forEach(v => {
    const wrap = document.createElement("div");
    wrap.className = "var-field";
    wrap.innerHTML = "<label>[" + esc(v) + "]</label>";
    const inp = document.createElement("input");
    inp.placeholder = placeholderFor(v, id);
    inp.setAttribute("aria-label", v);
    if (cached[v]) inp.value = cached[v];
    else { const sk = sharedKeyFor(v); if (sk && state.sharedVars[sk]) { inp.value = state.sharedVars[sk]; inp.dataset.carried = "1"; } }
    inp.oninput = () => { const sk = sharedKeyFor(v); if (sk) { const val = inp.value.trim(); if (val) state.sharedVars[sk] = val; else delete state.sharedVars[sk]; } saveVarCache(p); $("modalText").textContent = guardedText(p); syncAiLinks(); };
    const row = document.createElement("div");
    row.className = "var-row";
    row.appendChild(inp); row.appendChild(micButton(inp));
    wrap.appendChild(row); varsBox.appendChild(wrap);
  });
  const vh = $("varsHint"); if (vh) vh.hidden = !varsBox.children.length;
  if (state.goal && state.goal.text) {
    const first = varsBox.querySelector("input");
    if (first && !first.value.trim()) first.value = state.goal.text;
  }
  if (state.pendingFill) {
    const first = varsBox.querySelector("input");
    if (first) first.value = state.pendingFill;
    state.pendingFill = null;
  }
  if (state.pendingVars) {
    varsBox.querySelectorAll("input").forEach(inp => {
      const slug = (inp.getAttribute("aria-label") || "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
      if (state.pendingVars[slug] !== undefined) inp.value = state.pendingVars[slug];
    });
    state.pendingVars = null;
  }
  $("modalText").textContent = guardedText(p);
  $("copiedTip").hidden = true;
  syncModalFav(); syncAiLinks(); syncModalShare(); loadModalExample(p);
  $("imgGen").hidden = p.category !== "Images";
  resetRunPane(); resetAgentPane();
  setTab(tab || "prompt");
  $("modalBackdrop").hidden = false;
  document.body.style.overflow = "hidden";
  if (focusFirst) { const first = varsBox.querySelector("input"); const tgt=(first && window.matchMedia && matchMedia("(hover: hover)").matches)?first:$("modalClose"); if(tgt) tgt.focus({preventScroll:true}); }
  try { history.replaceState(null, "", "#p=" + id); } catch (e) {}
}
const exampleCache = {};
async function loadModalExample(p) {
  const box = $("modalExample"); if (!box) return;
  box.hidden = true;
  if (!p || p.mine || !/^[a-z]+\d+$/.test(p.id)) return;
  try {
    let ex = exampleCache[p.id];
    if (!ex) {
      const r = await fetch("prompt/" + p.id + ".html");
      if (!r.ok) return;
      const doc = new DOMParser().parseFromString(await r.text(), "text/html");
      const h = [...doc.querySelectorAll("h2")].find(x => x.textContent.trim() === "Example output");
      if (!h) return;
      let inputs = "", text = "", el = h.nextElementSibling;
      while (el && el.tagName !== "H2") {
        if (el.tagName === "P" && /Sample inputs:/.test(el.textContent)) inputs = el.textContent.replace(/^\s*Sample inputs:\s*/, "").trim();
        if (el.tagName === "PRE") { text = el.textContent.trim(); break; }
        el = el.nextElementSibling;
      }
      if (!text) return;
      ex = { inputs, text }; exampleCache[p.id] = ex;
    }
    if (state.openId !== p.id) return; // modal moved on while fetching
    $("modalExampleInputs").textContent = ex.inputs ? "Sample inputs: " + ex.inputs : "";
    $("modalExampleInputs").hidden = !ex.inputs;
    $("modalExampleText").innerHTML = renderMarkdown(ex.text);
    $("modalExampleLink").href = "prompt/" + p.id + ".html";
    box.hidden = false;
  } catch (e) { /* example is proof, not a blocker: stay hidden on failure */ }
}
function syncModalShare() {
  const p = getPrompt(); if (!p) return;
  const url = "https://wantprompt.com/prompt/" + p.id + ".html";
  const text = p.title + " \u2014 free AI prompt";
  $("modalShareX").href = "https://x.com/intent/tweet?text=" + encodeURIComponent(text) + "&url=" + encodeURIComponent(url);
  $("modalShareReddit").href = "https://www.reddit.com/submit?url=" + encodeURIComponent(url) + "&title=" + encodeURIComponent(text);
  $("modalShareLinkedIn").href = "https://www.linkedin.com/sharing/share-offsite/?url=" + encodeURIComponent(url);
}
function syncModalFav() {
  const b = $("modalFav"), on = state.favs.has(state.openId);
  b.classList.toggle("active", on); b.textContent = on ? "♥" : "♡";
}
function closeModal() { const rf=modalReturnFocus; modalReturnFocus=null; if(rf&&rf.focus) setTimeout(()=>rf.focus({preventScroll:true}),0); saveVarCache(getPrompt()); $("modalBackdrop").hidden = true; document.body.style.overflow = ""; state.openId = null; try { history.replaceState(null, "", location.pathname + location.search); } catch (e) {} }

async function copyText(text, btn) {
  try { await navigator.clipboard.writeText(text); }
  catch (e) {
    const ta = document.createElement("textarea");
    ta.value = text; document.body.appendChild(ta); ta.select();
    document.execCommand("copy"); ta.remove();
  }
  if (btn) {
    if (!btn.dataset.origLabel) btn.dataset.origLabel = btn.textContent;
    btn.textContent = "✓ Copied";
    clearTimeout(btn._copyTimer);
    btn._copyTimer = setTimeout(() => { btn.textContent = btn.dataset.origLabel; delete btn.dataset.origLabel; }, 3500);
  }
}

/* ---------- Try with AI ---------- */
function resetRunPane() {
  $("runStatus").hidden = true; $("runOutput").hidden = true;
  $("runError").hidden = true; $("runRegen").hidden = true; $("runCopyResp").hidden = true; $("runListen").hidden = true;
  $("imgStatus").hidden = true; $("imgOut").hidden = true; $("imgNew").hidden = true;
  if (speaking && "speechSynthesis" in window) { speechSynthesis.cancel(); speaking = false; }
  $("runBtn").disabled = false;
}
async function runPrompt() {
  const p = getPrompt(); if (!p) return;
  const missing = missingVars(p);
  if (missing.length) {
    syncRunWarning();
    const box = $("runWarn");
    if (box) box.scrollIntoView({ behavior: "smooth", block: "center" });
    return; // never send raw [BRACKETS] silently
  }
  const filled = guardedText(p);
  $("runError").hidden = true; $("runOutput").hidden = true;
  $("runStatus").hidden = false; $("runStatusText").textContent = "Thinking…";
  $("runBtn").disabled = true; $("runCopyResp").hidden = true;
  const regen = $("runRegen");
  if (!regen.hidden) { regen.disabled = true; regen.textContent = "↻ Regenerating…"; }
  $("runStatus").scrollIntoView({ behavior: "smooth", block: "center" });
  try {
    const out = await aiChat([
      { role: "system", content: "You are a helpful AI assistant. Follow the user's instructions exactly and completely." },
      { role: "user", content: filled }
    ], t => { $("runStatus").hidden = false; $("runStatusText").textContent = t; },
    partial => { $("runOutput").innerHTML = renderMarkdown(partial); $("runOutput").hidden = false; $("runStatus").hidden = true; });
    $("runOutput").innerHTML = renderMarkdown(out); $("runOutput").hidden = false;
    $("runRegen").hidden = false; $("runCopyResp").hidden = false; $("runListen").hidden = false;
    if (window.WPStack) { WPStack.recordUsed(p.id); WPStack.saveOutput({title:p.title,kind:"run",prompt_id:p.id,input:filled,output:out}); }
  } catch (err) {
    $("runError").innerHTML = aiErrorHTML(filled); $("runError").hidden = false;
  }
  $("runStatus").hidden = true; $("runBtn").disabled = false;
  regen.disabled = false; regen.textContent = "↻ Regenerate";
}

/* ---------- Agent mode ---------- */
let agentFinal = "";
function resetAgentPane() {
  $("agentSteps").innerHTML = ""; $("agentError").hidden = true;
  $("agentCopyFinal").hidden = true; $("agentListen").hidden = true; $("agentBtn").disabled = false;
  agentFinal = "";
}
function agentStepEl(n, title) {
  const d = document.createElement("div");
  d.className = "agent-step pending";
  d.innerHTML = '<div class="agent-step-head"><span class="agent-num">' + n + '</span><span>' + esc(title) + '</span><span class="agent-state"></span></div><pre class="agent-body" hidden></pre>';
  $("agentSteps").appendChild(d);
  return d;
}
function setStepState(el, st, body) {
  el.className = "agent-step " + st;
  el.querySelector(".agent-state").textContent = st === "working" ? "⏳" : st === "done" ? "✓" : "";
  if (body !== undefined) { const b = el.querySelector(".agent-body"); b.hidden = false; b.innerHTML = renderMarkdown(body); }
}
async function runAgent() {
  const p = getPrompt(); if (!p) return;
  const missingA = missingVars(p);
  if (missingA.length) {
    resetAgentPane();
    $("agentError").innerHTML = "⚠️ Fill in " + missingA.map(v => "[" + esc(v) + "]").join(", ") + " on the Prompt tab first — or open Try AI and tap \u201cFill with examples\u201d. Nothing was sent.";
    $("agentError").hidden = false;
    return;
  }
  resetAgentPane();
  $("agentBtn").disabled = true; $("agentError").hidden = true;
  const filled = fillVars(p, currentValues(p));
  let agentStepLabel = "1/3 Drafting…";
  const agentStatus = t => {
    const el = document.querySelector(".agent-step.working .agent-state");
    if (el) el.textContent = "⏳ " + agentStepLabel + " " + t;
  };
  const agentToken = partial => {
    const el = document.querySelector(".agent-step.working .agent-body");
    if (el) { el.hidden = false; el.innerHTML = renderMarkdown(partial); }
  };
  const s1 = agentStepEl(1, "1/3 Drafting — AI writes a first version");
  const s2 = agentStepEl(2, "2/3 Critiquing — AI finds the weaknesses");
  const s3 = agentStepEl(3, "3/3 Polishing — AI rewrites using the critique");
  try {
    setStepState(s1, "working");
    const draft = await aiChat([
      { role: "system", content: "You are a helpful AI assistant. Follow the user's instructions exactly and completely." },
      { role: "user", content: filled }
    ], agentStatus, agentToken);
    setStepState(s1, "done", draft);

    agentStepLabel = "2/3 Critiquing…"; setStepState(s2, "working");
    const critique = await aiChat([
      { role: "system", content: "You are a ruthless but constructive critic. Find real weaknesses: inaccuracies, vagueness, missing pieces, weak structure. Be specific." },
      { role: "user", content: "Critique this AI-generated output. List the top 3-5 specific weaknesses as bullets. No praise, no fluff:\n\n" + draft }
    ], agentStatus, agentToken);
    setStepState(s2, "done", critique);

    agentStepLabel = "3/3 Polishing…"; setStepState(s3, "working");
    const final = await aiChat([
      { role: "system", content: "You are an expert editor. Rewrite and improve. Output ONLY the improved version — no commentary, no headers about what you changed." },
      { role: "user", content: "Rewrite this draft, fixing every issue in the critique below. Output only the improved version.\n\nDRAFT:\n" + draft + "\n\nCRITIQUE:\n" + critique }
    ], agentStatus, agentToken);
    setStepState(s3, "done", final);
    agentFinal = final;
    $("agentCopyFinal").hidden = false; $("agentListen").hidden = false;
    $("agentCopyFinal").onclick = e => copyText(stripMarkdown(final), e.target);
  } catch (err) {
    $("agentError").innerHTML = aiErrorHTML(filled); $("agentError").hidden = false;
    document.querySelectorAll(".agent-step.working").forEach(el => setStepState(el, "pending"));
  }
  $("agentBtn").disabled = false;
}

/* ---------- prompt of the day ---------- */
function showPotd() {
  if (!state.prompts.length) return;
  const day = Math.floor(Date.now() / 86400000);
  const p = state.prompts[day % state.prompts.length];
  $("potdLink").textContent = p.title + " →"; $("potdLink").setAttribute("aria-label", p.title + " → prompt of the day");
  $("potdLink").onclick = () => openModal(p.id, "prompt");
  $("potd").dataset.ready = "1";
  $("potd").hidden = !!(state.q.trim() || state.goal);
}

/* ---------- toolbar: theme / layout / text / sort / panels ---------- */
function togglePanel(id) {
  ["minePanel", "submitPanel", "contactPanel"].forEach(p => { if (p !== id) $(p).hidden = true; });
  $(id).hidden = !$(id).hidden;
  if (!$(id).hidden) $(id).scrollIntoView({ behavior: "smooth", block: "center" });
}
$("themeBtn").onclick = () => {
  localStorage.setItem("wp_theme", document.body.classList.contains("light") ? "dark" : "light");
  applyPrefs();
};
$("layoutBtn").onclick = () => {
  localStorage.setItem("wp_layout", document.body.classList.contains("list") ? "grid" : "list");
  applyPrefs();
};
$("textBtn").onclick = () => {
  const cur = localStorage.getItem("wp_text") || "m";
  localStorage.setItem("wp_text", cur === "m" ? "l" : cur === "l" ? "s" : "m");
  applyPrefs();
};
$("sortSel").onchange = e => { state.sort = e.target.value; render(); };
$("mineBtn").onclick = () => togglePanel("minePanel");
$("submitBtn").onclick = () => togglePanel("submitPanel");
$("contactBtn").onclick = () => togglePanel("contactPanel");
$("footerSubmit").onclick = e => { e.preventDefault(); togglePanel("submitPanel"); window.scrollTo(0, 0); };
$("footerContact").onclick = e => { e.preventDefault(); togglePanel("contactPanel"); window.scrollTo(0, 0); };
$("mineSave").onclick = () => {
  const title = $("mineTitle").value.trim(), prompt = $("minePrompt").value.trim();
  const st = $("mineStatus");
  if (!title || !prompt) { st.textContent = "Title and prompt text are required."; st.className = "panel-status err"; return; }
  state.mine.push({ id: "mine-" + Date.now(), title, category: $("mineCat").value, desc: $("mineDesc").value.trim() || "Your custom prompt.", prompt, mine: true });
  if (!saveMine()) { state.mine.pop(); st.textContent = "Couldn't save — browser storage is full. Export a backup, then delete old prompts."; st.className = "panel-status err"; return; }
  ["mineTitle", "mineDesc", "minePrompt"].forEach(i => $(i).value = "");
  st.textContent = "Saved — it now appears in the library."; st.className = "panel-status ok";
  render();
};
async function postForm(url, body, statusEl, okMsg) {
  const st = $(statusEl);
  st.textContent = "Sending…"; st.className = "panel-status";
  const fd = new FormData();
  fd.append("_captcha", "false"); fd.append("_template", "table");
  fd.append("_subject", url === "/api/submit" ? "WantPrompt prompt submission" : "WantPrompt contact message");
  for (const k in body) fd.append(k, body[k]);
  try {
    const r = await fetch("https://formsubmit.co/ajax/jarrenmopar@gmail.com", { method: "POST", headers: { "Accept": "application/json" }, body: fd });
    const d = await r.json().catch(() => ({}));
    if (r.ok && d.success === "true") { st.textContent = okMsg; st.className = "panel-status ok"; }
    else { st.textContent = "Couldn't send right now — try again later."; st.className = "panel-status err"; }
  } catch (e) { st.textContent = "Couldn't send right now — try again later."; st.className = "panel-status err"; }
}
$("subSend").onclick = () => postForm("/api/submit",
  { title: $("subTitle").value.trim(), category: $("subCat").value, prompt: $("subPrompt").value.trim(), name: $("subName").value.trim() },
  "subStatus", "Thanks! Your submission is in the review queue.");
$("ctSend").onclick = () => postForm("/api/contact",
  { name: $("ctName").value.trim(), email: $("ctEmail").value.trim(), message: $("ctMsg").value.trim() },
  "ctStatus", "Message sent. Thanks!");
$("exportBtn").onclick = () => {
  const blob = new Blob([JSON.stringify({ favs: [...state.favs], mine: state.mine }, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = "wantprompt-backup.json"; a.click();
  URL.revokeObjectURL(a.href);
};
$("importFile").onchange = e => {
  const f = e.target.files[0]; if (!f) return;
  const r = new FileReader();
  r.onload = () => {
    try {
      const data = JSON.parse(r.result);
      if (Array.isArray(data.favs)) data.favs.forEach(id => state.favs.add(id));
      if (Array.isArray(data.mine)) {
        const have = new Set(state.mine.map(p => p.id));
        data.mine.forEach(p => { if (p && p.id && p.title && p.prompt && !have.has(p.id)) state.mine.push(p); });
      }
      saveFavs(); saveMine(); updateFavCount(); render();
    } catch (err) { /* ignore bad file */ }
  };
  r.readAsText(f);
};

/* ---------- wiring ---------- */
$("modalClose").onclick = closeModal;
$("modalBackdrop").onclick = e => { if (e.target === $("modalBackdrop")) closeModal(); };
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && !$("modalBackdrop").hidden) closeModal();
  if (e.key === "Tab" && !$("modalBackdrop").hidden) { const els=[...$("modalBackdrop").querySelectorAll('button:not([disabled]),a[href],input,select,textarea,[tabindex]:not([tabindex="-1"])')].filter(el=>el.offsetParent!==null||el===document.activeElement); if(els.length){const first=els[0],last=els[els.length-1]; if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();} else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}} }
  if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && document.activeElement && document.activeElement.classList.contains("tab")) { const tabs=[...document.querySelectorAll(".tab")]; let i=tabs.indexOf(document.activeElement); i=(i+(e.key==="ArrowRight"?1:-1)+tabs.length)%tabs.length; tabs[i].focus(); tabs[i].click(); }
  if (e.key === "/" && document.activeElement !== $("search") && $("modalBackdrop").hidden) { e.preventDefault(); $("search").focus(); }
});
$("modalFav").onclick = () => toggleFav(state.openId);
$("modalCopy").onclick = e => {
  const p = getPrompt();
  copyText(guardedText(p), e.target);
  const tip = $("copiedTip"); tip.hidden = false;
  clearTimeout(tip._hideTimer);
  tip._hideTimer = setTimeout(() => { tip.hidden = true; }, 4000);
};
$("modalShareApp").onclick = e => {
  const p = getPrompt(); if (!p) return;
  const url = location.origin + location.pathname.replace(/[^/]*$/, "") + "app.html#s=" + b64url(JSON.stringify({ t: p.title, p: p.prompt }));
  copyText(url, e.target);
};
$("guardrails").addEventListener("change", () => {
  const p = getPrompt(); if (!p) return;
  $("modalText").textContent = guardedText(p); syncAiLinks();
  if (state.tab === "run") $("runPromptPreview").textContent = guardedText(p);
});
$("modalShare").onclick = e => {
  copyText(location.origin + location.pathname + "#p=" + state.openId, e.target);
};
$("runBtn").onclick = runPrompt;
$("runRegen").onclick = runPrompt;
$("runFillExamples").onclick = fillWithExamples;
$("runListen").onclick = e => speakText($("runOutput").textContent, e.target);
$("agentListen").onclick = e => speakText(stripMarkdown(agentFinal), e.target);
$("imgGenBtn").onclick = generateImage;
$("imgNew").onclick = generateImage;
$("mineMic").onclick = e => dictateInto($("minePrompt"), e.target);
$("runCopyResp").onclick = e => copyText(stripMarkdown($("runOutput").textContent), e.target);
$("agentBtn").onclick = runAgent;
let _searchT;$("search").oninput = e => { state.q = e.target.value; state.favsOnly = false; state.goal = null; clearTimeout(_searchT); _searchT=setTimeout(render,120); };

/* WebMCP declarative search tool: the search form carries toolname /
   tooldescription attributes (see index.html). Human behavior is unchanged
   (submit never navigates); when an agent invokes it, the browser pre-fills
   the query and we answer with the match list via respondWith(). */
$("searchForm").addEventListener("submit", e => {
  e.preventDefault();
  state.q = $("search").value; state.cat = "All"; state.favsOnly = false; state.goal = null; render();
  /* Goal-style phrase with no keyword hits -> top-3 goal matcher. */
  const meaningful = state.q.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2 && !GOAL_STOP.has(w));
  if (state.q.trim() && !filtered().length && meaningful.length >= 3) runGoal(state.q);
  if (!e.agentInvoked && state.q.trim()) {
    /* Take the visitor to the results on submit instead of leaving them
       staring at the search box (email/testimonial forms sit below results). */
    const target = filtered().length ? document.querySelector(".result-meta") : $("empty");
    if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  if (e.agentInvoked && typeof e.respondWith === "function") {
    const list = filtered();
    const top = list.slice(0, 8).map(p => p.id + ": " + p.title + " (" + p.category + ", https://wantprompt.com/#p=" + p.id + ")");
    e.respondWith(Promise.resolve(list.length
      ? "Found " + list.length + " prompt" + (list.length === 1 ? "" : "s") + " matching \"" + state.q.trim() + "\":\n" + top.join("\n")
      : "No prompts match \"" + state.q.trim() + "\". Try broader keywords like email, resume, logo, or marketing."));
  }
});
const qt=$("quickTask"); if(qt) qt.addEventListener("submit",e=>{e.preventDefault();const v=$("quickInput").value.trim();if(!v){$("quickInput").focus();return;}$("search").value=v;state.q=v;state.cat="All";state.goal=null;render();const first=filtered()[0];if(first)openModal(first.id,"run",true);});
document.addEventListener("click",e=>{const o=e.target.closest&&e.target.closest("[data-open-prompt]");if(o){openModal(o.dataset.openPrompt,"run",true);return;}const s=e.target.closest&&e.target.closest("[data-quick-search]");if(s){$("search").value=s.dataset.quickSearch;state.q=s.dataset.quickSearch;state.cat="All";state.goal=null;render();const f=filtered()[0];if(f)openModal(f.id,"run",true);}});
$("clearSearch").onclick = () => { $("search").value = ""; state.q = ""; state.goal = null; render(); $("search").focus(); };
/* Delegated so suggestion chips rendered later (zero-results status)
   work the same as the static empty-state buttons. */
document.addEventListener("click", e => {
  const b = e.target.closest ? e.target.closest("[data-try-search]") : null;
  if (!b) return;
  $("search").value = b.dataset.trySearch;
  state.q = b.dataset.trySearch; state.cat = "All"; state.favsOnly = false; state.goal = null; render();
  const target = document.querySelector(".result-meta");
  if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
});
$("homeLink").onclick = e => { e.preventDefault(); state.cat = "All"; state.q = ""; state.favsOnly = false; state.goal = null; $("search").value = ""; render(); window.scrollTo(0, 0); };
$("favsBtn").onclick = () => { state.favsOnly = !state.favsOnly; state.goal = null; render(); window.scrollTo(0, 0); };
$("randomBtn").onclick = () => {
  const list = filtered();
  if (list.length) openModal(list[Math.floor(Math.random() * list.length)].id, "prompt");
};

fetch("prompts.json?v=3")
  .then(r => r.json())
  .then(data => {
    state.prompts = data; loadFavs(); loadMine();
    try { state.voted = new Set(JSON.parse(localStorage.getItem("wp_voted") || "[]")); } catch (e) {}
    try { const lc = JSON.parse(localStorage.getItem("wp_vote_counts") || "{}"); for (const k in lc) state.votes[k] = (state.votes[k] || 0) + lc[k]; } catch (e) {}
    applyPrefs(); updateFavCount(); render(); showPotd(); fetchVotes();
    const m = location.hash.match(/^#p=([A-Za-z0-9_-]+)$/);
    const qp = new URLSearchParams(location.search);
    const deepId = qp.get("prompt") || qp.get("p");
    if (deepId) {
      state.pendingFill = (qp.get("fill") || "").slice(0, 200) || null;
      state.pendingVars = {};
      qp.forEach((val, key) => { if (key.startsWith("var_")) state.pendingVars[key.slice(4).toLowerCase()] = val.slice(0, 500); });
      openModal(deepId, "prompt");
    }
    else if (m) openModal(m[1], "prompt");
  })
  .catch(() => { grid.innerHTML = "<p style='color:var(--muted)'>Couldn't load the prompt library. Try refreshing.</p>"; });

/* Top nav scroll hint: fade the right edge only while more tabs are hidden
   off-screen, so phone visitors can tell the nav scrolls sideways. */
(function () {
  const nav = document.querySelector(".main-nav");
  if (!nav) return;
  const update = () => {
    const more = nav.scrollWidth - nav.clientWidth - nav.scrollLeft > 8;
    nav.classList.toggle("can-scroll", more);
    const wrap = nav.closest(".nav-wrap"); if (wrap) wrap.classList.toggle("can-scroll", more);
  };
  nav.addEventListener("scroll", update, { passive: true });
  window.addEventListener("resize", update);
  update();
})();

/* ---------- PWA: installable + offline shell ---------- */
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  });
}

/* ---------- Prompt today's trends (Google Trends via relay) ---------- */
(function () {
  const box = $("trendsBox"), chips = $("trendsChips");
  if (!box || !chips) return;
  const ctl = ("AbortController" in window) ? new AbortController() : null;
  if (ctl) setTimeout(() => ctl.abort(), 6000); // tunnel can take 5-20s; late pop-in = layout shift, skip instead
  fetch("https://relay.wantprompt.com/mcp/api/v1/trends?geo=US", ctl ? { signal: ctl.signal } : undefined)
    .then(r => r.json())
    .then(d => {
      const seen = new Set();
      const list = (d && d.trends || []).map(t => t && ({ term: t.term || t.topic, volume: t.volume })).filter(t => t.term && !seen.has(t.term.toLowerCase()) && seen.add(t.term.toLowerCase())).slice(0, 10);
      if (!list.length) return; // stay hidden on empty/error
      list.forEach(t => {
        const b = document.createElement("button");
        b.type = "button"; b.className = "trends-chip";
        b.textContent = t.term;
        if (t.volume) { const s = document.createElement("span"); s.className = "t-traffic"; s.textContent = t.volume.toLocaleString() + "+ searches"; b.appendChild(s); }
        b.title = "Catch me up on " + t.term;
        b.setAttribute("aria-label", "Catch me up on " + t.term + (t.volume ? ", about " + t.volume.toLocaleString() + " searches" : ""));
        b.onclick = () => {
          if (state.prompts.length) { state.pendingFill = t.term; openModal("l15", "prompt"); }
          else location.href = "/?prompt=l15&fill=" + encodeURIComponent(t.term);
        };
        chips.appendChild(b);
      });
      const foot = box.querySelector(".trends-foot");
      const upd = d.updated_at || d.fetched_at; if (foot && upd) { const mins = Math.max(0, Math.round((Date.now() - Date.parse(upd)) / 60000));
        foot.textContent = ""; foot.append("Data source: ");
        const ga = document.createElement("a"); ga.href = "https://trends.google.com"; ga.target = "_blank"; ga.rel = "noopener"; ga.textContent = "Google Trends"; foot.appendChild(ga);
        foot.append(" · US · updated " + (mins < 2 ? "just now" : mins < 90 ? mins + " min ago" : Math.round(mins / 60) + "h ago") + (d.stale ? " (may be stale)" : "") + " · runs the free Catch Me Up prompt"); }
      box.dataset.ready = "1"; box.hidden = false;
    })
    .catch(() => {}); // silent: section never shows on failure
})();

/* ---------- BYOK mount + shareable prompt URL ---------- */
if (window.WPAI && document.getElementById("byokMount")) WPAI.mountBYOK(document.getElementById("byokMount"));
(function(){
  const foot = document.querySelector(".modal-foot"); if (!foot || !window.WPAI) return;
  const b = document.createElement("button"); b.className = "btn"; b.id = "modalShareUrl";
  b.textContent = "🔗 Copy shareable URL"; b.title = "Encodes this prompt + filled variables in the link — no account";
  b.onclick = async () => {
    const p = getPrompt(); if (!p) return;
    const enc = await WPAI.encodeShare({ t: p.title, p: guardedText(p), vars: currentValues(p), id: p.id });
    const url = location.origin + "/workspace.html#p=" + enc;
    try { await navigator.clipboard.writeText(url); b.textContent = "✓ URL copied"; }
    catch (e) { b.textContent = url; }
    setTimeout(() => b.textContent = "🔗 Copy shareable URL", 2500);
  };
  foot.appendChild(b);
})();

// local-only search log (never sent)
document.addEventListener('input',e=>{if(e.target&&/search/i.test(e.target.id+' '+e.target.placeholder)){try{let l=JSON.parse(localStorage.getItem('wp-search-log')||'[]');let v=e.target.value.trim();if(v.length>2&&l[l.length-1]!==v){l.push(v);localStorage.setItem('wp-search-log',JSON.stringify(l.slice(-100)))}}catch(_){}}});
