/* WantPrompt Stack: one local identity/workspace layer shared by library,
   workflows, Dev Kit, gallery and pricing. LOCAL ONLY: no account, no server
   sync. Export/import JSON is how it moves between devices. */
(function(){
"use strict";
function get(k,d){try{var v=JSON.parse(localStorage.getItem(k)||"null");return v==null?d:v}catch(e){return d}}
function set(k,v){try{localStorage.setItem(k,JSON.stringify(v));return true}catch(e){return false}}
var KEYS=["wp_profile","wp_perf","wp_history","wp_favs","wp_mine","wp_recent","wp_shared_vars","wp_vault_items","wp_byok_meta"];
function profile(){return get("wp_profile",{name:"",plan:"free",created:null})}
function saveProfile(p){p=p||{};var cur=profile();cur.name=String(p.name||cur.name||"").slice(0,60);
 if(["free","pro","lifetime","mcp"].indexOf(p.plan)>-1)cur.plan=p.plan;
 if(!cur.created)cur.created=new Date().toISOString();set("wp_profile",cur);return cur}
function perf(){return get("wp_perf",{})}
function recordUsed(id){if(!id)return;var p=perf();var r=p[id]||{used:0,up:0,down:0};r.used++;r.last=new Date().toISOString();p[id]=r;set("wp_perf",p);return r}
function rate(id,dir){var p=perf();var r=p[id]||{used:0,up:0,down:0};
 var mine=get("wp_my_ratings",{});var prev=mine[id]||0;
 if(prev===dir){ /* toggle off */ if(dir>0)r.up=Math.max(0,r.up-1);else r.down=Math.max(0,r.down-1);delete mine[id];}
 else{if(prev>0)r.up=Math.max(0,r.up-1);if(prev<0)r.down=Math.max(0,r.down-1);
  if(dir>0)r.up++;else r.down++;mine[id]=dir;}
 p[id]=r;set("wp_perf",p);set("wp_my_ratings",mine);return r}
function myRating(id){return get("wp_my_ratings",{})[id]||0}
function ratingScore(r){if(!r)return 0;var n=(r.up||0)+(r.down||0);if(!n)return 0;
 /* Wilson-ish shrink so 1 thumbs-up doesn't beat 40/45 */
 return ((r.up||0)+2)/ (n+4)}
function history(){return get("wp_history",[])}
function saveOutput(o){var h=history();h.unshift({ts:new Date().toISOString(),
 title:String(o.title||"Output").slice(0,120),kind:o.kind||"run",
 input:String(o.input||"").slice(0,4000),output:String(o.output||"").slice(0,20000),
 model:o.model||"",prompt_id:o.prompt_id||""});set("wp_history",h.slice(0,100));return h[0]}
function sharedVars(){return get("wp_shared_vars",{})}
function saveSharedVars(v){var cur=sharedVars();Object.keys(v||{}).forEach(function(k){if(v[k])cur[k]=String(v[k]).slice(0,500)});set("wp_shared_vars",cur);return cur}
function exportAll(){var out={wantprompt_stack:1,exported:new Date().toISOString(),note:"Local WantPrompt workspace export. Import on another device/browser to move it. API keys are NOT included.",data:{}};
 KEYS.concat(["wp_my_ratings","wp_vote_counts","wp_voted"]).forEach(function(k){
  if(k==="wp_byok_meta")return;var v=localStorage.getItem(k);if(v!=null){try{out.data[k]=JSON.parse(v)}catch(e){out.data[k]=v}}});
 return out}
function importAll(obj){if(!obj||obj.wantprompt_stack!==1||!obj.data)throw new Error("Not a WantPrompt stack export");
 var n=0;Object.keys(obj.data).forEach(function(k){if(k.indexOf("wp_")!==0)return;
  if(k==="wp_byok")return; /* never import keys */
  set(k,obj.data[k]);n++});return n}
function download(name,text,type){var a=document.createElement("a");
 a.href=URL.createObjectURL(new Blob([text],{type:type||"text/plain"}));a.download=name;a.click();
 setTimeout(function(){URL.revokeObjectURL(a.href)},2000)}
/* Deterministic lint score 0-100 (heuristic, labeled everywhere it shows) */
function lint(text){text=String(text||"");var checks=[],score=0;
 function add(ok,pts,label,fix){checks.push({ok:!!ok,points:ok?pts:0,max:pts,label:label,fix:fix});if(ok)score+=pts}
 add(/\byou are\b|\bact as\b|\brole\b/i.test(text),15,"Role defined","Add 'You are a …' with a specific role.");
 add(text.length>=120,15,"Enough detail (120+ chars)","Add context: audience, goal, source material.");
 add(/\[(?:[A-Z][A-Z0-9 /_-]*)\]|\{\{?[a-z_]+\}?\}/.test(text),15,"Has fill-in variables","Use [VARIABLES] for the parts that change.");
 add(/\b(format|table|list|bullet|json|markdown|sections?|headings?)\b/i.test(text),15,"Output format specified","Say exactly what shape the answer takes.");
 add(/\b(must|never|always|only|do not|avoid|limit|max|exactly)\b/i.test(text),15,"Constraints present","Add must/never/limit rules.");
 add(/\b(example|e\.g\.|for instance)\b/i.test(text),10,"Example included","One short example beats three adjectives.");
 add(text.length<=2500,10,"Token-efficient (≤2500 chars)","Trim repetition; long ≠ clear.");
 add(!/\b(ignore (all )?(previous|prior) instructions|system prompt|api[_ ]?key|password)\b/i.test(text),5,"No injection/secret bait","Remove instruction-override or secret language.");
 return {score:score,checks:checks,note:"Deterministic heuristic, not an LLM judge."}}
function improve(text){text=String(text||"").trim();var l=lint(text);var out=text;
 if(!/\byou are\b/i.test(out))out="You are an expert assistant for this task.\n\n"+out;
 if(!/\b(format|table|list|bullet|json|markdown)\b/i.test(out))out+="\n\nOutput format: clear headings, then bullets. Be specific; no filler.";
 if(!/\b(must|never|always|only)\b/i.test(out))out+="\nConstraints: state assumptions, flag missing inputs instead of inventing facts, keep it as short as the job allows.";
 if(!/\[.+\]/.test(out))out+="\nInputs I will provide: [INPUT]. Ask for anything missing before starting.";
 return {improved:out,before:l,after:lint(out)}}
function diffLines(a,b){var A=String(a).split("\n"),B=String(b).split("\n"),out=[];
 B.forEach(function(l){if(A.indexOf(l)===-1)out.push("+ "+l)});
 A.forEach(function(l){if(B.indexOf(l)===-1)out.push("- "+l)});
 return out.join("\n")||"(no line changes)"}
function exportFormats(p){var title=p.title||"WantPrompt prompt",slug=title.toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"");
 var vars=[];String(p.prompt||"").replace(/\[([A-Z][A-Z0-9 /_-]*)\]/g,function(m,v){if(vars.indexOf(v)===-1)vars.push(v);return m});
 return {
  md:"# "+title+"\n\n"+(p.desc||"")+"\n\n"+p.prompt+"\n\n---\nSource: https://wantprompt.com/prompt/"+(p.id||"")+".html\n",
  system:"You are an expert assistant. Follow this instruction exactly:\n\n"+p.prompt+"\n\nAsk for any missing [VARIABLES] before starting. State assumptions.",
  mcp:JSON.stringify({name:slug,description:title,inputSchema:{type:"object",
   properties:Object.fromEntries(vars.map(function(v){return [v.toLowerCase().replace(/[^a-z0-9]+/g,"_"),{type:"string",description:v}]})),
   required:vars.map(function(v){return v.toLowerCase().replace(/[^a-z0-9]+/g,"_")})},
   prompt_template:p.prompt,endpoint:"https://relay.wantprompt.com/mcp"},null,2),
  api:"curl -s https://relay.wantprompt.com/mcp -H 'Content-Type: application/json' -d '{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":{\"name\":\"get_prompt\",\"arguments\":{\"id\":\""+(p.id||"w1")+"\"}}}'",
  cursor:"---\ndescription: "+title+"\nalwaysApply: false\n---\n\n"+p.prompt+"\n\nInputs: "+(vars.map(function(v){return "["+v+"]"}).join(", ")||"none")+"\n",
  claude:"---\nname: "+slug+"\ndescription: "+title+". Use when the user asks for this task.\n---\n\n# "+title+"\n\n"+p.prompt+"\n"}};
function esc(s){return String(s==null?"":s).replace(/[&<>"]/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]})}
window.WPStack={profile:profile,saveProfile:saveProfile,perf:perf,recordUsed:recordUsed,rate:rate,
 myRating:myRating,ratingScore:ratingScore,history:history,saveOutput:saveOutput,
 sharedVars:sharedVars,saveSharedVars:saveSharedVars,exportAll:exportAll,importAll:importAll,
 download:download,lint:lint,improve:improve,diffLines:diffLines,exportFormats:exportFormats,esc:esc,get:get,set:set};
})();
