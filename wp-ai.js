/* WantPrompt shared AI layer: free Pollinations, BYOK (localStorage only), Chrome window.ai.
   Keys are stored ONLY in this browser's localStorage and sent ONLY to the provider chosen. */
(function(){
"use strict";
var LS="wp_byok";
function getBYOK(){try{return JSON.parse(sessionStorage.getItem(LS)||localStorage.getItem(LS)||"{}")}catch(e){return{}}}
function setBYOK(o){try{if(o.remember){localStorage.setItem(LS,JSON.stringify(o));sessionStorage.removeItem(LS)}else{sessionStorage.setItem(LS,JSON.stringify(o));localStorage.removeItem(LS)}return true}catch(e){return false}}
function clearBYOK(){try{localStorage.removeItem(LS);sessionStorage.removeItem(LS)}catch(e){}}
var PROVIDERS={
 openai:{label:"OpenAI",model:"gpt-4o-mini",url:"https://api.openai.com/v1/chat/completions"},
 anthropic:{label:"Anthropic",model:"claude-3-5-haiku-latest",url:"https://api.anthropic.com/v1/messages"},
 gemini:{label:"Gemini",model:"gemini-2.0-flash",url:"https://generativelanguage.googleapis.com/v1beta/models/"},
 openrouter:{label:"OpenRouter",model:"openai/gpt-4o-mini",url:"https://openrouter.ai/api/v1/chat/completions"},
 groq:{label:"Groq",model:"llama-3.3-70b-versatile",url:"https://api.groq.com/openai/v1/chat/completions"}
};
/* Model picker tiers: Fast / Smart / Cheap per provider (custom model overrides) */
var TIERS={
 openai:{fast:"gpt-4o-mini",smart:"gpt-4o",cheap:"gpt-4o-mini"},
 anthropic:{fast:"claude-3-5-haiku-latest",smart:"claude-sonnet-4-5",cheap:"claude-3-5-haiku-latest"},
 gemini:{fast:"gemini-2.0-flash",smart:"gemini-2.5-pro",cheap:"gemini-2.0-flash-lite"},
 openrouter:{fast:"openai/gpt-4o-mini",smart:"anthropic/claude-sonnet-4.5",cheap:"meta-llama/llama-3.3-70b-instruct"},
 groq:{fast:"llama-3.1-8b-instant",smart:"llama-3.3-70b-versatile",cheap:"llama-3.1-8b-instant"}};
function tierModel(b){if(b.model)return b.model;var t=TIERS[b.provider];return t?(t[b.tier]||t.fast):undefined}
async function byokChat(provider,key,model,messages){
 model=model||PROVIDERS[provider].model;
 if(provider==="anthropic"){
  var sys=messages.filter(function(m){return m.role==="system"}).map(function(m){return m.content}).join("\n");
  var msgs=messages.filter(function(m){return m.role!=="system"});
  var r=await fetch(PROVIDERS.anthropic.url,{method:"POST",headers:{"Content-Type":"application/json","x-api-key":key,"anthropic-version":"2023-06-01","anthropic-dangerous-direct-browser-access":"true"},body:JSON.stringify({model:model,max_tokens:4096,system:sys||undefined,messages:msgs})});
  if(!r.ok)throw new Error("Anthropic "+r.status);
  var d=await r.json();return (d.content||[]).map(function(c){return c.text||""}).join("").trim();
 }
 if(provider==="gemini"){
  var text=messages.map(function(m){return (m.role==="system"?"System: ":"")+m.content}).join("\n\n");
  var r2=await fetch(PROVIDERS.gemini.url+encodeURIComponent(model)+":generateContent?key="+encodeURIComponent(key),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({contents:[{parts:[{text:text}]}]})});
  if(!r2.ok)throw new Error("Gemini "+r2.status);
  var d2=await r2.json();var c=d2.candidates&&d2.candidates[0];return c?c.content.parts.map(function(p){return p.text||""}).join("").trim():"";
 }
 var r3=await fetch(PROVIDERS[provider].url,{method:"POST",headers:{"Content-Type":"application/json","Authorization":"Bearer "+key},body:JSON.stringify({model:model,messages:messages})});
 if(!r3.ok)throw new Error(PROVIDERS[provider].label+" "+r3.status);
 var d3=await r3.json();return d3.choices[0].message.content.trim();
}
async function windowAIChat(messages){
 var ai=window.ai;if(!ai)throw new Error("no window.ai");
 var text=messages.map(function(m){return m.content}).join("\n\n");
 if(ai.languageModel&&ai.languageModel.create){var s=await ai.languageModel.create();var out=await s.prompt(text);if(s.destroy)s.destroy();return String(out).trim();}
 if(ai.createTextSession){var s2=await ai.createTextSession();var out2=await s2.prompt(text);if(s2.destroy)s2.destroy();return String(out2).trim();}
 throw new Error("window.ai unsupported shape");
}
function windowAIAvailable(){return !!(window.ai&&(window.ai.languageModel||window.ai.createTextSession));}
var lastFree=0;
async function freeChat(messages,onStatus){
 var gap=15000-(Date.now()-lastFree);
 if(gap>0&&lastFree){if(onStatus)onStatus("Waiting for free AI ("+Math.ceil(gap/1000)+"s)…");await new Promise(function(r){setTimeout(r,gap)});}
 var delays=[12000,20000,30000];
 for(var attempt=0;;attempt++){
  try{
   lastFree=Date.now();
   var res=await fetch("https://text.pollinations.ai/openai",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({model:"openai",messages:messages,private:true})});
   if(res.status===402||res.status===429||res.status>=500)throw new Error("busy");
   if(!res.ok)throw new Error("Free AI "+res.status);
   var d=await res.json();var out=d.choices&&d.choices[0]&&d.choices[0].message&&d.choices[0].message.content;
   if(out&&out.trim())return out.trim();throw new Error("busy");
  }catch(e){
   if((e.message==="busy"||e instanceof TypeError)&&attempt<delays.length){
    if(onStatus)onStatus("Free AI busy, retrying ("+Math.ceil(delays[attempt]/1000)+"s)…");
    await new Promise(function(r){setTimeout(r,delays[attempt])});continue;
   }
   // last resort: Chrome built-in AI if present
   if(windowAIAvailable()){if(onStatus)onStatus("Free AI busy — trying Chrome built-in AI…");return windowAIChat(messages);}
   throw e;
  }
 }
}
/* chat(messages,onStatus) -> string. BYOK if configured+enabled, else free. */
async function chat(messages,onStatus){
 var b=getBYOK();
 if(b.enabled&&b.provider&&b.key&&PROVIDERS[b.provider]){
  if(onStatus)onStatus("Running on your "+PROVIDERS[b.provider].label+" key…");
  return byokChat(b.provider,b.key,tierModel(b),messages);
 }
 if(b.enabled&&b.provider==="windowai"){
  if(onStatus)onStatus("Running on Chrome built-in AI…");
  return windowAIChat(messages);
 }
 return freeChat(messages,onStatus);
}
/* chatMeta: same as chat + provider/model/latency/est tokens for output footers */
async function chatMeta(messages,onStatus){
 var b=getBYOK(),t0=Date.now(),provider="Pollinations (free)",model="openai";
 if(b.enabled&&b.provider&&PROVIDERS[b.provider]){provider=PROVIDERS[b.provider].label+" (your key)";model=tierModel(b)||PROVIDERS[b.provider].model}
 else if(b.enabled&&b.provider==="windowai"){provider="Chrome built-in AI";model="on-device"}
 var text=await chat(messages,onStatus);
 var inp=messages.map(function(m){return m.content}).join("\n");
 return {text:text,provider:provider,model:model,latency_ms:Date.now()-t0,
  est_input_tokens:estimateTokens(inp),est_output_tokens:estimateTokens(text),
  note:"Token counts are estimates."};
}
function metaLine(m){return m.provider+" · "+m.model+" · "+(m.latency_ms/1000).toFixed(1)+"s · ~"+m.est_output_tokens+" output tokens (est.)"}
/* Improved BPE-style token estimate (not exact — labeled as estimate everywhere).
   Word-piece heuristics: common short words ~1 token, long words split ~4 chars,
   numbers ~3 digits/token, punctuation/emoji counted, code symbols denser. */
function estimateTokens(text){
 if(!text)return 0;text=String(text);
 var total=0;
 var parts=text.match(/[A-Za-z]+(?:'[A-Za-z]+)?|[0-9]+|\s+|[^\sA-Za-z0-9]/gu)||[];
 for(var i=0;i<parts.length;i++){var p=parts[i];
  if(/^\s+$/.test(p)){total+=Math.floor((p.match(/\n/g)||[]).length/2);continue;}
  if(/^[A-Za-z]/.test(p)){
   var w=p.replace(/'/g,"");
   if(w.length<=4)total+=1;else if(w.length<=8)total+=2;else total+=Math.ceil(w.length/4);
   if(/^[A-Z][a-z]/.test(p)&&w.length>4)total+=0; // capitalized common words merge
   if(p.indexOf("'")>-1)total+=1;
  }else if(/^[0-9]+$/.test(p)){total+=Math.ceil(p.length/3);}
  else{total+=1;}
 }
 return total;
}
function openInLinks(text){
 var t=String(text||"");var truncated=t.length>6000;if(truncated)t=t.slice(0,6000);
 var q=encodeURIComponent(t);
 return {truncated:truncated,
  chatgpt:"https://chatgpt.com/?q="+q,
  claude:"https://claude.ai/new?q="+q,
  perplexity:"https://www.perplexity.ai/search?q="+q};
}
/* Shareable hash: #p=<base64url(deflate(JSON))> with plain base64url fallback prefix b. */
function b64urlEncode(bytes){var s="";bytes.forEach(function(b){s+=String.fromCharCode(b)});return btoa(s).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");}
function b64urlDecode(str){str=str.replace(/-/g,"+").replace(/_/g,"/");while(str.length%4)str+="=";var s=atob(str);var bytes=new Uint8Array(s.length);for(var i=0;i<s.length;i++)bytes[i]=s.charCodeAt(i);return bytes;}
async function encodeShare(obj){
 var json=JSON.stringify(obj);
 if(window.CompressionStream){
  try{
   var stream=new Blob([json]).stream().pipeThrough(new CompressionStream("deflate-raw"));
   var buf=await new Response(stream).arrayBuffer();
   return "z."+b64urlEncode(new Uint8Array(buf));
  }catch(e){}
 }
 return "b."+b64urlEncode(new TextEncoder().encode(json));
}
async function decodeShare(str){
 if(!str)return null;
 var kind=str.slice(0,2),data=str.slice(2);
 if(kind==="b.")return JSON.parse(new TextDecoder().decode(b64urlDecode(data)));
 if(kind==="z."&&window.DecompressionStream){
  var stream=new Blob([b64urlDecode(data)]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return JSON.parse(await new Response(stream).text());
 }
 // legacy plain base64url JSON
 try{return JSON.parse(new TextDecoder().decode(b64urlDecode(str)));}catch(e){return null;}
}
/* BYOK settings UI injector: mountBYOK(el) */
function mountBYOK(el){
 if(!el)return;var b=getBYOK();
 el.innerHTML=
 '<details class="byok-box" style="border:1px solid var(--border);border-radius:10px;padding:12px 14px;margin:12px 0">'+
 '<summary style="cursor:pointer;font-weight:700;min-height:44px;display:flex;align-items:center">🔑 Use my own API key (optional)</summary>'+
 '<p class="fine">Free AI is the default. ⚠️ Your key is stored <strong>only in this browser</strong> — session-only by default (cleared when this tab closes). If you tick Remember, it is kept in <strong>plaintext localStorage</strong>. It is sent <strong>only to the provider you pick</strong>, never to WantPrompt. Anyone with access to this browser profile could read it — use a limited/spend-capped key, and clear it on shared devices.</p>'+
 '<label style="display:block;margin:8px 0">Provider <select id="byokProvider" style="min-height:44px">'+
 '<option value="openai">OpenAI</option><option value="anthropic">Anthropic</option><option value="gemini">Gemini</option><option value="openrouter">OpenRouter</option><option value="groq">Groq</option>'+
 (windowAIAvailable()?'<option value="windowai">Chrome built-in AI (no key, on-device)</option>':"")+
 '</select></label>'+
 '<label style="display:block;margin:8px 0">API key <input id="byokKey" type="password" autocomplete="off" placeholder="Paste key (stays in this browser)" style="min-height:44px;width:min(420px,100%)"></label>'+
 '<label style="display:block;margin:8px 0">Model picker <select id="byokTier" style="min-height:44px"><option value="fast">Fast</option><option value="smart">Smart</option><option value="cheap">Cheap</option></select></label>'+
 '<label style="display:block;margin:8px 0">Custom model (optional, overrides picker) <input id="byokModel" placeholder="default" style="min-height:44px;width:min(280px,100%)"></label>'+
  '<label style="display:flex;gap:8px;align-items:center;min-height:44px"><input type="checkbox" id="byokEnabled"> Use my key instead of free AI</label>'+ '<label style="display:flex;gap:8px;align-items:center;min-height:44px"><input type="checkbox" id="byokRemember"> Remember on this device (plaintext localStorage — not recommended on shared devices)</label>'+
 '<div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="btn" id="byokSave" style="min-height:44px">Save in this browser</button>'+
 '<button type="button" class="btn ghost" id="byokClear" style="min-height:44px">Clear key</button><span id="byokStatus" class="fine" role="status"></span></div>'+
 (windowAIAvailable()?'<p class="fine">✅ Chrome built-in AI (window.ai) detected — it also auto-fallbacks if free AI stays busy.</p>':'<p class="fine">Chrome built-in AI (window.ai) not detected in this browser.</p>')+
 '</details>';
 var q=function(id){return el.querySelector("#"+id)};
 if(b.provider)q("byokProvider").value=b.provider;
 if(b.key)q("byokKey").value=b.key;
 if(b.model)q("byokModel").value=b.model;
 if(b.tier)q("byokTier").value=b.tier;
 q("byokEnabled").checked=!!b.enabled;q("byokRemember").checked=!!b.remember;
 q("byokSave").onclick=function(){
  var ok=setBYOK({provider:q("byokProvider").value,key:q("byokKey").value.trim(),model:q("byokModel").value.trim(),tier:q("byokTier").value,enabled:q("byokEnabled").checked,remember:q("byokRemember").checked});
  q("byokStatus").textContent=ok?(q("byokRemember").checked?"Saved on this device ✓":"Saved for this session only ✓"):"Could not save (storage blocked).";
 };
 q("byokClear").onclick=function(){clearBYOK();q("byokKey").value="";q("byokEnabled").checked=false;q("byokStatus").textContent="Cleared ✓";};
}
window.WPAI={chat:chat,chatMeta:chatMeta,metaLine:metaLine,TIERS:TIERS,estimateTokens:estimateTokens,openInLinks:openInLinks,encodeShare:encodeShare,decodeShare:decodeShare,mountBYOK:mountBYOK,getBYOK:getBYOK,windowAIAvailable:windowAIAvailable,PROVIDERS:PROVIDERS};
})();
