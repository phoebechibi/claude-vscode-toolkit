/* Claude Cockpit — subagents, skills, MCP, hooks & commands editor webview.
 *
 * One panel, five tabs. The host decides which list is populated, so switching
 * tabs asks it for the other set rather than keeping all of them resident: each
 * is read from disk on every state push anyway, and a stale copy would be worse
 * than the round-trip.
 *
 * Talks to the extension host over postMessage:
 *   host -> webview : { type: "state", mode, agents|skills|mcp|hooks|commands,
 *                       cwd, scope, counts, mcpErrors|hookErrors|commandErrors }
 *   webview -> host : { type: "saveAgent", ... }
 *                      { type: "setModel", ... }
 *                      { type: "deleteAgent", ... }
 *                      { type: "setSkill", ... }
 *                      { type: "deleteSkill", ... }
 *                      { type: "saveMcp", ... }
 *                      { type: "setMcpEnabled", ... }
 *                      { type: "deleteMcp", ... }
 *                      { type: "saveHook", ... }
 *                      { type: "deleteHook", ... }
 *                      { type: "saveCommand", ... }
 *                      { type: "deleteCommand", ... }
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
  var HOOK_ICON = "hook";
  var COMMAND_ICON = "command";
  var SCOPE_ICON = "scope";
  var SEARCH_ICON = "search";

  var app = document.getElementById("app");
  // Header width watcher: decides between the inline field and the pill.
  var headerObserver = null;
  var observedHeader = null;
  // Scope + divider + five tabs (about 530px) + a 240px field + gaps. Below
  // this the tabs wrap under the field, which is the second row the pill is
  // there to prevent.
  var INLINE_SEARCH_MIN_WIDTH = 1040;
  // Typing filters after a pause instead of on every key: one render per
  // keystroke rebuilt the panel around the field being typed into, so the
  // list jumped while the query was still being written.
  var FILTER_DELAY = 180;
  var filterTimer = null;
  var state = {
    mode: "agents", // "agents" | "skills" | "mcp" | "hooks" | "commands"
    cwd: "",
    scope: "user",
    scopes: [], // [{v,t,path}] from the host
    agents: [],
    skills: [],
    mcp: [],
    mcpErrors: [],
    // { cliName, mode } while a login/logout terminal is running; the host
    // owns the lock and sends it with every state.
    mcpAuthBusy: null,
    hooks: [],
    hookErrors: [],
    commands: [],
    commandErrors: [],
    // { agents, skills, mcp, hooks, commands } — counts for ALL tabs, sent by
    // the host every time. The inactive tabs' lists are not sent, so a count
    // cannot come from an array's length.
    counts: { agents: 0, skills: 0, mcp: 0, hooks: 0, commands: 0 },
    filter: "",
    // Narrow headers collapse the field into a pill; clicking it opens the
    // field as an overlay so five tabs and the scope control keep one row.
    searchOpen: false,
    // Measured against the header width: wide columns get the full input in
    // the row, narrow ones get the pill that opens the overlay. The observer
    // re-measures on the first frame; this guess only avoids a flash, so it
    // subtracts the header's 22px side paddings from the window width.
    searchInline: window.innerWidth - 44 >= INLINE_SEARCH_MIN_WIDTH,
    editing: null, // subagent being edited, or null for the list
    mcpEditing: null, // MCP server being edited, or null for the list
    hookEditing: null, // hook being edited, or null for the list
    commandEditing: null, // slash command being edited, or null for the list
    // Host refusals shown inside an open form instead of replacing the panel.
    hookActionError: null,
    commandActionError: null,
    listScroll: 0, // preserved across the list <-> editor transition
    savedName: null, // flashes "Saved <name>" after a successful save
    mcpSavedName: null,
    hookSavedName: null,
    commandSavedName: null,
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
      var MODES = ["agents", "skills", "mcp", "hooks", "commands"];
      state.mode = MODES.indexOf(msg.mode) >= 0 ? msg.mode : "agents";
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
      state.mcpAuthBusy = msg.mcpAuthBusy || null;
      if (Array.isArray(msg.hooks)) {
        state.hooks = msg.hooks;
      }
      if (Array.isArray(msg.hookErrors)) {
        state.hookErrors = msg.hookErrors;
      }
      if (Array.isArray(msg.commands)) {
        state.commands = msg.commands;
      }
      if (Array.isArray(msg.commandErrors)) {
        state.commandErrors = msg.commandErrors;
      }
      // Merge rather than replace: the host always sends all three counts, but
      // a message that omitted them should not zero out a number we already
      // have — a tab label flickering to 0 is worse than one that is briefly
      // stale.
      if (msg.counts) {
        state.counts.agents = msg.counts.agents || 0;
        state.counts.skills = msg.counts.skills || 0;
        state.counts.mcp = msg.counts.mcp || 0;
        state.counts.hooks = msg.counts.hooks || 0;
        state.counts.commands = msg.counts.commands || 0;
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
      if (state.hookEditing && Array.isArray(msg.hooks)) {
        state.hookEditing = null;
      }
      if (state.commandEditing && Array.isArray(msg.commands)) {
        state.commandEditing = null;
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
    } else if (msg.type === "hookSaved") {
      state.hookEditing = null;
      state.hookSavedName = msg.event;
    } else if (msg.type === "commandSaved") {
      state.commandEditing = null;
      state.commandSavedName = msg.name;
    } else if (msg.type === "error") {
      // An open form keeps its typed content: the refusal is shown inside it.
      if (state.hookEditing) {
        state.hookActionError = msg.message;
        render();
      } else if (state.commandEditing) {
        state.commandActionError = msg.message;
        render();
      } else {
        showError(msg.message);
      }
    }
  });

  function post(m) {
    api.postMessage(m);
  }

  /** Clear the "Saved <name>" flash for whichever tab saved. */
  function flashSaved() {
    ["savedName", "mcpSavedName", "hookSavedName", "commandSavedName"].forEach(function (key) {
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
    // Centred in the viewBox: drawn flush to the bottom-right corner, as the
    // original Lucide path is, the glyph's visual mass sits about a pixel low
    // beside a text label at 14px.
    search:
      '<circle cx="8.4" cy="8.4" r="6.4"/><path d="m12.9 12.9 4.9 4.9"/>',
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
    // A bolt: a hook is code that fires on an event, not a thing Claude calls.
    hook:
      '<path d="M11 2.5 5.5 11h4l-1 6.5 6-9h-4z"/>',
    // A prompt caret: a slash command is a named prompt you type.
    command:
      '<path d="m4 6 4 4-4 4"/><path d="M11 14h5"/>',
    // A package: a plugin is a bundle of capabilities, not a single callable
    // like an agent, skill or MCP server.
    plugin:
      '<path d="M10 2.6 16.8 6v8L10 17.4 3.2 14V6Z"/><path d="M3.2 6 10 9.4 16.8 6"/><path d="M10 9.4v8"/>',
    // Information mark for the collapsible footer notes.
    info:
      '<circle cx="10" cy="10" r="7"/><path d="M10 9v4.5"/><path d="M10 6.6v.4"/>',
    // Circled exclamation: a short, explicit "click for the detail" affordance
    // for a value whose native tooltip did not surface in the webview.
    alert:
      '<circle cx="10" cy="10" r="7"/><path d="M10 6.4v4.2"/><path d="M10 13.4v.3"/>',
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
    { v: "agents", t: "Subagents", icon: AGENT_ICON },
    { v: "skills", t: "Skills", icon: SKILL_ICON },
    { v: "mcp", t: "MCP", icon: MCP_ICON },
    { v: "hooks", t: "Hooks", icon: HOOK_ICON },
    { v: "commands", t: "Commands", icon: COMMAND_ICON },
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
      var count = state.counts[t.v] || 0;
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
        state.searchOpen = false;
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
   * settings, so the Subagents tab has no Local.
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
      state.hookEditing = null;
      state.commandEditing = null;
      state.searchOpen = false;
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
      (state.mode === "mcp" && state.mcpEditing) ||
      (state.mode === "hooks" && state.hookEditing) ||
      (state.mode === "commands" && state.commandEditing);
    if (editingHere) {
      var backRow = el("div", "edit-bar");
      var back = el("button", "ghost", "← Back");
      back.title = "Return to the list";
      back.addEventListener("click", function () {
        state.editing = null;
        state.mcpEditing = null;
        state.hookEditing = null;
        state.commandEditing = null;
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
    titleRow.appendChild(el("h1", "title", "Customize"));
    header.appendChild(titleRow);

    var bar = el("div", "toolbar");
    bar.appendChild(renderScopeControl());

    var divider = el("div", "divider");
    bar.appendChild(divider);

    // The tab group absorbs the free space (flex: 1) instead of a separate
    // grow element: a grow would eat the leftover width after the tabs had
    // already been squeezed into wrapping, leaving a gap before the search.
    bar.appendChild(renderTabs());

    var placeholder =
      state.mode === "agents"
        ? "Search subagents..."
        : state.mode === "skills"
          ? "Search skills..."
          : state.mode === "mcp"
            ? "Search MCP servers..."
            : state.mode === "hooks"
              ? "Search hooks..."
              : "Search commands...";
    bar.appendChild(renderSearch(placeholder));

    header.appendChild(bar);

    return header;
  }

  /**
   * The search control, in whichever form the row has room for.
   *
   * Wide headers show the field inline, as before the fifth tab existed.
   * Narrow ones show a `Search` pill; clicking it opens the same field as an
   * overlay growing left over the tabs. Only one form is in the DOM at a
   * time, so focus and selection restoration have exactly one `.search` to
   * find.
   */
  function renderSearch(placeholder) {
    if (state.searchInline) {
      return renderInlineSearch(placeholder);
    }
    var slot = el("div", "search-slot");
    if (!state.searchOpen) {
      slot.appendChild(renderSearchPill());
      return slot;
    }
    // The overlay is positioned out of flow, so without the hidden pill the
    // slot would collapse to zero width — the tabs would gain it back, rewrap,
    // and shift the list every time the field opens or closes.
    var spacer = renderSearchPill();
    spacer.classList.add("spacer");
    spacer.tabIndex = -1;
    spacer.setAttribute("aria-hidden", "true");
    slot.appendChild(spacer);
    slot.appendChild(renderOverlaySearch(placeholder));
    return slot;
  }

  /** Re-render for the filter once typing pauses. */
  function scheduleFilterRender() {
    if (filterTimer) {
      clearTimeout(filterTimer);
    }
    filterTimer = setTimeout(function () {
      filterTimer = null;
      // Never rebuild the field out from under an IME composition: the
      // replacement input would arrive mid-word with the candidate panel
      // still attached to the old one.
      var field = app.querySelector(".search");
      if (field && field.isComposing) {
        scheduleFilterRender();
        return;
      }
      render();
    }, FILTER_DELAY);
  }

  function makeSearchInput(placeholder) {
    var input = document.createElement("input");
    input.type = "text";
    input.className = "search";
    input.placeholder = placeholder;
    input.value = state.filter;
    input.setAttribute("aria-label", placeholder);
    input.addEventListener("input", function () {
      state.filter = input.value;
      // Composition fires `input` for every interim keystroke; filter on the
      // committed text instead.
      if (input.isComposing) {
        return;
      }
      scheduleFilterRender();
    });
    input.addEventListener("compositionend", scheduleFilterRender);
    return input;
  }

  /** The clear affordance, shared by the inline field and the overlay. */
  function appendSearchClear(search) {
    if (!state.filter) {
      return;
    }
    var clear = el("button", "search-clear", "✕");
    clear.type = "button";
    clear.title = "Clear search";
    clear.setAttribute("aria-label", "Clear search");
    // Keep focus in the input so the overlay stays open while clearing.
    clear.addEventListener("mousedown", function (ev) {
      ev.preventDefault();
    });
    clear.addEventListener("click", function () {
      state.filter = "";
      render();
    });
    search.appendChild(clear);
  }

  /** Always-visible field for a header wide enough to hold it. */
  function renderInlineSearch(placeholder) {
    var search = el("div", "search-wrap inline");
    search.appendChild(iconWrap(SEARCH_ICON));
    var input = makeSearchInput(placeholder);
    input.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape") {
        ev.preventDefault();
        input.blur();
      }
    });
    search.appendChild(input);
    appendSearchClear(search);
    return search;
  }

  /** The field that floats left over the tabs in a narrow header. */
  function renderOverlaySearch(placeholder) {
    var search = el("div", "search-wrap expanded");
    search.appendChild(iconWrap(SEARCH_ICON));
    var input = makeSearchInput(placeholder);
    input.addEventListener("keydown", function (ev) {
      // Enter or Escape closes the field but keeps the filter: the list is
      // still filtered, shown by the pill's active state.
      if (ev.key === "Enter" || ev.key === "Escape") {
        ev.preventDefault();
        state.searchOpen = false;
        render();
      }
    });
    input.addEventListener("blur", function () {
      // Deferred because typing re-renders the field: by the next tick the
      // replacement input is focused again and this blur was only the old
      // element leaving the DOM.
      setTimeout(function () {
        var wrap = document.querySelector(".search-wrap.expanded");
        if (!wrap) {
          state.searchOpen = false;
          return;
        }
        if (wrap.contains(document.activeElement)) {
          return;
        }
        state.searchOpen = false;
        render();
      }, 120);
    });
    search.appendChild(input);
    appendSearchClear(search);
    return search;
  }

  /** The collapsed pill: icon plus label, one row, no overlay. */
  function renderSearchPill() {
    var toggle = el(
      "button",
      "search-toggle" + (state.filter ? " active" : ""),
    );
    toggle.type = "button";
    toggle.setAttribute("aria-label", "Search");
    toggle.title = state.filter
      ? 'Search — filtering by "' + state.filter + '" (Ctrl/Cmd+F)'
      : "Search (Ctrl/Cmd+F)";
    toggle.appendChild(iconWrap(SEARCH_ICON));
    toggle.appendChild(el("span", "search-toggle-label", "Search"));
    toggle.addEventListener("click", function () {
      state.searchOpen = true;
      render();
      var field = app.querySelector(".search");
      if (field) {
        field.focus();
      }
    });
    return toggle;
  }

  /**
   * Show the inline field only when the header is wide enough for it.
   *
   * A fixed pixel breakpoint would be wrong for a long scope label, so the
   * header's own measured width decides. A resize that crosses the line
   * re-renders once; the filter and cursor are not the point at that moment.
   */
  function observeHeaderWidth() {
    var header = app.querySelector(".header");
    var toolbar = header && header.querySelector(".toolbar");
    if (!toolbar) {
      if (headerObserver) {
        headerObserver.disconnect();
      }
      observedHeader = null;
      return;
    }
    if (header === observedHeader) {
      return;
    }
    observedHeader = header;
    if (!headerObserver) {
      headerObserver = new ResizeObserver(function (entries) {
        var width = entries[0].contentRect.width;
        var inline = width >= INLINE_SEARCH_MIN_WIDTH;
        if (inline === state.searchInline) {
          return;
        }
        state.searchInline = inline;
        if (inline) {
          state.searchOpen = false;
        }
        render();
      });
    } else {
      headerObserver.disconnect();
    }
    headerObserver.observe(header);
  }

  // ---------- subagents ----------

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
        ? "Plugin subagent (read-only). It is shipped by the " +
          a.plugin +
          " plugin; edit or disable the plugin to change it."
        : "Built-in model (read-only). Claude Code has no per-subagent model setting, and writing a same-named file would replace the whole subagent and destroy its prompt. To change which model a built-in uses, edit the model aliases (ANTHROPIC_DEFAULT_OPUS_MODEL / _SONNET_ / _HAIKU_) in your Claude settings.";
      controls.appendChild(modelChip);
      card.appendChild(controls);
      return card;
    }

    var modelSel = document.createElement("select");
    modelSel.title = "Model for this subagent";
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
      // The host asks for confirmation in a modal dialog: a webview cannot
      // show window.confirm (VS Code's iframe sandbox omits allow-modals, so
      // it returns false without ever asking), which made this button dead.
      del.addEventListener("click", function () {
        post({ type: "deleteAgent", name: a.name });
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
          warn.title = "Can modify files, run commands, or spawn subagents";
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
        showError("A system prompt is required; without one the subagent has no instructions.");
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

  /**
   * A skill (or MCP server) a settings page owns.
   *
   * It is still listed because it is part of what the session loads; what it
   * does not get is a switch. Computer Use decides the MCP server, the skill
   * and the grants together; Browser Use decides the skill and the CLI. One
   * toggle here would let those sets drift apart.
   */
  function renderManagedSkillCard(s) {
    var browser = s.managed === "browser-use";
    var card = el("div", "card readonly");
    card.appendChild(avatar(SKILL_ICON, true));

    var body = el("div", "body");
    var titleRow = el("div", "title-row");
    titleRow.appendChild(el("span", "name", s.name));
    var chip = el("span", "chip builtin", browser ? "Browser Use" : "Computer Use");
    chip.title = browser
      ? "Installed for agent-browser and switched by the Browser Use settings page."
      : "Installed or switched by the Computer Use settings page; its switch " +
        "lives there.";
    titleRow.appendChild(chip);
    body.appendChild(titleRow);
    body.appendChild(el("div", "desc clamp", s.description || "(no description)"));
    card.appendChild(body);
    // No action on the card: the chip already says where the switches live,
    // and the page is one item away in the Customize launcher.
    return card;
  }

  function renderSkillCard(s) {
    if (s.managed === "computer-use" || s.managed === "browser-use") {
      return renderManagedSkillCard(s);
    }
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
      // See deleteAgent: the host owns the confirmation dialog.
      del.addEventListener("click", function () {
        post({ type: "deleteSkill", name: s.name });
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
    // which the next update replaces. A server from another tier is listed in
    // Project/Local views because it loads here, but it stays editable: the
    // form's Scope field is fixed to the tier that owns the file, and the
    // delete confirmation names that file, so a write can never land in the
    // view's store by accident. Making those rows inert was the reason an MCP
    // tab opened on Local showed a list with no hover and no way in. Both
    // kinds keep the per-project toggle, which writes this project's record.
    var foreign = m.scope !== "plugin" && m.scope !== state.scope;
    var readonly = m.scope === "plugin";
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
      sc.title =
        mcpScopeTitle(m.scope) +
        (foreign
          ? " You are viewing it from the " +
            mcpScopeLabel(state.scope) +
            " tier; editing or deleting it here writes to the " +
            mcpScopeLabel(m.scope) +
            " tier's file, shown in the editor's Scope field and named by the delete confirmation."
          : "");
      titleRow.appendChild(sc);
    }

    if (Array.isArray(m.disabledInProjects) && m.disabledInProjects.length) {
      // A toggle writes only the current project's record, so an "on" row can
      // still be off elsewhere — say where, or the state reads as global.
      var count = m.disabledInProjects.length;
      var names = m.disabledInProjects
        .map(function (p) {
          return p.split("/").pop() || p;
        })
        .slice(0, 4)
        .join(", ");
      var oc = el(
        "span",
        "chip",
        "off in " + count + " project" + (count === 1 ? "" : "s"),
      );
      oc.title =
        "Disabled in " +
        count +
        " other project" +
        (count === 1 ? "" : "s") +
        " (" +
        names +
        (count > 4 ? ", …" : "") +
        "). A toggle writes only the current project's disabledMcpServers in ~/.claude.json, like /mcp disable — user-scope servers have no global off switch, so other projects keep the server enabled.";
      titleRow.appendChild(oc);
    }

    if (m.parkedGlobally) {
      var parkedChip = el(
        "span",
        "chip" + (m.enabled ? " origin-project" : " warn"),
        m.enabled ? "on in this project only" : "off everywhere",
      );
      if (m.enabled) {
        parkedChip.title =
          "This project copied the globally-off definition into its own local record, so it loads here while staying off in every other project.";
      } else if (m.scope === "user") {
        parkedChip.title =
          "Off in every project: the definition is parked under mcpServersOff in ~/.claude.json (Claude Code ignores that key). Nothing is lost — the switch restores it, and any project can copy it back on for itself." +
          (Array.isArray(m.parkedInProjects) && m.parkedInProjects.length
            ? " Still on in " + m.parkedInProjects.map(function (p) { return p.split("/").pop() || p; }).join(", ") + "."
            : "");
      } else {
        parkedChip.title =
          "Off in every project by default. This toggle switches it on for this project only, by copying the definition from ~/.claude.json's mcpServersOff into this project's local record.";
      }
      titleRow.appendChild(parkedChip);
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
    // MCP tools are discovered over the protocol, so this list comes from the
    // tool definitions the most recent transcript recorded for the server, not
    // from the config file. No chip when no recent session ever loaded it.
    if (m.toolNames && m.toolNames.length) {
      var toolCount = m.toolNames.length;
      // The chip IS the control: a native tooltip on a chip did not reliably
      // surface inside the scrolling list, so the whole pill is a button and
      // the circled mark sits inside it as the "there is more here" cue. A
      // separate icon beside the chip read as a second, unrelated chip.
      var toolChip = el(
        "button",
        "chip tool-chip",
      );
      toolChip.type = "button";
      toolChip.setAttribute(
        "aria-label",
        "Show the " + toolCount + " tool names",
      );
      toolChip.setAttribute("aria-haspopup", "dialog");
      toolChip.appendChild(
        el("span", null, toolCount + " tool" + (toolCount === 1 ? "" : "s")),
      );
      toolChip.appendChild(iconWrap("alert"));
      toolChip.addEventListener("click", function (ev) {
        ev.stopPropagation();
        toggleToolsPopover(m, toolChip);
      });
      toolChip.addEventListener("keydown", function (ev) {
        // The card's own Enter/Space handler opens the editor; this chip is a
        // separate action and must not trigger it.
        ev.stopPropagation();
      });
      titleRow.appendChild(toolChip);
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
    // Claude Code owns the OAuth flow, so this button only launches the CLI
    // command in a terminal; the panel never reads or stores the credential.
    // It sits before the enable toggle so the row reads "act, then state".
    var busyMode =
      state.mcpAuthBusy && state.mcpAuthBusy.cliName === m.cliName
        ? state.mcpAuthBusy.mode
        : null;
    var authBusy = !!busyMode;
    var anyAuthBusy = !!state.mcpAuthBusy;
    if (m.authState) {
      var authMode = m.authState === "needs-auth" ? "login" : "logout";
      var authBtn = el(
        "button",
        "mini-btn" +
          (busyMode === "logout" || m.authState === "authenticated"
            ? " auth-clear"
            : "") +
          (authBusy ? " auth-busy" : ""),
        authBusy
          ? busyMode === "logout"
            ? "Clearing…"
            : "Auth…"
          : m.authState === "needs-auth"
            ? "Auth"
            : "Clear auth",
      );
      authBtn.disabled = anyAuthBusy;
      authBtn.title = authBusy
        ? "Authentication is already running. Complete it in the browser or cancel its terminal."
        : m.authState === "needs-auth"
          ? "Authenticate " +
            m.name +
            " with Claude Code. Runs `claude mcp login` in a terminal and opens its OAuth flow."
          : "Clear the OAuth credentials Claude Code stored for " +
            m.name +
            ". Runs `claude mcp logout`; the server will need authentication again.";
      authBtn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        if (state.mcpAuthBusy) {
          return;
        }
        // Lock locally for the first paint; the host confirms it with the
        // next state and clears it when the CLI command ends.
        state.mcpAuthBusy = { cliName: m.cliName, mode: authMode };
        render();
        post({ type: "mcpAuth", cliName: m.cliName, mode: authMode });
      });
      controls.appendChild(authBtn);
    }

    // The User tier is Claude Code's global store, so its own row's switch
    // means "every project": a parked server of that scope is the global-off
    // one, and its switch restores the definition (the host moves it back
    // from ~/.claude.json's mcpServersOff). Every other row keeps the
    // per-project switch `/mcp disable` writes.
    var globalMode = state.scope === "user" && m.scope === "user" && !!m.parkedGlobally;
    var off = !m.enabled;
    var toggle = el("button", "toggle" + (off ? "" : " on"));
    if (globalMode) {
      toggle.title =
        (off ? "Off" : "On") +
        " in every project — click to switch " +
        m.name +
        (off
          ? " back on everywhere"
          : " off everywhere (kept in ~/.claude.json, restorable from this row)") +
        ". A project can still switch it on for itself from its Project or Local view.";
    } else if (m.scope === "project") {
      toggle.title =
        (off ? "Not approved" : "Approved") +
        " — click to " +
        (off ? "approve" : "reject") +
        " " +
        m.name +
        " for this project (.claude/settings.local.json)";
    } else if (m.parkedGlobally && off) {
      toggle.title =
        "Off in every project. Click to switch it on in this project only: copies the " +
        "parked definition (~/.claude.json's mcpServersOff) into this project's local record, " +
        "the entry `claude mcp add -s local` writes. Other projects stay off.";
    } else if (m.parkedGlobally) {
      toggle.title =
        "On in this project only (copied from the globally-off definition) — click to switch it off here again.";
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
      // See deleteAgent: the host owns the confirmation dialog.
      del.addEventListener("click", function () {
        post({ type: "deleteMcp", name: m.name, mcpScope: m.scope });
      });
      controls.appendChild(del);
    }

    card.appendChild(controls);
    return card;
  }

  // ---------- mcp tool list popover ----------
  //
  // The card's "N tools" chip is too small (and inside a scrollable list) for
  // a native tooltip to be dependable, so the names open in a floating panel
  // anchored to the exclamation button. It is built once per click rather than
  // through render(): a full re-render would drop keyboard focus and rebuild
  // the list under the pointer.

  var toolsPop = null;
  var toolsPopFor = null;

  function closeToolsPopover() {
    if (toolsPop && toolsPop.parentNode) {
      toolsPop.parentNode.removeChild(toolsPop);
    }
    toolsPop = null;
    toolsPopFor = null;
  }

  function toggleToolsPopover(m, anchor) {
    var alreadyOpen = toolsPopFor === m.cliName;
    closeToolsPopover();
    if (alreadyOpen) {
      return;
    }
    toolsPopFor = m.cliName;
    var pop = el("div", "tools-pop");
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", m.name + " tools");
    m.toolNames.forEach(function (name) {
      pop.appendChild(el("div", "tools-pop-item", name));
    });
    app.appendChild(pop);
    toolsPop = pop;
    // Place under the button, right-aligned when it would overflow, and above
    // it when the list is near the bottom of the window.
    var r = anchor.getBoundingClientRect();
    var rect = pop.getBoundingClientRect();
    var left = Math.max(
      8,
      Math.min(r.left, window.innerWidth - rect.width - 8),
    );
    var top = r.bottom + 6;
    if (top + rect.height > window.innerHeight - 8) {
      top = Math.max(8, r.top - rect.height - 6);
    }
    pop.style.left = left + "px";
    pop.style.top = top + "px";
    // Clicks inside the list must not reach the card (open editor) or the
    // document listener (close the popover).
    pop.addEventListener("click", function (ev) {
      ev.stopPropagation();
    });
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
  function jsonField(label, placeholder, value, onChange, hint) {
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
      el(
        "div",
        "hint",
        hint ||
          "JSON object of string values. Values stay in the config file and are not listed.",
      ),
    );
    return field;
  }

  // ---------- hooks ----------

  // Claude's documented events, grouped by when they fire. A newer CLI may
  // know more; the host still lists those, and the editor keeps the value it
  // was given instead of forcing it into this list.
  var HOOK_EVENT_GROUPS = [
    {
      label: "Tool events",
      events: [
        "PreToolUse",
        "PostToolUse",
        "PostToolUseFailure",
        "PostToolBatch",
        "PermissionRequest",
        "PermissionDenied",
      ],
    },
    {
      label: "Session events",
      events: [
        "SessionStart",
        "Setup",
        "UserPromptSubmit",
        "UserPromptExpansion",
        "Notification",
        "MessageDisplay",
        "Stop",
        "StopFailure",
        "PreCompact",
        "PostCompact",
        "SessionEnd",
      ],
    },
    {
      label: "Subagent & task events",
      events: ["SubagentStart", "SubagentStop", "TaskCreated", "TaskCompleted", "TeammateIdle"],
    },
    {
      label: "Environment & model events",
      events: [
        "InstructionsLoaded",
        "ConfigChange",
        "CwdChanged",
        "DirectoryAdded",
        "FileChanged",
        "WorktreeCreate",
        "WorktreeRemove",
        "PreModelSwitch",
        "PostModelSwitch",
        "Elicitation",
        "ElicitationResult",
      ],
    },
  ];

  // `if` is evaluated only on tool events. On any other event a handler that
  // carries one never runs, so the form refuses to write a dead filter.
  var TOOL_EVENTS = [
    "PreToolUse",
    "PostToolUse",
    "PostToolUseFailure",
    "PermissionRequest",
    "PermissionDenied",
  ];

  // Events whose matcher is not a tool/type filter. Claude ignores a matcher
  // here, so the form disables the field instead of writing a dead key.
  var NO_MATCHER_EVENTS = [
    "CwdChanged",
    "UserPromptSubmit",
    "PostToolBatch",
    "Stop",
    "TeammateIdle",
    "TaskCreated",
    "TaskCompleted",
    "WorktreeCreate",
    "WorktreeRemove",
    "MessageDisplay",
  ];

  var HOOK_TYPES = [
    { v: "command", t: "Command (shell)" },
    { v: "http", t: "HTTP request" },
    { v: "mcp_tool", t: "MCP tool" },
    { v: "prompt", t: "Prompt (LLM)" },
    { v: "agent", t: "Subagent (verifier)" },
  ];

  var HOOK_TYPE_DEFAULT_TIMEOUT = {
    command: 600,
    http: 600,
    mcp_tool: 600,
    prompt: 30,
    agent: 60,
  };

  // Claude Code runs only these handler types for the two restricted events.
  // Writing another type succeeds but the handler is silently skipped.
  function hookTypesForEvent(event) {
    if (event === "SessionStart") {
      return ["command", "mcp_tool"];
    }
    if (event === "Setup") {
      return ["command"];
    }
    return HOOK_TYPES.map(function (t) {
      return t.v;
    });
  }

  function hookTypeLabel(type) {
    for (var i = 0; i < HOOK_TYPES.length; i++) {
      if (HOOK_TYPES[i].v === type) {
        return HOOK_TYPES[i].t;
      }
    }
    return type || "unknown";
  }

  // What each event's matcher filters. Only the tool events match tool names;
  // the rest match a source, flag, error type, model name, server name or a
  // literal file name, so a tool-name hint there would teach a dead matcher.
  var MATCHER_HINTS = {
    SessionStart: "startup, resume, clear, compact or fork. Blank matches all.",
    Setup: "init or maintenance. Blank matches all.",
    SessionEnd: "clear, resume, logout, prompt_input_exit or other. Blank matches all.",
    Notification:
      "permission_prompt, idle_prompt, agent_completed, ... Blank matches all.",
    SubagentStart: "Subagent type, e.g. code-reviewer. Blank matches all.",
    SubagentStop: "Subagent type, e.g. code-reviewer. Blank matches all.",
    PreCompact: "manual or auto. Blank matches all.",
    PostCompact: "manual or auto. Blank matches all.",
    PreModelSwitch: "Canonical model name, e.g. claude-opus-5 or .*opus.*",
    PostModelSwitch: "Canonical model name, e.g. claude-opus-5 or .*opus.*",
    ConfigChange:
      "user_settings, project_settings, local_settings, policy_settings or skills.",
    DirectoryAdded: "slash_command or register_repo_root.",
    FileChanged: "Literal file names to watch, e.g. .envrc|.env.",
    StopFailure: "Error type: rate_limit, overloaded, authentication_failed, ...",
    InstructionsLoaded:
      "session_start, nested_traversal, path_glob_match, include or compact.",
    UserPromptExpansion: "Command name.",
    Elicitation: "MCP server name.",
    ElicitationResult: "MCP server name.",
  };

  function hookMatcherHint(event) {
    if (NO_MATCHER_EVENTS.indexOf(event) >= 0) {
      return "This event fires on every occurrence; Claude Code ignores a matcher here.";
    }
    return (
      MATCHER_HINTS[event] ||
      "Tool name: Bash, Edit|Write, mcp__server__.* — blank matches all."
    );
  }

  function hookMatcherPlaceholder(event) {
    if (NO_MATCHER_EVENTS.indexOf(event) >= 0) {
      return "Not used by this event";
    }
    if (event === "FileChanged") {
      return ".envrc|.env";
    }
    if (event === "PreModelSwitch" || event === "PostModelSwitch") {
      return ".*opus.*";
    }
    if (event === "SessionStart") {
      return "startup";
    }
    if (event === "PreCompact" || event === "PostCompact") {
      return "manual";
    }
    return "e.g. Write, Edit|Bash";
  }

  function hookTimeoutHint(event, type) {
    var base = HOOK_TYPE_DEFAULT_TIMEOUT[type] || 600;
    var cap = "";
    if (
      event === "UserPromptSubmit" ||
      event === "PreModelSwitch" ||
      event === "PostModelSwitch"
    ) {
      cap = " This event lowers the command/HTTP/MCP default to 30s.";
    } else if (event === "MessageDisplay") {
      cap = " This event lowers the default to 10s.";
    }
    return (
      "Seconds before the hook is cancelled. Blank uses the default (" +
      base +
      "s)." +
      cap
    );
  }

  function hookEditingFromEntry(h, isNew) {
    return {
      isNew: !!isNew,
      event: h ? h.event : "PreToolUse",
      matcher: h ? h.matcher : "",
      hookType: h ? h.type : "command",
      command: h ? h.command : "",
      argsText: h ? (h.args || []).join("\n") : "",
      // Keep the original argv until the textarea is edited: joining and
      // re-splitting would rewrite an argument that itself contains a newline
      // or leading/trailing spaces.
      originalArgs: h ? h.args || [] : [],
      argsDirty: false,
      // `args: []` is meaningful (exec form); an empty textarea must not drop it.
      argsPresent: h ? !!h.argsPresent : false,
      shell: h ? h.shell : "",
      async: h ? h.async : false,
      asyncRewake: h ? h.asyncRewake : false,
      onFailure: h ? h.onFailure : "",
      ifRule: h ? h.ifRule : "",
      timeoutText: h && h.timeout ? String(h.timeout) : "",
      statusMessage: h ? h.statusMessage : "",
      url: h ? h.url : "",
      headersText:
        h && h.headers && Object.keys(h.headers).length
          ? JSON.stringify(h.headers, null, 2)
          : "",
      allowedEnvVarsText: h ? (h.allowedEnvVars || []).join("\n") : "",
      server: h ? h.server : "",
      tool: h ? h.tool : "",
      inputText:
        h && h.input !== undefined && h.input !== null
          ? JSON.stringify(h.input, null, 2)
          : "",
      prompt: h ? h.prompt : "",
      model: h ? h.model : "",
      extrasText:
        h && h.extras && Object.keys(h.extras).length
          ? JSON.stringify(h.extras, null, 2)
          : "",
      hookScope: h ? h.scope : state.scope,
      originalId: h ? h.id : "",
      originalEvent: h ? h.event : "",
      originalMatcher: h ? h.matcher : "",
      originalFingerprint: h ? h.fingerprint : "",
      siblings: h ? h.siblings : 0,
      filePath: h ? h.filePath : "",
      advancedOpen: false,
    };
  }

  /** A short value line for a hook card: whatever the handler actually runs. */
  function hookPreview(h) {
    if (h.type === "http") {
      return h.url || "(no URL)";
    }
    if (h.type === "mcp_tool") {
      return (h.server || "?") + " · " + (h.tool || "?");
    }
    if (h.type === "prompt" || h.type === "agent") {
      return (h.prompt || "").split("\n")[0] || "(empty prompt)";
    }
    return [h.command || "(no command)"].concat(h.args || []).join(" ");
  }

  function renderHookCard(h) {
    var known = false;
    for (var i = 0; i < HOOK_TYPES.length; i++) {
      if (HOOK_TYPES[i].v === h.type) {
        known = true;
      }
    }
    var readonly = !known || !!h.plugin;
    var card = el(
      "div",
      "card" + (readonly ? " readonly" : " clickable"),
    );

    if (!readonly) {
      card.tabIndex = 0;
      card.setAttribute("role", "button");
      card.title = "Edit this " + h.event + " hook";
      var openEditor = function () {
        state.hookActionError = null;
        state.hookEditing = hookEditingFromEntry(h, false);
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

    card.appendChild(avatar(HOOK_ICON, readonly));

    var body = el("div", "body");
    var titleRow = el("div", "title-row");
    titleRow.appendChild(el("span", "name", h.event));

    var typeChip = el(
      "span",
      "chip" + (known ? "" : " warn"),
      known ? hookTypeLabel(h.type) : "type: " + (h.type || "missing"),
    );
    typeChip.title = known
      ? "Hook handler type: " + h.type
      : "This handler type is not one this panel can edit. The row is read-only.";
    titleRow.appendChild(typeChip);

    if (h.plugin) {
      var pluginChip = el("span", "chip builtin", "plugin: " + h.plugin);
      pluginChip.title =
        "Shipped by the " +
        h.plugin +
        " plugin (read-only). Edit or disable the plugin to change it.";
      titleRow.appendChild(pluginChip);
    }

    var matcherChip = el(
      "span",
      "chip",
      h.matcher ? "matcher: " + h.matcher : "matches all",
    );
    matcherChip.title = h.matcher
      ? "Matcher group filter: " + h.matcher
      : "This handler sits in a group with no matcher, so it runs for every occurrence of the event.";
    titleRow.appendChild(matcherChip);

    if (h.siblings > 1) {
      var siblingChip = el("span", "chip", h.siblings + " in group");
      siblingChip.title = h.plugin
        ? h.siblings +
          " commands run for this event/matcher in the plugin's hook file."
        : h.siblings +
          " handlers share this matcher group. Deleting this one leaves the others in place.";
      titleRow.appendChild(siblingChip);
    }

    if (h.ifRule) {
      var ifChip = el("span", "chip", "if: " + h.ifRule);
      ifChip.title = "Permission-rule filter: " + h.ifRule;
      titleRow.appendChild(ifChip);
    }
    if (h.async || h.asyncRewake) {
      var asyncChip = el(
        "span",
        "chip",
        h.asyncRewake ? "async · rewake" : "async",
      );
      asyncChip.title = h.asyncRewake
        ? "Runs in the background and wakes Claude on exit code 2."
        : "Runs in the background without blocking Claude.";
      titleRow.appendChild(asyncChip);
    }
    body.appendChild(titleRow);

    var line = el("div", "desc hook-line");
    line.appendChild(el("span", "mcp-kind", h.type));
    line.appendChild(document.createTextNode(" · "));
    line.appendChild(el("span", "mcp-line", hookPreview(h)));
    body.appendChild(line);
    card.appendChild(body);

    var controls = el("div", "controls");
    if (!readonly) {
      var del = el("button", "icon-btn", "✕");
      del.title = "Delete this " + h.event + " hook";
      del.addEventListener("click", function () {
        // See deleteAgent: the host owns the confirmation dialog. The file
        // path and sibling count travel with the request so its detail text
        // can name exactly what is being removed and what stays behind.
        post({
          type: "deleteHook",
          hookScope: h.scope,
          id: h.id,
          event: h.event,
          matcher: h.matcher,
          fingerprint: h.fingerprint,
          filePath: h.filePath,
          siblings: h.siblings,
        });
      });
      controls.appendChild(del);
    }
    card.appendChild(controls);
    return card;
  }

  /** A simple labelled text/select field, used by the hook and command forms. */
  function field(label, node, hintText) {
    var wrap = el("div", "field");
    wrap.appendChild(el("label", null, label));
    wrap.appendChild(node);
    if (hintText) {
      wrap.appendChild(el("div", "hint", hintText));
    }
    return wrap;
  }

  function textInput(placeholder, value, onInput) {
    var input = document.createElement("input");
    input.type = "text";
    input.placeholder = placeholder;
    input.value = value;
    input.addEventListener("input", function () {
      onInput(input.value);
    });
    return input;
  }

  function selectInput(options, value, onChange, title) {
    var sel = document.createElement("select");
    options.forEach(function (o) {
      var opt = document.createElement("option");
      opt.value = o.v;
      opt.textContent = o.t;
      if (o.v === value) {
        opt.selected = true;
      }
      sel.appendChild(opt);
    });
    if (title) {
      sel.title = title;
    }
    sel.addEventListener("change", function () {
      onChange(sel.value);
    });
    return sel;
  }

  function textArea(placeholder, value, onInput, cls) {
    var area = document.createElement("textarea");
    if (cls) {
      area.className = cls;
    }
    area.placeholder = placeholder;
    area.value = value;
    area.addEventListener("input", function () {
      onInput(area.value);
    });
    return area;
  }

  function checkboxRow(label, checked, onChange, title) {
    var wrap = el("label", "switch-inline");
    var cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = !!checked;
    cb.addEventListener("change", function () {
      onChange(cb.checked);
    });
    wrap.appendChild(cb);
    var text = el("span", null, label);
    if (title) {
      text.title = title;
    }
    wrap.appendChild(text);
    return wrap;
  }

  function advancedSection(e, build) {
    var det = document.createElement("details");
    det.className = "advanced";
    if (e.advancedOpen) {
      det.open = true;
    }
    det.addEventListener("toggle", function () {
      e.advancedOpen = det.open;
    });
    var sum = document.createElement("summary");
    sum.textContent = "Advanced";
    det.appendChild(sum);
    build(det);
    return det;
  }

  /** Parse a JSON textarea into an object value, or undefined when blank. */
  function parseJsonObject(text, label) {
    var trimmed = String(text || "").trim();
    if (!trimmed) {
      return undefined;
    }
    var value;
    try {
      value = JSON.parse(trimmed);
    } catch (err) {
      throw new Error(label + " must be valid JSON.");
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(label + " must be a JSON object.");
    }
    return value;
  }

  function lines(text) {
    return String(text || "")
      .split("\n")
      .map(function (s) {
        return s.trim();
      })
      .filter(Boolean);
  }

  function renderHookEditor() {
    var e = state.hookEditing;
    var wrap = el("div", "editor");

    var head = el("div", "editor-head");
    head.appendChild(
      el("h2", "editor-title", e.isNew ? "New hook" : "Edit " + e.event + " hook"),
    );

    head.appendChild(
      el(
        "p",
        "editor-subtitle",
        "Run a command, HTTP request, MCP tool or prompt when a lifecycle event fires.",
      ),
    );
    wrap.appendChild(head);

    wrap.appendChild(
      el(
        "div",
        "notice",
        e.isNew
          ? "Hooks merge across User, Project and Local tiers rather than replacing one another."
          : "Editing a handler inside its matcher group in " +
              (e.filePath || "the settings file") +
              ". Claude Code reloads settings files and hooks on config change.",
      ),
    );
    // A host-side refusal (stale file, unreadable settings, unsupported type)
    // stays inside the form instead of replacing the whole panel, so nothing
    // typed is lost.
    if (state.hookActionError) {
      wrap.appendChild(el("div", "form-error", state.hookActionError));
    }

    // Event | Type | Scope
    var top = el("div", "form-grid hook-grid");
    top.appendChild(
      field(
        "Event",
        (function () {
          var sel = document.createElement("select");
          HOOK_EVENT_GROUPS.forEach(function (group) {
            var og = document.createElement("optgroup");
            og.label = group.label;
            group.events.forEach(function (event) {
              var opt = document.createElement("option");
              opt.value = event;
              opt.textContent = event;
              if (event === e.event) {
                opt.selected = true;
              }
              og.appendChild(opt);
            });
            sel.appendChild(og);
          });
          // An event this build does not know (newer CLI) stays selectable
          // rather than being silently rewritten to PreToolUse on save.
          var known = false;
          HOOK_EVENT_GROUPS.forEach(function (group) {
            if (group.events.indexOf(e.event) >= 0) {
              known = true;
            }
          });
          if (!known) {
            var opt = document.createElement("option");
            opt.value = e.event;
            opt.textContent = e.event;
            opt.selected = true;
            sel.appendChild(opt);
          }
          sel.title =
            "Which Claude Code lifecycle event fires this hook. Changing it moves the handler between event lists.";
          sel.addEventListener("change", function () {
            e.event = sel.value;
            render();
          });
          return sel;
        })(),
      ),
    );
    var allowedTypes = hookTypesForEvent(e.event);
    var typeOpts = HOOK_TYPES.filter(function (o) {
      return allowedTypes.indexOf(o.v) >= 0;
    });
    if (allowedTypes.indexOf(e.hookType) < 0) {
      // Keep an existing handler visible even when this event cannot run it,
      // so the user can see why it does nothing and switch to a valid type.
      typeOpts = [
        {
          v: e.hookType,
          t: hookTypeLabel(e.hookType) + " (not run by this event)",
        },
      ].concat(typeOpts);
    }
    var typeHint =
      allowedTypes.length < HOOK_TYPES.length
        ? "This event runs only " +
          allowedTypes
            .map(function (t) {
              return hookTypeLabel(t);
            })
            .join(" / ") +
          " handlers."
        : "Defaults: 600s command/HTTP/MCP, 30s prompt, 60s subagent.";
    top.appendChild(
      field(
        "Type",
        selectInput(
          typeOpts,
          e.hookType,
          function (v) {
            e.hookType = v;
            render();
          },
          "How Claude runs this hook. Command and HTTP are the usual choices; prompt/subagent ask a model.",
        ),
        typeHint,
      ),
    );
    // Only the tiers that actually exist for this workspace: with no folder
    // open there is no project or local settings file to write, and offering
    // them would put the file under $HOME by accident.
    var hookScopeOpts = state.scopes.length
      ? state.scopes.map(function (o) {
          return { v: o.v, t: o.t };
        })
      : [{ v: "user", t: "User (all projects)" }];
    var hookScopeKnown = hookScopeOpts.some(function (o) {
      return o.v === e.hookScope;
    });
    if (!hookScopeKnown) {
      e.hookScope = hookScopeOpts[0].v;
    }
    var hookScopeSel = selectInput(
      hookScopeOpts,
      e.hookScope,
      function (v) {
        e.hookScope = v;
      },
      "Which settings file the hook is written to",
    );
    // Existing hooks cannot move between files without a delete + re-add.
    hookScopeSel.disabled = !e.isNew;
    top.appendChild(
      field(
        "Scope",
        hookScopeSel,
        e.isNew ? "" : "The scope is the file the hook lives in.",
      ),
    );
    wrap.appendChild(top);

    var noMatcher = NO_MATCHER_EVENTS.indexOf(e.event) >= 0;
    var matcherF = field(
      "Matcher",
      textInput(
        hookMatcherPlaceholder(e.event),
        e.matcher,
        function (v) {
          e.matcher = v;
        },
      ),
      hookMatcherHint(e.event),
    );
    if (noMatcher) {
      matcherF.querySelector("input").disabled = true;
      matcherF.querySelector("input").placeholder = "Not used by this event";
    }
    wrap.appendChild(matcherF);

    var errorBox = el("div", "form-error");

    if (e.hookType === "command") {
      wrap.appendChild(
        field(
          "Command",
          textInput("e.g. node .claude/hooks/check.js", e.command, function (v) {
            e.command = v;
          }),
          "The executable or shell command. ${CLAUDE_PROJECT_DIR} / ${CLAUDE_PLUGIN_ROOT} expand in the shell form.",
        ),
      );
      wrap.appendChild(
        field(
          "Arguments",
          textArea(
            "One argv argument per line",
            e.argsText,
            function (v) {
              e.argsText = v;
              e.argsDirty = true;
            },
            "compact",
          ),
          "One argv argument per line. When set, Claude runs the command directly without a shell and appends these arguments.",
        ),
      );
    } else if (e.hookType === "http") {
      wrap.appendChild(
        field(
          "URL",
          textInput("https://example.com/hook", e.url, function (v) {
            e.url = v;
          }),
          "Claude POSTs the event payload to this URL. Only http:// and https:// are accepted.",
        ),
      );
      wrap.appendChild(
        jsonField(
          "Headers (optional)",
          '{\n  "Authorization": "Bearer $MY_TOKEN"\n}',
          e.headersText,
          function (v) {
            e.headersText = v;
          },
          "JSON object of string headers. Values may reference the env vars listed below.",
        ),
      );
      wrap.appendChild(
        field(
          "Allowed env vars (optional)",
          textArea(
            "One variable name per line",
            e.allowedEnvVarsText,
            function (v) {
              e.allowedEnvVarsText = v;
            },
            "compact",
          ),
          "Env vars that header values may interpolate. Nothing else is exposed to the request.",
        ),
      );
    } else if (e.hookType === "mcp_tool") {
      var mcpRow = el("div", "form-grid hook-mcp-grid");
      mcpRow.appendChild(
        field(
          "MCP server",
          textInput("my_server", e.server, function (v) {
            e.server = v;
          }),
          "Configured server name. Plugin servers use plugin:<plugin>:<server>.",
        ),
      );
      mcpRow.appendChild(
        field(
          "Tool",
          textInput("security_scan", e.tool, function (v) {
            e.tool = v;
          }),
          "Tool name on that server.",
        ),
      );
      wrap.appendChild(mcpRow);
      wrap.appendChild(
        jsonField(
          "Tool input (optional)",
          '{\n  "file_path": "${tool_input.file_path}"\n}',
          e.inputText,
          function (v) {
            e.inputText = v;
          },
          "JSON object passed to the tool. String values support ${path} substitution from the event payload.",
        ),
      );
    } else {
      wrap.appendChild(
        field(
          "Prompt",
          textArea(
            "What should the model evaluate or do?",
            e.prompt,
            function (v) {
              e.prompt = v;
            },
            "compact",
          ),
          "Use $ARGUMENTS for the hook input JSON. The model's answer decides whether the action is blocked.",
        ),
      );
    }

    wrap.appendChild(
      advancedSection(e, function (det) {
        var grid = el("div", "form-grid hook-adv-grid");
        grid.appendChild(
          field(
            "Timeout (seconds)",
            textInput("default", e.timeoutText, function (v) {
              e.timeoutText = v;
            }),
            hookTimeoutHint(e.event, e.hookType),
          ),
        );
        grid.appendChild(
          field(
            "Status message",
            textInput("e.g. Checking workspace", e.statusMessage, function (v) {
              e.statusMessage = v;
            }),
            "Spinner text shown while the hook runs.",
          ),
        );
        det.appendChild(grid);

        var ifToolEvent = TOOL_EVENTS.indexOf(e.event) >= 0;
        var ifInput = textInput("e.g. Bash(git *)", e.ifRule, function (v) {
          e.ifRule = v;
        });
        if (!ifToolEvent) {
          // Show it empty, but keep the model value: switching the event away
          // and back must not lose a rule the user already typed.
          ifInput.disabled = true;
          ifInput.placeholder = "Only tool events evaluate if";
          ifInput.value = "";
        }
        det.appendChild(
          field(
            "If (permission rule)",
            ifInput,
            ifToolEvent
              ? "One permission rule, e.g. Bash(git *). No && or ||."
              : "This event never evaluates if; a handler carrying one would never run, so it is cleared on save.",
          ),
        );

        if (e.hookType === "command") {
          var cmdAdv = el("div", "form-grid hook-adv-grid");
          cmdAdv.appendChild(
            field(
              "Shell",
              selectInput(
                [
                  { v: "", t: "Default" },
                  { v: "bash", t: "bash" },
                  { v: "powershell", t: "powershell" },
                ],
                e.shell,
                function (v) {
                  e.shell = v;
                },
                "Ignored when arguments are set (exec form).",
              ),
            ),
          );
          cmdAdv.appendChild(
            field(
              "On failure",
              selectInput(
                [
                  { v: "", t: "Default (continue)" },
                  { v: "continue", t: "continue" },
                  { v: "block", t: "block" },
                ],
                e.onFailure,
                function (v) {
                  e.onFailure = v;
                },
                "block turns a non-zero exit into a blocking error.",
              ),
            ),
          );
          det.appendChild(cmdAdv);
          det.appendChild(
            checkboxRow(
              "Run asynchronously",
              e.async,
              function (v) {
                e.async = v;
              },
              "async: run in the background without blocking Claude.",
            ),
          );
          det.appendChild(
            checkboxRow(
              "Wake Claude on exit code 2",
              e.asyncRewake,
              function (v) {
                e.asyncRewake = v;
              },
              "asyncRewake: run in the background and wake Claude when the hook exits with code 2.",
            ),
          );
        } else if (e.hookType === "http") {
          det.appendChild(
            field(
              "On failure",
              selectInput(
                [
                  { v: "", t: "Default (continue)" },
                  { v: "continue", t: "continue" },
                  { v: "block", t: "block" },
                ],
                e.onFailure,
                function (v) {
                  e.onFailure = v;
                },
              ),
            ),
          );
        } else if (e.hookType === "prompt" || e.hookType === "agent") {
          det.appendChild(
            field(
              "Evaluation model (optional)",
              textInput("e.g. haiku", e.model, function (v) {
                e.model = v;
              }),
              "Model alias or id used to evaluate the prompt. Blank uses Claude's default.",
            ),
          );
        }

        det.appendChild(
          jsonField(
            "Additional fields (JSON)",
            '{\n  "customKey": "value"\n}',
            e.extrasText,
            function (v) {
              e.extrasText = v;
            },
            "Extra keys merged into this handler. Fields above always win; unknown keys from an existing hook are preserved here.",
          ),
        );
      }),
    );

    var actions = el("div", "actions editor-actions");
    var save = el("button", null, "Save");
    save.addEventListener("click", function () {
      errorBox.textContent = "";
      state.hookActionError = null;
      if (e.hookType === "command" && !e.command.trim()) {
        errorBox.textContent = "A command hook needs a command to run.";
        return;
      }
      if (e.hookType === "http" && !/^https?:\/\//i.test(e.url.trim())) {
        errorBox.textContent = "An HTTP hook needs an http:// or https:// URL.";
        return;
      }
      if (
        e.hookType === "mcp_tool" &&
        (!e.server.trim() || !e.tool.trim())
      ) {
        errorBox.textContent =
          "An MCP tool hook needs both a server and a tool name.";
        return;
      }
      if (
        (e.hookType === "prompt" || e.hookType === "agent") &&
        !e.prompt.trim()
      ) {
        errorBox.textContent = "A prompt/subagent hook needs a prompt.";
        return;
      }
      if (hookTypesForEvent(e.event).indexOf(e.hookType) < 0) {
        errorBox.textContent =
          "Claude Code does not run " +
          hookTypeLabel(e.hookType) +
          " hooks on " +
          e.event +
          ". Pick one of: " +
          hookTypesForEvent(e.event)
            .map(function (t) {
              return hookTypeLabel(t);
            })
            .join(", ") +
          ".";
        return;
      }
      if (/&&|\|\|/.test(e.ifRule)) {
        errorBox.textContent =
          'The "if" filter accepts one permission rule only (no && or ||).';
        return;
      }
      var timeout = e.timeoutText.trim();
      if (timeout) {
        var n = Number(timeout);
        // Round before checking: 0.4 would otherwise be sent and written as 0.
        if (!isFinite(n) || Math.round(n) < 1) {
          errorBox.textContent = "Timeout must be at least 1 second.";
          return;
        }
      }
      var headers = {};
      var input;
      var extras;
      try {
        headers =
          e.hookType === "http"
            ? parseStringMap(e.headersText, "Headers")
            : {};
        input =
          e.hookType === "mcp_tool"
            ? parseJsonObject(e.inputText, "Tool input")
            : undefined;
        extras = parseJsonObject(e.extrasText, "Additional fields") || {};
      } catch (err) {
        errorBox.textContent = String(err.message || err);
        return;
      }
      // One click, one write: a second click before the host replies would
      // save a "new" hook twice and hit the stale-file guard.
      save.disabled = true;
      post({
        type: "saveHook",
        isNew: e.isNew,
        hookScope: e.hookScope,
        event: e.event,
        matcher: NO_MATCHER_EVENTS.indexOf(e.event) >= 0 ? "" : e.matcher,
        hookType: e.hookType,
        command: e.command,
        args: e.argsDirty ? lines(e.argsText) : e.originalArgs,
        argsPresent: e.argsPresent,
        shell: e.shell,
        async: e.async,
        asyncRewake: e.asyncRewake,
        onFailure: e.onFailure,
        ifRule: TOOL_EVENTS.indexOf(e.event) >= 0 ? e.ifRule : "",
        timeout: timeout,
        statusMessage: e.statusMessage,
        url: e.url,
        headers: headers,
        allowedEnvVars: lines(e.allowedEnvVarsText),
        server: e.server,
        tool: e.tool,
        input: input,
        prompt: e.prompt,
        model: e.model,
        extras: extras,
        originalId: e.originalId,
        originalEvent: e.originalEvent,
        originalMatcher: e.originalMatcher,
        originalFingerprint: e.originalFingerprint,
      });
    });
    actions.appendChild(save);

    var cancel = el("button", "ghost", "Cancel");
    cancel.addEventListener("click", function () {
      state.hookEditing = null;
      render();
    });
    actions.appendChild(cancel);

    wrap.appendChild(errorBox);
    wrap.appendChild(actions);
    return wrap;
  }

  // ---------- commands ----------

  /**
   * The same rule as the host's commandNameError.
   *
   * A command's name is its file name, so dots, spaces and non-ASCII are
   * valid and must stay editable; only traversal, separators, control/
   * zero-width characters and the two characters Claude rejects are refused.
   */
  function commandNameError(name) {
    if (!String(name).trim()) {
      return "Name is required.";
    }
    if (name !== name.trim()) {
      return "The command name cannot start or end with whitespace.";
    }
    if (name.indexOf(":") >= 0) {
      return "Use '/' for namespaces: frontend/component becomes /frontend:component.";
    }
    if (name.indexOf("\\") >= 0) {
      return "Use '/' as the path separator.";
    }
    if (/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff<>]/.test(name)) {
      return "The command name cannot contain control, zero-width or angle-bracket characters.";
    }
    var parts = name.split("/");
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i];
      if (!part) {
        return "Each '/' must be followed by a path segment.";
      }
      if (part === "." || part === "..") {
        return 'A path segment cannot be "." or "..".';
      }
      if (part.charAt(0) === ".") {
        return "A path segment cannot start with a dot; the panel would not list it.";
      }
      if (part !== part.trim()) {
        return "A path segment cannot start or end with whitespace.";
      }
    }
    return null;
  }

  function commandEditingFromEntry(c, isNew) {
    return {
      isNew: !!isNew,
      name: c ? c.name : "",
      invocation: c ? c.invocation : "",
      description: c ? c.description : "",
      // A description derived from the body must not be frozen into
      // frontmatter just because the form had to show something.
      descriptionExplicit: c ? !!c.descriptionExplicit : true,
      descriptionFallback: c && !c.descriptionExplicit ? c.description : "",
      argumentHint: c ? c.argumentHint : "",
      allowedTools: c ? c.allowedTools : "",
      model: c ? c.model : "",
      disableModelInvocation: c ? c.disableModelInvocation : false,
      userInvocable: c ? c.userInvocable : true,
      extrasText:
        c && c.extras && Object.keys(c.extras).length
          ? JSON.stringify(c.extras, null, 2)
          : "",
      body: c ? c.body : "",
      commandScope: c
        ? c.scope
        : state.scope === "user"
          ? "user"
          : "project",
      originalName: c ? c.name : "",
      unreadable: c ? c.unreadable : "",
      advancedOpen: false,
    };
  }

  function renderCommandCard(c) {
    var unreadable = !!c.unreadable;
    var readonly = unreadable || !!c.plugin;
    var card = el("div", "card" + (readonly ? " readonly" : " clickable"));
    if (!readonly) {
      card.tabIndex = 0;
      card.setAttribute("role", "button");
      card.title = "Edit " + c.invocation;
      var openEditor = function () {
        state.commandActionError = null;
        state.commandEditing = commandEditingFromEntry(c, false);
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

    card.appendChild(avatar(COMMAND_ICON, readonly));

    var body = el("div", "body");
    var titleRow = el("div", "title-row");
    titleRow.appendChild(el("span", "name command-name", c.invocation));

    if (c.plugin) {
      var pluginChip = el("span", "chip builtin", "plugin: " + c.plugin);
      pluginChip.title =
        "Shipped by the " +
        c.plugin +
        " plugin (read-only). Edit or disable the plugin to change it.";
      titleRow.appendChild(pluginChip);
    }
    if (c.argumentHint) {
      var ah = el("span", "chip", c.argumentHint);
      ah.title = "argument-hint: shown in the command picker's autocomplete";
      titleRow.appendChild(ah);
    }
    if (c.disableModelInvocation) {
      var manual = el("span", "chip builtin", "manual only");
      manual.title =
        "disable-model-invocation: true — Claude Code does not let the model invoke this command on its own.";
      titleRow.appendChild(manual);
    }
    if (!c.userInvocable) {
      var modelOnly = el("span", "chip builtin", "model only");
      modelOnly.title =
        "user-invocable: false — hidden from the / menu; only Claude can invoke it.";
      titleRow.appendChild(modelOnly);
    }
    if (c.model) {
      var modelChip = el("span", "chip", c.model);
      modelChip.title = "Model override: " + c.model;
      titleRow.appendChild(modelChip);
    }
    if (unreadable) {
      var lossy = el("span", "chip warn", "edit manually");
      lossy.title =
        "This file's frontmatter uses YAML the form cannot preserve, so the card is read-only here. Edit the file directly instead." +
        (c.unreadable ? "\n\n" + c.unreadable : "");
      titleRow.appendChild(lossy);
    }
    body.appendChild(titleRow);

    body.appendChild(
      el(
        "div",
        "desc",
        c.description || "(no description — Claude uses the first prompt line)",
      ),
    );
    card.appendChild(body);

    var controls = el("div", "controls");
    if (!c.plugin) {
      var del = el("button", "icon-btn", "✕");
      del.title = "Delete " + c.invocation;
      del.addEventListener("click", function () {
        // See deleteAgent: the host owns the confirmation dialog.
        post({
          type: "deleteCommand",
          commandScope: c.scope,
          name: c.name,
        });
      });
      controls.appendChild(del);
    }
    card.appendChild(controls);
    return card;
  }

  function renderCommandEditor() {
    var e = state.commandEditing;
    var wrap = el("div", "editor");

    var head = el("div", "editor-head");
    head.appendChild(
      el(
        "h2",
        "editor-title",
        e.isNew ? "New command" : "Edit " + (e.invocation || "/" + e.name),
      ),
    );
    head.appendChild(
      el(
        "p",
        "editor-subtitle",
        "Fill in the command name and prompt, then save to return to the list.",
      ),
    );
    wrap.appendChild(head);

    wrap.appendChild(
      el(
        "div",
        "notice",
        "A command is a markdown file in " +
          (e.commandScope === "project" ? ".claude/commands/" : "~/.claude/commands/") +
          ".",
      ),
    );
    if (state.commandActionError) {
      wrap.appendChild(el("div", "form-error", state.commandActionError));
    }

    var top = el("div", "form-grid command-grid");
    top.appendChild(
      field(
        "Name",
        (function () {
          var input = textInput("my-command", e.name, function (v) {
            e.name = v;
          });
          input.disabled = !e.isNew;
          input.title = e.isNew
            ? "Saved as commands/<name>.md. Use / for namespaces: commands/frontend/component.md becomes /frontend:component."
            : "The file name is the command name; create a new command to rename it.";
          return input;
        })(),
        e.isNew
          ? "Use / for namespaces: frontend/component becomes /frontend:component."
          : "The name is the file name and cannot change here.",
      ),
    );
    top.appendChild(
      field(
        "Scope",
        (function () {
          var cmdScopeOpts = state.scopes
            .filter(function (o) {
              return o.v !== "local";
            })
            .map(function (o) {
              return { v: o.v, t: o.t };
            });
          if (!cmdScopeOpts.length) {
            cmdScopeOpts = [{ v: "user", t: "User (all projects)" }];
          }
          var cmdScopeKnown = cmdScopeOpts.some(function (o) {
            return o.v === e.commandScope;
          });
          if (!cmdScopeKnown) {
            e.commandScope = cmdScopeOpts[0].v;
          }
          var sel = selectInput(
            cmdScopeOpts,
            e.commandScope,
            function (v) {
              e.commandScope = v;
            },
            "Which commands directory the file is written to",
          );
          sel.disabled = !e.isNew;
          return sel;
        })(),
        e.isNew ? "" : "The scope is the directory the file lives in.",
      ),
    );
    wrap.appendChild(top);

    wrap.appendChild(
      field(
        "Description (optional)",
        textInput(
          "Short description shown in command picker",
          e.description,
          function (v) {
            e.description = v;
          },
        ),
        "Claude also uses this to decide when to invoke the command.",
      ),
    );
    wrap.appendChild(
      field(
        "Argument hint (optional)",
        textInput("e.g. <file-path>", e.argumentHint, function (v) {
          e.argumentHint = v;
        }),
        "Autocomplete hint only; it does not validate arguments.",
      ),
    );
    wrap.appendChild(
      field(
        "Prompt",
        textArea(
          "Write the prompt that will be sent when this command is invoked...",
          e.body,
          function (v) {
            e.body = v;
          },
          "prompt-area",
        ),
        "Use $ARGUMENTS for the whole argument string, $1 / $0 for positions, @path to attach a file and !`cmd` to inject command output.",
      ),
    );

    wrap.appendChild(
      advancedSection(e, function (det) {
        det.appendChild(
          field(
            "Allowed tools (optional)",
            textInput("e.g. Bash(git add *) Read Grep", e.allowedTools, function (v) {
              e.allowedTools = v;
            }),
            "Tools Claude may use without asking during the invoking turn. Space-separated.",
          ),
        );
        det.appendChild(
          field(
            "Model (optional)",
            textInput("e.g. sonnet or inherit", e.model, function (v) {
              e.model = v;
            }),
            "Model override for the rest of the invoking turn.",
          ),
        );
        det.appendChild(
          checkboxRow(
            "Manual invocation only",
            e.disableModelInvocation,
            function (v) {
              e.disableModelInvocation = v;
            },
            "disable-model-invocation: true — the model cannot invoke it on its own.",
          ),
        );
        det.appendChild(
          checkboxRow(
            "User-invocable",
            e.userInvocable,
            function (v) {
              e.userInvocable = v;
            },
            "Uncheck to hide it from the / menu (user-invocable: false); only the model can invoke it.",
          ),
        );
        det.appendChild(
          jsonField(
            "Additional frontmatter (JSON)",
            '{\n  "context": "fork"\n}',
            e.extrasText,
            function (v) {
              e.extrasText = v;
            },
            "Extra frontmatter keys preserved verbatim. Use string values; fields above always win.",
          ),
        );
      }),
    );

    var errorBox = el("div", "form-error");
    var actions = el("div", "actions editor-actions");
    var save = el("button", null, "Save");
    save.addEventListener("click", function () {
      errorBox.textContent = "";
      state.commandActionError = null;
      var name = e.name || "";
      var nameProblem = commandNameError(name);
      if (nameProblem) {
        errorBox.textContent = nameProblem;
        return;
      }
      if (!e.body.trim()) {
        errorBox.textContent = "The prompt cannot be empty.";
        return;
      }
      var extras;
      try {
        var parsedExtras = parseJsonObject(e.extrasText, "Additional frontmatter") || {};
        // The host writes these as flat YAML scalars; reject nesting here so a
        // host refusal does not have to interrupt the form.
        Object.keys(parsedExtras).forEach(function (k) {
          var v = parsedExtras[k];
          if (
            typeof v !== "string" &&
            typeof v !== "number" &&
            typeof v !== "boolean"
          ) {
            throw new Error(
              'Frontmatter field "' + k + '" must be a string, number or boolean.',
            );
          }
        });
        extras = parsedExtras;
      } catch (err) {
        errorBox.textContent = String(err.message || err);
        return;
      }
      // Only persist a description the user actually set: the fallback shown
      // for a body-derived description must keep following the body.
      var description = e.description.trim();
      if (
        !e.descriptionExplicit &&
        description === (e.descriptionFallback || "").trim()
      ) {
        description = "";
      }
      // One click, one write: a second click before the reply would try to
      // create the same "new" file twice.
      save.disabled = true;
      post({
        type: "saveCommand",
        isNew: e.isNew,
        commandScope: e.commandScope,
        name: name,
        originalName: e.originalName,
        description: description,
        argumentHint: e.argumentHint,
        allowedTools: e.allowedTools,
        model: e.model,
        disableModelInvocation: e.disableModelInvocation,
        userInvocable: e.userInvocable,
        extras: extras,
        body: e.body,
      });
    });
    actions.appendChild(save);

    var cancel = el("button", "ghost", "Cancel");
    cancel.addEventListener("click", function () {
      state.commandEditing = null;
      render();
    });
    actions.appendChild(cancel);

    wrap.appendChild(errorBox);
    wrap.appendChild(actions);
    return wrap;
  }

  // ---------- render ----------

  function render() {
    // This render already reflects state.filter, so a queued filter render
    // would only rebuild the same DOM a moment later.
    if (filterTimer) {
      clearTimeout(filterTimer);
      filterTimer = null;
    }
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

    // A rebuilt DOM invalidates the anchored popover; its old node is about
    // to be detached, so drop the references as well.
    closeToolsPopover();
    app.textContent = "";
    app.appendChild(renderHeader());
    observeHeaderWidth();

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
    if (state.mode === "hooks" && state.hookEditing) {
      app.appendChild(renderHookEditor());
      return;
    }
    if (state.mode === "commands" && state.commandEditing) {
      app.appendChild(renderCommandEditor());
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
        list.appendChild(el("div", "empty", "No subagents match."));
      }
      // Group explicitly rather than relying on the incoming order: the host
      // sorts agents alphabetically, so emitting a header whenever the source
      // changes repeats the same label several times down the list.
      var groups = [
        { key: "project", label: "Project subagents", items: [] },
        { key: "user", label: "User subagents", items: [] },
        { key: "built-in", label: "Built-in subagents", items: [] },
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
        "Built-in subagents are defined inside Claude Code; only their model can be changed.",
      ];
      if (shown.some(function (a) { return !!a.plugin; })) {
        agentNotes.push("Plugin subagents are shipped by their plugin and read-only here.");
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
              ? "Project tier shows every server this project can load: your user servers, the repository's .mcp.json, this project's private servers and plugins. Toggling a user server writes disabledMcpServers for this project only; approving a .mcp.json server writes enabledMcpjsonServers / disabledMcpjsonServers to .claude/settings.local.json. A server switched off everywhere on the User tier is listed here as well: switching it on copies its parked definition into this project's record, so it runs here and nowhere else."
              : state.scope === "local"
                ? "Local tier shows the same cascade. Servers defined here live in this project's private record inside ~/.claude.json and are not shared with other projects; toggles write disabledMcpServers, like /mcp disable. A server switched off everywhere on the User tier is listed here as well: switching it on copies its parked definition into this project's record, so it runs here and nowhere else."
                : "User tier shows servers stored in ~/.claude.json and available in every project. Its own row's switch is the global one: off moves the definition to mcpServersOff in ~/.claude.json (Claude Code ignores that key, so every project stops loading it), on moves it back. A project can still switch it on for itself from its Project or Local view. Other rows keep the per-project switch.",
            "MCP servers are read at session start; changes apply to new sessions. Environment and header values are never listed — only their names. Plugin servers are read-only here.",
            "Same-named servers resolve local → project → user, and the whole entry is replaced, not merged: Claude loads only the highest-precedence one. Plugin servers are namespaced as plugin:<plugin>:<server>, so they never collide with those.",
          ],
          state.mcpErrors,
        ),
      );
      list.scrollTop = state.mcpSavedName ? 0 : prevScroll;
      return;
    }

    if (state.mode === "hooks") {
      // Search covers the value the card shows: event, type, matcher and the
      // command/URL/prompt preview.
      var shownH = state.hooks.filter(function (h) {
        var hay = [
          h.event,
          h.type,
          h.matcher || "",
          h.command || "",
          h.url || "",
          h.server || "",
          h.tool || "",
          h.prompt || "",
        ]
          .join(" ")
          .toLowerCase();
        return !q || hay.indexOf(q) >= 0;
      });

      // The settings-file list is the editable part; group it by event as
      // before. Plugin hooks are a separate, read-only inventory and are
      // grouped by plugin, so their provenance and disabled state are visible
      // without mixing them into the event groups.
      var settingsHooks = shownH.filter(function (h) {
        return !h.plugin;
      });
      var pluginHooks = shownH.filter(function (h) {
        return !!h.plugin;
      });

      var eventGroups = [];
      settingsHooks.forEach(function (h) {
        var g = eventGroups.filter(function (x) {
          return x.key === h.event;
        })[0];
        if (!g) {
          g = { key: h.event, items: [] };
          eventGroups.push(g);
        }
        g.items.push(h);
      });

      var pluginGroups = [];
      pluginHooks.forEach(function (h) {
        var g = pluginGroups.filter(function (x) {
          return x.key === h.plugin;
        })[0];
        if (!g) {
          g = { key: h.plugin, items: [] };
          pluginGroups.push(g);
        }
        g.items.push(h);
      });
      pluginGroups.sort(function (a, b) {
        return a.key.localeCompare(b.key);
      });

      var hookToolbarAdded = false;
      var addHookToolbar = function (row) {
        row.appendChild(el("span", "group-grow"));
        row.appendChild(
          groupButton(
            "reload",
            "Refresh",
            function () {
              post({ type: "reload" });
            },
            "Re-read hooks from the settings file",
          ),
        );
        row.appendChild(
          groupButton(
            "add",
            "New",
            function () {
              state.hookActionError = null;
              state.hookEditing = hookEditingFromEntry(null, true);
              render();
            },
            "Create a new hook",
            true,
          ),
        );
      };

      if (!eventGroups.length) {
        var emptyHookRow = el("div", "group-head");
        emptyHookRow.appendChild(el("span", "group-label", "Hooks 0"));
        addHookToolbar(emptyHookRow);
        list.appendChild(emptyHookRow);
        list.appendChild(
          el(
            "div",
            "empty",
            state.hooks.some(function (h) {
              return !h.plugin;
            })
              ? "No hooks match."
              : "No hooks configured at " + state.scope + " scope.",
          ),
        );
      }
      eventGroups.forEach(function (g) {
        var row = el("div", "group-head");
        row.appendChild(
          el("span", "group-label", g.key + " " + g.items.length),
        );
        if (!hookToolbarAdded) {
          hookToolbarAdded = true;
          addHookToolbar(row);
        }
        list.appendChild(row);
        g.items.forEach(function (h) {
          list.appendChild(renderHookCard(h));
        });
      });
      pluginGroups.forEach(function (g) {
        var row = el("div", "group-head");
        row.appendChild(
          el("span", "group-label", g.key + " (plugin) " + g.items.length),
        );
        list.appendChild(row);
        g.items.forEach(function (h) {
          list.appendChild(renderHookCard(h));
        });
      });

      app.appendChild(list);
      if (state.hookSavedName) {
        app.insertBefore(
          el("div", "save-ok", "Saved " + state.hookSavedName + " hook"),
          list,
        );
      }
      app.appendChild(
        renderNotes(
          [
            "This tab lists the selected tier's settings-file hooks plus read-only hooks from enabled plugins, grouped by plugin. Claude Code merges hook lists across User, Project and Local tiers; each settings handler is edited and deleted in the file that owns it.",
            "Hooks run in parallel when their event fires. Their input arrives as JSON on stdin, and exit code 2 blocks the action (for PreToolUse) with stderr shown to Claude.",
            "A handler inside a matcher group is one of possibly several; deleting it keeps its siblings. Hooks in a skill or subagent's frontmatter are not listed here.",
            "Claude Code reloads settings files and hooks when the config changes; a session that still holds the old hooks picks them up on restart. disableAllHooks in a settings file switches every hook off.",
          ],
          state.hookErrors,
        ),
      );
      list.scrollTop = state.hookSavedName ? 0 : prevScroll;
      return;
    }

    if (state.mode === "commands") {
      var shownC = state.commands.filter(function (c) {
        var hay = [c.name, c.invocation, c.description || "", c.argumentHint || ""]
          .join(" ")
          .toLowerCase();
        return !q || hay.indexOf(q) >= 0;
      });
      // Plugin commands belong to the plugin, not to the tier the selector
      // edits. They are listed in every scope, in their own group after the
      // tier's files, and are read-only.
      var tierShown = shownC.filter(function (c) {
        return !c.plugin;
      });
      var pluginGroups = [];
      shownC.forEach(function (c) {
        if (!c.plugin) {
          return;
        }
        var g = pluginGroups.filter(function (x) {
          return x.key === c.plugin;
        })[0];
        if (!g) {
          g = { key: c.plugin, items: [] };
          pluginGroups.push(g);
        }
        g.items.push(c);
      });
      pluginGroups.sort(function (a, b) {
        return a.key.localeCompare(b.key);
      });
      var cmdLabel =
        state.scope === "project" ? "Project commands" : "User commands";
      var cmdRow = el("div", "group-head");
      cmdRow.appendChild(
        el("span", "group-label", cmdLabel + " " + tierShown.length),
      );
      cmdRow.appendChild(el("span", "group-grow"));
      cmdRow.appendChild(
        groupButton(
          "reload",
          "Refresh",
          function () {
            post({ type: "reload" });
          },
          "Re-read commands from disk",
        ),
      );
      cmdRow.appendChild(
        groupButton(
          "add",
          "New",
          function () {
            state.commandActionError = null;
            state.commandEditing = commandEditingFromEntry(null, true);
            render();
          },
          "Create a new slash command",
          true,
        ),
      );
      list.appendChild(cmdRow);

      if (tierShown.length) {
        tierShown.forEach(function (c) {
          list.appendChild(renderCommandCard(c));
        });
      } else if (!shownC.length) {
        list.appendChild(
          el(
            "div",
            "empty",
            state.commands.length
              ? "No commands match."
              : "No commands in this directory yet.",
          ),
        );
      }
      pluginGroups.forEach(function (g) {
        var row = el("div", "group-head");
        row.appendChild(
          el("span", "group-label", g.key + " (plugin) " + g.items.length),
        );
        list.appendChild(row);
        g.items.forEach(function (c) {
          list.appendChild(renderCommandCard(c));
        });
      });

      app.appendChild(list);
      if (state.commandSavedName) {
        app.insertBefore(
          el("div", "save-ok", "Saved /" + state.commandSavedName),
          list,
        );
      }
      app.appendChild(
        renderNotes(
          [
            state.scope === "user"
              ? "User commands live in ~/.claude/commands and are available in every project."
              : "Project commands live in .claude/commands, are checked into the repository and are available to everyone who clones it.",
            "A command is a markdown file. Subdirectories become namespaces: commands/frontend/component.md is /frontend:component.",
            "Commands have been merged into skills: a skill with the same name wins. Skills are directories, so this tab only writes plain .md command files.",
            "Plugin commands are listed read-only under their plugin; edit or disable the plugin to change them.",
            "Claude Code rescans command files when the config changes; a running session that does not see a new command picks it up on restart.",
          ],
          state.commandErrors,
        ),
      );
      list.scrollTop = state.commandSavedName ? 0 : prevScroll;
      return;
    }

    // skills
    var shownS = state.skills.filter(function (s) {
      return !q || s.name.toLowerCase().indexOf(q) >= 0 ||
        (s.description || "").toLowerCase().indexOf(q) >= 0;
    });
    // Skills whose switches belong to another page get their own bucket and a
    // read-only card. Taking them out of the normal buckets keeps the origin
    // labels honest: "global" would suggest this tab owns them.
    var managedS = shownS.filter(function (s) {
      return s.managed === "computer-use" || s.managed === "browser-use";
    });
    shownS = shownS.filter(function (s) {
      return s.managed !== "computer-use" && s.managed !== "browser-use";
    });
    if (!shownS.length && !managedS.length) {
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
      // Reload on the first bucket only, mirroring the Subagents tab. There is no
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

    // The Computer Use bucket sits last, like the plugin buckets: it belongs
    // to neither settings scope, and the page that owns it is one click away.
    if (managedS.length) {
      // Split by owner so the group label names the page whose switch applies;
      // both are read-only here for the same reason.
      var owners = [
        { id: "computer-use", label: "Computer Use" },
        { id: "browser-use", label: "Browser Use" },
      ];
      owners.forEach(function (owner) {
        var items = managedS.filter(function (s) {
          return s.managed === owner.id;
        });
        if (!items.length) {
          return;
        }
        var ownerRow = el("div", "group-head");
        ownerRow.appendChild(
          el("span", "group-label", owner.label + " " + items.length),
        );
        ownerRow.appendChild(el("span", "group-grow"));
        if (!firstBucket) {
          firstBucket = true;
          ownerRow.appendChild(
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
        list.appendChild(ownerRow);
        items.forEach(function (s) {
          list.appendChild(renderManagedSkillCard(s));
        });
      });
    }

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

  // Cmd/Ctrl+F opens the search field without a trip through the toolbar.
  // Editors replace the header with Back, so it only applies to the lists.
  document.addEventListener("keydown", function (ev) {
    if (!(ev.ctrlKey || ev.metaKey) || (ev.key !== "f" && ev.key !== "F")) {
      return;
    }
    if (
      state.editing ||
      state.mcpEditing ||
      state.hookEditing ||
      state.commandEditing
    ) {
      return;
    }
    ev.preventDefault();
    // Wide headers already show the field; focus it instead of opening the
    // overlay, which would duplicate it.
    if (!state.searchInline && !state.searchOpen) {
      state.searchOpen = true;
      render();
    }
    var field = app.querySelector(".search");
    if (field) {
      field.focus();
      field.select();
    }
  });

  // Close the MCP tool list on anything that would leave it pointing at a
  // moved anchor: a click elsewhere, Escape, a scroll (the list scrolls under
  // it) or a resize.
  document.addEventListener("click", function (ev) {
    if (!toolsPop) {
      return;
    }
    var target = ev.target;
    if (
      target &&
      target.closest &&
      (target.closest(".tools-pop") || target.closest(".tool-chip"))
    ) {
      return;
    }
    closeToolsPopover();
  });
  document.addEventListener("keydown", function (ev) {
    if (ev.key === "Escape" && toolsPop) {
      ev.preventDefault();
      closeToolsPopover();
    }
  });
  document.addEventListener(
    "scroll",
    function (ev) {
      if (!toolsPop) {
        return;
      }
      // A long tool list scrolls inside the popover; that must not close it.
      var target = ev.target;
      if (target && target.closest && target.closest(".tools-pop")) {
        return;
      }
      closeToolsPopover();
    },
    true,
  );
  window.addEventListener("resize", function () {
    if (toolsPop) {
      closeToolsPopover();
    }
  });

  // Initial state arrives from the host.
  app.appendChild(el("div", "empty", "Loading…"));
})();
