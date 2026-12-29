# WantPrompt Lint — GitHub Action + CLI

Lint `AGENTS.md`, `CLAUDE.md`, `.cursorrules`, and `prompts/*.md` on every PR.
Fails the check if a file scores under your threshold (default 80) or carries
high injection risk. Free, no API key — calls the WantPrompt MCP server
(55 tools, 46 free) at https://relay.wantprompt.com/mcp.

## GitHub Action
Copy this `lint-action/` folder into your repo (or use it from the WantPrompt repo), then:

```yaml
name: Prompt lint
on: [pull_request]
jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: ./lint-action
        with: {threshold: "80"}
```

## CLI (no install)
```bash
curl -O https://wantprompt.com/cli/wantprompt-lint.mjs
node wantprompt-lint.mjs --threshold 80 AGENTS.md CLAUDE.md
```

## Badge
[![Linted by WantPrompt](https://wantprompt.com/badge/lint.svg)](https://wantprompt.com/badge.html)
