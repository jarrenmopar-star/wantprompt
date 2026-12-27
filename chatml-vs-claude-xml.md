# ChatML vs Claude XML: Which Prompt Format Should You Use?

> Markdown mirror of https://wantprompt.com/chatml-vs-claude-xml.html — same content, no JavaScript needed. By Dustin Boyd · Updated Dec 12, 2026.

# ChatML vs Claude XML: which prompt format should you use?

The two ways models separate instructions from data — compared honestly, with a conversion example.

By Dustin Boyd · Updated Dec 12, 2026

**Short answer:** ChatML separates *speakers* — system, user, assistant turns marked with `<|im_start|>` tokens. Claude XML separates *sections* — `<instructions>`, `<context>`, `<example>` tags inside one message. Use ChatML-style messages for multi-turn chat APIs; use XML tags when one message contains documents, examples, or data the model must not confuse with instructions.

|  | ChatML | Claude XML |
| --- | --- | --- |
| **What it separates** | Conversation turns (system / user / assistant / tool) | Sections inside a message (instructions, context, examples, data) |
| **Markers** | `<\|im_start\|>role … <\|im_end\|>` | Named tags you invent: `<document>…</document>` |
| **Native to** | OpenAI-style chat APIs (as a messages array), many open-weight models | Anthropic's Claude models; works as plain text anywhere |
| **Best at** | Multi-turn history, role separation, tool results | Long documents, few-shot examples, data vs instruction boundaries |
| **Weak at** | Structure inside one long message — it's one blob of text | Speaker turns — XML has no native concept of who said what |
| **Failure mode** | Forged turn markers in user input (injection via fake `<\|im_end\|>`) | Unclosed or nested tags confusing section boundaries |

They are not really competitors — they solve different layers, and production prompts often use both: a messages array for turns, XML tags inside the system and user messages for structure. The choice only bites when you move a prompt between providers or store prompts as text files.

## The same prompt in both formats

ChatML:

```
<|im_start|>system
You are a support agent for a bakery. Answer only from the menu provided. If unsure, say so.
<|im_end|>
<|im_start|>user
Menu: sourdough $8, rye $7, gluten-free loaf $9 (Saturdays only).
Question: do you have gluten-free bread on Saturdays?
<|im_end|>
```

Claude XML equivalent:

```
<instructions>
You are a support agent for a bakery. Answer only from the menu provided. If unsure, say so.
</instructions>
<menu>
sourdough $8, rye $7, gluten-free loaf $9 (Saturdays only)
</menu>
<question>Do you have gluten-free bread on Saturdays?</question>
```

Notice what changed: the menu stopped being part of the user's sentence and became labeled data. That labeled boundary is the point of XML — it can make structure clearer, but it is not a security boundary and does not make text inside `<menu>` immune from being treated as an instruction; untrusted text still needs validation and least-privilege tools. You can point at it by name ("answer using only the <menu>").

## When each one wins

- **ChatML / messages array wins** for chatbots, agents with tool calls, and anything where turn order and speaker identity matter. It is also what most APIs accept natively — you rarely type the tokens yourself.
- **Claude XML wins** for document Q&A, few-shot classification, extraction from messy text, and prompts you store, diff, and version as files. Tags survive copy-paste; special tokens often don't.
- **Plain text wins** for one-off human prompts. If a person is typing it into a chat box once, structure beyond a clear ask is overhead.

## Converting between them

The mapping is mechanical: system turn → `<instructions>`, example turns → `<example>` blocks, documents → named tags, final user turn → the request. Going the other way, tags become labeled sections inside the appropriate turn. Our free [prompt format converter](https://wantprompt.com/prompt-format-converter.html?utm_source=md_mirror) does ChatML ↔ OpenAI messages JSON ↔ Claude XML ↔ plain text in your browser, auto-detects the input, and uploads nothing.

## FAQ

### What is the difference between ChatML and Claude XML prompt formats?

ChatML marks each message with special tokens — <|im_start|>role, the content, then <|im_end|>. Claude XML wraps content in named tags like , and inside a single message. ChatML separates speakers; XML separates sections within one speaker's message.

### Can I send ChatML to Claude or XML tags to ChatGPT?

You can paste either into either model and it will usually understand, because both are just text the model has seen in training. But each API expects its own structure: OpenAI-style APIs take a messages array (the API builds ChatML-style turns for you), and Anthropic's API takes messages where XML tags organize the content. Matching the native format gives the most reliable parsing.

### Which format is better for few-shot examples?

Claude XML, usually: wrapping each example in tags with and inside makes boundaries unambiguous when examples contain quotes, code, or dialogue. In ChatML, examples are typically faked as extra user/assistant turns, which works but blurs what is real conversation history.

### How do I convert a prompt between ChatML and Claude XML?

Map roles to sections: the ChatML system turn becomes , prior user/assistant turns become or blocks, and the final user turn stays the request. Our free prompt format converter does this in the browser and auto-detects the input format.

**Need to convert a prompt right now?** The converter handles all four formats, free, in-browser.

[Open the format converter →](https://wantprompt.com/prompt-format-converter.html?utm_source=md_mirror)
