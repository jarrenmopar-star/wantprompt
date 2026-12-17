// WantPrompt popup v2 — search + copy prompts, or run a prompt on text
// selected on the page (right-click → "Run WantPrompt on …").
// Running sends only the filled prompt to Pollinations' free text API
// (same backend as the AI Tools suite). No account, no key, $0.

let prompts = [];
let pendingSelection = null;
let currentPrompt = null;

const $ = (id) => document.getElementById(id);
const list = $('list'), q = $('q'), count = $('count');
const selBox = $('sel'), selText = $('selText'), selClear = $('selClear');
const runview = $('runview'), runTitle = $('runTitle'), filled = $('filled');
const runBtn = $('runBtn'), copyFilledBtn = $('copyFilledBtn'), backBtn = $('backBtn');
const runStatus = $('runStatus'), result = $('result'), copyResultBtn = $('copyResultBtn');

// First bracket that looks like a place to paste text. If none matches,
// the selection is appended instead of replacing a wrong bracket.
const PASTE_RE = /\[([^\]]*(?:\b(?:PASTE|TEXT|WRITE|DRAFT|CODE|REPORT|ARTICLE|RESUME|EMAIL|SCRIPT|STORY|CONTENT|CONTEXT|LIST|FEEDBACK|TRANSCRIPT|SAMPLE)\b)[^\]]*)\]/i;
const MAX_SEL = 4000;          // cap the selection sent to the free AI
const SEL_TTL_MS = 10 * 60 * 1000; // a selection older than 10 min is stale

// Slice by code point, not UTF-16 unit, so cutting a long selection can
// never split a surrogate pair (emoji) and leave a lone � behind.
function sliceChars(s, n) {
  const chars = Array.from(s);
  return chars.length > n ? chars.slice(0, n).join('') : s;
}

function fillPrompt(prompt, sel) {
  if (PASTE_RE.test(prompt)) return prompt.replace(PASTE_RE, () => sel);
  return prompt + '\n\nHere is the text:\n\n' + sel;
}

fetch('prompts.json').then(r => r.json()).then(data => {
  prompts = data;
  render('');
}).catch(() => {
  count.textContent = 'Could not load prompts — try reopening the popup.';
});

// Pick up a selection saved by the background worker (context-menu click).
// Also re-picks up if the menu is clicked while the popup is already open
// (the load-time read already happened by then, so without this the banner
// would never appear until the popup was closed and reopened).
function applyPickup(res) {
  if (res.pendingNote === 'empty') {
    chrome.storage.local.remove(['pendingNote', 'pendingAt']);
    selText.textContent = '⚠ Nothing was selected — highlight some text on the page first, then right-click → Run WantPrompt.';
    selBox.hidden = false;
    return;
  }
  const sel = res.pendingSelection;
  if (!sel) return;
  if (Date.now() - (res.pendingAt || 0) > SEL_TTL_MS) {
    chrome.storage.local.remove(['pendingSelection', 'pendingAt']);
    return;
  }
  pendingSelection = sliceChars(sel, MAX_SEL);
  const truncated = Array.from(sel).length > MAX_SEL;
  selText.textContent = (Array.from(pendingSelection).length > 200
    ? sliceChars(pendingSelection, 200) + '…'
    : pendingSelection) + (truncated ? ' (truncated to 4000 characters)' : '');
  selBox.hidden = false;
}

function pickupSelection() {
  if (chrome.storage && chrome.storage.local) {
    chrome.storage.local.get(['pendingSelection', 'pendingAt', 'pendingNote'], applyPickup);
  }
}
pickupSelection();
if (chrome.storage && chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.pendingSelection || changes.pendingNote) pickupSelection();
  });
}

selClear.addEventListener('click', () => {
  pendingSelection = null;
  lastFilled = null;
  selBox.hidden = true;
  if (chrome.storage && chrome.storage.local) {
    chrome.storage.local.remove(['pendingSelection', 'pendingAt', 'pendingNote']);
  }
  hideRunView();
});

function render(term) {
  const t = term.trim().toLowerCase();
  const shown = prompts.filter(p =>
    !t || p.title.toLowerCase().includes(t) ||
    p.desc.toLowerCase().includes(t) ||
    p.category.toLowerCase().includes(t)).slice(0, 30);
  count.textContent = shown.length + ' of ' + prompts.length + ' prompts';
  list.innerHTML = '';
  shown.forEach(p => {
    const d = document.createElement('div');
    d.className = 'item';
    d.innerHTML = '<span class="cat">' + p.category + '</span><b>' + p.title + '</b><span>' + p.desc + '</span>';
    d.onclick = () => {
      if (pendingSelection) { openRunView(p); return; }
      navigator.clipboard.writeText(p.prompt).then(() => {
        d.querySelector('b').textContent = '✓ Copied — ' + p.title;
        setTimeout(() => render(q.value), 1200);
      });
    };
    list.appendChild(d);
  });
}

let lastFilled = null; // {promptId, selection, text} — keeps the user's
// edits to the filled prompt when they go Back and reopen the same prompt.

function openRunView(p) {
  currentPrompt = p;
  runTitle.textContent = p.title;
  const restored = lastFilled && lastFilled.promptId === p.id && lastFilled.selection === pendingSelection;
  if (restored) {
    filled.value = lastFilled.text; // restore the user's edits
  } else {
    filled.value = fillPrompt(p.prompt, pendingSelection);
  }
  result.hidden = true;
  copyResultBtn.hidden = true;
  result.textContent = '';
  runStatus.textContent = '';
  if (!restored) {
    // This prompt has more than one paste spot: the selection filled the
    // first, so warn about the rest instead of silently leaving a bracket.
    const pasteSpots = p.prompt.match(new RegExp(PASTE_RE.source, 'gi')) || [];
    if (pasteSpots.length > 1) {
      runStatus.textContent = 'Note: this prompt has another spot to fill in (' + pasteSpots[1] + ') — fill it in the box above before running.';
    }
  }
  q.hidden = true;
  count.hidden = true;
  list.hidden = true;
  runview.hidden = false;
}

function hideRunView() {
  runview.hidden = true;
  q.hidden = false;
  count.hidden = false;
  list.hidden = false;
}

backBtn.addEventListener('click', () => {
  if (currentPrompt) {
    lastFilled = { promptId: currentPrompt.id, selection: pendingSelection, text: filled.value };
  }
  hideRunView();
});

copyFilledBtn.addEventListener('click', () => {
  navigator.clipboard.writeText(filled.value).then(() => {
    copyFilledBtn.textContent = '✓ Copied';
    setTimeout(() => { copyFilledBtn.textContent = '⧉ Copy filled prompt'; }, 1200);
  });
});

copyResultBtn.addEventListener('click', () => {
  navigator.clipboard.writeText(result.textContent).then(() => {
    copyResultBtn.textContent = '✓ Copied';
    setTimeout(() => { copyResultBtn.textContent = '⧉ Copy result'; }, 1200);
  });
});

runBtn.addEventListener('click', async () => {
  const text = filled.value.trim();
  if (!text) { runStatus.textContent = 'Nothing to run — the prompt is empty.'; return; }
  runBtn.disabled = true;
  runStatus.textContent = 'Running…';
  result.hidden = true;
  copyResultBtn.hidden = true;
  try {
    const res = await fetch('https://text.pollinations.ai/openai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'openai',
        messages: [
          { role: 'system', content: 'You are a helpful assistant. Reply in the same language as the user text.' },
          { role: 'user', content: text }
        ],
        private: true
      })
    });
    if (!res.ok) {
      throw new Error(res.status === 402 || res.status === 429
        ? 'Free AI limit reached for this IP (100/day). Try again after midnight UTC.'
        : 'AI request failed (HTTP ' + res.status + '). Try again in a moment.');
    }
    let data;
    try { data = await res.json(); }
    catch (e) { throw new Error('The AI returned an unreadable response — try again.'); }
    const c = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    if (!c) throw new Error('The AI returned an empty response — try again.');
    result.textContent = c;
    result.hidden = false;
    copyResultBtn.hidden = false;
    runStatus.textContent = '';
  } catch (e) {
    runStatus.textContent = e.message;
  }
  runBtn.disabled = false;
});

q.addEventListener('input', () => render(q.value));
