# Prompt Format Converter — ChatML, Claude XML, OpenAI Messages JSON

> Markdown mirror of https://wantprompt.com/prompt-format-converter.html — same content, no JavaScript needed. By Dustin Boyd · Updated Dec 12, 2026.

# Prompt format converter

ChatML ⇄ OpenAI messages JSON ⇄ Claude XML ⇄ plain text. Paste any format — it auto-detects — and copy any other. Nothing leaves your browser.

By Dustin Boyd · Updated Dec 12, 2026

**Why formats differ:** OpenAI-style APIs take a JSON `messages` array with roles; ChatML is that same conversation flattened into `<|im_start|>` markers for open models; Claude takes the system prompt separately and responds well to XML-tagged sections; plain `System:/User:/Assistant:` text is what humans paste into docs. Same conversation, four envelopes — this tool re-envelopes it.

**Paste a prompt in any format**

## Format cheat sheet

| Format | System prompt lives | Used by |
| --- | --- | --- |
| OpenAI messages JSON | First array item, `role:"system"` (newer models: `developer`) | OpenAI API and compatible endpoints |
| ChatML | `<\|im_start\|>system … <\|im_end\|>` block | Open models, fine-tuning data, local inference |
| Claude XML | Separate `system` parameter; XML tags structure the user turn | Anthropic API prompting convention |
| Plain text | `System:` heading | Docs, tickets, code review, humans |

Moving a prompt between providers? Convert the envelope here, then check the cost difference in the [token & cost calculator](https://wantprompt.com/utilities.html?utm_source=md_mirror#tokens) and lint the system prompt with the [system prompt linter](https://wantprompt.com/utilities.html?utm_source=md_mirror#linter). Generating a prompt from scratch instead: the [free AI prompt generator](https://wantprompt.com/ai-prompt-generator.html?utm_source=md_mirror).

## FAQ

### What is ChatML format?

ChatML wraps each message in role markers — `<|im_start|>system`, the content, `<|im_end|>` — repeated per turn. It is the training and inference format behind OpenAI-style chat models and many open models.

### How do I convert OpenAI messages to Claude?

Take the system message out of the array (Claude takes it as a separate `system` parameter), then pass the remaining turns as messages, optionally XML-tagging sections inside the user turn. Paste your JSON above and copy the Claude XML tab — the system prompt is separated for you.

### Is my prompt uploaded anywhere?

No. Parsing and rendering are plain JavaScript in this page. Turn on airplane mode and it still works — which matters when the prompt holds proprietary instructions or customer data.

**This tool is free and stays free** — no signup, no email gate. If you want the prompt library as a download: the [Pro Pack Bundle ($5)](https://payhip.com/b/PrO5t) is today's 115 prompts. [Lifetime Access ($29)](https://payhip.com/b/3dnPT) is the same pack today *plus future Pro Pack updates delivered by email to your purchase address while WantPrompt operates* at no extra charge. That delivery depends on that email staying reachable; contact us if it changes.
