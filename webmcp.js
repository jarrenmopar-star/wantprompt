/* WantPrompt WebMCP imperative tools — progressive enhancement.
   Activates only in browsers with WebMCP (Chrome 149+ origin trial, or the
   chrome://flags/#enable-webmcp-testing flag). Everywhere else this file is
   inert: no errors, no behavior change. Docs: https://wantprompt.com/kernel.html
   Spec: https://developer.chrome.com/docs/ai/webmcp/imperative-api */
(function () {
  /* Declarative annotations (always on, inert): stable agent-readable
     names for buttons/forms so accessibility-tree agents can act without
     guessing. WebMCP declarative attrs: toolname/tooldescription on forms. */
  try {
    document.querySelectorAll("button").forEach(function (b) {
      var label = (b.getAttribute("aria-label") || b.textContent || "").trim().replace(/\s+/g, " ").slice(0, 80);
      if (label && !b.getAttribute("aria-label")) b.setAttribute("aria-label", label);
      if (!b.hasAttribute("data-webmcp-action")) {
        var slug = (b.id || label).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        if (slug) b.setAttribute("data-webmcp-action", slug);
      }
    });
    document.querySelectorAll("form").forEach(function (f, i) {
      if (!f.hasAttribute("toolname")) f.setAttribute("toolname", f.id || ("form_" + i));
      if (!f.hasAttribute("tooldescription")) f.setAttribute("tooldescription", "WantPrompt form: " + (f.id || "submit"));
    });
  } catch (e) {}
  try {
    if (!("modelContext" in document) || !document.modelContext || typeof document.modelContext.registerTool !== "function") return;

    var cache = null;
    function loadPrompts() {
      if (cache) return cache;
      cache = fetch("/prompts.json?v=2").then(function (r) { return r.json(); }).catch(function () { return []; });
      return cache;
    }
    function match(list, q) {
      q = (q || "").trim().toLowerCase();
      if (!q) return list.slice();
      return list.filter(function (p) {
        return (p.title + " " + p.desc + " " + p.prompt).toLowerCase().indexOf(q) !== -1;
      });
    }
    function short(p) { return { id: p.id, title: p.title, category: p.category, url: "https://wantprompt.com/prompt/" + p.id + ".html" }; }

    var dsCache = null;
    function loadDatasets() {
      if (dsCache) return dsCache;
      dsCache = fetch("/api/datasets.json").then(function (r) { return r.json(); }).catch(function () { return null; });
      return dsCache;
    }
    function dsShort(d) {
      return { slug: d.slug, name: d.name, records: d.records, coverage: d.coverage,
               price_usd: d.price_usd, bundle_only: d.bundle_only, buy_url: d.buy_url };
    }
    function dsMatch(list, q) {
      q = (q || "").trim().toLowerCase();
      if (!q) return list.slice();
      return list.filter(function (d) {
        return (d.slug + " " + d.name + " " + d.best_for + " " + d.coverage).toLowerCase().indexOf(q) !== -1;
      });
    }

    var tools = [
      {
        name: "search_prompts",
        description: "Search the WantPrompt library of 119 free AI prompts by keyword. Returns the match count plus up to 8 matching prompts with ids, titles, categories, and links.",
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
          return JSON.stringify({ id: p.id, title: p.title, category: p.category, desc: p.desc, prompt: p.prompt, url: "https://wantprompt.com/prompt/" + p.id + ".html" });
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
      },
      {
        name: "list_datasets",
        description: "List the WantPrompt Data Vault catalog: 18 structured, source-cited datasets (806 records) for LLM evals, RAG and fine-tune seeds. Returns every dataset with slug, record count, coverage dates, price and buy link, plus the $49 all-access bundle and the free 18-row sample.",
        inputSchema: { type: "object", properties: {} },
        outputSchema: { type: "object", properties: { count: { type: "number" }, total_records: { type: "number" }, datasets: { type: "array" }, bundle: { type: "object" }, free_sample_url: { type: "string" } }, required: ["count", "datasets"] },
        annotations: { readOnlyHint: true, untrustedContentHint: false, consequentialHint: false },
        execute: async function () {
          var cat = await loadDatasets();
          if (!cat || !cat.datasets) return JSON.stringify({ error: "Dataset catalog unavailable. See https://wantprompt.com/data-vault.html" });
          return JSON.stringify({ count: cat.datasets.length, total_records: cat.bundle.records,
            datasets: cat.datasets.map(dsShort), bundle: cat.bundle, free_sample_url: cat.free_sample.url });
        }
      },
      {
        name: "search_datasets",
        description: "Search the WantPrompt Data Vault datasets by keyword (e.g. FDA, patents, domains, pricing, trends). Returns matching datasets with record counts, coverage, prices and buy links.",
        inputSchema: { type: "object", properties: { query: { type: "string", description: "Keywords to search for, e.g. FDA, patents, domains." } }, required: ["query"] },
        outputSchema: { type: "object", properties: { count: { type: "number" }, results: { type: "array" } }, required: ["count", "results"] },
        annotations: { readOnlyHint: true, untrustedContentHint: false, consequentialHint: false },
        execute: async function (input) {
          var cat = await loadDatasets();
          if (!cat || !cat.datasets) return JSON.stringify({ error: "Dataset catalog unavailable. See https://wantprompt.com/data-vault.html" });
          var found = dsMatch(cat.datasets, input.query);
          return JSON.stringify({ count: found.length, results: found.map(dsShort) });
        }
      },
      {
        name: "get_dataset",
        description: "Get full details for one Data Vault dataset by slug (e.g. fda-510k-clearances): records, coverage, best use, format, price and buy link. Two dated snapshot sets are bundle-only.",
        inputSchema: { type: "object", properties: { slug: { type: "string", description: "Dataset slug, e.g. fda-510k-clearances, patent-grants." } }, required: ["slug"] },
        annotations: { readOnlyHint: true, untrustedContentHint: false, consequentialHint: false },
        execute: async function (input) {
          var cat = await loadDatasets();
          if (!cat || !cat.datasets) return JSON.stringify({ error: "Dataset catalog unavailable. See https://wantprompt.com/data-vault.html" });
          var d = cat.datasets.filter(function (x) { return x.slug === input.slug; })[0];
          if (!d) return JSON.stringify({ error: "No dataset with slug " + input.slug + ". Use list_datasets or search_datasets first." });
          return JSON.stringify({ dataset: d, bundle: cat.bundle, free_sample_url: cat.free_sample.url,
            page: "https://wantprompt.com/data-vault.html" });
        }
      }
    ];

    var registered = Promise.allSettled(tools.map(function (t) { return document.modelContext.registerTool(t); }));
    if (typeof document.modelContext.waitForToolsUntil === "function") {
      try { document.modelContext.waitForToolsUntil(registered); } catch (e) {}
    }
  } catch (e) { /* WebMCP unavailable or changed shape: stay inert. */ }
})();
