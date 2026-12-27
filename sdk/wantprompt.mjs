// WantPrompt SDK — zero deps, free tools no key. Pro: {proKey} or WANTPROMPT_PRO_KEY
export class WantPrompt{
 constructor(o={}){this.url=o.baseUrl||'https://relay.wantprompt.com/mcp';this.key=o.proKey||globalThis.process?.env?.WANTPROMPT_PRO_KEY}
 async call(name,args={}){const h={'content-type':'application/json'};if(this.key)h.authorization='Bearer '+this.key;
  const r=await fetch(this.url,{method:'POST',headers:h,body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
  const j=await r.json();if(j.error)throw new Error(j.error.message||JSON.stringify(j.error));
  const t=j.result?.content?.[0]?.text;try{return JSON.parse(t)}catch{return t}}
 searchPrompts(a){return this.call('search_prompts',a)} getPrompt(a){return this.call('get_prompt',a)}
 lintSystemPrompt(a){return this.call('lint_system_prompt',a)} countTokens(a){return this.call('count_tokens',a)}
 checkInjection(a){return this.call('check_injection',a)} scanPrompt(a){return this.call('scan_prompt',a)}
 redactSecrets(a){return this.call('redact_secrets',a)} estimateCost(a){return this.call('estimate_cost',a)}
 convertToSkillMd(a){return this.call('convert_to_skill_md',a)} gate(a){return this.call('ci_gate_prompt',a)}
}
export default WantPrompt;
