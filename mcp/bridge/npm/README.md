# wantprompt-mcp stdio bridge
Zero-config local stdio wrapper proxying to https://relay.wantprompt.com/mcp (21 tools, 13 free no key, incl. prompt_regression_diff).
Claude Desktop / Cursor mcp.json: {"mcpServers":{"wantprompt":{"command":"npx","args":["-y","wantprompt-mcp"]}}}
Or Python: {"command":"uvx","args":["wantprompt-mcp"]} / pip install wantprompt-mcp.
Pro: env WANTPROMPT_PRO_KEY=wppro_... (passes $1/$5/$12 wantprompt.com/mcp-pro.html)
Publish (needs Dustin npm/PyPI account — none on file Dec 13): cd npm && npm publish --access public ; cd pypi && python3 -m build && twine upload dist/*
Until published: node bin/wantprompt-mcp.js works directly from this repo.
