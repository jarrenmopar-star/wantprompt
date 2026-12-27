#!/usr/bin/env node
// WantPrompt CLI — search/get/lint from terminal. No key for free tools.
// Usage: node wantprompt.mjs search "resume" | get b15 | lint "You are..." | tools
const URL_=process.env.WANTPROMPT_MCP_URL||'https://relay.wantprompt.com/mcp';
async function call(name,args={}){const h={'content-type':'application/json','accept':'application/json'};if(process.env.WANTPROMPT_PRO_KEY)h.authorization='Bearer '+process.env.WANTPROMPT_PRO_KEY;
 const r=await fetch(URL_,{method:'POST',headers:h,body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
 const j=await r.json(); if(j.error) throw new Error(j.error.message||JSON.stringify(j.error));
 const c=j.result?.content?.[0]?.text; try{return JSON.parse(c)}catch{return c}}
const [cmd,...rest]=process.argv.slice(2); const arg=rest.join(' ');
try{
 if(cmd==='search'){const d=await call('search_prompts',{query:arg,limit:10}); const rows=d.results||d.prompts||d||[]; (Array.isArray(rows)?rows:[]).forEach(p=>console.log(`${p.id}\t${p.title}\t${p.category||''}`)); if(!rows.length)console.log(JSON.stringify(d,null,2));}
 else if(cmd==='get'){const d=await call('get_prompt',{id:arg}); console.log(d.prompt||d.content||JSON.stringify(d,null,2));}
 else if(cmd==='lint'){const d=await call('lint_system_prompt',{prompt:arg}); console.log(JSON.stringify(d,null,2));}
 else if(cmd==='tools'){const r=await fetch(URL_,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list',params:{}})});const j=await r.json();(j.result?.tools||[]).forEach(t=>console.log(t.name));}
 else console.log('Usage: wantprompt search <query> | get <id> | lint <text> | tools');
}catch(e){console.error('Error:',e.message);process.exit(1)}
