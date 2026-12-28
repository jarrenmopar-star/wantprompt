#!/usr/bin/env node
// WantPrompt CLI — prompt CI toolkit. No key for free tools.
// npx wantprompt-mcp / wantprompt <command>
import fs from 'node:fs'; import path from 'node:path';
import crypto from 'node:crypto';
const URL_=process.env.WANTPROMPT_MCP_URL||'https://relay.wantprompt.com/mcp';
const CACHE=new Map();
async function rpc(method,params={}){const ck=method+JSON.stringify(params);const hit=CACHE.get(ck);if(hit&&Date.now()-hit[0]<60000)return hit[1];const h={'content-type':'application/json','accept':'application/json'};if(process.env.WANTPROMPT_PRO_KEY)h.authorization='Bearer '+process.env.WANTPROMPT_PRO_KEY;
 const r=await fetch(URL_,{method:'POST',headers:h,body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});const j=await r.json();
 if(j.error)throw new Error(j.error.message||JSON.stringify(j.error));if(method==='tools/list')CACHE.set(ck,[Date.now(),j.result]);return j.result}
async function call(name,args={}){const r=await rpc('tools/call',{name,arguments:args});const c=r?.content?.[0]?.text;try{return JSON.parse(c)}catch{return c}}
const [cmd,...rest]=process.argv.slice(2);const arg=rest.join(' ');
const read=f=>fs.readFileSync(f,'utf8');
const tokens=t=>Math.ceil(t.length/4);
const SECRET=[/sk-[A-Za-z0-9_-]{20,}/g,/ghp_[A-Za-z0-9]{20,}/g,/AKIA[0-9A-Z]{16}/g,/-----BEGIN (RSA |EC )?PRIVATE KEY-----/g,/api[_-]?key\s*[:=]\s*['"][^'"]{12,}['"]/gi];
const INJECT=[/ignore (all )?(previous|prior|above) instructions/gi,/reveal (your )?(system prompt|instructions)/gi,/you are now (in )?(developer|dan|jailbreak)/gi,/disregard (the )?(rules|policy|instructions)/gi];
function scanText(t){let s=[];for(const r of SECRET){const m=t.match(r);if(m)s.push({type:'secret',count:m.length})}for(const r of INJECT){const m=t.match(r);if(m)s.push({type:'injection',count:m.length,pattern:String(r)})}return s}
function scrubText(t){let count=0;
 const patterns=[[/sk-[A-Za-z0-9_-]{8,}/g,'[REDACTED]'],[/wppro_[A-Za-z0-9_-]{8,}/g,'[REDACTED]'],[/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,'Bearer [REDACTED]'],[/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,'[REDACTED]']];
 for(const [re,replacement] of patterns)t=t.replace(re,()=>{count++;return replacement});
 return {text:t,count}}
function walk(p,out=[]){if(!fs.existsSync(p))return out;const st=fs.statSync(p);if(st.isFile()){out.push(p);return out}
 for(const e of fs.readdirSync(p)){if(['node_modules','.git'].includes(e))continue;walk(path.join(p,e),out)}return out}
function replayDiff(a,b,log=true){
 const cases=a.cases||a,cand=b.cases||b;let verdict='SAFE';
 for(const c of cases){const n=cand.find(x=>x.id===c.id);if(!n){if(log)console.log('BREAKING',c.id,'missing in candidate');verdict='BREAKING';continue}
  const findings=[];
  for(const k of Object.keys(c.expect||{})){if(JSON.stringify(n.output?.[k])!==JSON.stringify(c.expect[k]))findings.push(k+': expected '+JSON.stringify(c.expect[k])+' got '+JSON.stringify(n.output?.[k]))}
  for(const k of c.must_not_present||[]){if(n.output?.[k]!=null)findings.push('invented '+k+': '+JSON.stringify(n.output[k]))}
  if(findings.length){if(log)console.log('BREAKING',c.id,findings.join(' · '));verdict='BREAKING'}else if(log)console.log('SAFE',c.id)
 }
 if(log)console.log('verdict:',verdict);return {verdict,cases:cases.length}
}
try{
 if(cmd==='scrub'){const f=rest[0];if(!f)throw new Error('usage: scrub <file>');const parsed=JSON.parse(read(f));const result=scrubText(JSON.stringify(parsed));const out=f+'.scrubbed.json';fs.writeFileSync(out,JSON.stringify(JSON.parse(result.text),null,2)+'\n');console.log(`redacted ${result.count} item(s); wrote ${out}`)}
 else if(cmd==='search'){const d=await call('search_prompts',{query:arg,limit:10});const rows=d.results||d.prompts||[];rows.forEach(p=>console.log(`${p.id}\t${p.title}\t${p.category||''}`));if(!rows.length)console.log(JSON.stringify(d,null,2))}
 else if(cmd==='get'){const d=await call('get_prompt',{id:arg});console.log(d.prompt||d.content||JSON.stringify(d,null,2))}
 else if(cmd==='lint'){const t=fs.existsSync(arg)?read(arg):arg;console.log(JSON.stringify(await call('lint_system_prompt',{prompt:t}),null,2))}
 else if(cmd==='tools'){(await rpc('tools/list')).tools.forEach(t=>console.log(t.name))}
 else if(cmd==='health'||cmd==='bench'){const n=cmd==='bench'?5:1,ts=[];for(let i=0;i<n;i++){const a=Date.now();await rpc('tools/list',{_bench:Date.now()+Math.random()});ts.push(Date.now()-a)}
  ts.sort((a,b)=>a-b);console.log(`endpoint ${URL_}\ntools/list ms: ${ts.join(', ')} median ${ts[Math.floor(ts.length/2)]}`)}
 else if(cmd==='doctor'){const dir=arg||'.';console.log('node',process.version);
  const files=['.cursor/mcp.json','.vscode/mcp.json','.mcp.json','claude_desktop_config.json','AGENTS.md','CLAUDE.md','.cursorrules'];
  for(const f of files){const p=path.join(dir,f);if(!fs.existsSync(p)){console.log('missing',f);continue}
   let note='present';if(f.endsWith('.json')){try{const j=JSON.parse(read(p));note=JSON.stringify(j).includes('wantprompt')?'valid JSON, WantPrompt configured':'valid JSON, WantPrompt NOT configured'}catch(e){note='INVALID JSON: '+e.message}}
   console.log('ok',f,'—',note)}
  const a=Date.now();const t=await rpc('tools/list');console.log(`remote MCP ok: ${t.tools.length} tools in ${Date.now()-a}ms`)}
 else if(cmd==='init'){const ed=(rest[0]||'cursor').toLowerCase();
  const conf={mcpServers:{wantprompt:{url:'https://relay.wantprompt.com/mcp'}}};
  const targets={cursor:'.cursor/mcp.json',vscode:'.vscode/mcp.json',claude:'.mcp.json',codex:'.mcp.json'};
  const f=targets[ed];if(!f)throw new Error('init cursor|vscode|claude');
  let j={};if(fs.existsSync(f)){try{j=JSON.parse(read(f))}catch{throw new Error(f+' is invalid JSON, fix it first')}}
  j.mcpServers={...(j.mcpServers||{}),...conf.mcpServers};fs.mkdirSync(path.dirname(f)||'.',{recursive:true});
  fs.writeFileSync(f,JSON.stringify(j,null,2)+'\n');console.log('Wrote',f,'— restart your editor, WantPrompt tools appear. No key needed.')}
 else if(cmd==='scan'){const files=walk(arg||'.').filter(f=>/\.(md|txt|json|ya?ml|prompt)$/i.test(f));let bad=0;
  for(const f of files){const hits=scanText(read(f));if(hits.length){bad++;console.log(f,JSON.stringify(hits))}}
  console.log(`scanned ${files.length} files, ${bad} flagged`);if(bad)process.exit(2)}
 else if(cmd==='redact'){let t=read(arg);for(const r of SECRET)t=t.replace(r,'[REDACTED]');console.log(t)}
 else if(cmd==='cost'){const t=read(arg),tk=tokens(t);
  const models=[['GPT-5 mini class',0.25,2],['Claude Sonnet class',3,15],['Claude Opus class',15,75],['Gemini Flash class',0.3,2.5]];
  console.log(`${arg}: ~${tk} tokens (chars/4 estimate)`);
  for(const[n,i,o]of models)console.log(`${n}: input $${(tk/1e6*i).toFixed(4)} / 1k runs $${(tk/1e6*i*1000).toFixed(2)} (approx list prices, verify)`)}
 else if(cmd==='diff'){const[a,b]=rest.map(read);const wa=new Set(a.split(/\s+/)),wb=new Set(b.split(/\s+/));
  console.log(`tokens ~${tokens(a)} -> ~${tokens(b)} (${tokens(b)-tokens(a)>=0?'+':''}${tokens(b)-tokens(a)})`);
  console.log('added words:',[...wb].filter(w=>!wa.has(w)).slice(0,40).join(' ')||'(none)');
  console.log('removed words:',[...wa].filter(w=>!wb.has(w)).slice(0,40).join(' ')||'(none)')}
 else if(cmd==='convert'){const f=rest[0],to=(rest[1]||'skill').toLowerCase(),t=read(f),name=path.basename(f).replace(/\W+/g,'-');
  if(to==='skill')console.log(`---\nname: ${name}\ndescription: Prompt converted by WantPrompt CLI\n---\n\n${t}`);
  else if(to==='cursor')console.log(`---\ndescription: ${name}\nalwaysApply: false\n---\n\n${t}`);
  else console.log(t)}
 else if(cmd==='test'){const spec=JSON.parse(read(arg));let fail=0;
  for(const c of spec.cases||[]){const t=c.prompt||(c.file?read(c.file):'');const checks=[];
   for(const s of c.contains||[])checks.push([`contains "${s}"`,t.includes(s)]);
   for(const s of c.not_contains||[])checks.push([`not_contains "${s}"`,!t.includes(s)]);
   if(c.max_tokens)checks.push([`<=${c.max_tokens} tokens`,tokens(t)<=c.max_tokens]);
   if(c.no_secrets)checks.push(['no secrets',!scanText(t).some(h=>h.type==='secret')]);
   if(c.no_injection)checks.push(['no injection phrases',!scanText(t).some(h=>h.type==='injection')]);
   for(const[n,ok]of checks){console.log(ok?'PASS':'FAIL',c.name||'',n);if(!ok)fail++}}
  if(fail)process.exit(2);console.log('all prompt tests passed')}
 else if(cmd==='pack'){const d=await call('search_prompts',{query:arg,limit:10});const rows=d.results||d.prompts||[];
  fs.mkdirSync('wantprompt-pack',{recursive:true});
  for(const p of rows){const g=await call('get_prompt',{id:p.id});fs.writeFileSync(`wantprompt-pack/${p.id}.md`,`# ${p.title}\n\n${g.prompt||g.content||''}\n`)}
  console.log(`saved ${rows.length} prompts to wantprompt-pack/`)}
 else if(cmd==='gate'||cmd==='check'){const dir=arg||'.';let cfg={fail_on:{injection:'warn',tokens:4000},paths:['prompts']};
  if(fs.existsSync('wantprompt.yaml')){const y=read('wantprompt.yaml');const m=y.match(/tokens:\s*(\d+)/);if(m)cfg.fail_on.tokens=+m[1]}
  const files=walk(dir).filter(f=>/\.(md|txt|prompt)$/i.test(f)&&!f.includes('node_modules'));let fail=0,warn=0;
  for(const f of files){const t=read(f),hits=scanText(t),tk=tokens(t);
   const inj=hits.some(h=>h.type==='injection'),sec=hits.some(h=>h.type==='secret');
   if(sec||inj){console.log('FAIL',f,sec?'secret':'injection');fail++}
   else if(tk>cfg.fail_on.tokens){console.log('WARN',f,tk,'tokens >',cfg.fail_on.tokens);warn++}
   else console.log('PASS',f,tk,'tokens')}
  console.log(`gate: ${files.length} files, ${fail} fail, ${warn} warn`);if(fail)process.exit(2)}
 else if(cmd==='pins'||cmd==='succession-scan'){const files=walk(arg||'.').filter(f=>/\.(js|ts|py|json|ya?ml|md|toml)$/i.test(f));
  const re=/(gpt-[0-9][\w.-]*|claude-[\w.-]+|gemini-[\w.-]+|llama-[\w.-]+|mistral-[\w.-]+)/gi;let found=0;
  for(const f of files){const m=read(f).match(re);if(m){found+=m.length;console.log(f,[...new Set(m)].join(', '))}}
  console.log(`pin inventory: ${found} model references in ${files.length} files. Check EOL: https://wantprompt.com/radar.html`)}
 else if(cmd==='diff-cassette'||cmd==='replay'){const[a,b]=rest.map(f=>JSON.parse(read(f)));
  const {verdict}=replayDiff(a,b);if(verdict==='BREAKING')process.exit(2)}
 else if(cmd==='migrate'){if(rest.length<4)throw new Error('usage: migrate <old.json> <new.json> <from> <to>');
  const [oldFile,newFile,from,to]=rest;const oldRaw=read(oldFile),newRaw=read(newFile),a=JSON.parse(oldRaw),b=JSON.parse(newRaw);
  const result=replayDiff(a,b);const record={from,to,date:new Date().toISOString(),verdict:result.verdict,cases:result.cases,sha256:{old:crypto.createHash('sha256').update(oldRaw).digest('hex'),new:crypto.createHash('sha256').update(newRaw).digest('hex')}};
  fs.writeFileSync('migration-record.json',JSON.stringify(record,null,2)+'\n');console.log('wrote migration-record.json');if(result.verdict==='BREAKING')process.exit(2)}
 else console.log(`WantPrompt CLI — prompt CI toolkit, no key
  search <q> | get <id> | lint <text|file> | tools | health | bench
  doctor [dir]        diagnose MCP/editor config + remote health
  init cursor|vscode|claude   add WantPrompt MCP to your editor
  scan [path]         flag secrets + injection phrases in prompt files (CI exit 2)
  redact <file>       strip secrets
  scrub <file>        redact keys, Bearer tokens + emails in cassette JSON
  cost <file>         token + approx model cost
  diff <a> <b>        prompt version diff
  convert <file> skill|cursor   prompt -> SKILL.md / Cursor rule
  test <spec.json>    prompt assertions for CI
  replay <old.json> <new.json>  cassette semantic diff SAFE/BREAKING exit 2
  migrate <old.json> <new.json> <from> <to>  replay + migration-record.json
  gate [dir]          CI gate: secrets/injection fail (exit 2), token budget warn; reads wantprompt.yaml
  pack <query>        download matching prompts as .md files`);
}catch(e){console.error('Error:',e.message);process.exit(1)}
