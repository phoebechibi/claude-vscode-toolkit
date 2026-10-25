/* Claude Context Panel — plugins editor webview.
 *
 * A standalone panel with two tabs:
 *   Plugins      installed plugins, their enabledPlugins state and inventory
 *   Marketplace  the catalogues configured in known_marketplaces.json
 *
 * The panel manages the installed/on-off layer only. Install and Add
 * marketplace hand the CLI command to a terminal, so downloads, trust prompts
 * and cache writes stay in Claude Code itself.
 *
 * host -> webview : { type: "state", view, scope, scopes, installed,
 *                     marketplace, marketplaces, errors }
 *                   { type: "marketplaceDir", path }
 *                   { type: "marketplaceAdding", source }
 *                   { type: "pluginInstalling", spec }
 *                   { type: "error", message }
 * webview -> host : { type: "ready" | "reload" | "setView" | "setScope" |
 *                     "setPluginEnabled" | "installPlugin" |
 *                     "chooseMarketplaceDir" | "addMarketplace" }
 */
(function () {
  "use strict";

  var SCOPE_ICON = "scope";
  var SEARCH_ICON = "search";
  var PLUGIN_ICON = "plugin";
  var STORE_ICON = "store";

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
    modal: null, // { source: string }
    modalError: "",
    adding: false,
    flash: null,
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
      render();
      flashClear();
    } else if (msg.type === "marketplaceDir") {
      if (state.modal) {
        state.modal.source = msg.path || "";
        state.modalError = "";
        render();
      }
    } else if (msg.type === "marketplaceAdding") {
      state.modal = null;
      state.adding = false;
      state.modalError = "";
      state.flash =
        "Adding marketplace " + (msg.source || "") + " in a terminal — refresh when it finishes.";
      render();
      flashClear();
    } else if (msg.type === "pluginInstalling") {
      state.flash =
        "Installing " + msg.spec + " in a terminal — refresh when it finishes.";
      render();
      flashClear();
    } else if (msg.type === "error") {
      if (state.modal) {
        state.adding = false;
        state.modalError = msg.message;
      } else {
        state.errors = [msg.message];
      }
      render();
    }
  });

  function post(m) {
    api.postMessage(m);
  }

  function flashClear() {
    if (!state.flash) {
      return;
    }
    var text = state.flash;
    setTimeout(function () {
      if (state.flash === text) {
        state.flash = null;
        render();
      }
    }, 5000);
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
    store:
      '<path d="M3.5 7.5 5 3.5h10l1.5 4"/><path d="M3.5 7.5h13V16a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1Z"/><path d="M8 17v-4h4v4"/>',
    reload:
      '<path d="M17 6.5a7 7 0 1 0-5.6 8.4"/><path d="M17 3v4h-4"/>',
    add: '<path d="M10 4v12"/><path d="M4 10h12"/>',
    folder:
      '<path d="M2.5 6.5a1 1 0 0 1 1-1h3l1.5 1.5h8.5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1Z"/>',
    close: '<path d="m6 6 8 8"/><path d="m14 6-8 8"/>',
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
    var wrap = el("div", "scope");
    wrap.appendChild(iconWrap(SCOPE_ICON));
    var sel = document.createElement("select");
    sel.className = "scope-select";
    sel.title =
      "Claude Code tier to edit — Local (.claude/settings.local.json, private here) > Project (.claude/settings.json, shared) > User (all projects).";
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
    ["agents", "agent"],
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

  function pluginToggle(p) {
    var toggle = el("button", "toggle" + (p.enabled ? " on" : ""));
    toggle.title =
      (p.enabled ? "Enabled" : "Disabled") +
      (p.inherited ? " (no entry in this scope)" : " (set in this scope)") +
      " — click to " +
      (p.enabled ? "disable" : "enable") +
      " for " +
      state.scope +
      " scope (writes enabledPlugins to " +
      pluginSettingsFile() +
      ")";
    toggle.setAttribute("aria-pressed", p.enabled ? "true" : "false");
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

  function renderInstalledPlugin(p) {
    var card = el("div", "card" + (p.enabled ? "" : " off"));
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
    var scopeChip = el("span", "chip", p.installScope);
    scopeChip.title =
      "Installed at " +
      p.installScope +
      " scope" +
      (p.installPath ? " in " + p.installPath : "");
    title.appendChild(scopeChip);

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
    card.appendChild(controls);
    return card;
  }

  function renderMarketplacePlugin(p) {
    var card = el("div", "card");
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
      controls.appendChild(
        groupButton(
          null,
          "Install",
          function () {
            post({ type: "installPlugin", spec: p.spec, scope: state.scope });
          },
          "Runs claude plugin install " +
            p.spec +
            " --scope " +
            state.scope +
            " in a terminal",
          true,
        ),
      );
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
    modal.appendChild(input);

    modal.appendChild(
      el("p", "modal-hint", "Drag a file or folder here, or choose a directory."),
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
    var add = groupButton(
      "add",
      state.adding ? "Adding…" : "Add marketplace",
      function () {
        submitMarketplace();
      },
      "Add this marketplace through the Claude Code CLI",
      true,
    );
    add.disabled = state.adding;
    actions.appendChild(add);
    modal.appendChild(actions);

    backdrop.appendChild(modal);
    return backdrop;
  }

  function submitMarketplace() {
    if (!state.modal || state.adding) {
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

  // ---------- render ----------

  function render() {
    var prevScroll = state.listScroll || 0;
    var oldList = app.querySelector(".list");
    if (oldList) {
      prevScroll = oldList.scrollTop;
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
      list.appendChild(el("div", "save-ok", state.flash));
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
            "Project and Local installs belong to this project; a project-scoped install needs an explicit true in a settings file.",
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

      var emitted = false;
      groups.forEach(function (group) {
        if (!group.items.length) {
          return;
        }
        emitted = true;
        var row = el("div", "group-head");
        row.appendChild(el("span", "group-label", group.label + " " + group.items.length));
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
            "Catalogues come from the marketplaces in ~/.claude/plugins/known_marketplaces.json; refresh re-reads them from disk.",
            "Install and Add marketplace open a terminal and run the Claude Code CLI; reload this panel when they finish.",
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

    list.scrollTop = prevScroll;
  }

  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && state.modal) {
      closeModal();
    }
  });

  app.appendChild(el("div", "empty", "Loading…"));
})();
