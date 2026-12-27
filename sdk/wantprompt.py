"""WantPrompt SDK — stdlib only, free tools no key."""
import json,os,urllib.request
class WantPrompt:
    def __init__(self,pro_key=None,base_url="https://relay.wantprompt.com/mcp"):
        self.url=base_url;self.key=pro_key or os.environ.get("WANTPROMPT_PRO_KEY")
    def call(self,name,**args):
        h={"Content-Type":"application/json"}
        if self.key:h["Authorization"]="Bearer "+self.key
        req=urllib.request.Request(self.url,data=json.dumps({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":args}}).encode(),headers=h)
        j=json.load(urllib.request.urlopen(req,timeout=30))
        if "error" in j:raise RuntimeError(j["error"])
        t=j["result"]["content"][0]["text"]
        try:return json.loads(t)
        except Exception:return t
    def search_prompts(self,**a):return self.call("search_prompts",**a)
    def get_prompt(self,**a):return self.call("get_prompt",**a)
    def lint_system_prompt(self,**a):return self.call("lint_system_prompt",**a)
    def count_tokens(self,**a):return self.call("count_tokens",**a)
    def check_injection(self,**a):return self.call("check_injection",**a)
