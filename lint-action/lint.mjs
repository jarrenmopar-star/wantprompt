#!/usr/bin/env node
// WantPrompt lint — lint prompt/agent files via free MCP (no key). Exit 1 if any score < threshold or injection/secret risk.
// Usage: node wantprompt-lint.mjs [--threshold 80] [files...]   (default: AGENTS.md CLAUDE.md .cursorrules prompts/*.md)
import {readFileSync, readdirSync, existsSync} from 'node:fs';
const URL_=process.env.WANTPROMPT_MCP_URL||'https://relay.wantprompt.com/mcp';
let threshold=80; const files=[];
for(let i=2;i<process.argv.length;i++){const a=process.argv[i]; if(a==='--threshold')threshold=+process.argv[++i]; else files.push(a)}
let targets=files;
if(!targets.length){targets=['AGENTS.md','CLAUDE.md','.cursorrules'].filter(existsSync);
 if(existsSync('prompts'))targets.push(...readdirSync('prompts').filter(f=>f.endsWith('.md')).map(f=>'prompts/'+f));}
if(!targets.length){console.error('No prompt files found. Pass files explicitly.');process.exit(2)}
async function call(name,args){const r=await fetch(URL_,{method:'POST',headers:{'content-type':'application/json','accept':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
 const j=await r.json(); if(j.error)throw new Error(j.error.message); const c=j.result?.content?.[0]?.text; try{return JSON.parse(c)}catch{return c}}
let fail=0;
for(const f of targets){const text=readFileSync(f,'utf8').slice(0,90000);
 const [lint,inj]=await Promise.all([call('lint_system_prompt',{prompt:text}),call('check_injection',{text})]);
 const score=lint.score??lint.lint_score??lint.overall_score; const risk=inj.risk??inj.risk_level??(inj.passed===false?'high':'low');
 const bad=(typeof score==='number'&&score<threshold)||risk==='high'||risk==='critical'||inj.passed===false;
 console.log(`${bad?'FAIL':'PASS'} ${f} score=${score} injection=${risk} threshold=${threshold}`);
 if(bad){fail++; (lint.issues||lint.findings||[]).slice(0,5).forEach(x=>console.log('  - '+(x.message||x.issue||JSON.stringify(x))))}}
console.log(fail?`\n${fail} file(s) below bar. Badge: https://wantprompt.com/badge.html`:'\nAll prompts pass ✓ Linted by WantPrompt');
process.exit(fail?1:0);
