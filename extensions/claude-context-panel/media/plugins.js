/* Claude Cockpit — plugins editor webview.
 *
 * A standalone panel with two tabs:
 *   Plugins      installed plugins, their enabledPlugins state and inventory
 *   Marketplace  the catalogues configured in known_marketplaces.json
 *
 * Clicking a plugin opens a detail page that lists what the plugin ships —
 * agents, skills, MCP servers, commands and hooks — grouped and read-only.
 *
 * The panel manages the installed/on-off layer only. Install, Update,
 * Uninstall, Add marketplace and Remove run the `claude plugin` CLI directly
 * and wait for its JSON result, so downloads, trust checks and cache writes
 * stay in Claude Code itself and errors come back to this panel.
 *
 * host -> webview : { type: "state", view, scope, scopes, installed,
 *                     marketplace, marketplaces, errors, installing,
 *                     updating, removing, addingMarketplace, addSource }
 *                   { type: "pluginDetails", spec, details, error? }
 *                   { type: "marketplaceDir", path }
 *                   { type: "operationDone" | "operationError", kind,
 *                     spec?, message }
 *                   { type: "pluginConfigSaved", spec, file, config }
 *                   { type: "pluginConfigError", spec, message }
 *                   { type: "error", message }
 * webview -> host : { type: "ready" | "reload" | "setView" | "setScope" |
 *                     "setPluginEnabled" | "installPlugin" | "updatePlugin" |
 *                     "uninstallPlugin" | "openPlugin" |
 *                     "savePluginConfig" |
 *                     "chooseMarketplaceDir" | "addMarketplace" }
 *
 * `updating` and `removing` hold `${scope}:${spec}` keys: the same spec can be
 * installed at two tiers, and acting on one must not lock the other's button.
 */
(function () {
  "use strict";

  var SCOPE_ICON = "scope";
  var SEARCH_ICON = "search";
  var PLUGIN_ICON = "plugin";
  var STORE_ICON = "store";
  var AGENT_ICON = "agent";
  var SKILL_ICON = "skill";
  var MCP_ICON = "mcp";
  var COMMAND_ICON = "command";
  var HOOK_ICON = "hook";

  var app = document.getElementById("app");
  var state = {
    view: "installed", // "installed" | "marketplace"
    scope: "user",
    scopes: [],
    installed: [],
    marketplace: [],
    marketplaces: [],
    errors: [],
    filter: "",
    marketFilter: "all",
    notesOpen: false,
    listScroll: 0,
    // Detail page: { spec, loading, details, error }, or null for the list.
    detail: null,
    detailScroll: 0,
    // Which surface the last render drew, so each one keeps its own scroll.
    renderedDetail: false,
    modal: null, // { source: string }
    modalError: "",
    adding: false,
    // CLI runs the host is waiting on; while these are set the matching
    // controls stay locked so the same command cannot be launched twice.
    installing: [],
    updating: [],
    removing: [],
    addingMarketplace: false,
    removingMarketplace: "",
    addSource: "",
    flash: null, // { text: string, tone: "ok" | "error" }
  };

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
      state.view = msg.view === "marketplace" ? "marketplace" : "installed";
      state.scope = msg.scope || "user";
      state.scopes = msg.scopes || [];
      state.installed = msg.installed || [];
      state.marketplace = msg.marketplace || [];
      state.marketplaces = msg.marketplaces || [];
      state.errors = msg.errors || [];
      state.installing = Array.isArray(msg.installing) ? msg.installing : [];
      state.updating = Array.isArray(msg.updating) ? msg.updating : [];
      state.removing = Array.isArray(msg.removing) ? msg.removing : [];
      state.addingMarketplace = !!msg.addingMarketplace;
      state.removingMarketplace = msg.removingMarketplace || "";
      state.addSource = msg.addSource || "";
      if (!state.addingMarketplace) {
        state.adding = false;
      }
      if (state.addingMarketplace && state.modal && !state.modal.source) {
        state.modal.source = state.addSource;
      }
      // Installing from a detail page makes the local manifest (and its
      // configuration section) reachable: re-read it so the page fills in
      // without the user having to go back and reopen it.
      if (
        state.detail &&
        state.detail.details &&
        !Array.isArray(state.detail.details.config) &&
        state.installed.some(function (p) {
          return p.spec === state.detail.spec;
        })
      ) {
        state.detail.details.config = [];
        post({ type: "openPlugin", spec: state.detail.spec });
      }
      render();
      flashClear();
    } else if (msg.type === "pluginDetails") {
      if (state.detail && state.detail.spec === msg.spec) {
        state.detail.loading = false;
        state.detail.details = msg.details || null;
        state.detail.error = msg.error || "";
        // Reseed the form from the new payload; anything typed before a
        // second payload (catalogue, then remote) is discarded with it.
        state.detail.configDraft = null;
        state.detail.configSaved = false;
        state.detail.configError = "";
        render();
      }
    } else if (msg.type === "pluginConfigSaved") {
      if (state.detail && state.detail.spec === msg.spec) {
        state.detail.configSaving = false;
        state.detail.configError = "";
        state.detail.configSaved = true;
        if (state.detail.details && msg.config) {
          state.detail.details.config = msg.config;
          state.detail.configDraft = null;
        }
        render();
      }
    } else if (msg.type === "pluginConfigError") {
      if (state.detail && state.detail.spec === msg.spec) {
        state.detail.configSaving = false;
        state.detail.configSaved = false;
        state.detail.configError = msg.message || "Could not save configuration.";
        render();
      }
    } else if (msg.type === "marketplaceDir") {
      if (state.modal) {
        state.modal.source = msg.path || "";
        state.modalError = "";
        render();
      }
    } else if (msg.type === "operationDone") {
      if (msg.kind === "marketplace") {
        state.modal = null;
        state.modalError = "";
        state.adding = false;
      }
      state.flash = { text: msg.message || "", tone: "ok" };
      render();
      flashClear();
    } else if (msg.type === "operationError") {
      if (msg.kind === "marketplace" && state.modal) {
        state.adding = false;
        state.modalError = msg.message || "";
      } else {
        state.flash = { text: msg.message || "", tone: "error" };
      }
      render();
      flashClear();
    } else if (msg.type === "error") {
      if (state.modal) {
        state.adding = false;
        state.modalError = msg.message;
      } else {
        state.flash = { text: msg.message || "", tone: "error" };
      }
      render();
      flashClear();
    }
  });

  function post(m) {
    api.postMessage(m);
  }

  function flashClear() {
    if (!state.flash) {
      return;
    }
    var flash = state.flash;
    setTimeout(function () {
      if (state.flash === flash) {
        state.flash = null;
        render();
      }
    }, 6000);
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

  var NS = "http://www.w3.org/2000/svg";
  var PATHS = {
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    scope:
      '<rect width="16" height="11" x="4" y="4" rx="2"/><path d="M8 19h8"/><path d="M12 15v4"/>',
    plugin:
      '<path d="M10 2.6 16.8 6v8L10 17.4 3.2 14V6Z"/><path d="M3.2 6 10 9.4 16.8 6"/><path d="M10 9.4v8"/>',
    agent:
      '<rect width="14" height="10" x="4" y="8" rx="3"/><circle cx="9" cy="13" r="0.8" fill="currentColor" stroke="none"/><circle cx="13" cy="13" r="0.8" fill="currentColor" stroke="none"/><path d="M11 8V4"/><circle cx="11" cy="3" r="1"/>',
    skill:
      '<path d="M11 3.5 12.2 8l4.5 1.2-4.5 1.2L11 15l-1.2-4.6L5.3 9.2 9.8 8z"/><path d="M17.5 15.5 18 17l1.5.5L18 18l-.5 1.5L17 18l-1.5-.5L17 17z"/>',
    mcp:
      '<path d="M8 6.5V2.5"/><path d="M12 6.5V2.5"/><path d="M6 6.5h8v4a4 4 0 0 1-4 4 4 4 0 0 1-4-4Z"/><path d="M10 14.5v3"/>',
    command:
      '<rect x="3" y="4" width="14" height="12" rx="2"/><path d="m6.5 8 2.5 2-2.5 2"/><path d="M11 12h3"/>',
    hook:
      '<path d="M11 2.5 4.5 11.5H9L8 17.5l7-9h-4.5z"/>',
    store:
      '<path d="M3.5 7.5 5 3.5h10l1.5 4"/><path d="M3.5 7.5h13V16a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1Z"/><path d="M8 17v-4h4v4"/>',
    reload:
      '<path d="M17 6.5a7 7 0 1 0-5.6 8.4"/><path d="M17 3v4h-4"/>',
    add: '<path d="M10 4v12"/><path d="M4 10h12"/>',
    folder:
      '<path d="M2.5 6.5a1 1 0 0 1 1-1h3l1.5 1.5h8.5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1Z"/>',
    close: '<path d="m6 6 8 8"/><path d="m14 6-8 8"/>',
    save: '<path d="M4 3.5h8.5L16 7v9.5a.5.5 0 0 1-.5.5h-11a.5.5 0 0 1-.5-.5Z"/><path d="M7 3.5v4h5v-4"/><path d="M7 17v-5h6v5"/>',
    info: '<circle cx="10" cy="10" r="7"/><path d="M10 9v4.5"/><path d="M10 6.6v.4"/>',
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
    var holder = document.createElementNS(NS, "svg");
    holder.innerHTML = PATHS[name] || "";
    while (holder.childNodes.length) {
      svg.appendChild(holder.childNodes[0]);
    }
    return svg;
  }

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

  function avatar(icon, dim) {
    var wrap = el("div", "avatar" + (dim ? " dim" : ""));
    wrap.appendChild(iconWrap(icon));
    return wrap;
  }

  function showError(message) {
    app.textContent = "";
    app.appendChild(el("div", "notice", "Error: " + message));
  }

  // ---------- notes ----------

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

  function renderScopeControl() {
    var opts = state.scopes.length
      ? state.scopes
      : [{ v: "user", t: "User", path: "" }];
    // Plugins are user-level: there is only one tier to show, so a
    // one-option dropdown would offer a choice that does not exist.
    if (opts.length < 2) {
      var only = opts[0];
      var fixed = el("span", "chip", only.t || "User");
      fixed.title =
        only.v === "user"
          ? "Locked to the user tier" +
            (only.path ? " (" + only.path + ")" : "") +
            " — applies to every project."
          : "This view has a single settings tier" +
            (only.path ? ": " + only.path : "") +
            ".";
      return fixed;
    }
    var wrap = el("div", "scope");
    wrap.appendChild(iconWrap(SCOPE_ICON));
    var sel = document.createElement("select");
    sel.className = "scope-select";
    sel.title =
      "Claude Code tier to edit — Local (.claude/settings.local.json, private here) > Project (.claude/settings.json, shared) > User (all projects).";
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
      post({ type: "setScope", scope: state.scope });
    });
    wrap.appendChild(sel);
    return wrap;
  }

  function renderTabs() {
    var group = el("div", "tabs");
    group.setAttribute("role", "tablist");
    [
      { v: "installed", t: "Plugins", icon: PLUGIN_ICON, count: state.installed.length },
      {
        v: "marketplace",
        t: "Marketplace",
        icon: STORE_ICON,
        count: state.marketplace.length,
      },
    ].forEach(function (tab) {
      var on = state.view === tab.v;
      var b = el("button", "tab" + (on ? " active" : ""));
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", on ? "true" : "false");
      b.appendChild(iconWrap(tab.icon));
      b.appendChild(el("span", "tab-label", tab.t));
      b.appendChild(el("span", "tab-count", tab.count));
      b.addEventListener("click", function () {
        if (state.view === tab.v) {
          return;
        }
        state.view = tab.v;
        state.listScroll = 0;
        post({ type: "setView", view: tab.v });
        render();
      });
      group.appendChild(b);
    });
    return group;
  }

  function renderHeader() {
    var header = el("header", "header");

    // The detail page has no scope/search/tab controls: they belong to the
    // list, and leaving them active would offer edits to a surface that is not
    // showing. Only a back affordance and the page label remain.
    if (state.detail) {
      var detailBar = el("div", "edit-bar");
      var back = el("button", "ghost", "← Back");
      back.type = "button";
      back.title = "Return to the plugin list";
      back.addEventListener("click", closePluginDetail);
      detailBar.appendChild(back);
      detailBar.appendChild(el("span", "detail-bar-title", "Plugin details"));
      header.appendChild(detailBar);
      return header;
    }

    var titleRow = el("div", "title-row");
    titleRow.appendChild(el("h1", "title", "Claude Plugins"));
    header.appendChild(titleRow);

    var bar = el("div", "toolbar");
    bar.appendChild(renderScopeControl());
    bar.appendChild(el("div", "divider"));
    bar.appendChild(renderTabs());
    bar.appendChild(el("div", "grow"));

    var search = el("div", "search-wrap");
    search.appendChild(iconWrap(SEARCH_ICON));
    var input = document.createElement("input");
    input.type = "text";
    input.className = "search";
    input.placeholder = "Search plugins...";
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

  // ---------- plugin rows ----------

  var COMPONENT_WORDS = [
    ["agents", "subagent"],
    ["skills", "skill"],
    ["commands", "command"],
    ["mcpServers", "MCP"],
    ["hooks", "hook"],
  ];

  function componentMeta(c) {
    if (!c) {
      return "";
    }
    var parts = [];
    COMPONENT_WORDS.forEach(function (pair) {
      var n = c[pair[0]] || 0;
      if (n) {
        parts.push(n + " " + pair[1] + (n === 1 ? "" : "s"));
      }
    });
    return parts.join(" · ");
  }

  function formatCount(n) {
    if (n >= 1000000) {
      return (n / 1000000).toFixed(1) + "M";
    }
    if (n >= 1000) {
      return (n / 1000).toFixed(1) + "K";
    }
    return String(n);
  }

  function pluginSettingsFile() {
    if (state.scope === "user") {
      return "~/.claude/settings.json";
    }
    return state.scope === "project"
      ? ".claude/settings.json"
      : ".claude/settings.local.json";
  }

  /** Open the detail page for a plugin and ask the host for its inventory. */
  function openPluginDetail(p) {
    var oldList = app.querySelector(".list");
    state.listScroll = oldList ? oldList.scrollTop : 0;
    state.detail = {
      spec: p.spec,
      loading: true,
      details: null,
      error: "",
      // Configuration form: seeded from the host's payload and edited in
      // place (no re-render on input, so the field keeps focus).
      configDraft: null,
      configSaving: false,
      configError: "",
      configSaved: false,
    };
    state.detailScroll = 0;
    post({ type: "openPlugin", spec: p.spec });
    render();
  }

  function closePluginDetail() {
    state.detail = null;
    render();
  }

  /** The plugin behind the open detail page, from the latest host state. */
  function detailPlugin() {
    if (!state.detail) {
      return null;
    }
    var spec = state.detail.spec;
    return (
      state.installed.filter(function (p) {
        return p.spec === spec;
      })[0] ||
      state.marketplace.filter(function (p) {
        return p.spec === spec;
      })[0] ||
      null
    );
  }

  function makeCardOpenable(card, p) {
    card.classList.add("clickable");
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    card.title = "Show what " + p.name + " ships";
    var open = function () {
      openPluginDetail(p);
    };
    card.addEventListener("click", function (ev) {
      // The toggle and Install button live inside the card; let them win.
      if (ev.target.closest(".controls")) {
        return;
      }
      open();
    });
    card.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        open();
      }
    });
  }

  function pluginToggle(p) {
    var toggle = el("button", "toggle" + (p.enabled ? " on" : ""));
    toggle.title = p.missing
      ? "The plugin's install directory is missing; reinstall or uninstall it."
      : (p.enabled ? "Enabled" : "Disabled") +
        (p.inherited ? " (no entry in this scope)" : " (set in this scope)") +
        " — click to " +
        (p.enabled ? "disable" : "enable") +
        " for " +
        state.scope +
        " scope (writes enabledPlugins to " +
        pluginSettingsFile() +
        ")";
    toggle.setAttribute("aria-pressed", p.enabled ? "true" : "false");
    if (p.missing) {
      toggle.disabled = true;
      return toggle;
    }
    toggle.addEventListener("click", function () {
      post({
        type: "setPluginEnabled",
        spec: p.spec,
        enabled: !p.enabled,
        scope: state.scope,
      });
    });
    return toggle;
  }

  /** The key the host uses for an in-flight action at one tier. */
  function pluginActionKey(p) {
    return p.installScope + ":" + p.spec;
  }

  /** "missing" chip for a stale registry record whose install directory is gone. */
  function missingChip() {
    var c = el("span", "chip warn", "files missing");
    c.title =
      "The registry record exists but its install directory is missing. Reinstall from the marketplace to repair it, or Uninstall to remove the stale record.";
    return c;
  }

  /** "→ v1.2.0" chip, paired with the installed version chip. */
  function updateChip(p) {
    if (!p.updateTo) {
      return null;
    }
    var c = el("span", "chip builtin", "→ v" + p.updateTo);
    c.title =
      "The " +
      p.marketplace +
      " marketplace offers " +
      p.updateTo +
      "; installed is " +
      (p.version || "unknown") +
      ".";
    return c;
  }

  /**
   * Update control, shown only when `updateTo` names a newer marketplace
   * version.
   *
   * The host re-checks the marketplace before running the CLI, so a stale
   * panel cannot start a pointless update. It locks the control by pushing
   * `updating` and clears that again when the dialog is cancelled.
   */
  function pluginUpdate(p) {
    if (!p.updateTo) {
      return null;
    }
    var key = pluginActionKey(p);
    var pending = state.updating.indexOf(key) >= 0;
    var title = pending
      ? "Updating " + p.spec + "…"
      : "Update " +
        p.spec +
        " from " +
        (p.version || "its current version") +
        " to " +
        p.updateTo +
        " (" +
        p.installScope +
        " scope)";
    var b = groupButton(
      "reload",
      pending ? "Updating…" : "Update",
      function () {
        if (pending) {
          return;
        }
        post({ type: "updatePlugin", spec: p.spec, scope: p.installScope });
      },
      title,
    );
    b.disabled = pending;
    if (pending) {
      b.setAttribute("aria-busy", "true");
      b.insertBefore(el("span", "spinner tiny"), b.firstChild);
    }
    return b;
  }

  /**
   * Uninstall control for an installed plugin.
   *
   * The confirmation lives in the host: a webview cannot show window.confirm
   * (VS Code's iframe sandbox omits allow-modals, so it returns false without
   * asking), which is why the button does not try to ask here. The host locks
   * the control by pushing `removing` and clears it again when the dialog is
   * cancelled, so no local guess can leave the button stuck.
   */
  function pluginUninstall(p, labeled) {
    var key = pluginActionKey(p);
    var pending = state.removing.indexOf(key) >= 0;
    var title = pending
      ? "Uninstalling " + p.spec + "…"
      : p.missing
        ? "Remove the stale " + p.spec + " record from " + p.installScope + " scope"
        : "Uninstall " + p.spec + " from " + p.installScope + " scope";
    var act = function () {
      if (pending) {
        return;
      }
      post({ type: "uninstallPlugin", spec: p.spec, scope: p.installScope });
    };
    if (labeled) {
      var b = groupButton(
        "close",
        pending ? "Uninstalling…" : "Uninstall",
        act,
        title,
      );
      b.disabled = pending;
      if (pending) {
        b.setAttribute("aria-busy", "true");
        b.insertBefore(el("span", "spinner tiny"), b.firstChild);
      }
      return b;
    }
    var icon = el("button", "icon-btn", "✕");
    icon.type = "button";
    icon.disabled = pending;
    icon.title = title;
    icon.addEventListener("click", act);
    return icon;
  }

  function renderInstalledPlugin(p) {
    var card = el("div", "card" + (p.enabled ? "" : " off"));
    makeCardOpenable(card, p);
    card.appendChild(avatar(PLUGIN_ICON, false));

    var body = el("div", "body");
    var title = el("div", "title-row");
    title.appendChild(el("span", "name", p.name));

    var market = el("span", "chip", p.marketplace);
    market.title = "Marketplace: " + p.marketplace;
    title.appendChild(market);
    if (p.version) {
      title.appendChild(el("span", "chip", "v" + p.version));
    }
    var available = updateChip(p);
    if (available) {
      title.appendChild(available);
    }
    var scopeChip = el("span", "chip", p.installScope);
    scopeChip.title =
      "Installed at " +
      p.installScope +
      " scope" +
      (p.installPath ? " in " + p.installPath : "");
    title.appendChild(scopeChip);
    if (p.missing) {
      title.appendChild(missingChip());
    }

    if (p.inherited) {
      var from = p.effectiveFrom || "default";
      var label =
        from === "default"
          ? p.enabled
            ? "default on"
            : "default off"
          : "from " + from + " settings";
      var inh = el("span", "chip inherited", label);
      inh.title =
        "No enabledPlugins entry in " +
        pluginSettingsFile() +
        "; the effective state comes from " +
        (from === "default"
          ? "Claude Code's default"
          : "the " + from + " settings file") +
        ".";
      title.appendChild(inh);
    }
    body.appendChild(title);
    body.appendChild(el("div", "desc clamp", p.description || "(no description)"));
    var meta = componentMeta(p.components);
    if (meta) {
      body.appendChild(el("div", "plugin-meta", meta));
    }
    card.appendChild(body);

    var controls = el("div", "controls");
    controls.appendChild(pluginToggle(p));
    var updateBtn = pluginUpdate(p);
    if (updateBtn) {
      controls.appendChild(updateBtn);
    }
    controls.appendChild(pluginUninstall(p, false));
    card.appendChild(controls);
    return card;
  }

  function installButton(p) {
    if (state.installing.indexOf(p.spec) >= 0) {
      var pending = groupButton(
        null,
        "Installing…",
        function () {},
        "Waiting for the Claude Code CLI; the panel updates when it finishes.",
        true,
      );
      pending.disabled = true;
      pending.classList.add("pending");
      pending.setAttribute("aria-busy", "true");
      var spinner = el("span", "spinner tiny");
      pending.insertBefore(spinner, pending.firstChild);
      return pending;
    }
    return groupButton(
      null,
      "Install",
      function () {
        post({ type: "installPlugin", spec: p.spec, scope: "user" });
      },
      "Runs claude plugin install " + p.spec + " --scope user",
      true,
    );
  }

  function renderMarketplacePlugin(p) {
    var card = el("div", "card");
    makeCardOpenable(card, p);
    card.appendChild(avatar(PLUGIN_ICON, !p.installed));

    var body = el("div", "body");
    var title = el("div", "title-row");
    title.appendChild(el("span", "name", p.name));

    var market = el("span", "chip", p.marketplace);
    market.title = "Marketplace: " + p.marketplace;
    title.appendChild(market);
    if (p.version) {
      title.appendChild(el("span", "chip", "v" + p.version));
    }
    if (p.category) {
      title.appendChild(el("span", "chip", p.category));
    }
    if (typeof p.installs === "number") {
      var installs = el("span", "chip", formatCount(p.installs) + " installs");
      installs.title = "Unique installs reported by the marketplace catalogue.";
      title.appendChild(installs);
    }
    if (p.installed) {
      title.appendChild(el("span", "chip builtin", "installed"));
    }
    body.appendChild(title);
    body.appendChild(el("div", "desc clamp", p.description || "(no description)"));
    var meta = componentMeta(p.components);
    if (meta) {
      body.appendChild(el("div", "plugin-meta", meta));
    }
    card.appendChild(body);

    var controls = el("div", "controls");
    if (!p.installed) {
      controls.appendChild(installButton(p));
    }
    card.appendChild(controls);
    return card;
  }

  function renderMarketFilters() {
    var row = el("div", "sub-tabs");
    var add = function (label, value, count) {
      var b = el("button", "sub-tab" + (state.marketFilter === value ? " active" : ""));
      b.type = "button";
      b.appendChild(el("span", null, label));
      b.appendChild(el("span", "sub-tab-count", count));
      b.addEventListener("click", function () {
        state.marketFilter = value;
        render();
      });
      row.appendChild(b);
    };
    add("All", "all", state.marketplace.length);
    state.marketplaces.forEach(function (m) {
      add(m.name, m.name, m.count);
    });
    return row;
  }

  // ---------- plugin detail ----------

  function chip(text, extra) {
    return el("span", "chip" + (extra ? " " + extra : ""), text);
  }

  function metaRow(dl, label, value, mono) {
    dl.appendChild(el("dt", null, label));
    var dd = el("dd");
    var v = el("span", mono ? "mono" : null, value);
    if (mono) {
      v.title = value;
    }
    dd.appendChild(v);
    dl.appendChild(dd);
  }

  function detailTitle(p) {
    if (p) {
      return p.name;
    }
    var spec = state.detail.spec;
    var at = spec.lastIndexOf("@");
    return at > 0 ? spec.slice(0, at) : spec;
  }

  function renderDetailHero(p, details) {
    var hero = el("div", "detail-hero");
    var head = el("div", "detail-hero-head");
    head.appendChild(avatar(PLUGIN_ICON, false));

    var body = el("div", "body");
    var title = el("div", "title-row");
    title.appendChild(el("span", "name", detailTitle(p)));

    if (p) {
      var market = chip(p.marketplace);
      market.title = "Marketplace: " + p.marketplace;
      title.appendChild(market);
      if (p.version) {
        title.appendChild(chip("v" + p.version));
      }
      var available = updateChip(p);
      if (available) {
        title.appendChild(available);
      }
    }

    var installed = !!(p && typeof p.enabled === "boolean");
    if (installed) {
      var scopeChip = chip(p.installScope);
      scopeChip.title =
        "Installed at " +
        p.installScope +
        " scope" +
        (p.installPath ? " in " + p.installPath : "");
      title.appendChild(scopeChip);
      if (p.missing) {
        title.appendChild(missingChip());
      }
      if (p.inherited) {
        var from = p.effectiveFrom || "default";
        var inh = chip(
          from === "default"
            ? p.enabled
              ? "default on"
              : "default off"
            : "from " + from + " settings",
          "inherited",
        );
        inh.title =
          "No enabledPlugins entry in " +
          pluginSettingsFile() +
          "; the effective state comes from " +
          (from === "default"
            ? "Claude Code's default"
            : "the " + from + " settings file") +
          ".";
        title.appendChild(inh);
      }
    } else if (p) {
      title.appendChild(chip(p.installed ? "installed" : "not installed", p.installed ? "builtin" : ""));
      if (p.category) {
        title.appendChild(chip(p.category));
      }
      if (typeof p.installs === "number") {
        var installs = chip(formatCount(p.installs) + " installs");
        installs.title = "Unique installs reported by the marketplace catalogue.";
        title.appendChild(installs);
      }
    }
    body.appendChild(title);
    body.appendChild(
      el("div", "desc", (p && p.description) || "(no description)"),
    );

    var dl = el("dl", "detail-meta");
    if (p) {
      metaRow(dl, "Marketplace", p.marketplace);
      if (p.version) {
        metaRow(dl, "Version", p.version);
      }
      if (installed) {
        metaRow(dl, "Install scope", p.installScope);
        metaRow(
          dl,
          "State",
          p.missing
            ? "files missing"
            : p.enabled
              ? "enabled"
              : "disabled",
        );
      } else {
        metaRow(dl, "State", p.installed ? "installed" : "not installed");
      }
    } else {
      metaRow(dl, "Spec", state.detail.spec);
    }
    var root = (details && details.root) || (installed ? p.installPath : "");
    if (details && details.fromRemote && details.remote) {
      metaRow(dl, "Source", details.remote, true);
    } else if (root) {
      metaRow(dl, "Path", root, true);
    }
    if (installed && p.missing) {
      metaRow(
        dl,
        "Install directory",
        "Missing from disk. Reinstall from the marketplace or uninstall the stale record.",
      );
    }
    body.appendChild(dl);

    if (installed) {
      var controls = el("div", "controls detail-controls");
      controls.appendChild(pluginToggle(p));
      var updateBtn = pluginUpdate(p);
      if (updateBtn) {
        controls.appendChild(updateBtn);
      }
      controls.appendChild(pluginUninstall(p, true));
      body.appendChild(controls);
    } else if (p && !p.installed) {
      var installControls = el("div", "controls detail-controls");
      installControls.appendChild(installButton(p));
      body.appendChild(installControls);
    }

    head.appendChild(body);
    hero.appendChild(head);
    return hero;
  }

  function componentRow(icon, titleNodes, description, lines, foot) {
    var card = el("div", "card component-row");
    card.appendChild(avatar(icon, true));
    var body = el("div", "body");
    var title = el("div", "title-row");
    titleNodes.forEach(function (n) {
      title.appendChild(n);
    });
    body.appendChild(title);
    if (description) {
      body.appendChild(el("div", "desc", description));
    }
    (lines || []).forEach(function (line) {
      var row = el("div", "component-line", line);
      row.title = line;
      body.appendChild(row);
    });
    if (foot) {
      var f = el("div", "component-file", foot);
      f.title = foot;
      body.appendChild(f);
    }
    card.appendChild(body);
    return card;
  }

  function renderDetailAgent(a, catalog) {
    var chips = [el("span", "name", a.name)];
    // Catalogue entries carry only the subagent's name, so the model/tools chips
    // would otherwise claim "inherit" and "all tools" without knowing either.
    if (a.model) {
      var model = chip(a.model, "readonly-chip");
      model.title = "Model from the subagent's frontmatter.";
      chips.push(model);
    } else if (!catalog) {
      chips.push(chip("inherit", "readonly-chip"));
    }
    if (a.tools) {
      var tools = chip(a.tools.length + " tools");
      tools.title = a.tools.join(", ");
      chips.push(tools);
    } else if (!catalog) {
      chips.push(chip("all tools"));
    }
    return componentRow(AGENT_ICON, chips, a.description, [], a.file);
  }

  function renderDetailSkill(s) {
    return componentRow(
      SKILL_ICON,
      [el("span", "name", s.name)],
      s.description,
      [],
      s.dir,
    );
  }

  function renderDetailCommand(c) {
    var chips = [el("span", "name", "/" + c.name)];
    if (c.argumentHint) {
      chips.push(chip(c.argumentHint));
    }
    return componentRow(COMMAND_ICON, chips, c.description, [], c.file);
  }

  function renderDetailMcp(m) {
    var chips = [el("span", "name", m.name)];
    if (m.type) {
      chips.push(chip(m.type));
    }
    return componentRow(
      MCP_ICON,
      chips,
      "",
      m.target ? [m.target] : [],
      "",
    );
  }

  function renderDetailHook(h) {
    var chips = [el("span", "name", h.event)];
    if (h.matcher) {
      var matcher = chip("matcher: " + h.matcher);
      matcher.title = "Tool/prompt matcher";
      chips.push(matcher);
    }
    return componentRow(HOOK_ICON, chips, "", h.commands, "");
  }

  function renderDetailGroup(label, icon, items, renderItem) {
    var group = el("div", "detail-group");
    var head = el("div", "group-head");
    head.appendChild(iconWrap(icon));
    head.appendChild(el("span", "group-label", label + " " + items.length));
    group.appendChild(head);
    items.forEach(function (item) {
      group.appendChild(renderItem(item));
    });
    return group;
  }

  function renderDetailContent() {
    var p = detailPlugin();
    var d = state.detail;
    var wrap = el("div", "detail-wrap");
    wrap.appendChild(renderDetailHero(p, d.details));

    if (d.loading) {
      wrap.appendChild(el("div", "empty", "Loading components…"));
      return wrap;
    }
    if (d.error) {
      wrap.appendChild(el("div", "notice", d.error));
    }
    if (!d.details) {
      return wrap;
    }

    var catalog = !!d.details.fromCatalog;
    if (catalog) {
      wrap.appendChild(
        el(
          "div",
          "detail-note",
          d.details.fetchingRemote
            ? "Fetching component descriptions from the plugin's repository…"
            : "This plugin is not installed. Component names come from the marketplace catalogue; install it to see descriptions and file paths.",
        ),
      );
    } else if (d.details.partial) {
      wrap.appendChild(
        el(
          "div",
          "detail-note",
          "Some component files could not be fetched from the plugin's repository; entries without a description are catalogue names only.",
        ),
      );
    }

    // The user-facing order requested for this page: Subagents, Skills, MCP,
    // Commands, Hooks.
    var groups = [
      {
        label: "Subagents",
        icon: AGENT_ICON,
        items: d.details.agents || [],
        render: renderDetailAgent,
      },
      {
        label: "Skills",
        icon: SKILL_ICON,
        items: d.details.skills || [],
        render: renderDetailSkill,
      },
      {
        label: "MCP servers",
        icon: MCP_ICON,
        items: d.details.mcpServers || [],
        render: renderDetailMcp,
      },
      {
        label: "Commands",
        icon: COMMAND_ICON,
        items: d.details.commands || [],
        render: renderDetailCommand,
      },
      {
        label: "Hooks",
        icon: HOOK_ICON,
        items: d.details.hooks || [],
        render: renderDetailHook,
      },
    ];
    var total = 0;
    groups.forEach(function (g) {
      total += g.items.length;
      if (!g.items.length) {
        return;
      }
      wrap.appendChild(
        renderDetailGroup(g.label, g.icon, g.items, function (item) {
          return g.render(item, catalog);
        }),
      );
    });
    if (!total) {
      wrap.appendChild(
        el(
          "div",
          "empty",
          "No subagents, skills, MCP servers, commands or hooks found in this plugin.",
        ),
      );
    }
    // Declared options are editable only for an installed plugin; the host
    // sends the schema with the values that apply at the selected tier.
    var fields = d.details.config || [];
    if (fields.length && p && typeof p.enabled === "boolean") {
      wrap.appendChild(renderDetailConfig(fields));
    }
    return wrap;
  }

  // ---------- plugin configuration ----------

  function scopeLabel(scope) {
    if (scope === "project") {
      return "Project";
    }
    if (scope === "local") {
      return "Local";
    }
    if (scope === "secure") {
      return "Secure";
    }
    if (scope === "default") {
      return "Default";
    }
    return "User";
  }

  function configFields() {
    return (
      (state.detail && state.detail.details && state.detail.details.config) || []
    );
  }

  /** Editable values, seeded once per payload. Booleans stay booleans because
   *  the checkbox reads them directly; everything else is a string. */
  function configDraft() {
    if (!state.detail.configDraft) {
      var draft = {};
      configFields().forEach(function (f) {
        if (f.sensitive) {
          return;
        }
        if (f.value !== undefined) {
          draft[f.key] =
            f.type === "boolean" ? f.value === true : String(f.value);
        } else if (f.default !== undefined) {
          draft[f.key] =
            f.type === "boolean" ? f.default === true : String(f.default);
        } else {
          draft[f.key] = f.type === "boolean" ? false : "";
        }
      });
      state.detail.configDraft = draft;
    }
    return state.detail.configDraft;
  }

  function configTouched() {
    if (!state.detail) {
      return;
    }
    state.detail.configSaved = false;
    // Drop the previous "Saved." in place: a re-render here would steal focus
    // from the field being typed into.
    var status = app.querySelector(".config-status.ok");
    if (status) {
      status.remove();
    }
  }

  function configValues() {
    var draft = configDraft();
    var out = {};
    configFields().forEach(function (f) {
      if (f.sensitive) {
        return;
      }
      var v = draft[f.key];
      out[f.key] =
        f.type === "boolean"
          ? v === true
          : String(v === undefined || v === null ? "" : v);
    });
    return out;
  }

  function saveDetailConfig() {
    if (!state.detail || state.detail.configSaving) {
      return;
    }
    state.detail.configSaving = true;
    state.detail.configSaved = false;
    state.detail.configError = "";
    post({
      type: "savePluginConfig",
      spec: state.detail.spec,
      values: configValues(),
    });
    render();
  }

  function renderConfigField(f) {
    var row = el("div", "config-field");
    var label = el("div", "config-label");
    label.appendChild(el("span", "config-name", f.title || f.key));

    var from = f.sensitive ? "secure" : f.from;
    var tag = el("span", "chip config-scope", scopeLabel(from));
    tag.title = f.sensitive
      ? "Stored in the OS keychain by Claude Code; change it with /config."
      : from === "default"
        ? "No stored value, so the plugin's default applies. Saving writes to ~/.claude/settings.json."
        : "Stored in ~/.claude/settings.json.";
    label.appendChild(tag);
    row.appendChild(label);

    if (f.description) {
      row.appendChild(el("div", "config-desc", f.description));
    }

    var draft = configDraft();
    var control;
    if (f.sensitive) {
      control = document.createElement("input");
      control.type = "text";
      control.className = "config-input";
      control.disabled = true;
      control.placeholder = "Stored securely — change it with /config";
    } else if (f.type === "boolean") {
      control = el("label", "config-check");
      var box = document.createElement("input");
      box.type = "checkbox";
      box.checked = draft[f.key] === true;
      var boxText = el("span", null, box.checked ? "On" : "Off");
      box.addEventListener("change", function () {
        draft[f.key] = box.checked;
        boxText.textContent = box.checked ? "On" : "Off";
        configTouched();
      });
      control.appendChild(box);
      control.appendChild(boxText);
    } else if (f.type === "choice" && f.options && f.options.length) {
      control = document.createElement("select");
      control.className = "config-input";
      var current = String(draft[f.key] === undefined ? "" : draft[f.key]);
      if (!f.required && f.options.indexOf(current) < 0) {
        var unset = document.createElement("option");
        unset.value = "";
        unset.textContent = f.default !== undefined
          ? "Default (" + f.default + ")"
          : "Not set";
        control.appendChild(unset);
      }
      f.options.forEach(function (opt) {
        var o = document.createElement("option");
        o.value = opt;
        o.textContent = opt;
        if (opt === current) {
          o.selected = true;
        }
        control.appendChild(o);
      });
      control.addEventListener("change", function () {
        draft[f.key] = control.value;
        configTouched();
      });
    } else {
      control = document.createElement("input");
      control.type = f.type === "number" ? "number" : "text";
      control.className = "config-input";
      control.value =
        draft[f.key] === undefined || draft[f.key] === null
          ? ""
          : String(draft[f.key]);
      if (f.default !== undefined && f.default !== "") {
        control.placeholder = "Default: " + f.default;
      }
      control.addEventListener("input", function () {
        draft[f.key] = control.value;
        configTouched();
      });
    }
    row.appendChild(control);
    return row;
  }

  function renderDetailConfig(fields) {
    var card = el("div", "config-card");
    card.appendChild(el("h2", "config-title", "Configuration"));
    card.appendChild(
      el(
        "div",
        "config-hint",
        "Plugin options live in ~/.claude/settings.json and apply to every project; changes take effect in a new session.",
      ),
    );

    var grid = el("div", "config-grid");
    fields.forEach(function (f) {
      grid.appendChild(renderConfigField(f));
    });
    card.appendChild(grid);

    var actions = el("div", "config-actions");
    if (state.detail.configError) {
      actions.appendChild(
        el("span", "config-status err", state.detail.configError),
      );
    } else if (state.detail.configSaved) {
      actions.appendChild(el("span", "config-status ok", "Saved."));
    }
    var save = groupButton(
      "save",
      state.detail.configSaving ? "Saving…" : "Save configuration",
      saveDetailConfig,
      "Write these values to ~/.claude/settings.json",
      true,
    );
    save.disabled = state.detail.configSaving;
    save.classList.toggle("pending", state.detail.configSaving);
    if (state.detail.configSaving) {
      save.setAttribute("aria-busy", "true");
      save.insertBefore(el("span", "spinner tiny"), save.firstChild);
    }
    actions.appendChild(save);
    card.appendChild(actions);
    return card;
  }

  // ---------- modal ----------

  function openModal() {
    state.modal = { source: "" };
    state.modalError = "";
    state.adding = false;
    render();
    var input = app.querySelector(".modal-input");
    if (input) {
      input.focus();
    }
  }

  function closeModal() {
    state.modal = null;
    state.modalError = "";
    state.adding = false;
    render();
  }

  /** Best-effort drop support; Choose directory is the reliable path. */
  function acceptDrop(event) {
    event.preventDefault();
    var uri = "";
    try {
      uri =
        event.dataTransfer.getData("text/uri-list") ||
        event.dataTransfer.getData("text/plain") ||
        "";
    } catch (e) {
      uri = "";
    }
    if (!uri && event.dataTransfer.files && event.dataTransfer.files.length) {
      var file = event.dataTransfer.files[0];
      if (file && file.path) {
        uri = file.path;
      }
    }
    // A uri-list may contain several entries, one per line; take the first.
    uri = String(uri || "")
      .split(/\r?\n/)
      .filter(Boolean)[0] || "";
    if (uri && state.modal) {
      state.modal.source = uri.replace(/^file:\/\//, "");
      state.modalError = "";
      render();
    }
  }

  function renderModal() {
    if (!state.modal) {
      return null;
    }
    var backdrop = el("div", "modal-backdrop");
    backdrop.addEventListener("dragover", function (e) {
      e.preventDefault();
      backdrop.classList.add("dragging");
    });
    backdrop.addEventListener("dragleave", function () {
      backdrop.classList.remove("dragging");
    });
    backdrop.addEventListener("drop", function (e) {
      backdrop.classList.remove("dragging");
      acceptDrop(e);
    });
    backdrop.addEventListener("click", function (e) {
      if (e.target === backdrop) {
        closeModal();
      }
    });

    var modal = el("div", "modal");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-labelledby", "add-marketplace-title");

    var head = el("div", "modal-head");
    var heading = el("h2", "modal-title", "Add marketplace");
    heading.id = "add-marketplace-title";
    head.appendChild(heading);
    var close = el("button", "modal-close");
    close.type = "button";
    close.title = "Close";
    close.setAttribute("aria-label", "Close");
    close.appendChild(iconWrap("close"));
    close.addEventListener("click", closeModal);
    head.appendChild(close);
    modal.appendChild(head);

    var input = document.createElement("input");
    input.type = "text";
    input.className = "modal-input";
    input.placeholder = "GitHub repo, git URL, file, or directory";
    input.value = state.modal.source;
    input.addEventListener("input", function () {
      state.modal.source = input.value;
      state.modalError = "";
    });
    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        submitMarketplace();
      }
    });
    input.disabled = state.adding || state.addingMarketplace;
    modal.appendChild(input);

    modal.appendChild(
      el(
        "p",
        "modal-hint",
        state.addingMarketplace
          ? "Adding with the Claude Code CLI — waiting for it to finish."
          : "Drag a file or folder here, or choose a directory.",
      ),
    );

    if (state.modalError) {
      modal.appendChild(el("div", "modal-error", state.modalError));
    }

    var actions = el("div", "modal-actions");
    actions.appendChild(
      groupButton(
        "folder",
        "Choose directory",
        function () {
          post({ type: "chooseMarketplaceDir" });
        },
        "Choose a local marketplace directory or file",
      ),
    );
    var busy = state.adding || state.addingMarketplace;
    var add = groupButton(
      "add",
      busy ? "Adding…" : "Add marketplace",
      function () {
        submitMarketplace();
      },
      "Add this marketplace through the Claude Code CLI",
      true,
    );
    add.disabled = busy;
    add.classList.toggle("pending", busy);
    if (busy) {
      add.setAttribute("aria-busy", "true");
      add.insertBefore(el("span", "spinner tiny"), add.firstChild);
    }
    actions.appendChild(add);
    modal.appendChild(actions);

    backdrop.appendChild(modal);
    return backdrop;
  }

  function submitMarketplace() {
    if (!state.modal || state.adding || state.addingMarketplace) {
      return;
    }
    var source = state.modal.source.trim();
    if (!source) {
      state.modalError = "Enter a GitHub repo, git URL, file, or directory.";
      render();
      return;
    }
    state.adding = true;
    state.modalError = "";
    post({ type: "addMarketplace", source: source });
    render();
  }

  /**
   * Persistent, non-dismissable banner while the CLI runs.
   *
   * The transient flash below reports outcomes; this one explains why the
   * Install / Add controls are locked, so the wait is visible while the CLI
   * runs.
   */
  function renderPendingBanner() {
    var label;
    if (state.updating.length) {
      var updatingSpecs = state.updating.map(function (key) {
        return key.slice(key.indexOf(":") + 1);
      });
      label =
        "Updating " +
        (updatingSpecs.length === 1
          ? updatingSpecs[0]
          : updatingSpecs.length + " plugins") +
        "…";
    } else if (state.removing.length) {
      var specs = state.removing.map(function (key) {
        return key.slice(key.indexOf(":") + 1);
      });
      label =
        "Uninstalling " +
        (specs.length === 1 ? specs[0] : specs.length + " plugins") +
        "…";
    } else if (state.installing.length && state.addingMarketplace) {
      label =
        "Installing " +
        state.installing.join(", ") +
        " and adding a marketplace…";
    } else if (state.installing.length) {
      label =
        "Installing " +
        (state.installing.length === 1
          ? state.installing[0]
          : state.installing.length + " plugins") +
        "…";
    } else {
      label = "Adding marketplace " + (state.addSource || "") + "…";
    }
    var banner = el("div", "save-pending");
    banner.setAttribute("role", "status");
    banner.setAttribute("aria-live", "polite");
    banner.appendChild(el("span", "spinner"));
    banner.appendChild(el("span", null, label));
    banner.appendChild(
      el("span", "save-pending-hint", "Waiting for the Claude Code CLI; this updates when it finishes."),
    );
    return banner;
  }

  // ---------- render ----------

  function render() {
    var oldList = app.querySelector(".list");
    var prevScroll = oldList
      ? oldList.scrollTop
      : state.renderedDetail
        ? state.detailScroll
        : state.listScroll;
    // Each surface keeps its own position: closing a detail page must return
    // the list to where it was, not reuse the detail's scroll offset.
    if (state.renderedDetail) {
      state.detailScroll = prevScroll;
    } else {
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
          /* selection is not supported everywhere */
        }
      }
    }

    var list = el("div", "list");
    var q = state.filter.trim().toLowerCase();
    var byName = function (a, b) {
      return a.name.localeCompare(b.name);
    };

    if (state.flash) {
      list.appendChild(
        el(
          "div",
          state.flash.tone === "error" ? "save-error" : "save-ok",
          state.flash.text,
        ),
      );
    }
    if (
      state.installing.length ||
      state.addingMarketplace ||
      state.updating.length ||
      state.removing.length
    ) {
      list.appendChild(renderPendingBanner());
    }

    if (state.detail) {
      list.appendChild(renderDetailContent());
      app.appendChild(list);
      app.appendChild(
        renderNotes(
          [
            "Components are read from the plugin's own files and shown read-only here; edit or disable the plugin to change them.",
            "Paths are relative to the plugin's root directory.",
          ],
          [],
        ),
      );
      state.renderedDetail = true;
      list.scrollTop = state.detailScroll;
      return;
    }

    if (state.view === "installed") {
      var shownInstalled = state.installed.filter(function (p) {
        var hay = [p.name, p.spec, p.marketplace, p.description || ""]
          .join(" ")
          .toLowerCase();
        return !q || hay.indexOf(q) >= 0;
      });

      var head = el("div", "group-head");
      head.appendChild(
        el("span", "group-label", "Installed " + state.installed.length),
      );
      head.appendChild(el("span", "group-grow"));
      head.appendChild(
        groupButton(
          "reload",
          "Refresh",
          function () {
            post({ type: "reload" });
          },
          "Re-read installed plugins from disk",
        ),
      );
      head.appendChild(
        groupButton(
          STORE_ICON,
          "Browse marketplace",
          function () {
            state.view = "marketplace";
            state.marketFilter = "all";
            post({ type: "setView", view: "marketplace" });
            render();
          },
          "Show the marketplace catalogues",
        ),
      );
      list.appendChild(head);

      if (!shownInstalled.length) {
        list.appendChild(
          el(
            "div",
            "empty",
            state.installed.length ? "No plugins match." : "No plugins installed.",
          ),
        );
      }
      shownInstalled
        .slice()
        .sort(byName)
        .forEach(function (p) {
          list.appendChild(renderInstalledPlugin(p));
        });

      app.appendChild(list);
      app.appendChild(
        renderNotes(
          [
            "On/off writes enabledPlugins to " +
              pluginSettingsFile() +
              "; changes apply when a new session starts.",
            "Tiers are Claude Code's own, most specific first: Local (.claude/settings.local.json, private here) > Project (.claude/settings.json, shared) > User (all projects).",
            "Project and Local installs belong to this project only; another project's copy is never listed here.",
            "Marketplace installs and adds always target the user tier (--scope user), so they apply to every project.",
            "Components listed here come from the plugin's own files; edit them in the plugin, not in this panel.",
          ],
          state.errors,
        ),
      );
    } else {
      if (
        state.marketFilter !== "all" &&
        !state.marketplaces.some(function (m) {
          return m.name === state.marketFilter;
        })
      ) {
        state.marketFilter = "all";
      }
      var shownMarket = state.marketplace.filter(function (p) {
        return (
          (state.marketFilter === "all" || p.marketplace === state.marketFilter) &&
          (!q ||
            [p.name, p.spec, p.marketplace, p.category || "", p.description || ""]
              .join(" ")
              .toLowerCase()
              .indexOf(q) >= 0)
        );
      });

      var marketHead = el("div", "group-head");
      marketHead.appendChild(
        el("span", "group-label", "Marketplace " + state.marketplace.length),
      );
      marketHead.appendChild(el("span", "group-grow"));
      marketHead.appendChild(
        groupButton(
          "reload",
          "Refresh",
          function () {
            post({ type: "reload" });
          },
          "Re-read marketplaces from disk",
        ),
      );
      marketHead.appendChild(
        groupButton(
          "add",
          "Add marketplace",
          openModal,
          "Add a marketplace from a GitHub repo, git URL, or directory",
          true,
        ),
      );
      list.appendChild(marketHead);
      list.appendChild(renderMarketFilters());

      var groups = state.marketplaces.map(function (m) {
        return { key: m.name, label: m.name, items: [] };
      });
      shownMarket.forEach(function (p) {
        var group = groups.filter(function (g) {
          return g.key === p.marketplace;
        })[0];
        if (!group) {
          group = { key: p.marketplace, label: p.marketplace, items: [] };
          groups.push(group);
        }
        group.items.push(p);
      });

      // With no filter active, a marketplace with no readable plugins still
      // gets a group: that header is where its Remove button lives, and a
      // stale registration is exactly the case with nothing to list.
      var filtering = state.marketFilter !== "all" || !!q;
      var emitted = false;
      groups.forEach(function (group) {
        if (!group.items.length && filtering) {
          return;
        }
        emitted = true;
        var row = el("div", "group-head");
        row.appendChild(el("span", "group-label", group.label + " " + group.items.length));
        row.appendChild(el("span", "group-grow"));
        if (state.removingMarketplace === group.key) {
          var removing = groupButton(
            "close",
            "Removing…",
            function () {},
            "Waiting for the Claude Code CLI.",
          );
          removing.disabled = true;
          removing.classList.add("pending");
          removing.setAttribute("aria-busy", "true");
          row.appendChild(removing);
        } else {
          row.appendChild(
            groupButton(
              "close",
              "Remove",
              function () {
                post({ type: "removeMarketplace", name: group.key });
              },
              "Runs claude plugin marketplace remove " + group.key,
            ),
          );
        }
        list.appendChild(row);
        group.items
          .slice()
          .sort(byName)
          .forEach(function (p) {
            list.appendChild(renderMarketplacePlugin(p));
          });
      });
      if (!emitted) {
        list.appendChild(
          el(
            "div",
            "empty",
            state.marketplace.length
              ? "No plugins match."
              : "No marketplace plugins found.",
          ),
        );
      }

      app.appendChild(list);
      app.appendChild(
        renderNotes(
          [
            "This tab is locked to the user tier: Install and Add marketplace run with --scope user, so they apply to every project.",
            "Marketplace registrations live in ~/.claude/plugins/known_marketplaces.json and are shared by every project; deleting a project's settings file does not unregister one. Remove runs the CLI's removal across all settings scopes.",
            "Catalogues come from those registrations; refresh re-reads them from disk.",
            "Install, Update, Uninstall, Add marketplace and Remove run the Claude Code CLI directly; their buttons stay locked until it finishes and errors are reported here.",
            "Only install or add marketplaces you trust: their code can run with your permissions.",
          ],
          state.errors,
        ),
      );
    }

    var modal = renderModal();
    if (modal) {
      app.appendChild(modal);
    }

    state.renderedDetail = false;
    list.scrollTop = prevScroll;
  }

  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") {
      return;
    }
    if (state.modal) {
      closeModal();
    } else if (state.detail) {
      closePluginDetail();
    }
  });

  app.appendChild(el("div", "empty", "Loading…"));
})();
