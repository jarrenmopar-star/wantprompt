# WantPrompt MCP Pro — $1 day pass, $5 for 30 days

> Markdown mirror of https://wantprompt.com/mcp-pro.html — same content, no JavaScript needed. By Dustin Boyd · Updated Dec 13, 2026.

# MCP Pro — rent the heavy tools, from $1

The WantPrompt MCP server is free: 44 of 53 tools, no signup, no key. Pro is a cheap unlock for batch work — less than a coffee, no subscription to cancel, and every pass includes all updates shipped during your pass period. We update the server weekly and it's built to be the cheapest MCP pro tier we know of.

By Dustin Boyd · Updated Dec 13, 2026

**In a hurry? 3 steps, about 2 minutes:**

1. **Buy the $1 Day Pass** below (Payhip checkout, card or PayPal).
2. **Claim your key** in the box further down this page — type the email + order ID from your Payhip receipt. Key appears instantly, no waiting for an email.
3. **Paste the key** into your AI app using the copy-paste setup at the bottom of this page. Done — Pro tools work immediately.

Just need one export or batch job? The $1 day pass covers it. "MCP" just means: a plug that lets your AI app (Claude, Cursor, etc.) use our tools directly.

## Passes (one payment, no subscription)

24-Hour Day Pass

$1

Try every Pro tool for a day. Perfect for one big batch job.

[Buy Day Pass — $1](https://payhip.com/b/WCu9l)

30-Day Pass

$5

A month of Pro. Less than a coffee, most months.

[Buy 30-Day Pass — $5](https://payhip.com/b/Gp9B4)

90-Day Pass

$12

Best value: $4/month, still no subscription.

[Buy 90-Day Pass — $12](https://payhip.com/b/wlrIz)

Passes simply expire — there's nothing to cancel and no auto-renewal. All updates released while your pass is active are included automatically; your key just keeps working with the newest tools.

## Free vs Pro

|  | Free (no key) | Pro (pass key) |
| --- | --- | --- |
| Core tools: search_prompts, get_prompt, list_categories, count_tokens, convert_prompt_format, check_injection, redact_secrets, lint_system_prompt | ✅ | ✅ |
| Prompt Intelligence free tools: get_google_trends, recommend_prompts, scan_prompt, estimate_cost, prompt_regression_diff (single pair free; batch of 2-20 Pro) | ✅ | ✅ |
| optimize_prompt, evaluate_prompt, build_workflow, batch_model_cost_forecast | — | ✅ |
| search_prompts_bulk — 20 searches/call, full text | — | ✅ |
| batch_count_tokens — 50 texts/call | — | ✅ |
| batch_convert_format — 20 conversions/call | — | ✅ |
| prompt_pack_export — whole category (or all 119) as markdown | — | ✅ |
| analyze_prompt_set — lint + injection + secrets + tokens, 20/call | — | ✅ |
| Speed limit (calls per minute) | 120/min | 1,200/min |
| Biggest single job size | 256KB | 2MB |
| Weekly updates included | ✅ | ✅ |

Why so cheap? Comparable paid MCP tiers we checked on Dec 13, 2026 start around $9/month (Glama hosting) and $29/month (Composio Pro). Our server runs on infrastructure we already have, so Pro is priced for volume: $1 to try, $5 for a month. The free tier stays generous on purpose — Pro rents capacity, it doesn't paywall the library.

## How it works

1. **Buy a pass** on Payhip. Keep your order email and order ID from the receipt.
2. **Claim your key below.** Enter the order email, order ID, and which pass you bought. Your key (starts `wppro_`) is minted instantly and shown once — save it.
3. **Use it** as a header on the MCP endpoint: `Authorization: Bearer wppro_…` to `https://relay.wantprompt.com/mcp`. Check your tier any time at `GET https://relay.wantprompt.com/mcp/tier`.

**Honest notes:** Payhip has no automatic way for us to confirm a payment, so claims are verified against real Payhip sales by hand (usually within a day) — a claim that doesn't match a real sale gets its key revoked. Re-claiming the same order mints a fresh key and revokes the old one, so a lost key is recoverable. Token counts are labeled estimates, injection scanning is pattern-matching (a clean score isn't a safety guarantee), and calls can take a few seconds. No money-back guarantee — that's why the day pass is $1: try it first. If claiming fails, send your receipt via the contact form on services.html with subject "MCP Pro — key please" and your key comes back by email within 1 business day.

**🔑 Claim your Pro key**

Bought a pass already? Enter your Payhip receipt details.

Claiming needs JavaScript. Email your receipt to the intake form with subject "MCP Pro — key please" instead.

**Your Pro key — save it now, shown once.**

Valid until . Fingerprint:

## Where does the key go? Copy-paste setup

Replace `wppro_YOUR_KEY` with your key.

**Claude Code** (terminal):

`claude mcp add --transport http wantprompt https://relay.wantprompt.com/mcp --header "Authorization: Bearer wppro_YOUR_KEY"`

**Cursor / VS Code / most MCP apps** (mcp.json):

```
{
  "mcpServers": {
    "wantprompt": {
      "url": "https://relay.wantprompt.com/mcp",
      "headers": { "Authorization": "Bearer wppro_YOUR_KEY" }
    }
  }
}
```

**Claude Desktop / stdio-only apps** (mcp.json):

```
{
  "mcpServers": {
    "wantprompt": {
      "command": "npx",
      "args": ["-y", "wantprompt-mcp"],
      "env": { "WANTPROMPT_PRO_KEY": "wppro_YOUR_KEY" }
    }
  }
}
```

Free tools work with the env block removed. npm: [wantprompt-mcp](https://www.npmjs.com/package/wantprompt-mcp).

**No key yet?** Skip the header — the 44 free tools work without one. Add the header later when you buy a pass; nothing else changes.

**Lost your key?** Claim again with the same receipt below — you get a fresh key instantly (the old one stops working).

## Connect

Endpoint: `https://relay.wantprompt.com/mcp` (Streamable HTTP, stateless). Free tools need no header; Pro tools need `Authorization: Bearer wppro_…`. Server version and tool list are always current — `initialize` reports the live version, and changes land in the [changelog](https://wantprompt.com/changelog.html?utm_source=md_mirror) weekly. Docs: [agents page](https://wantprompt.com/agents.html?utm_source=md_mirror).

## Support

Problem claiming or using your pass? Use the [working support contact form](https://wantprompt.com/services.html?utm_source=md_mirror#support) with your Payhip order ID — reply within 1 business day. Product names on Payhip checkout match the names on this page.

## Claiming your key

Claim below and your key appears **instantly on this page** (shown once — copy it). Manual verification, when needed, is **usually under 1 hour, max 1 business day**. Stuck? Use the [contact form](https://wantprompt.com/services.html?utm_source=md_mirror) with subject “MCP Pro — key please” and your Payhip order ID.

[MCP setup for Claude / Cursor →](https://wantprompt.com/mcp-setup.html?utm_source=md_mirror)
