/* WantPrompt WebMCP imperative tools — progressive enhancement.
   Activates only in browsers with WebMCP (Chrome 149+ origin trial, or the
   chrome://flags/#enable-webmcp-testing flag). Everywhere else this file is
   inert: no errors, no behavior change. Docs: https://wantprompt.com/kernel.html
   Spec: https://developer.chrome.com/docs/ai/webmcp/imperative-api */
(function () {
  try {
    if (!("modelContext" in document) || !document.modelContext || typeof document.modelContext.registerTool !== "function") return;

    var cache = null;
    function loadPrompts() {
      if (cache) return cache;
      cache = fetch("prompts.json?v=2").then(function (r) { return r.json(); }).catch(function () { return []; });
      return cache;
    }
    function match(list, q) {
      q = (q || "").trim().toLowerCase();
      if (!q) return list.slice();
      return list.filter(function (p) {
        return (p.title + " " + p.desc + " " + p.prompt).toLowerCase().indexOf(q) !== -1;
      });
    }
    function short(p) { return { id: p.id, title: p.title, category: p.category, url: "https://wantprompt.com/#p=" + p.id }; }

    var tools = [
      {
        name: "search_prompts",
        description: "Search the WantPrompt library of 100 free AI prompts by keyword. Returns the match count plus up to 8 matching prompts with ids, titles, categories, and links.",
        inputSchema: { type: "object", properties: { query: { type: "string", description: "Keywords to search for, e.g. email, logo, resume." } }, required: ["query"] },
        outputSchema: { type: "object", properties: { count: { type: "number" }, results: { type: "array", items: { type: "object", properties: { id: { type: "string" }, title: { type: "string" }, category: { type: "string" }, url: { type: "string" } } } } }, required: ["count", "results"] },
        annotations: { readOnlyHint: true, untrustedContentHint: false, consequentialHint: false },
        execute: async function (input) {
          var list = await loadPrompts();
          var found = match(list, input.query);
          return JSON.stringify({ count: found.length, results: found.slice(0, 8).map(short) });
        }
      },
      {
        name: "get_prompt",
        description: "Get the full text of one WantPrompt prompt by its id (e.g. w1). Returns id, title, category, description, full prompt text with [BRACKETED] variables, and its link.",
        inputSchema: { type: "object", properties: { id: { type: "string", description: "Prompt id, e.g. w1, m4, b12." } }, required: ["id"] },
        outputSchema: { type: "object", properties: { id: { type: "string" }, title: { type: "string" }, category: { type: "string" }, desc: { type: "string" }, prompt: { type: "string" }, url: { type: "string" } }, required: ["id", "title", "prompt"] },
        annotations: { readOnlyHint: true, untrustedContentHint: false, consequentialHint: false },
        execute: async function (input) {
          var list = await loadPrompts();
          var p = list.filter(function (x) { return x.id === input.id; })[0];
          if (!p) return JSON.stringify({ error: "No prompt with id " + input.id + ". Search first with search_prompts." });
          return JSON.stringify({ id: p.id, title: p.title, category: p.category, desc: p.desc, prompt: p.prompt, url: "https://wantprompt.com/#p=" + p.id });
        }
      },
      {
        name: "open_prompt",
        description: "Open a WantPrompt prompt on the page (shows its detail card) by id. Use after search_prompts when the user wants to see, copy, or run a specific prompt.",
        inputSchema: { type: "object", properties: { id: { type: "string", description: "Prompt id, e.g. w1, m4, b12." } }, required: ["id"] },
        annotations: { readOnlyHint: false, untrustedContentHint: false, consequentialHint: false },
        execute: async function (input) {
          var list = await loadPrompts();
          var p = list.filter(function (x) { return x.id === input.id; })[0];
          if (!p) return "No prompt with id " + input.id + ". Search first with search_prompts.";
          try { history.replaceState(null, "", "#p=" + p.id); } catch (e) {}
          if (typeof window.openModal === "function") { window.openModal(p.id, "prompt"); }
          else { location.hash = "p=" + p.id; }
          return "Opened prompt " + p.id + ": " + p.title + " (" + p.category + ").";
        }
      }
    ];

    var registered = Promise.allSettled(tools.map(function (t) { return document.modelContext.registerTool(t); }));
    if (typeof document.modelContext.waitForToolsUntil === "function") {
      try { document.modelContext.waitForToolsUntil(registered); } catch (e) {}
    }
  } catch (e) { /* WebMCP unavailable or changed shape: stay inert. */ }
})();
