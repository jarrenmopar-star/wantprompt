# Dev Utilities for People Building With AI — Token Counter, Prompt Linter, MCP Builder & More

> Markdown mirror of https://wantprompt.com/utilities.html — same content, no JavaScript needed. By Dustin Boyd · Updated Dec 12, 2026.

# Dev utilities for people *building with AI.*

The 16 little tools you reach for every day — token math, prompt linting, JSON repair, secret scrubbing, MCP configs, study flashcards, audio overviews, meeting action items, CSV charts — free, no signup, no install.

By Dustin Boyd · Updated Dec 12, 2026

🔒 **Nothing you paste is uploaded by these tools.** They run in your browser with no account and no tool API calls. Drafts in most tools are saved only in this browser’s local storage so reloads don’t erase work; the secret redactor and injection scanner are excluded. Don’t paste live keys anywhere except the redactor, and clear saved drafts on a shared device. Audio uses your browser/device speech voice, which may not work offline on every device. [View source](https://github.com/jarrenmopar-star/wantprompt/blob/main/utilities.html).

Find a tool

No tool matches that. Try “token”, “json”, or “cron”.

## 🔢 Token Counter + Cost Calculator

Paste a prompt, a doc, a whole codebase chunk. Get estimated tokens, what it costs per call, and how much of the context window it eats — before you ship it.

Text to count

Estimate only: ~4 characters per token, refined by word/punctuation counting. Real tokenizers vary by model — treat this as ±10%, not gospel.

Est. tokens

Characters

Words

Lines

Expected output tokens per call

**List prices checked Dec 8, 2026 — verify with your provider.** Fields are editable; prices change and your invoice doesn't care what this page said. Claude Haiku 5.5 note: prompts over 100k tokens are billed 5×.

| Model | Input $/1M | Output $/1M | Cost / call | 1,000 calls |
| --- | --- | --- | --- | --- |

## 💾 Prompt Caching Calculator

Your system prompt + tools + docs get re-sent on every call. Caching that stable prefix is usually the single biggest cost cut available. Here's the math, including where it stops helping.

Provider preset

List prices checked Dec 8, 2026 — verify with your provider. Editing a field below switches to Custom.

Anthropic cache TTL

OpenAI presets: no write premium, cached input = 10% of list.

Stable prefix tokens (system + tools + docs)

Calls per day

Cache-read discount %

Sonnet/Opus cache reads are 5% of list (95% off); Haiku and OpenAI are 10% (90% off).

Input price $ / 1M tokens

Filled by the preset — editable.

Cache-write premium %

Writing the cache often costs extra (e.g. +25%). Set 0 if yours doesn't.

Cache TTL (minutes)

How long the cached prefix survives without a call.

$0

No cache / day

$0

With cache / day

$0

Saved / month

Break-even calls

Assumes calls spread evenly enough to keep the cache warm; bursty traffic with gaps longer than the TTL pays the write premium again — worst case below.

**⚠️ The break trap:** caches expire. If you step away longer than the TTL — lunch, a meeting, overnight — the next call pays the full write price again. A coding session with long think-breaks can quietly re-buy the same prefix all day. If your calls are sparse, caching can cost *more* than not caching; the break-even number above is how many calls must land inside one TTL window before it pays off.

## 🧱 Context Window Planner

Budget the window before the model does it for you — badly, by truncating the part you needed. Drag the pieces, watch the bar.

Context window

0 used0 free

## 🧹 System Prompt Linter

Deterministic checks, no AI vibes: contradictions, weasel words, missing output format, shouting. The stuff that makes a model behave differently every run.

System prompt

## 🩹 JSON Extractor & Fixer

The model said “Here's your JSON!” and then wrapped it in prose, code fences, trailing commas and curly quotes. Paste the mess, get clean JSON.

Messy LLM output

## 🕶️ Secret & PII Redactor

Before you paste logs into a chat, a ticket, or a GitHub issue: scrub the keys, emails, cards and IPs. Runs locally — the secrets never leave this tab.

Text or logs to scrub

Masks are fixed labels like [REDACTED:api-key] — the original values aren't kept anywhere on this page, and this input is never saved: reload wipes it, on purpose.

**⚠️ Check the result before sending it anywhere.** Pattern matching catches the common shapes, not every secret ever invented. If a real key was in there, rotate it — redaction is not un-leaking.

## 🛡️ Prompt Injection Scanner

Scan user input, scraped pages, or tool output before it goes into your prompt. Flags override attempts, jailbreak framing, invisible unicode, and base64 blobs.

Text to scan

This input is never saved — reload wipes it, on purpose. A scanner is a smoke detector, not a firewall. Treat all untrusted text as data, keep instructions and data in separate channels, and never let scanned text talk your agent into tools it shouldn't touch.

## ✂️ RAG Text Chunker

See how a document actually splits before you embed 40,000 chunks of garbage. Chunk size, overlap, count, and what embedding it will cost.

Document text

Chunk size (est. tokens)

Overlap (est. tokens)

Embedding $ / 1M tokens

Example rate — edit to yours.

## 🔌 MCP Config Builder

Tick the servers, get a valid config snippet. No more squinting at README JSON at 1am. Placeholders are marked — swap in your real paths and keys.

📄 claude_desktop_config.json

**Starter skeleton — replace commands, paths and placeholder keys before committing.** Package names move fast in MCP-land. If a server fails to start, check its repo for the current package name — the shape of the config stays the same.

## 🤖 AGENTS.md Generator

A starter instruction file for coding agents (AGENTS.md / CLAUDE.md) that says the things you'd otherwise repeat in every session.

Project name

Stack

Project type

Filename

**Starter skeleton — replace commands/paths with your project's real ones before committing.**

## 🚫 Unslop Checker

Paste the draft. We flag the phrases that scream “an AI wrote this” — delve, tapestry, leverage, the em-dash habit — with plain-English swaps.

Writing to check

✍️ Plain rewrite — mechanical swaps, edit before sending

## ⏰ Cron Expression Builder

Build it, read it back in plain English, and see the next 5 runs — computed here, in your local time. No more “wait, is that 9am or 9pm?”

Minute

0–59, *, */15, 0,30

Hour

0–23, *, 9-17

Day of month

1–31 or *

Month

1–12 or *

Day of week

0–6 (0=Sun), 1-5 = weekdays

Or paste an expression

## 🎓 Study Kit — Flashcards & Quiz

The NotebookLM / ChatGPT Study Mode trick, free: paste your notes and get flip-through flashcards plus a scored quiz, built only from what you pasted.

Your notes, chapter, or lecture text

At least a few sentences. Nothing is uploaded — cards are built in your browser.

Flashcards

Want Claude to tutor you from your own material, step by step? The skill packs on our [seasonal page](https://wantprompt.com/december-money-leaks.html?utm_source=md_mirror) show how the paid packs work — this study kit stays free either way.

## 🎧 Audio Overview — Listen to Your Notes

NotebookLM's famous trick: turn reading into a short two-host conversation you can play on a walk or commute. Script is built from your text; your browser reads it aloud.

Article, notes, or document text

Works best with 3+ paragraphs. Uses your device's built-in voices — no upload, no account.

Length

Speaking speed

## 📝 Meeting Notes → Action Items

The Copilot / Otter trick: paste a transcript or rough notes, get decisions, action items with owners and due dates, and open questions — as clean Markdown you can paste anywhere.

Transcript or meeting notes

Speaker labels (“Sarah: …”) help, but aren't required. Nothing leaves this page.

Drowning in subscriptions and bills too? [Subscription-Watcher ($19)](https://payhip.com/b/JGiP6) and [Bill Due Date Guard ($19)](https://payhip.com/b/G0D6x) are the paid Claude skill packs for that — this extractor is free.

## 📊 CSV Data & Chart Analyzer

ChatGPT's data-analysis trick, minus the upload: paste or open a CSV and get column stats, totals, top values, outliers, and a chart — computed on your device.

Paste CSV (first row = headers)

…or open a .csv file

The file is read locally in your browser. Commas, semicolons, and tabs are auto-detected; quoted fields are handled.

Chart labels

Chart values (numeric)

Tracking money in spreadsheets? [Price Drop Refund ($19)](https://payhip.com/b/U4spI) helps you claim sale-price differences on things you already bought.

Bookmark this page. Everything here is free; most tools run offline once loaded, and the tools do not upload your text. Found a tool missing? The [prompt library](https://wantprompt.com/?utm_source=md_mirror) and [AI tools](https://wantprompt.com/ai-tools.html?utm_source=md_mirror) are one tap away.

**These utilities are free and stay free** — no signup, no email gate. If you want the prompt library as a download: the [Pro Pack Bundle ($5)](https://payhip.com/b/PrO5t) is today's 119 prompts. [Lifetime Access ($29)](https://payhip.com/b/3dnPT) is the same pack today *plus future Pro Pack updates delivered by email to your purchase address while WantPrompt operates* at no extra charge. That delivery depends on that email staying reachable; contact us if it changes.

**Running these in bulk?**

These utilities are free in your browser. The same tools run inside Claude/Cursor via our MCP server — batch token counting (50/call), bulk prompt search, set audits with [MCP Pro from $1](https://wantprompt.com/mcp-pro.html?utm_source=md_mirror), no subscription.
