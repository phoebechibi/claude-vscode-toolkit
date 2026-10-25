/* Claude Context Panel — agents, skills & MCP editor webview.
 *
 * One panel, three tabs. The host decides which list is populated, so switching
 * tabs asks it for the other set rather than keeping all of them resident: each
 * is read from disk on every state push anyway, and a stale copy would be worse
 * than the round-trip.
 *
 * Talks to the extension host over postMessage:
 *   host -> webview : { type: "state", mode, agents|skills|mcp, cwd, scope,
 *                       counts, mcpErrors }
 *   webview -> host : { type: "saveAgent", ... }
 *                      { type: "setModel", ... }
 *                      { type: "deleteAgent", ... }
 *                      { type: "setSkill", ... }
 *                      { type: "deleteSkill", ... }
 *                      { type: "saveMcp", ... }
 *                      { type: "setMcpEnabled", ... }
 *                      { type: "deleteMcp", ... }
 *                      { type: "setMode", mode }
 *                      { type: "setScope", scope }
 *                      { type: "reload" }
 * No framework, no network. Everything is built with DOM APIs and textContent.
 */
(function () {
  "use strict";

  var AGENT_ICON = "agent";
  var SKILL_ICON = "skill";
  var MCP_ICON = "mcp";
  var SCOPE_ICON = "scope";
  var SEARCH_ICON = "search";

  var app = document.getElementById("app");
  var state = {
    mode: "agents", // "agents" | "skills" | "mcp"
    cwd: "",
    scope: "user",
    scopes: [], // [{v,t,path}] from the host
    agents: [],
    skills: [],
    mcp: [],
    mcpErrors: [],
    // { agents, skills, mcp } — counts for ALL tabs, sent by the host every
    // time. The inactive tabs' lists are not sent, so a count cannot come from
    // an array's length.
    counts: { agents: 0, skills: 0, mcp: 0 },
    filter: "",
    editing: null, // agent being edited, or null for the list
    mcpEditing: null, // MCP server being edited, or null for the list
    listScroll: 0, // preserved across the list <-> editor transition
    savedName: null, // flashes "Saved <name>" after a successful save
    mcpSavedName: null,
    // The footer's explanatory notes are collapsed by default: several always-
    // visible yellow banners covered the bottom of the list. They stay one
    // click away and the choice survives re-renders.
    notesOpen: false,
  };

  // Acquire the webview API exactly once. Never declare a local function with
  // this name: hoisting would shadow VS Code's injected global and every
  // postMessage would silently hit a no-op stub.
  var api = (function () {
    try {
      if (typeof acquireVsCodeApi === "function") {
        return acquireVsCodeApi();
      }
    } catch (e) {
      /* fall through */
    }
    return { postMessage: function () {} };
  })();

  api.postMessage({ type: "ready" });

  window.addEventListener("message", function (event) {
    var msg = event.data;
    if (!msg || typeof msg !== "object") {
      return;
    }
    if (msg.type === "state") {
      // `mode` decides which list the panel renders. Without this the webview
      // stays on its default ("agents"), so opening the Skills or MCP editor
      // shows an empty agents list instead.
      state.mode =
        msg.mode === "skills" ? "skills" : msg.mode === "mcp" ? "mcp" : "agents";
      state.cwd = msg.cwd || "";
      state.scope = msg.scope || "user";
      state.scopes = msg.scopes || [];
      state.agents = msg.agents || [];
      state.skills = msg.skills || [];
      if (Array.isArray(msg.mcp)) {
        state.mcp = msg.mcp;
      }
      if (Array.isArray(msg.mcpErrors)) {
        state.mcpErrors = msg.mcpErrors;
      }
      // Merge rather than replace: the host always sends all three counts, but
      // a message that omitted them should not zero out a number we already
      // have — a tab label flickering to 0 is worse than one that is briefly
      // stale.
      if (msg.counts) {
        state.counts.agents = msg.counts.agents || 0;
        state.counts.skills = msg.counts.skills || 0;
        state.counts.mcp = msg.counts.mcp || 0;
      }
      // A save ack arrives just before the refreshed state. Clear the form so
      // the next render returns to the list, and flash a confirmation so the
      // save is unambiguous.
      if (state.editing && (msg.agents || msg.skills)) {
        state.editing = null;
      }
      if (state.mcpEditing && Array.isArray(msg.mcp)) {
        state.mcpEditing = null;
      }
      render();
      flashSaved();
    } else if (msg.type === "agentSaved") {
      // Leave the editor; the "state" message that follows renders the list.
      state.editing = null;
      state.savedName = msg.name;
    } else if (msg.type === "mcpSaved") {
      state.mcpEditing = null;
      state.mcpSavedName = msg.name;
    } else if (msg.type === "error") {
      showError(msg.message);
    }
  });

  function post(m) {
    api.postMessage(m);
  }

  /** Clear the "Saved <name>" flash for whichever tab saved. */
  function flashSaved() {
    ["savedName", "mcpSavedName"].forEach(function (key) {
      var saved = state[key];
      if (!saved) {
        return;
      }
      setTimeout(function () {
        if (state[key] === saved) {
          state[key] = null;
          render();
        }
      }, 2500);
    });
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) {
      n.className = cls;
    }
    if (text !== undefined && text !== null) {
      n.textContent = String(text);
    }
    return n;
  }

  function esc() {
    // textContent is used everywhere, so this only documents intent.
  }

  // Icon set for the header. Inline SVG rather than glyphs: the reference's
  // header icons are the thing that reads as "this tool", and a font glyph
  // would shift baseline with whatever theme font VS Code hands us. Paths come
  // from the open-source Lucide set (ISC), stroke-based to match the thin
  // line-art look of the reference.
  //
  // CSP forbids inline <svg> when it carries its own attributes? It does not —
  // `default-src 'none'` blocks fetch/frame, not parsed markup already in the
  // document. These are built with createElementNS and never touch the network.
  var NS = "http://www.w3.org/2000/svg";
  var PATHS = {
    search:
      '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    scope:
      '<rect width="16" height="11" x="4" y="4" rx="2"/><path d="M8 19h8"/><path d="M12 15v4"/>',
    // A bot head: the natural mark for agents, and what VS Code's own
    // `$(robot)` codicon suggests for them.
    agent:
      '<rect width="14" height="10" x="4" y="8" rx="3"/><circle cx="9" cy="13" r="0.8" fill="currentColor" stroke="none"/><circle cx="13" cy="13" r="0.8" fill="currentColor" stroke="none"/><path d="M11 8V4"/><circle cx="11" cy="3" r="1"/>',
    // A sparkle: skills are invoked, and this is the $(sparkle) codicon the
    // command already uses.
    skill:
      '<path d="M11 3.5 12.2 8l4.5 1.2-4.5 1.2L11 15l-1.2-4.6L5.3 9.2 9.8 8z"/><path d="M17.5 15.5 18 17l1.5.5L18 18l-.5 1.5L17 18l-1.5-.5L17 17z"/>',
    // A plug: an MCP server is a connection Claude's tools are wired into.
    mcp:
      '<path d="M8 6.5V2.5"/><path d="M12 6.5V2.5"/><path d="M6 6.5h8v4a4 4 0 0 1-4 4 4 4 0 0 1-4-4Z"/><path d="M10 14.5v3"/>',
    // A package: a plugin is a bundle of capabilities, not a single callable
    // like an agent, skill or MCP server.
    plugin:
      '<path d="M10 2.6 16.8 6v8L10 17.4 3.2 14V6Z"/><path d="M3.2 6 10 9.4 16.8 6"/><path d="M10 9.4v8"/>',
    // Information mark for the collapsible footer notes.
    info:
      '<circle cx="10" cy="10" r="7"/><path d="M10 9v4.5"/><path d="M10 6.6v.4"/>',
    // Plus, for creating a new agent.
    add: '<path d="M10 4v12"/><path d="M4 10h12"/>',
    // Reload: an open circular loop of two chasing arrows.
    reload:
      '<path d="M17 6.5a7 7 0 1 0-5.6 8.4"/><path d="M17 3v4h-4"/>',
  };

  function iconWrap(name) {
    var svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 20 20");
    svg.setAttribute("width", "16");
    svg.setAttribute("height", "16");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.5");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    // The icon vocabulary is a fixed set of literals above, never user or
    // session data, so parsing it once here cannot introduce markup from the
    // outside. See iconFor() for the one place untrusted input meets an icon.
    var holder = document.createElementNS(NS, "svg");
    holder.innerHTML = PATHS[name] || "";
    var kids = holder.childNodes;
    while (kids.length) {
      svg.appendChild(kids[0]);
    }
    return svg;
  }

  /**
   * A framed action for a group row (New, Refresh).
   *
   * Every group-row action uses the same bordered button, height and padding.
   * The earlier icon-only controls sat on a slightly different baseline than
   * labelled actions and read as misaligned.
   */
  function groupButton(icon, label, onClick, title, primary) {
    var b = el("button", "group-btn" + (primary ? " primary" : ""));
    b.type = "button";
    if (title) {
      b.title = title;
    }
    b.setAttribute("aria-label", title || label);
    if (icon) {
      b.appendChild(iconWrap(icon));
    }
    b.appendChild(el("span", null, label));
    b.addEventListener("click", onClick);
    return b;
  }

  /**
   * A card's leading icon.
   *
   * `dim` marks built-ins: they are listed for completeness but cannot be
   * edited, so their icon is muted to match the read-only treatment of the rest
   * of the row.
   */
  function avatar(name, dim) {
    var wrap = el("div", "avatar" + (dim ? " dim" : ""));
    wrap.appendChild(iconWrap(name));
    return wrap;
  }

  function showError(msg) {
    app.textContent = "";
    app.appendChild(el("div", "notice", "Error: " + msg));
  }

  /**
   * The footer: real errors always shown, explanatory notes collapsed.
   *
   * The notes were previously a stack of yellow banners, one per fact. On the
   * MCP tab three of them covered a noticeable slice of the list for text that
   * is read once. They are now one quiet disclosure row; errors (unreadable
   * config files) stay visible because those are not optional reading.
   */
  function renderNotes(notes, errors) {
    var wrap = el("div", "notes");
    (errors || []).forEach(function (message) {
      wrap.appendChild(el("div", "note-line err", message));
    });
    if (!notes || !notes.length) {
      return wrap;
    }
    var toggle = el("button", "notes-toggle");
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", state.notesOpen ? "true" : "false");
    toggle.appendChild(iconWrap("info"));
    toggle.appendChild(el("span", null, "Notes"));
    toggle.appendChild(el("span", "notes-caret", state.notesOpen ? "▾" : "▸"));
    var body = el("div", "notes-body");
    body.hidden = !state.notesOpen;
    notes.forEach(function (text) {
      body.appendChild(el("div", "note-line", text));
    });
    toggle.addEventListener("click", function () {
      state.notesOpen = !state.notesOpen;
      render();
    });
    wrap.appendChild(toggle);
    wrap.appendChild(body);
    return wrap;
  }

  // ---------- header ----------
  //
  // The header is modelled on Claude Code's own Plugins panel: a large muted
  // page title, then one row holding the scope control, the tab switcher and
  // the search field, with no dividers between them. Everything adapts to the
  // VS Code theme rather than hard-coding the reference's near-black palette,
  // so the light themes still read correctly.

  var TABS = [
    { v: "agents", t: "Agents", icon: AGENT_ICON },
    { v: "skills", t: "Skills", icon: SKILL_ICON },
    { v: "mcp", t: "MCP", icon: MCP_ICON },
  ];

  /**
   * The tab switcher: Agents | Skills.
   *
   * Each tab carries its own count inline (dimmed, same size as the label)
   * rather than in a badge, matching the reference. Switch optimistically here
   * and tell the host — a tab that only moved once the round-trip came back
   * felt broken, and the host echoes mode anyway.
   *
   * Editing and search deliberately SURVIVE a switch: they are separate axes.
   * Clearing them made using the wrong one punish curiosity, and losing typed
   * search text on a tab click loses real work.
   */
  function renderTabs() {
    var group = el("div", "tabs");
    group.setAttribute("role", "tablist");
    TABS.forEach(function (t) {
      // From the host's `counts`, NOT from the array length: only the active
      // tab's list is sent, so `state.skills.length` reads 0 while Agents is
      // showing and every switch looked like it emptied the other tab.
      var count =
        t.v === "agents"
          ? state.counts.agents
          : t.v === "skills"
            ? state.counts.skills
            : state.counts.mcp;
      var on = state.mode === t.v;
      var tab = el("button", "tab" + (on ? " active" : ""));
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-selected", on ? "true" : "false");
      tab.appendChild(iconWrap(t.icon));
      tab.appendChild(el("span", "tab-label", t.t));
      tab.appendChild(el("span", "tab-count", count));
      tab.addEventListener("click", function () {
        if (state.mode === t.v) {
          return;
        }
        state.mode = t.v;
        state.listScroll = 0;
        post({ type: "setMode", mode: t.v });
        render();
      });
      group.appendChild(tab);
    });
    return group;
  }

  /**
   * Which configuration tier the edits apply to.
   *
   * Claude Code's tiers, most specific first: Local (private to this project),
   * Project (checked into this repository), User (every project). The host
   * decides which exist for the active tab: agents are files rather than
   * settings, so the Agents tab has no Local.
   */
  function renderScopeControl() {
    var wrap = el("div", "scope");
    wrap.appendChild(iconWrap(SCOPE_ICON));
    var sel = document.createElement("select");
    sel.className = "scope-select";
    sel.title =
      "Claude Code tier to edit — Local (this project, private) > Project (shared in the repo) > User (all projects).";
    // The host only offers scopes that actually exist: no folder open means
    // no project scope, and offering it would write into $HOME by accident.
    var opts = state.scopes.length
      ? state.scopes
      : [{ v: "user", t: "User", path: "" }];
    opts.forEach(function (o) {
      var opt = document.createElement("option");
      opt.value = o.v;
      opt.textContent = o.t;
      opt.title = o.path || "";
      if (o.v === state.scope) {
        opt.selected = true;
      }
      sel.appendChild(opt);
    });
    sel.addEventListener("change", function () {
      state.scope = sel.value;
      state.editing = null;
      state.mcpEditing = null;
      post({ type: "setScope", scope: state.scope });
    });
    wrap.appendChild(sel);
    return wrap;
  }

  /** The header's title row and the control row beneath it. */
  function renderHeader() {
    var header = el("header", "header");

    // Editing replaces the whole header with a back affordance. Every other
    // control is inert in that state — scope writes to a file that is not the
    // one open, search filters a list that is not showing, and the tabs would
    // abandon half-typed work — so leaving them visible offered actions that
    // either did nothing or destroyed the form.
    var editingHere =
      (state.mode === "agents" && state.editing) ||
      (state.mode === "mcp" && state.mcpEditing);
    if (editingHere) {
      var backRow = el("div", "edit-bar");
      var back = el("button", "ghost", "← Back");
      back.title = "Return to the list";
      back.addEventListener("click", function () {
        state.editing = null;
        state.mcpEditing = null;
        render();
      });
      backRow.appendChild(back);
      header.appendChild(backRow);
      return header;
    }

    // The title names the surface being configured, not the active tab: the
    // tabs below already say which one is showing, and a title that changed on
    // every click made the two reads compete.
    var titleRow = el("div", "title-row");
    titleRow.appendChild(el("h1", "title", "Claude Customize"));
    header.appendChild(titleRow);

    var bar = el("div", "toolbar");
    bar.appendChild(renderScopeControl());

    var divider = el("div", "divider");
    bar.appendChild(divider);

    bar.appendChild(renderTabs());

    var grow = el("div", "grow");
    bar.appendChild(grow);

    var search = el("div", "search-wrap");
    search.appendChild(iconWrap(SEARCH_ICON));
    var input = document.createElement("input");
    input.type = "text";
    input.className = "search";
    input.placeholder =
      state.mode === "agents"
        ? "Search agents..."
        : state.mode === "skills"
          ? "Search skills..."
          : "Search MCP servers...";
    input.value = state.filter;
    input.addEventListener("input", function () {
      state.filter = input.value;
      render();
    });
    search.appendChild(input);
    bar.appendChild(search);

    header.appendChild(bar);

    return header;
  }

  // ---------- agents ----------

  function editingStateFromAgent(a, isNew) {
    var known = TOOL_CATALOG.map(function (t) {
      return t.name;
    });
    var allowed = a.tools || null;
    var picked = {};
    var extra = [];
    if (allowed) {
      allowed.forEach(function (t) {
        if (known.indexOf(t) >= 0) {
          picked[t] = true;
        } else {
          extra.push(t);
        }
      });
    }
    return {
      name: a.name,
      description: a.description,
      model: normalizeModel(a.model) || "inherit",
      color: a.extras && a.extras.color ? a.extras.color : "",
      allTools: !allowed,
      tools: picked,
      extraTools: extra.join(", "),
      injectAgentsMd: !(a.extras && a.extras.omitClaudeMd === "true"),
      body: a.body || "",
      filePath: a.filePath,
      source: a.source,
      extras: a.extras || {},
      isNew: !!isNew,
    };
  }

  function renderAgentCard(a) {
    // Entering the editor by clicking the row, not by pressing an Edit button:
    // a per-row button made every card carry a chunky primary-looking control
    // that competed with the row's own name, and the model select beside it
    // already occupies that side. Built-ins cannot be edited, so their row is
    // deliberately inert (no pointer, no hover lift). Plugin agents are
    // read-only for a different reason: their files live in the plugin cache
    // and are replaced on update.
    var readonly = !!(a.builtin || a.plugin);
    var editable = !readonly;
    var card = el(
      "div",
      "card" +
        (readonly ? " readonly" : " clickable") +
        (a.disabled ? " off" : ""),
    );
    if (editable) {
      card.tabIndex = 0;
      card.setAttribute("role", "button");
      card.title = "Edit " + a.name;
      var openEditor = function () {
        state.editing = editingStateFromAgent(a, false);
        render();
      };
      card.addEventListener("click", function (ev) {
        // Let the row's own controls (model select, delete) win: they sit
        // inside the card, so a click on them bubbles up here too.
        if (ev.target.closest(".controls")) {
          return;
        }
        openEditor();
      });
      card.addEventListener("keydown", function (ev) {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          openEditor();
        }
      });
    }

    card.appendChild(avatar(AGENT_ICON, readonly));

    var body = el("div", "body");
    var titleRow = el("div", "title-row");
    titleRow.appendChild(el("span", "name", a.name));
    if (a.builtin) {
      titleRow.appendChild(el("span", "chip builtin", "built-in"));
    } else if (a.plugin) {
      var pc = el("span", "chip builtin", "plugin: " + a.plugin);
      pc.title =
        "Shipped by the " + a.plugin + " plugin. Edit or disable the plugin to change it; files in the plugin cache are overwritten on update.";
      titleRow.appendChild(pc);
    } else {
      titleRow.appendChild(el("span", "chip", a.source === "project" ? "project" : "user"));
    }
    if (a.tools) {
      titleRow.appendChild(el("span", "chip", a.tools.length + " tools"));
    } else {
      titleRow.appendChild(el("span", "chip", "all tools"));
    }
    body.appendChild(titleRow);
    body.appendChild(el("div", "desc clamp", a.description || "(no description)"));
    card.appendChild(body);

    var controls = el("div", "controls");

    if (readonly) {
      // Built-ins are READ-ONLY here, on purpose:
      //  - their system prompt lives in the CLI and cannot be read out;
      //  - a same-named file REPLACES the built-in (they do not merge), so
      //    even a "model only" write destroys behaviour irreversibly;
      //  - Claude Code exposes no per-agent model setting either
      //    (CLAUDE_CODE_SUBAGENT_MODEL_FORCE is global), so model is immutable.
      // Plugin agents are read-only because their file belongs to the plugin
      // cache, which an update overwrites.
      var modelChip = el("span", "chip readonly-chip", a.model);
      modelChip.title = a.plugin
        ? "Plugin agent (read-only). It is shipped by the " +
          a.plugin +
          " plugin; edit or disable the plugin to change it."
        : "Built-in model (read-only). Claude Code has no per-agent model setting, and writing a same-named file would replace the whole agent and destroy its prompt. To change which model a built-in uses, edit the model aliases (ANTHROPIC_DEFAULT_OPUS_MODEL / _SONNET_ / _HAIKU_) in your Claude settings.";
      controls.appendChild(modelChip);
      card.appendChild(controls);
      return card;
    }

    var modelSel = document.createElement("select");
    modelSel.title = "Model for this agent";
    MODELS.forEach(function (m) {
      var opt = document.createElement("option");
      opt.value = m;
      opt.textContent = m;
      if (normalizeModel(a.model) === normalizeModel(m)) {
        opt.selected = true;
      }
      modelSel.appendChild(opt);
    });
    modelSel.addEventListener("change", function () {
      post({ type: "setModel", name: a.name, model: modelSel.value });
    });
    controls.appendChild(modelSel);

    // Enable / disable, by renaming the agent's file to `<name>.md.disabled`
    // and back. Claude Code discovers agents by scanning for `*.md`, so a file
    // that does not end in `.md` is simply not loaded — no `enabled` field or
    // `enabledAgents` settings key exists to write instead.
    //
    // Only agents the user added get one: a built-in has no file to rename.
    var off = !!a.disabled;
    var toggle = el("button", "toggle" + (off ? "" : " on"));
    toggle.title =
      (off ? "Disabled" : "Enabled") +
      " — click to " +
      (off ? "enable" : "disable") +
      " " +
      a.name +
      " (renames its file" +
      (off ? " back to " : " to ") +
      ".md.disabled)";
    toggle.setAttribute("aria-pressed", off ? "false" : "true");
    toggle.addEventListener("click", function () {
      post({
        type: "setAgentEnabled",
        name: a.name,
        enabled: off,
        scope: state.scope,
      });
    });
    controls.appendChild(toggle);

    if (!a.builtin) {
      var del = el("button", "icon-btn", "✕");
      del.title = "Delete " + a.name;
      del.addEventListener("click", function () {
        if (confirm("Delete agent '" + a.name + "'?\n\nThis removes " + a.filePath)) {
          post({ type: "deleteAgent", name: a.name });
        }
      });
      controls.appendChild(del);
    }

    card.appendChild(controls);
    return card;
  }

  var MODELS = [
    "inherit",
    "opus",
    "opus[1m]",
    "sonnet",
    "sonnet[1m]",
    "haiku",
    "fable",
    "fable[1m]",
    "best",
    "opusplan",
  ];

  // The eight colors Claude Code recognises for a subagent's avatar.
  var COLORS = ["yellow", "red", "orange", "green", "cyan", "blue", "purple", "pink"];

  // Claude Code's actual built-in tools, taken from the CLI's own tool
  // registry (not a generic agent app). Names must match exactly what the
  // `tools:` frontmatter accepts; an unknown name is silently ignored by the
  // loader. Anything not here (MCP tools, REPL, the TaskCreate/... async-task
  // family) goes in the free-text field and is passed through verbatim.
  var TOOL_GROUPS = [
    {
      label: "Files",
      tools: [
        { name: "Read", risky: false },
        { name: "Glob", risky: false },
        { name: "Grep", risky: false },
        { name: "Edit", risky: true },
        { name: "Write", risky: true },
        { name: "NotebookEdit", risky: true },
      ],
    },
    {
      label: "Run",
      tools: [{ name: "Bash", risky: true }],
    },
    {
      label: "Web",
      tools: [
        { name: "WebFetch", risky: false },
        { name: "WebSearch", risky: false },
      ],
    },
    {
      label: "Delegate",
      tools: [
        { name: "Agent", risky: true },
        { name: "Workflow", risky: true },
        { name: "Skill", risky: false },
        { name: "TodoWrite", risky: false },
      ],
    },
    {
      label: "Interaction",
      tools: [{ name: "AskUserQuestion", risky: false }],
    },
  ];

  // Flattened for save/lookup, preserving order.
  var TOOL_CATALOG = TOOL_GROUPS.reduce(function (all, g) {
    return all.concat(g.tools);
  }, []);

  function normalizeModel(m) {
    return String(m || "").trim();
  }

  function renderAgentEditor() {
    var e = state.editing;
    var wrap = el("div", "editor");

    var head = el("div", "editor-head");
    head.appendChild(
      el(
        "h2",
        "editor-title",
        e.isNew ? "New subagent" : "Edit " + e.name,
      ),
    );
    head.appendChild(
      el(
        "p",
        "editor-subtitle",
        "Fill in the subagent name, tools, and system prompt, then save to return to the list.",
      ),
    );
    wrap.appendChild(head);

    if (!e.isNew) {
      wrap.appendChild(
        el(
          "div",
          "notice",
          "Editing " + (e.filePath || "") + " in " + state.scope + " scope. Changes apply when a new session starts.",
        ),
      );
    }

    // Name | Color | Model
    var top = el("div", "form-grid");

    var nameF = el("div", "field");
    nameF.appendChild(el("label", null, "Name"));
    var nameIn = document.createElement("input");
    nameIn.type = "text";
    nameIn.placeholder = "code-reviewer";
    nameIn.value = e.name;
    nameIn.disabled = !e.isNew;
    nameIn.addEventListener("input", function () {
      e.name = nameIn.value;
    });
    nameF.appendChild(nameIn);
    top.appendChild(nameF);

    var colorF = el("div", "field");
    colorF.appendChild(el("label", null, "Color"));
    var dots = el("div", "color-row");
    COLORS.forEach(function (c) {
      var dot = el("button", "color-dot color-" + c + (e.color === c ? " selected" : ""));
      dot.title = c;
      dot.addEventListener("click", function () {
        // Clicking the selected color clears it.
        e.color = e.color === c ? "" : c;
        render();
      });
      dots.appendChild(dot);
    });
    colorF.appendChild(dots);
    top.appendChild(colorF);

    var modelF = el("div", "field");
    modelF.appendChild(el("label", null, "Model"));
    var modelSel = document.createElement("select");
    modelSel.className = "model-sel";
    MODELS.forEach(function (m) {
      var opt = document.createElement("option");
      opt.value = m;
      opt.textContent = m === "inherit" ? "Inherit" : m;
      if (m === e.model) {
        opt.selected = true;
      }
      modelSel.appendChild(opt);
    });
    modelF.appendChild(modelSel);
    top.appendChild(modelF);

    wrap.appendChild(top);

    // Description
    var descF = el("div", "field");
    descF.appendChild(el("label", null, "Description"));
    var descIn = document.createElement("input");
    descIn.type = "text";
    descIn.placeholder = "Short description shown to the model";
    descIn.value = e.description;
    descIn.addEventListener("input", function () {
      e.description = descIn.value;
    });
    descF.appendChild(descIn);
    wrap.appendChild(descF);

    // Allowed tools
    var toolsF = el("div", "field");
    toolsF.appendChild(el("label", null, "Allowed tools"));
    var toolsTop = el("div", "tools-top");
    var toolsMode = document.createElement("select");
    [
      { v: "all", t: "All tools" },
      { v: "custom", t: "Custom allowed tools" },
    ].forEach(function (o) {
      var opt = document.createElement("option");
      opt.value = o.v;
      opt.textContent = o.t;
      if ((e.allTools ? "all" : "custom") === o.v) {
        opt.selected = true;
      }
      toolsMode.appendChild(opt);
    });
    toolsTop.appendChild(toolsMode);
    toolsTop.appendChild(
      el("span", "tools-hint", "Control which tools this subagent can use."),
    );
    toolsF.appendChild(toolsTop);

    var grid = el("div", "tool-grid");
    TOOL_GROUPS.forEach(function (group) {
      var head = el("div", "tool-group-label", group.label);
      grid.appendChild(head);
      group.tools.forEach(function (t) {
        var item = el("label", "tool-item" + (e.allTools ? " disabled" : ""));
        var cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = !!e.tools[t.name];
        cb.disabled = e.allTools;
        cb.addEventListener("change", function () {
          e.tools[t.name] = cb.checked;
        });
        item.appendChild(cb);
        item.appendChild(el("span", "tool-name", t.name));
        if (t.risky) {
          var warn = el("span", "tool-risk", "•");
          warn.title = "Can modify files, run commands, or spawn agents";
          item.appendChild(warn);
        }
        grid.appendChild(item);
      });
    });
    toolsF.appendChild(grid);

    var extraIn = document.createElement("input");
    extraIn.type = "text";
    extraIn.placeholder =
      "Other built-ins or MCP tools, comma separated (e.g. TaskCreate, mcp__server__tool)";
    extraIn.value = e.extraTools || "";
    extraIn.disabled = e.allTools;
    extraIn.className = e.allTools ? "disabled-input" : "";
    extraIn.addEventListener("input", function () {
      e.extraTools = extraIn.value;
    });
    toolsF.appendChild(extraIn);
    toolsF.appendChild(
      el(
        "div",
        "hint",
        "Red dots mark tools that modify files or run commands. Unknown tool names are passed through verbatim.",
      ),
    );

    toolsMode.addEventListener("change", function () {
      e.allTools = toolsMode.value === "all";
      render();
    });
    wrap.appendChild(toolsF);

    // System prompt
    var bodyF = el("div", "field");
    bodyF.appendChild(el("label", null, "System prompt"));
    var bodyIn = document.createElement("textarea");
    bodyIn.placeholder = "Describe this subagent's role and rules...";
    bodyIn.value = e.body || "";
    bodyIn.addEventListener("input", function () {
      e.body = bodyIn.value;
    });
    bodyF.appendChild(bodyIn);
    wrap.appendChild(bodyF);

    // Inject CLAUDE.md -> omitClaudeMd frontmatter
    var injectRow = el("label", "switch-row");
    injectRow.appendChild(el("span", null, "Inject CLAUDE.md / AGENTS.md"));
    var injectCb = document.createElement("input");
    injectCb.type = "checkbox";
    injectCb.checked = !!e.injectAgentsMd;
    injectRow.appendChild(injectCb);
    wrap.appendChild(injectRow);

    var actions = el("div", "actions editor-actions");
    var save = el("button", null, "Save");
    save.addEventListener("click", function () {
      var name = nameIn.value.trim();
      if (!name) {
        showError("Name is required.");
        return;
      }
      if (!/^[A-Za-z0-9_-]+$/.test(name)) {
        showError("Name may only contain letters, digits, hyphens and underscores, and must not contain ':'.");
        return;
      }
      // An agent with no system prompt would be inert, so require one.
      if (!bodyIn.value.trim()) {
        showError("A system prompt is required; without one the agent has no instructions.");
        return;
      }
      var tools = null;
      if (!e.allTools) {
        tools = TOOL_CATALOG.filter(function (t) {
          return e.tools[t.name];
        }).map(function (t) {
          return t.name;
        });
        extraIn.value
          .split(",")
          .map(function (s) {
            return s.trim();
          })
          .filter(Boolean)
          .forEach(function (t) {
            tools.push(t);
          });
      }
      // Preserve any frontmatter the form does not model (permissionMode,
      // maxTurns, ...) so a round-trip edit cannot silently delete it.
      var extras = {};
      Object.keys(e.extras || {}).forEach(function (k) {
        if (["color", "omitClaudeMd", "tools", "model", "description", "name"].indexOf(k) < 0) {
          extras[k] = e.extras[k];
        }
      });
      post({
        type: "saveAgent",
        name: name,
        scope: state.scope,
        description: descIn.value,
        model: modelSel.value,
        color: e.color,
        allTools: e.allTools,
        tools: tools,
        omitClaudeMd: !injectCb.checked,
        extras: extras,
        body: bodyIn.value,
      });
    });
    actions.appendChild(save);

    var cancel = el("button", "ghost", "Cancel");
    cancel.addEventListener("click", function () {
      state.editing = null;
      render();
    });
    actions.appendChild(cancel);

    wrap.appendChild(actions);
    return wrap;
  }

  // ---------- skills ----------

  function renderSkillCard(s) {
    var card = el("div", "card");

    card.appendChild(avatar(SKILL_ICON, false));

    var body = el("div", "body");
    var titleRow = el("div", "title-row");
    titleRow.appendChild(el("span", "name", s.name));
    // Where the skill FILES live (global ~/.claude, this project's dir, or an
    // enabled plugin). Plugin files are never written by this panel; only a
    // skillOverrides entry is, so the toggle still works.
    if (s.installScope === "plugin") {
      var pchip = el("span", "chip builtin", "plugin: " + s.plugin);
      pchip.title =
        "Files come from the " + s.plugin + " plugin (read-only). Toggling writes a skillOverrides entry in " +
        state.scope + " settings.";
      titleRow.appendChild(pchip);
    } else {
      titleRow.appendChild(
        el(
          "span",
          "chip" + (s.installScope === "project" ? " builtin" : ""),
          s.installScope === "project" ? "project" : "global",
        ),
      );
    }
    if (s.modelDisabled) {
      var dm = el("span", "chip", "user-only");
      dm.title =
        "disable-model-invocation: true — Claude Code does not list this skill to the model; it is only invocable as a slash command.";
      titleRow.appendChild(dm);
    }
    // The value the selected tier's settings file holds. When that file says
    // nothing the skill is inherited, so we show where the value really came
    // from instead of pretending it was defined here (or, worse, always
    // claiming "default on" when a lower tier had switched it off).
    if (!s.inherited) {
      titleRow.appendChild(el("span", "chip origin-" + state.scope, s.inScope));
    } else if (s.effectiveFrom && s.effectiveFrom !== "default") {
      var inh = el(
        "span",
        "chip inherited",
        "from " + s.effectiveFrom + ": " + s.effective,
      );
      inh.title =
        "No override in " +
        state.scope +
        " settings; the effective value comes from " +
        s.effectiveFrom +
        " settings.";
      titleRow.appendChild(inh);
    } else {
      var dflt = el("span", "chip inherited", "default on");
      dflt.title = "No settings file overrides this skill; it is enabled by default.";
      titleRow.appendChild(dflt);
    }
    // In User scope, a project or local value can shadow the global one. If we
    // only showed the global state the switch would look broken ("I turned it
    // on globally but it stays off"), so surface the shadow explicitly.
    if (state.scope === "user" && s.higherOverride) {
      var po = el(
        "span",
        "chip origin-" + s.higherOverride.scope,
        s.higherOverride.scope + ": " + s.higherOverride.value,
      );
      po.title =
        "This checkout overrides the global value at " +
        s.higherOverride.scope +
        " tier. Editing here changes the global default; switch to " +
        (s.higherOverride.scope === "project" ? "Project" : "Local") +
        " scope to change this project.";
      titleRow.appendChild(po);
    }
    body.appendChild(titleRow);
    body.appendChild(el("div", "desc clamp", s.description || "(no description)"));
    card.appendChild(body);

    var controls = el("div", "controls");

    // The switch reflects that tier's effective state but ALWAYS writes to the
    // tier's own settings file. In Local that disables a globally installed
    // skill for this checkout alone; in Project it shares the decision.
    var isOff = s.effective === "off";
    var toggle = el("button", "toggle" + (isOff ? "" : " on"));
    toggle.title =
      (isOff ? "Disabled" : "Enabled") +
      (s.inherited ? " (inherited)" : " (set in " + state.scope + " settings)") +
      " — click to write to " +
      state.scope +
      " settings";
    toggle.addEventListener("click", function () {
      post({
        type: "setSkill",
        name: s.name,
        value: isOff ? "on" : "off",
        scope: state.scope,
      });
    });
    controls.appendChild(toggle);

    // The select shows and edits THIS scope's value. When inherited it has an
    // explicit "(inherit)" entry rather than silently displaying the merged
    // state.
    var modeSel = document.createElement("select");
    modeSel.title = "Override in " + state.scope + " settings";
    var opts = [
      { v: "__inherit__", t: "inherit" },
      { v: "on", t: "on" },
      { v: "name-only", t: "name only" },
      { v: "off", t: "off" },
    ];
    opts.forEach(function (o) {
      var opt = document.createElement("option");
      opt.value = o.v;
      opt.textContent = o.t;
      var selVal = s.inherited ? "__inherit__" : s.inScope;
      if (selVal === o.v) {
        opt.selected = true;
      }
      modeSel.appendChild(opt);
    });
    modeSel.addEventListener("change", function () {
      if (modeSel.value === "__inherit__") {
        post({ type: "clearSkill", name: s.name, scope: state.scope });
      } else {
        post({
          type: "setSkill",
          name: s.name,
          value: modeSel.value,
          scope: state.scope,
        });
      }
    });
    controls.appendChild(modeSel);

    // Files are only removable from the scope that owns them.
    if (s.installScope === state.scope) {
      var del = el("button", "icon-btn", "✕");
      del.title = "Delete " + s.name + " from disk";
      del.addEventListener("click", function () {
        if (confirm("Delete skill '" + s.name + "'?\n\nThis removes its directory on disk.")) {
          post({ type: "deleteSkill", name: s.name });
        }
      });
      controls.appendChild(del);
    }

    card.appendChild(controls);
    return card;
  }

  // ---------- mcp ----------
  //
  // The toolbar's tiers are Claude Code's three MCP stores: User
  // (~/.claude.json, every project), Project (.mcp.json, shared with the
  // repo) and Local (this project's private record in ~/.claude.json). Each
  // view lists that store's servers. Plugin servers belong to an installed
  // plugin rather than to a store, so they appear in every view and are
  // read-only. The chips say which store each row came from so a toggle is
  // never ambiguous.

  // Claude Code's own order: Local is the `claude mcp add` default, then the
  // repository-shared project file, then the global user store.
  var MCP_SCOPES = [
    { v: "local", t: "Local (this project, private)" },
    { v: "project", t: "Project (.mcp.json, shared)" },
    { v: "user", t: "User (all projects)" },
  ];

  var MCP_TRANSPORTS = [
    { v: "stdio", t: "stdio (local command)" },
    { v: "http", t: "http (remote)" },
    { v: "sse", t: "sse (remote, legacy)" },
    { v: "ws", t: "ws (websocket)" },
  ];

  function mcpScopeLabel(scope) {
    return scope === "user" ? "User" : scope === "project" ? "Project" : scope === "local" ? "Local" : scope;
  }

  function mcpScopeTitle(scope) {
    if (scope === "user") {
      return "User scope: defined in the top-level mcpServers of ~/.claude.json, available in all your projects and shared with no one.";
    }
    if (scope === "local") {
      return "Local scope (Claude Code's default): defined in this project's private record inside ~/.claude.json. Loads only here and is not shared.";
    }
    if (scope === "project") {
      return "Project scope: defined in .mcp.json at the project root, shared with everyone who clones the repo and approved per project.";
    }
    return "";
  }

  function mcpCommandLine(m) {
    if (m.transport === "stdio") {
      return m.command
        ? [m.command].concat(m.args || []).join(" ")
        : "(no command)";
    }
    return m.url || "(no URL)";
  }

  function mcpEditingFromEntry(m, isNew) {
    var cfg = m && m.config ? m.config : {};
    var scope = m ? m.scope : null;
    return {
      isNew: !!isNew,
      name: m ? m.name : "",
      originalName: m ? m.name : "",
      originalScope: m ? m.scope : null,
      scope: scope === "project" || scope === "local" ? scope : state.scope,
      transport: m ? m.transport : "stdio",
      command: typeof cfg.command === "string" ? cfg.command : "",
      argsText: (m && m.args ? m.args : []).join("\n"),
      url: typeof cfg.url === "string" ? cfg.url : "",
      timeoutText:
        typeof cfg.timeout === "number" || typeof cfg.timeout === "string"
          ? String(cfg.timeout)
          : "",
      alwaysLoad: cfg.alwaysLoad === true,
      envText:
        cfg.env && Object.keys(cfg.env).length
          ? JSON.stringify(cfg.env, null, 2)
          : "",
      headersText:
        cfg.headers && Object.keys(cfg.headers).length
          ? JSON.stringify(cfg.headers, null, 2)
          : "",
    };
  }

  function renderMcpCard(m) {
    // Plugin servers are read-only: their file lives in the plugin cache,
    // which the next update replaces. A server from another tier is shown in
    // Project/Local views because it loads here, but its definition is edited
    // (and deleted) in the tier that owns it — otherwise a delete in the
    // project view would silently remove a global server. Both kinds keep the
    // per-project toggle, which writes this project's record.
    var foreign = m.scope !== "plugin" && m.scope !== state.scope;
    var readonly = m.scope === "plugin" || foreign;
    var card = el(
      "div",
      "card" + (readonly ? " readonly" : " clickable") + (m.enabled ? "" : " off"),
    );

    if (!readonly) {
      card.tabIndex = 0;
      card.setAttribute("role", "button");
      card.title = "Edit " + m.name;
      var openEditor = function () {
        state.mcpEditing = mcpEditingFromEntry(m, false);
        render();
      };
      card.addEventListener("click", function (ev) {
        if (ev.target.closest(".controls")) {
          return;
        }
        openEditor();
      });
      card.addEventListener("keydown", function (ev) {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          openEditor();
        }
      });
    }

    card.appendChild(avatar(MCP_ICON, readonly));

    var body = el("div", "body");
    var titleRow = el("div", "title-row");
    titleRow.appendChild(el("span", "name", m.name));

    if (m.scope === "plugin") {
      var pc = el("span", "chip builtin", "plugin: " + (m.plugin || "?"));
      pc.title =
        "Shipped by the " +
        (m.plugin || "?") +
        " plugin. Its file is overwritten on update; only this project's toggle is written here.";
      titleRow.appendChild(pc);
    } else {
      var sc = el(
        "span",
        "chip" + (m.scope === "project" ? " builtin" : ""),
        mcpScopeLabel(m.scope),
      );
      sc.title = mcpScopeTitle(m.scope);
      titleRow.appendChild(sc);
    }

    if (foreign) {
      var fc = el("span", "chip", "edit in " + mcpScopeLabel(m.scope) + " tier");
      fc.title =
        "This server loads in this project but is defined in the " +
        mcpScopeLabel(m.scope) +
        " tier. Switch the scope selector to " +
        mcpScopeLabel(m.scope) +
        " to edit or delete it; the toggle here still enables/disables it for this project.";
      titleRow.appendChild(fc);
    }

    if (m.typeMissing) {
      var missing = el("span", "chip warn", "missing type");
      missing.title =
        'This entry has a "url" but no "type". Claude Code skips it until the file names the transport. Click the row and pick http/sse/ws.';
      titleRow.appendChild(missing);
    }
    if (m.unsupportedType) {
      var unk = el("span", "chip warn", "type: " + m.unsupportedType);
      unk.title =
        '"' +
        m.unsupportedType +
        '" is not a transport this panel can write. Claude Code only accepts stdio, http, sse and ws in these files; sdk is reserved for an SDK host.';
      titleRow.appendChild(unk);
    }

    if (m.scope === "project" && m.approval === "pending") {
      var pending = el("span", "chip warn", "needs approval");
      pending.title =
        "Listed in .mcp.json but this project has not approved it, so Claude Code does not load it. Click the toggle to approve it (writes enabledMcpjsonServers to .claude/settings.local.json).";
      titleRow.appendChild(pending);
    } else if (m.scope === "project" && m.approval === "rejected") {
      var rejected = el("span", "chip err", "rejected");
      rejected.title =
        "Rejected for this project (disabledMcpjsonServers in .claude/settings.local.json). Click the toggle to approve it.";
      titleRow.appendChild(rejected);
    }

    if (m.envKeys.length) {
      var ec = el("span", "chip", m.envKeys.length + " env");
      ec.title = "Environment variables (values are not shown): " + m.envKeys.join(", ");
      titleRow.appendChild(ec);
    }
    if (m.headerKeys.length) {
      var hc = el("span", "chip", m.headerKeys.length + " header" + (m.headerKeys.length === 1 ? "" : "s"));
      hc.title = "HTTP headers (values are not shown): " + m.headerKeys.join(", ");
      titleRow.appendChild(hc);
    }
    body.appendChild(titleRow);

    // What Claude Code actually needs to identify the server: the transport
    // and the command or URL. There is no description field in an MCP server
    // config, so one is not invented for the card.
    var cmd = el("div", "desc mcp-cmd");
    cmd.appendChild(el("span", "mcp-kind", m.transport));
    cmd.appendChild(document.createTextNode(" · "));
    cmd.appendChild(el("span", "mcp-line", mcpCommandLine(m)));
    body.appendChild(cmd);
    card.appendChild(body);

    var controls = el("div", "controls");
    var off = !m.enabled;
    var toggle = el("button", "toggle" + (off ? "" : " on"));
    if (m.scope === "project") {
      toggle.title =
        (off ? "Not approved" : "Approved") +
        " — click to " +
        (off ? "approve" : "reject") +
        " " +
        m.name +
        " for this project (.claude/settings.local.json)";
    } else {
      toggle.title =
        (off ? "Disabled" : "Enabled") +
        " for this project — click to " +
        (off ? "enable" : "disable") +
        " " +
        m.name +
        (m.scope === "plugin"
          ? " (the plugin's own files are not changed)"
          : " (writes disabledMcpServers to this project's ~/.claude.json entry, like /mcp disable)");
    }
    toggle.setAttribute("aria-pressed", off ? "false" : "true");
    toggle.addEventListener("click", function () {
      post({
        type: "setMcpEnabled",
        name: m.name,
        mcpScope: m.scope,
        enabled: off,
      });
    });
    controls.appendChild(toggle);

    if (!readonly) {
      var del = el("button", "icon-btn", "✕");
      del.title = "Delete " + m.name;
      del.addEventListener("click", function () {
        var where = m.filePath ? "\n\nThis removes it from " + m.filePath : "";
        if (confirm("Delete MCP server '" + m.name + "'?" + where)) {
          post({ type: "deleteMcp", name: m.name, mcpScope: m.scope });
        }
      });
      controls.appendChild(del);
    }

    card.appendChild(controls);
    return card;
  }

  /** Parse the JSON-object textareas, tolerating numbers/booleans. */
  function parseStringMap(text, label) {
    var trimmed = String(text || "").trim();
    if (!trimmed) {
      return {};
    }
    var value;
    try {
      value = JSON.parse(trimmed);
    } catch (e) {
      throw new Error(label + " must be valid JSON.");
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(label + " must be a JSON object.");
    }
    var out = {};
    Object.keys(value).forEach(function (k) {
      var v = value[k];
      if (v === null || v === undefined) {
        return;
      }
      if (typeof v === "string") {
        out[k] = v;
      } else if (typeof v === "number" || typeof v === "boolean") {
        out[k] = String(v);
      } else {
        throw new Error(label + ' value for "' + k + '" must be a string.');
      }
    });
    return out;
  }

  function renderMcpEditor() {
    var e = state.mcpEditing;
    var wrap = el("div", "editor");

    var head = el("div", "editor-head");
    head.appendChild(
      el("h2", "editor-title", e.isNew ? "New MCP server" : "Edit " + e.name),
    );
    head.appendChild(
      el(
        "p",
        "editor-subtitle",
        "Fill in the MCP configuration, then save to return to the list.",
      ),
    );
    wrap.appendChild(head);

    if (!e.isNew) {
      wrap.appendChild(
        el(
          "div",
          "notice",
          "Editing " +
            (e.originalScope === "project"
              ? "the project's .mcp.json"
              : "~/.claude.json (" + e.originalScope + " scope)") +
            ". Changes apply when a new session starts.",
        ),
      );
    }

    // Name | Scope | Type
    var top = el("div", "form-grid mcp-grid");

    var nameF = el("div", "field");
    nameF.appendChild(el("label", null, "Name"));
    var nameIn = document.createElement("input");
    nameIn.type = "text";
    nameIn.placeholder = "my-mcp-server";
    nameIn.value = e.name;
    nameIn.disabled = !e.isNew;
    nameIn.addEventListener("input", function () {
      e.name = nameIn.value;
    });
    nameF.appendChild(nameIn);
    top.appendChild(nameF);

    var scopeF = el("div", "field");
    scopeF.appendChild(el("label", null, "Scope"));
    var scopeSel = document.createElement("select");
    MCP_SCOPES.forEach(function (o) {
      var opt = document.createElement("option");
      opt.value = o.v;
      opt.textContent = o.t;
      if (o.v === e.scope) {
        opt.selected = true;
      }
      scopeSel.appendChild(opt);
    });
    // A server's scope is which file it lives in; changing it here would be a
    // move (delete + re-add), so the field is fixed while editing.
    scopeSel.disabled = !e.isNew;
    scopeSel.title = e.isNew
      ? "Which Claude Code config file the server is written to"
      : "The scope is the file the server lives in; delete and re-add to move it.";
    scopeSel.addEventListener("change", function () {
      e.scope = scopeSel.value;
    });
    scopeF.appendChild(scopeSel);
    top.appendChild(scopeF);

    var typeF = el("div", "field");
    typeF.appendChild(el("label", null, "Type"));
    var typeSel = document.createElement("select");
    MCP_TRANSPORTS.forEach(function (o) {
      var opt = document.createElement("option");
      opt.value = o.v;
      opt.textContent = o.t;
      if (o.v === e.transport) {
        opt.selected = true;
      }
      typeSel.appendChild(opt);
    });
    typeSel.addEventListener("change", function () {
      e.transport = typeSel.value;
      render();
    });
    typeF.appendChild(typeSel);
    top.appendChild(typeF);

    wrap.appendChild(top);

    if (e.transport === "stdio") {
      var cmdF = el("div", "field");
      cmdF.appendChild(el("label", null, "Command"));
      var cmdIn = document.createElement("input");
      cmdIn.type = "text";
      cmdIn.placeholder = "npx";
      cmdIn.value = e.command;
      cmdIn.addEventListener("input", function () {
        e.command = cmdIn.value;
      });
      cmdF.appendChild(cmdIn);
      wrap.appendChild(cmdF);

      var argsF = el("div", "field");
      argsF.appendChild(el("label", null, "Arguments"));
      var argsIn = document.createElement("textarea");
      argsIn.className = "compact";
      argsIn.placeholder = "-y\n@modelcontextprotocol/server-memory";
      argsIn.value = e.argsText;
      argsIn.addEventListener("input", function () {
        e.argsText = argsIn.value;
      });
      argsF.appendChild(argsIn);
      argsF.appendChild(
        el(
          "div",
          "hint",
          "One argument per line. Paths may contain spaces, so they are not split on whitespace.",
        ),
      );
      wrap.appendChild(argsF);

      wrap.appendChild(
        jsonField(
          "Environment variables (optional)",
          "{\n  \"MY_API_KEY\": \"your-key\"\n}",
          e.envText,
          function (v) {
            e.envText = v;
          },
        ),
      );
    } else {
      var urlF = el("div", "field");
      urlF.appendChild(el("label", null, "URL"));
      var urlIn = document.createElement("input");
      urlIn.type = "text";
      urlIn.placeholder = "https://example.com/mcp";
      urlIn.value = e.url;
      urlIn.addEventListener("input", function () {
        e.url = urlIn.value;
      });
      urlF.appendChild(urlIn);
      wrap.appendChild(urlF);

      wrap.appendChild(
        jsonField(
          "Headers (optional)",
          "{\n  \"Authorization\": \"Bearer ...\"\n}",
          e.headersText,
          function (v) {
            e.headersText = v;
          },
        ),
      );
    }

    // Transport-agnostic Claude Code keys. Left blank/off, their keys are
    // omitted rather than written as empty values.
    var extra = el("div", "form-grid mcp-extra");

    var timeoutF = el("div", "field");
    timeoutF.appendChild(el("label", null, "Timeout (ms, optional)"));
    var timeoutIn = document.createElement("input");
    timeoutIn.type = "text";
    timeoutIn.placeholder = "30000";
    timeoutIn.value = e.timeoutText || "";
    timeoutIn.addEventListener("input", function () {
      e.timeoutText = timeoutIn.value;
    });
    timeoutF.appendChild(timeoutIn);
    timeoutF.appendChild(
      el("div", "hint", "Per tool call. Claude Code ignores values below 1000."),
    );
    extra.appendChild(timeoutF);

    var loadF = el("label", "switch-inline");
    var loadCb = document.createElement("input");
    loadCb.type = "checkbox";
    loadCb.checked = !!e.alwaysLoad;
    loadCb.addEventListener("change", function () {
      e.alwaysLoad = loadCb.checked;
    });
    loadF.appendChild(loadCb);
    var loadText = el("span", null, "Always load");
    loadText.title =
      "alwaysLoad: true — load this server's tools upfront instead of deferring them behind tool search.";
    loadF.appendChild(loadText);
    extra.appendChild(loadF);

    wrap.appendChild(extra);

    var errorBox = el("div", "form-error");

    var actions = el("div", "actions editor-actions");
    var save = el("button", null, "Save");
    save.addEventListener("click", function () {
      errorBox.textContent = "";
      var name = nameIn.value.trim();
      if (!name) {
        errorBox.textContent = "Name is required.";
        return;
      }
      if (!/^[A-Za-z0-9._-]+$/.test(name)) {
        errorBox.textContent =
          "Name may only contain letters, digits, '.', hyphens and underscores.";
        return;
      }
      if (e.transport === "stdio" && !cmdIn.value.trim()) {
        errorBox.textContent = "A stdio server needs a command to run.";
        return;
      }
      var remotePattern =
        e.transport === "ws" ? /^wss?:\/\//i : /^https?:\/\//i;
      if (e.transport !== "stdio" && !remotePattern.test(urlIn.value.trim())) {
        errorBox.textContent =
          e.transport === "ws"
            ? "A ws server needs a ws:// or wss:// URL."
            : "A remote server needs an http:// or https:// URL.";
        return;
      }
      var timeoutText = timeoutIn.value.trim();
      if (timeoutText) {
        var timeoutNum = Number(timeoutText);
        if (!isFinite(timeoutNum) || timeoutNum <= 0) {
          errorBox.textContent = "Timeout must be a positive number of milliseconds.";
          return;
        }
        if (timeoutNum < 1000) {
          errorBox.textContent =
            "Claude Code ignores timeouts below 1000 ms; leave it blank or use at least 1000.";
          return;
        }
      }
      var env;
      var headers;
      try {
        env =
          e.transport === "stdio"
            ? parseStringMap(e.envText, "Environment variables")
            : {};
        headers =
          e.transport === "stdio"
            ? {}
            : parseStringMap(e.headersText, "Headers");
      } catch (err) {
        errorBox.textContent = String(err.message || err);
        return;
      }
      var args = [];
      if (e.transport === "stdio") {
        args = argsIn.value
          .split("\n")
          .map(function (s) {
            return s.trim();
          })
          .filter(Boolean);
      }
      post({
        type: "saveMcp",
        isNew: e.isNew,
        name: name,
        originalName: e.originalName,
        originalScope: e.originalScope,
        mcpScope: e.scope,
        transport: e.transport,
        command: e.transport === "stdio" ? cmdIn.value : "",
        args: args,
        url: e.transport === "stdio" ? "" : urlIn.value.trim(),
        env: env,
        headers: headers,
        timeout: timeoutIn.value.trim(),
        alwaysLoad: loadCb.checked,
      });
    });
    actions.appendChild(save);

    var cancel = el("button", "ghost", "Cancel");
    cancel.addEventListener("click", function () {
      state.mcpEditing = null;
      render();
    });
    actions.appendChild(cancel);

    wrap.appendChild(errorBox);
    wrap.appendChild(actions);
    return wrap;
  }

  /** A labelled JSON textarea, the shape env/headers use in Claude's config. */
  function jsonField(label, placeholder, value, onChange) {
    var field = el("div", "field");
    field.appendChild(el("label", null, label));
    var area = document.createElement("textarea");
    area.className = "json compact";
    area.placeholder = placeholder;
    area.value = value;
    area.spellcheck = false;
    area.addEventListener("input", function () {
      onChange(area.value);
    });
    field.appendChild(area);
    field.appendChild(
      el("div", "hint", "JSON object of string values. Values stay in the config file and are not listed."),
    );
    return field;
  }

  // ---------- render ----------

  function render() {
    // A skill toggle triggers a host -> state -> full re-render. Rebuilding
    // the whole DOM resets the scroll position and the search focus, which
    // makes the page "jump" after every click and stops rapid toggling. Save
    // both before rebuilding and restore them at the end.
    var prevScroll = state.listScroll || 0;
    var oldList = app.querySelector(".list");
    if (oldList) {
      prevScroll = oldList.scrollTop;
      // Persist across the editor enter/exit, where there is no .list to read
      // on the next render.
      state.listScroll = prevScroll;
    }
    var searchWasFocused =
      document.activeElement && document.activeElement.className === "search";
    var selStart = searchWasFocused ? document.activeElement.selectionStart : null;

    app.textContent = "";
    app.appendChild(renderHeader());

    if (searchWasFocused) {
      var newSearch = app.querySelector(".search");
      if (newSearch) {
        newSearch.focus();
        try {
          newSearch.setSelectionRange(selStart, selStart);
        } catch (e) {
          /* not all inputs support a selection range */
        }
      }
    }

    if (state.mode === "agents" && state.editing) {
      app.appendChild(renderAgentEditor());
      return;
    }
    if (state.mode === "mcp" && state.mcpEditing) {
      app.appendChild(renderMcpEditor());
      return;
    }

    var list = el("div", "list");
    var q = state.filter.trim().toLowerCase();

    if (state.mode === "agents") {
      var shown = state.agents.filter(function (a) {
        return !q || a.name.toLowerCase().indexOf(q) >= 0 ||
          (a.description || "").toLowerCase().indexOf(q) >= 0;
      });
      if (!shown.length) {
        list.appendChild(el("div", "empty", "No agents match."));
      }
      // Group explicitly rather than relying on the incoming order: the host
      // sorts agents alphabetically, so emitting a header whenever the source
      // changes repeats the same label several times down the list.
      var groups = [
        { key: "project", label: "Project agents", items: [] },
        { key: "user", label: "User agents", items: [] },
        { key: "built-in", label: "Built-in agents", items: [] },
      ];
      // One group per plugin, named after it, after the fixed groups. Plugin
      // agents are read-only cards but are grouped the same way in both
      // scopes, because they do not belong to either settings scope.
      var pluginGroups = [];
      shown.forEach(function (a) {
        if (a.plugin) {
          var pg = pluginGroups.filter(function (x) {
            return x.key === a.plugin;
          })[0];
          if (!pg) {
            pg = { key: a.plugin, label: a.plugin + " (plugin)", items: [] };
            pluginGroups.push(pg);
          }
          pg.items.push(a);
          return;
        }
        var src = a.builtin ? "built-in" : a.source;
        var g = groups.filter(function (x) {
          return x.key === src;
        })[0];
        if (g) {
          g.items.push(a);
        }
      });
      pluginGroups.sort(function (a, b) {
        return a.key.localeCompare(b.key);
      });
      groups = groups.concat(pluginGroups);
      var firstEmitted = false;
      groups.forEach(function (g) {
        if (!g.items.length) {
          return;
        }
        // The panel-wide actions sit on the FIRST group row, as in the
        // reference ("Installed 8" with its controls at the right edge).
        // Repeating them on every group would put three copies of a button
        // that does one global thing.
        var row = el("div", "group-head");
        row.appendChild(el("span", "group-label", g.label + " " + g.items.length));
        if (!firstEmitted) {
          firstEmitted = true;
          row.appendChild(el("span", "group-grow"));
          row.appendChild(
            groupButton(
              "reload",
              "Refresh",
              function () {
                post({ type: "reload" });
              },
              "Re-read the list from disk",
            ),
          );
          row.appendChild(
            groupButton(
              "add",
              "New",
              function () {
                state.editing = {
                  name: "",
                  description: "",
                  model: "inherit",
                  color: "",
                  allTools: true,
                  tools: {},
                  extraTools: "",
                  injectAgentsMd: true,
                  body: "",
                  isNew: true,
                };
                render();
              },
              "Create a new subagent",
              true,
            ),
          );
        }
        list.appendChild(row);
        g.items.forEach(function (a) {
          list.appendChild(renderAgentCard(a));
        });
      });
      app.appendChild(list);
      if (state.savedName) {
        var ok = el("div", "save-ok", "Saved " + state.savedName);
        app.insertBefore(ok, list);
      }
      var agentNotes = [
        "Built-in agents are defined inside Claude Code; only their model can be changed.",
      ];
      if (shown.some(function (a) { return !!a.plugin; })) {
        agentNotes.push("Plugin agents are shipped by their plugin and read-only here.");
      }
      app.appendChild(renderNotes(agentNotes));
      // Jump to the confirmation after a save, but keep position on other reloads.
      list.scrollTop = state.savedName ? 0 : prevScroll;
      return;
    }

    if (state.mode === "mcp") {
      // Search matches what the row shows: the name, the command, its args and
      // the URL. Env/header VALUES are not searchable because they are not
      // sent here at all.
      var shownM = state.mcp.filter(function (m) {
        var hay = [m.name, m.command || "", (m.args || []).join(" "), m.url || ""]
          .join(" ")
          .toLowerCase();
        return !q || hay.indexOf(q) >= 0;
      });

      // Project and Local views list the whole cascade (user + .mcp.json +
      // local + plugins), so build one group per scope actually present rather
      // than assuming everything belongs to the selected tier.
      // Claude Code's own order: Local, Project, User.
      var MCP_TIER_LABEL = {
        local: "Local MCP servers (this project, private)",
        project: "Project MCP servers (.mcp.json, shared)",
        user: "User MCP servers (all projects)",
      };
      var MCP_TIER_ORDER = ["local", "project", "user"];
      var mcpGroups = [];
      var mcpPlugins = [];
      shownM.forEach(function (m) {
        if (m.scope === "plugin") {
          var pg = mcpPlugins.filter(function (x) {
            return x.key === m.plugin;
          })[0];
          if (!pg) {
            pg = {
              key: m.plugin || "plugin",
              label: (m.plugin || "plugin") + " (plugin)",
              items: [],
            };
            mcpPlugins.push(pg);
          }
          pg.items.push(m);
          return;
        }
        var g = mcpGroups.filter(function (x) {
          return x.key === m.scope;
        })[0];
        if (!g) {
          g = {
            key: m.scope,
            label: MCP_TIER_LABEL[m.scope] || "MCP servers",
            items: [],
          };
          mcpGroups.push(g);
        }
        g.items.push(m);
      });
      mcpGroups.sort(function (a, b) {
        return MCP_TIER_ORDER.indexOf(a.key) - MCP_TIER_ORDER.indexOf(b.key);
      });
      mcpPlugins.sort(function (a, b) {
        return a.key.localeCompare(b.key);
      });

      var mcpToolbarAdded = false;
      var addMcpToolbar = function (row) {
        row.appendChild(el("span", "group-grow"));
        row.appendChild(
          groupButton(
            "reload",
            "Refresh",
            function () {
              post({ type: "reload" });
            },
            "Re-read MCP config from disk",
          ),
        );
        row.appendChild(
          groupButton(
            "add",
            "New",
            function () {
              state.mcpEditing = mcpEditingFromEntry(null, true);
              render();
            },
            "Create a new MCP server",
            true,
          ),
        );
      };

      var mcpEmitted = false;
      mcpGroups.concat(mcpPlugins).forEach(function (g) {
        if (!g.items.length) {
          return;
        }
        mcpEmitted = true;
        var row = el("div", "group-head");
        row.appendChild(el("span", "group-label", g.label + " " + g.items.length));
        if (!mcpToolbarAdded) {
          mcpToolbarAdded = true;
          addMcpToolbar(row);
        }
        list.appendChild(row);
        g.items
          .slice()
          .sort(function (a, b) {
            return a.name.localeCompare(b.name);
          })
          .forEach(function (m) {
            list.appendChild(renderMcpCard(m));
          });
      });

      if (!mcpEmitted) {
        // Without this row an empty config would have no way to add the first
        // server: the agents tab always has built-ins, an MCP list can be
        // genuinely empty.
        var emptyRow = el("div", "group-head");
        emptyRow.appendChild(el("span", "group-label", "MCP servers 0"));
        addMcpToolbar(emptyRow);
        list.appendChild(emptyRow);
        list.appendChild(
          el(
            "div",
            "empty",
            state.mcp.length ? "No MCP servers match." : "No MCP servers configured.",
          ),
        );
      }

      app.appendChild(list);
      if (state.mcpSavedName) {
        app.insertBefore(el("div", "save-ok", "Saved " + state.mcpSavedName), list);
      }

      app.appendChild(
        renderNotes(
          [
            state.scope === "project"
              ? "Project tier shows every server this project can load: your user servers, the repository's .mcp.json, this project's private servers and plugins. Toggling a user server writes disabledMcpServers for this project only; approving a .mcp.json server writes enabledMcpjsonServers / disabledMcpjsonServers to .claude/settings.local.json."
              : state.scope === "local"
                ? "Local tier shows the same cascade. Servers defined here live in this project's private record inside ~/.claude.json and are not shared with other projects; toggles write disabledMcpServers, like /mcp disable."
                : "User tier shows servers stored in ~/.claude.json and available in every project. Enable/disable is still per project: toggles write disabledMcpServers to this project's entry, like /mcp disable.",
            "MCP servers are read at session start; changes apply to new sessions. Environment and header values are never listed — only their names. Plugin servers are read-only here.",
            "Same-named servers resolve local → project → user, and the whole entry is replaced, not merged: Claude loads only the highest-precedence one. Plugin servers are namespaced as plugin:<plugin>:<server>, so they never collide with those.",
          ],
          state.mcpErrors,
        ),
      );
      list.scrollTop = state.mcpSavedName ? 0 : prevScroll;
      return;
    }

    // skills
    var shownS = state.skills.filter(function (s) {
      return !q || s.name.toLowerCase().indexOf(q) >= 0 ||
        (s.description || "").toLowerCase().indexOf(q) >= 0;
    });
    if (!shownS.length) {
      list.appendChild(el("div", "empty", "No skills match."));
    }
    // In project scope separate project-installed skills from global skills
    // available here; in user scope there is only one origin. Within each
    // bucket, active before disabled.
    var byName = function (a, b) {
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    };
    var isOff = function (s) {
      return s.effective === "off" || s.effective === "user-invocable-only";
    };

    var firstBucket = false;
    function emitBucket(label, items) {
      if (!items.length) {
        return;
      }
      var onItems = items.filter(function (s) {
        return !isOff(s);
      });
      var offItems = items.filter(isOff);
      var row = el("div", "group-head");
      row.appendChild(el("span", "group-label", label + " " + items.length));
      // Reload on the first bucket only, mirroring the Agents tab. There is no
      // "New" here: a skill is a scaffolded directory, and this panel has never
      // created one.
      if (!firstBucket) {
        firstBucket = true;
        row.appendChild(el("span", "group-grow"));
        row.appendChild(
          groupButton(
            "reload",
            "Refresh",
            function () {
              post({ type: "reload" });
            },
            "Re-read the list from disk",
          ),
        );
      }
      list.appendChild(row);
      onItems.sort(byName).forEach(function (s) {
        list.appendChild(renderSkillCard(s));
      });
      offItems.sort(byName).forEach(function (s) {
        list.appendChild(renderSkillCard(s));
      });
    }

    // Project and Local both list what this checkout can use: project files
    // plus the global ones they can override. User lists global files alone.
    if (state.scope === "project" || state.scope === "local") {
      emitBucket(
        "Project-installed skills",
        shownS.filter(function (s) {
          return s.installScope === "project";
        }),
      );
      emitBucket(
        "Global skills (available in this project)",
        shownS.filter(function (s) {
          return s.installScope === "user";
        }),
      );
    } else {
      emitBucket(
        "Global skills",
        shownS.filter(function (s) {
          return s.installScope === "user";
        }),
      );
    }
    // One bucket per plugin, in both scopes: the scope selector only decides
    // where a skillOverrides entry is written, never which plugins exist.
    var pluginNames = [];
    shownS.forEach(function (s) {
      if (s.installScope === "plugin" && s.plugin && pluginNames.indexOf(s.plugin) < 0) {
        pluginNames.push(s.plugin);
      }
    });
    pluginNames.sort();
    pluginNames.forEach(function (name) {
      emitBucket(
        name + " (plugin)",
        shownS.filter(function (s) {
          return s.installScope === "plugin" && s.plugin === name;
        }),
      );
    });

    app.appendChild(list);

    // Say out loud which file the top-bar tier writes to, so "global",
    // "shared with the repo" and "private here" are never ambiguous.
    // Collapsed into the notes footer rather than stacked as banners.
    var scopeNote =
      state.scope === "project"
        ? "Project tier: writes the checked-in .claude/settings.json, so anyone who clones the repository gets these overrides. Skill files themselves are never changed."
        : state.scope === "local"
          ? "Local tier: writes .claude/settings.local.json — private to this checkout and applied after (above) project and user. Skill files themselves are never changed."
          : "User tier: shows and edits global skills; changes apply to every project (writes ~/.claude/settings.json). Plugin skills follow the same overrides.";
    app.appendChild(
      renderNotes([
        scopeNote,
        "Disabling a skill hides it from Claude Code. The change applies when a new session starts.",
      ]),
    );
    list.scrollTop = prevScroll;
  }

  // Initial state arrives from the host.
  app.appendChild(el("div", "empty", "Loading…"));
})();
