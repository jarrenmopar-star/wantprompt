#!/usr/bin/env node
// Stdio -> remote Streamable HTTP MCP bridge. Env: WANTPROMPT_MCP_URL, WANTPROMPT_PRO_KEY (optional).
'use strict';
const URL_ = process.env.WANTPROMPT_MCP_URL || 'https://relay.wantprompt.com/mcp';
let buf='';
process.stdin.setEncoding('utf8');
process.stdin.on('data', async chunk => { buf+=chunk; let i;
  while((i=buf.indexOf('\n'))>=0){ const line=buf.slice(0,i).trim(); buf=buf.slice(i+1);
    if(!line) continue;
    let id=null; try{ id=JSON.parse(line).id ?? null; }catch(e){}
    try{ const headers={'content-type':'application/json','accept':'application/json'};
      if(process.env.WANTPROMPT_PRO_KEY) headers.authorization='Bearer '+process.env.WANTPROMPT_PRO_KEY;
      const r=await fetch(URL_,{method:'POST',headers,body:line});
      const text=await r.text();
      if(text.trim()) process.stdout.write(text.trim()+'\n');
    }catch(e){ if(id!==null) process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,error:{code:-32000,message:'bridge fetch failed: '+e.message}})+'\n'); }
  }});
