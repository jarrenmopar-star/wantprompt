/* WantPrompt — My Vault. Same storage keys as the library (wp_favs, wp_mine);
   use counts live in wp_uses. Everything stays in this browser. */
const $ = id => document.getElementById(id);
const grid = $("grid"), catsEl = $("cats");
const state = { prompts: [], mine: [], favs: new Set(), uses: {}, pins: new Set(), tags: {}, q: "", cat: "All", filter: "all", sort: "used", editingId: null };
const CATS = ["Writing", "Marketing", "Business", "Coding", "Images", "Productivity", "Learning", "Fun"];

function esc(s) { return String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
function loadAll() {
  try { state.favs = new Set(JSON.parse(localStorage.getItem("wp_favs") || "[]")); } catch (e) { state.favs = new Set(); }
  try { state.mine = JSON.parse(localStorage.getItem("wp_mine") || "[]"); } catch (e) { state.mine = []; }
  try { state.uses = JSON.parse(localStorage.getItem("wp_uses") || "{}"); } catch (e) { state.uses = {}; }
  try { state.pins = new Set(JSON.parse(localStorage.getItem("wp_pins") || "[]")); } catch (e) { state.pins = new Set(); }
  try { state.tags = JSON.parse(localStorage.getItem("wp_tags") || "{}"); } catch (e) { state.tags = {}; }
}
function saveFavs() { try { localStorage.setItem("wp_favs", JSON.stringify([...state.favs])); return true; } catch (e) { return false; } }
function saveMine() { try { localStorage.setItem("wp_mine", JSON.stringify(state.mine)); return true; } catch (e) { return false; } }
function savePins(){try{localStorage.setItem("wp_pins",JSON.stringify([...state.pins]));}catch(e){}}
function saveTags(){try{localStorage.setItem("wp_tags",JSON.stringify(state.tags));}catch(e){}}
function tagsOf(p){return [...(p.tags||[]),...(state.tags[p.id]||[])];}
function saveUses() { try { localStorage.setItem("wp_uses", JSON.stringify(state.uses)); return true; } catch (e) { return false; } }
function savedList() {
  const lib = state.prompts.filter(p => state.favs.has(p.id));
  return [...lib, ...state.mine];
}
function varsIn(text) {
  const out = []; const re = /\[([^\[\]\n]{1,80})\]/g; let m;
  while ((m = re.exec(text))) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}
function fillVars(p, values) {
  let t = p.prompt;
  varsIn(p.prompt).forEach(v => {
    const val = (values[v] || "").trim() || "[" + v + "]";
    t = t.split("[" + v + "]").join(val);
  });
  return t;
}
async function copyText(text, btn) {
  try { await navigator.clipboard.writeText(text); }
  catch (e) {
    const ta = document.createElement("textarea");
    ta.value = text; document.body.appendChild(ta); ta.select();
    document.execCommand("copy"); ta.remove();
  }
  if (btn) { const o = btn.textContent; btn.textContent = "✓ Copied"; setTimeout(() => btn.textContent = o, 1400); }
}
function bumpUse(id) {
  state.uses[id] = (state.uses[id] || 0) + 1;
  saveUses();
}

function renderCats() {
  const saved = savedList();
  const cats = ["All", ...new Set(saved.map(p => p.category))];
  catsEl.innerHTML = "";
  cats.forEach(c => {
    const n = c === "All" ? saved.length : saved.filter(p => p.category === c).length;
    const b = document.createElement("button");
    b.className = "cat" + (state.cat === c ? " active" : "");
    b.textContent = c + " · " + n;
    b.onclick = () => { state.cat = c; render(); window.scrollTo(0, 0); };
    catsEl.appendChild(b);
  });
}
function filtered() {
  const q = state.q.trim().toLowerCase();
  let list = savedList().filter(p => {
    if (state.filter === "favs" && p.mine) return false;
    if (state.filter === "mine" && !p.mine) return false;
    if (state.filter === "pinned" && !state.pins.has(p.id)) return false;
    if (state.cat !== "All" && p.category !== state.cat) return false;
    if (q && !(p.title + " " + p.desc + " " + p.prompt + " " + tagsOf(p).join(" ")).toLowerCase().includes(q)) return false;
    return true;
  });
  if (state.sort === "az") list = [...list].sort((a, b) => a.title.localeCompare(b.title));
  else if (state.sort === "newest") list = [...list].sort((a, b) => {
    const ta = a.mine ? parseInt(String(a.id).replace("mine-", ""), 10) || 0 : 0;
    const tb = b.mine ? parseInt(String(b.id).replace("mine-", ""), 10) || 0 : 0;
    return tb - ta;
  });
  else list = [...list].sort((a, b) => (state.uses[b.id] || 0) - (state.uses[a.id] || 0) || a.title.localeCompare(b.title));
  return [...list].sort((a,b)=>(state.pins.has(b.id)?1:0)-(state.pins.has(a.id)?1:0));
}
function render() {
  renderCats();
  const saved = savedList();
  const list = filtered();
  grid.innerHTML = "";
  $("empty").hidden = saved.length > 0;
  $("noMatch").hidden = saved.length === 0 || list.length > 0;
  $("resultCount").textContent = saved.length
    ? list.length + " of " + saved.length + " saved prompt" + (saved.length === 1 ? "" : "s")
    : "";
  $("activeFilter").textContent = state.filter === "favs" ? "· ♥ favorites" : state.filter === "mine" ? "· my prompts" : (state.cat !== "All" ? "· " + state.cat : "");
  list.forEach(p => {
    const uses = state.uses[p.id] || 0;
    const vars = varsIn(p.prompt);
    const card = document.createElement("div");
    card.className = "card";
    card.innerHTML =
      '<div class="card-top"><span class="badge">' + esc(p.mine ? "My prompt · " + p.category : p.category) + '</span><span>' +
      (p.mine ? '<button class="del-mine" aria-label="Delete my prompt">✕</button>' : "") +
      '<button class="fav active" aria-label="Remove from vault">♥</button></span></div>' +
      "<h3>" + (state.pins.has(p.id) ? "📌 " : "") + esc(p.title) + "</h3><p>" + esc(p.desc) + "</p>" +
      (tagsOf(p).length ? '<p class="used-tag">' + tagsOf(p).map(t => "#" + esc(t)).join(" ") + "</p>" : "") +
      '<div class="card-foot"><span class="used-tag">' + (uses ? "Used " + uses + "×" : "") + '</span>' +
      '<span class="card-foot-right">' +
      (vars.length ? '<button class="mini-try fill-btn">✎ Fill in &amp; copy</button>' : "") +
      '<button class="mini-copy pin-btn">' + (state.pins.has(p.id) ? "📌 Unpin" : "📌 Pin") + '</button>' +
      '<button class="mini-copy tag-btn">🏷 Tags</button>' +
      '<button class="mini-copy share-url">🔗 Share URL</button>' +
      '<button class="mini-copy">📋 Copy</button></span></div>' +
      (p.mine ? '<div class="card-foot"><span></span><span class="card-foot-right"><button class="mini-copy edit-btn">✎ Edit</button></span></div>' : "") +
      '<div class="fill-box" hidden></div>';
    const favBtn = card.querySelector(".fav");
    favBtn.onclick = e => {
      e.stopPropagation();
      if (p.mine) { state.mine = state.mine.filter(x => x.id !== p.id); saveMine(); }
      else { state.favs.delete(p.id); saveFavs(); }
      render();
    };
    const del = card.querySelector(".del-mine");
    if (del) del.onclick = e => { e.stopPropagation(); state.mine = state.mine.filter(x => x.id !== p.id); saveMine(); render(); };
    card.querySelector(".share-url").onclick = async e => {
      e.stopPropagation();
      const enc = await WPAI.encodeShare({ t: p.title, p: p.prompt, cat: p.category, desc: p.desc || "" });
      copyText(location.origin + "/my-vault.html#p=" + enc, e.target);
    };
    card.querySelector(".mini-copy:not(.share-url)").onclick = e => { e.stopPropagation(); bumpUse(p.id); copyText(fillVars(p, {}), e.target); render(); };
    card.querySelector(".pin-btn").onclick = e => { e.stopPropagation(); state.pins.has(p.id) ? state.pins.delete(p.id) : state.pins.add(p.id); savePins(); render(); };
    card.querySelector(".tag-btn").onclick = e => { e.stopPropagation(); const cur = tagsOf(p).join(", "); const v = prompt("Tags, comma-separated:", cur); if (v === null) return; state.tags[p.id] = v.split(",").map(s=>s.trim().toLowerCase()).filter(Boolean); saveTags(); render(); };
    const editBtn = card.querySelector(".edit-btn");
    if (editBtn) editBtn.onclick = e => { e.stopPropagation(); startEdit(p); };
    const fillBtn = card.querySelector(".fill-btn");
    if (fillBtn) fillBtn.onclick = e => { e.stopPropagation(); toggleFill(card, p); };
    grid.appendChild(card);
  });
}
function toggleFill(card, p) {
  const box = card.querySelector(".fill-box");
  if (!box.hidden) { box.hidden = true; box.innerHTML = ""; return; }
  box.hidden = false;
  box.innerHTML = '<div class="vars"></div><pre class="prompt-preview"></pre><div class="var-actions"><button class="btn primary copy-filled">📋 Copy filled prompt</button> <span class="open-in"></span></div>';
  const renderOpen = vals => { const q = encodeURIComponent(fillVars(p, vals).slice(0,6000)); box.querySelector(".open-in").innerHTML = '<a class="btn" target="_blank" rel="noopener" href="https://chatgpt.com/?q='+q+'">▶ Run in ChatGPT</a> <a class="btn" target="_blank" rel="noopener" href="https://claude.ai/new?q='+q+'">▶ Claude</a>'; };
  const varsBox = box.querySelector(".vars");
  const preview = box.querySelector(".prompt-preview");
  const values = {};
  varsIn(p.prompt).forEach(v => {
    const wrap = document.createElement("div");
    wrap.className = "var-field";
    wrap.innerHTML = "<label>[" + esc(v) + "]</label>";
    const inp = document.createElement("input");
    inp.placeholder = "Type to customize…";
    inp.oninput = () => { values[v] = inp.value; preview.textContent = fillVars(p, values); renderOpen(values); };
    wrap.appendChild(inp); varsBox.appendChild(wrap);
  });
  preview.textContent = p.prompt; renderOpen(values);
  box.querySelector(".copy-filled").onclick = e => { bumpUse(p.id); copyText(fillVars(p, values), e.target); render(); };
}

/* ---------- add / edit my prompts ---------- */
function resetForm() {
  state.editingId = null;
  $("addTitle").textContent = "Add your own prompt";
  $("vSave").textContent = "Save my prompt";
  ["vTitle", "vDesc", "vPrompt", "vTags"].forEach(i => $(i).value = "");
  $("vStatus").textContent = "";
}
function startEdit(p) {
  state.editingId = p.id;
  $("addTitle").textContent = "Edit your prompt";
  $("vSave").textContent = "Save changes";
  $("vTitle").value = p.title;
  $("vCat").value = p.category;
  $("vDesc").value = p.desc; $("vTags").value = tagsOf(p).join(", ");
  $("vPrompt").value = p.prompt;
  $("addPanel").hidden = false;
  $("addPanel").scrollIntoView({ behavior: "smooth", block: "center" });
}
$("addBtn").onclick = () => {
  const panel = $("addPanel");
  if (panel.hidden) { resetForm(); panel.hidden = false; panel.scrollIntoView({ behavior: "smooth", block: "center" }); }
  else panel.hidden = true;
};
$("vCancel").onclick = () => { resetForm(); $("addPanel").hidden = true; };
$("vSave").onclick = () => {
  const title = $("vTitle").value.trim(), prompt = $("vPrompt").value.trim();
  const st = $("vStatus");
  if (!title || !prompt) { st.textContent = "Title and prompt text are required."; st.className = "panel-status err"; return; }
  if (state.editingId) {
    const p = state.mine.find(x => x.id === state.editingId);
    if (p) { p.title = title; p.category = $("vCat").value; p.desc = $("vDesc").value.trim() || "Your custom prompt."; p.prompt = prompt; p.tags = $("vTags").value.split(',').map(s=>s.trim().toLowerCase()).filter(Boolean); }
    st.textContent = "Saved changes.";
  } else {
    state.mine.push({ id: "mine-" + Date.now(), title, category: $("vCat").value, desc: $("vDesc").value.trim() || "Your custom prompt.", prompt, mine: true, tags: $("vTags").value.split(',').map(s=>s.trim().toLowerCase()).filter(Boolean) });
    st.textContent = "Saved — it's now in your vault and the library.";
  }
  if (!saveMine()) { st.textContent = "Couldn't save — browser storage is full. Export a backup, then delete old prompts."; st.className = "panel-status err"; return; }
  st.className = "panel-status ok";
  resetForm();
  $("addPanel").hidden = true;
  render();
};

/* ---------- toolbar: search / filter / sort / export / import / theme ---------- */
$("search").oninput = e => { state.q = e.target.value; render(); };
$("clearSearch").onclick = () => { $("search").value = ""; state.q = ""; render(); };
document.querySelectorAll(".filter-btn").forEach(b => {
  b.onclick = () => {
    document.querySelectorAll(".filter-btn").forEach(x => x.classList.remove("active"));
    b.classList.add("active");
    state.filter = b.dataset.filter;
    render();
  };
});
$("sortSel").onchange = e => { state.sort = e.target.value; render(); };
$("exportBtn").onclick = () => {
  const blob = new Blob([JSON.stringify({ favs: [...state.favs], mine: state.mine, pins: [...state.pins], tags: state.tags, uses: state.uses }, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = "wantprompt-backup.json"; a.click();
  URL.revokeObjectURL(a.href);
};
$("exportMdBtn").onclick = () => {
  const md = "# WantPrompt Vault\n\n" + savedList().map(p => "## " + p.title + "\n\n" + (p.desc||"") + (tagsOf(p).length ? "\n\nTags: " + tagsOf(p).join(", ") : "") + "\n\n```\n" + p.prompt + "\n```\n").join("\n");
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([md], {type:"text/markdown"})); a.download = "wantprompt-vault.md"; a.click(); URL.revokeObjectURL(a.href);
};
$("importFile").onchange = e => {
  const f = e.target.files[0]; if (!f) return;
  const r = new FileReader();
  r.onload = () => {
    try {
      if (/\.md$/i.test(f.name) || String(r.result).trim().startsWith("#")) {
        const blocks = String(r.result).split(/^## /m).slice(1);
        blocks.forEach(b => { const title = (b.split("\n")[0]||"Imported prompt").trim();
          const m = b.match(/```[\s\S]*?\n([\s\S]*?)```/); const prompt = m ? m[1].trim() : b.split("\n").slice(1).join("\n").trim();
          const tm = b.match(/Tags:\s*(.+)/); if (prompt) state.mine.push({id:"mine-"+Date.now()+"-"+Math.random().toString(36).slice(2,7),title,category:"Productivity",desc:"Imported from Markdown.",prompt,mine:true,tags:tm?tm[1].split(",").map(s=>s.trim().toLowerCase()).filter(Boolean):[]}); });
        saveMine(); render(); return;
      }
      const data = JSON.parse(r.result);
      if (Array.isArray(data.favs)) data.favs.forEach(id => state.favs.add(id));
      if (Array.isArray(data.mine)) {
        const have = new Set(state.mine.map(p => p.id));
        data.mine.forEach(p => { if (p && p.id && p.title && p.prompt && !have.has(p.id)) state.mine.push(p); });
      }
      if (data.uses && typeof data.uses === "object") {
        Object.keys(data.uses).forEach(k => { state.uses[k] = Math.max(state.uses[k] || 0, data.uses[k] || 0); });
      }
      if (Array.isArray(data.pins)) data.pins.forEach(id=>state.pins.add(id)); if (data.tags) Object.assign(state.tags, data.tags); saveFavs(); saveMine(); saveUses(); savePins(); saveTags(); render();
    } catch (err) { /* ignore bad file */ }
  };
  r.readAsText(f);
};
function applyTheme() {
  const theme = localStorage.getItem("wp_theme") || "dark";
  document.body.classList.toggle("light", theme === "light");
  $("themeBtn").textContent = theme === "light" ? "🌙 Dark" : "☀️ Light";
}
$("themeBtn").onclick = () => {
  localStorage.setItem("wp_theme", document.body.classList.contains("light") ? "dark" : "light");
  applyTheme();
};

fetch("prompts.json?v=2")
  .then(r => r.json())
  .then(data => { state.prompts = data; loadAll(); applyTheme(); render(); })
  .catch(() => { loadAll(); applyTheme(); render(); grid.innerHTML = "<p style='color:var(--muted)'>Couldn't load the prompt library — your own saved prompts still show below.</p>"; });

/* Shareable URL: #p=<compressed prompt> adds it to My prompts (no account). */
(async function(){
  const m = location.hash.match(/#p=([^&]+)/); if (!m || !window.WPAI) return;
  try {
    const obj = await WPAI.decodeShare(decodeURIComponent(m[1]));
    if (!obj || !obj.p) return;
    loadAll();
    const id = "shared-" + Math.abs([...obj.p].reduce((a,c)=>((a<<5)-a+c.charCodeAt(0))|0,0)).toString(36);
    if (!state.mine.some(p => p.id === id)) {
      state.mine.push({ id, title: obj.t || "Shared prompt", category: obj.cat || "Writing",
        desc: obj.desc || "Added from a shareable URL.", prompt: obj.p, mine: true });
      saveMine();
    }
    history.replaceState(null, "", location.pathname);
    if (state.prompts.length) render();
  } catch (e) {}
})();
