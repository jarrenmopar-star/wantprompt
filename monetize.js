(function(){
"use strict";
function ls(k,d){try{var v=localStorage.getItem(k);return v?JSON.parse(v):d}catch(e){return d}}
function set(k,v){try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}}
var path=location.pathname;
var isPrompt=/\/prompt\/[a-z]\d+\.html$/.test(path);
// usage counting
var use=ls("wp_use",{views:0,copies:0,runs:0});
if(isPrompt){use.views++;set("wp_use",use);}
document.addEventListener("click",function(e){
 var t=e.target.closest?e.target.closest("button,a"):null; if(!t)return;
 if(t.id==="copyBtn"){use.copies++;set("wp_use",use);showWorkflowOffer();}
 if(/run|generate/i.test(t.id+" "+t.textContent)&&t.tagName==="BUTTON"){use.runs++;set("wp_use",use);maybeToolUpsell();}
});
function banner(id,html){
 if(ls("wp_dismissed",{})[id])return;
 var d=document.createElement("div");d.id=id;d.setAttribute("role","complementary");
 d.style.cssText="position:fixed;left:12px;right:12px;bottom:12px;z-index:999;background:var(--surface,#1a2230);color:var(--text,#e8edf3);border:1px solid var(--border,#2a3340);border-radius:12px;padding:14px 16px;max-width:560px;margin:0 auto;box-shadow:0 8px 30px rgba(0,0,0,.35)";
 d.innerHTML=html+' <button aria-label="Dismiss" style="float:right;min-height:44px;min-width:44px;background:none;border:none;color:inherit;font-size:18px;cursor:pointer">×</button>';
 d.querySelector("button").onclick=function(){var x=ls("wp_dismissed",{});x[id]=1;set("wp_dismissed",x);d.remove();};
 document.body.appendChild(d);
}
if(use.views+use.copies>=20){
 banner("wp-usage-banner",'<strong>You have used WantPrompt 20+ times.</strong> The <a href="/ai-business-kit.html">AI Business Kit</a> and <a href="/packs.html">outcome packs</a> bundle the workflows; packs from $9, Pro Pack $5. <a href="https://payhip.com/b/PrO5t">Pro Pack $5 →</a>');
}
function maybeToolUpsell(){
 if(use.runs>=3)banner("wp-tool-banner",'<strong>Running tools a lot?</strong> MCP Pro batch tools from $1, or the API Pass for developers. <a href="/mcp-pro.html">MCP Pro →</a> · <a href="/api-pass.html">API Pass →</a>');
}
function showWorkflowOffer(){
 var el=document.getElementById("wp-workflow-offer"); if(el){el.hidden=false;el.scrollIntoView({behavior:"smooth",block:"nearest"});}
}
// exit intent: desktop only, once ever, dismissible
var fine=window.matchMedia&&window.matchMedia("(pointer:fine)").matches;
if(fine&&!ls("wp_exit_seen",0)){
 document.addEventListener("mouseleave",function(e){
  if(e.clientY>=10||ls("wp_exit_seen",0))return;
  set("wp_exit_seen",1);
  var m=document.createElement("div");m.setAttribute("role","dialog");m.setAttribute("aria-label","Free starter pack");
  m.style.cssText="position:fixed;inset:0;z-index:1000;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:16px";
  m.innerHTML='<div style="background:var(--surface,#1a2230);color:var(--text,#e8edf3);border-radius:14px;padding:24px;max-width:420px;width:100%"><button aria-label="Close" id="wpExitX" style="float:right;min-height:44px;min-width:44px;background:none;border:none;color:inherit;font-size:20px;cursor:pointer">×</button><h2 style="margin-top:0">Before you go…</h2><p>Get the free Workflow Pack starter by email — and first word when the $19 AI Business Kit (50 prompts, 10 workflows) lists. No spam, unsubscribe anytime.</p><form id="wpExitForm"><input type="email" name="email" required placeholder="you@example.com" aria-label="Email" style="width:100%;padding:12px;border-radius:8px;border:1px solid var(--border,#2a3340);margin-bottom:10px;box-sizing:border-box"><button class="btn primary" type="submit" style="min-height:44px;width:100%">Send free pack</button></form><p id="wpExitStatus" style="font-size:14px"></p></div>';
  document.body.appendChild(m);
  function close(){m.remove();document.removeEventListener("keydown",esc);}
  function esc(ev){if(ev.key==="Escape")close();}
  document.addEventListener("keydown",esc);
  m.querySelector("#wpExitX").onclick=close;
  m.addEventListener("click",function(ev){if(ev.target===m)close();});
  m.querySelector("#wpExitForm").addEventListener("submit",function(ev){
   ev.preventDefault();var s=m.querySelector("#wpExitStatus");s.textContent="Sending…";
   var fd=new FormData();fd.append("email",m.querySelector("input").value);fd.append("_subject","WantPrompt free pack signup (exit)");fd.append("_captcha","false");
   fetch("https://formsubmit.co/ajax/jarrenmopar@gmail.com",{method:"POST",headers:{"Accept":"application/json"},body:fd})
   .then(function(r){return r.json().catch(function(){return{}})}).then(function(d){s.textContent=(d&&d.success==="true")?"You're in! Free starter: wantprompt.com/packs/workflow-starter.html — kit launch email coming when it lists.":"Could not send — try the form on the page.";})
   .catch(function(){s.textContent="Could not send — try the form on the page.";});
  });
 });
}
})();
