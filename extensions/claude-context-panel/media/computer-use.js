/* Claude Cockpit — Computer Use settings page.
 *
 * Three facts, each read from the tool itself: the CLI on disk, its grant
 * report, and the skill Claude Code loads.
 *
 * The skill gets no card of its own — the top toggle writes it, and every
 * state it can be in already changes that toggle's description.
 *
 * host -> webview : { type: "state", platform, cli, skill, permissions,
 *                     latest, pending, busy, flash }
 *                   { type: "stateError", message }
 * webview -> host : { type: "ready" | "refresh" | "activate" | "deactivate" |
 *                     "installCli" | "checkUpdate" | "updateCli" |
 *                     "openPrivacySettings" | "openPermissionGuide" |
 *                     "openDocs" }
 *
 * The page never infers "enabled" from a pill: `skill.enabled` is the override
 * Claude Code obeys, and the host owns every write.
 */
(function () {
  "use strict";

  var app = document.getElementById("app");
  var state = {
    platform: "",
    cli: null, // { path, version }
    skill: null, // { present, claudeLinked, enabled, target, shared, broken }
    permissions: {
      accessibility: null,
      screenRecording: null,
      automation: null,
      error: "",
    },
    latest: null, // { version, error } — newest npm release, once checked
    pending: { agentDesktopSkill: false },
    busy: null,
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
      state.platform = msg.platform || "";
      state.cli = msg.cli || null;
      state.skill = msg.skill || null;
      state.permissions = msg.permissions || state.permissions;
      state.latest = msg.latest || null;
      state.pending = msg.pending || { agentDesktopSkill: false };
      state.busy = msg.busy || null;
      state.flash = msg.flash || null;
      render();
    } else if (msg.type === "stateError") {
      app.textContent = "";
      app.appendChild(el("div", "notice", "Error: " + (msg.message || "")));
    }
  });

  function post(m) {
    api.postMessage(m);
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

  // ---------- controls ----------

  /** A card row: text on the left, one control on the right. */
  function row(title, desc, control, extraClass) {
    var r = el("div", "row" + (extraClass ? " " + extraClass : ""));
    var text = el("div", "row-text");
    text.appendChild(el("div", "row-title", title));
    if (desc) {
      text.appendChild(el("div", "row-desc", desc));
    }
    r.appendChild(text);
    if (control) {
      r.appendChild(control);
    }
    return r;
  }

  function pill(text, tone, onClick, title) {
    var tag = onClick ? "button" : "span";
    var p = el(tag, "pill " + (tone || ""));
    if (onClick) {
      p.type = "button";
      p.addEventListener("click", onClick);
    }
    if (title) {
      p.title = title;
    }
    p.appendChild(el("span", "dot"));
    p.appendChild(el("span", null, text));
    return p;
  }

  function button(label, onClick, opts) {
    var b = el("button", "btn" + (opts && opts.primary ? " primary" : ""));
    b.type = "button";
    b.textContent = label;
    if (opts && opts.title) {
      b.title = opts.title;
    }
    b.disabled = !!(opts && opts.disabled) || !!state.busy;
    b.addEventListener("click", onClick);
    return b;
  }

  function link(label, onClick, title) {
    var b = el("button", "link");
    b.type = "button";
    b.textContent = label;
    if (title) {
      b.title = title;
    }
    b.addEventListener("click", onClick);
    return b;
  }

  function toggle(on, disabled, title) {
    var b = el("button", "switch" + (on ? " on" : ""));
    b.type = "button";
    b.setAttribute("role", "switch");
    b.setAttribute("aria-checked", on ? "true" : "false");
    b.setAttribute("aria-label", title || "Enable Computer Use");
    if (title) {
      b.title = title;
    }
    b.disabled = !!disabled || !!state.busy;
    b.addEventListener("click", function () {
      if (b.disabled) {
        return;
      }
      post({ type: on ? "deactivate" : "activate" });
    });
    return b;
  }

  function skillOn() {
    return !!(
      state.skill &&
      state.skill.present &&
      state.skill.enabled &&
      state.skill.claudeLinked
    );
  }

  function installed() {
    return !!state.cli;
  }

  // ---------- sections ----------

  function enableSection() {
    var card = el("section", "card");
    var busy = state.busy === "activate" || state.busy === "deactivate";
    var s = state.skill || { present: false, enabled: true, claudeLinked: false, broken: false };
    var pending = state.pending.agentDesktopSkill;
    var desc;
    if (!installed()) {
      desc = "Install the CLI first.";
    } else if (busy) {
      desc = state.busy === "activate" ? "Enabling…" : "Disabling…";
    } else if (pending) {
      desc = "Installing the skill — press Refresh when it finishes.";
    } else if (!s.present) {
      desc = "On installs the agent-desktop skill for new sessions.";
    } else if (s.broken) {
      desc = "Skill link is broken — reinstall the skill.";
    } else if (!s.claudeLinked) {
      desc = "Installed for other agents, not linked into Claude Code.";
    } else if (s.enabled) {
      desc = "On — new sessions load the agent-desktop skill.";
    } else {
      desc = "Off for Claude Code.";
    }
    card.appendChild(
      row(
        "Enable Computer Use",
        desc,
        toggle(skillOn(), !installed() || busy, "Enable Computer Use"),
      ),
    );
    return card;
  }

  /** True when the npm `latest` version is newer than what is installed. */
  function updateAvailable() {
    if (!state.latest || !state.latest.version || !state.cli || !state.cli.version) {
      return false;
    }
    var parts = function (v) {
      return String(v)
        .replace(/^v/i, "")
        .split("-")[0]
        .split(".")
        .map(function (n) {
          return parseInt(n, 10) || 0;
        });
    };
    var a = parts(state.latest.version);
    var b = parts(state.cli.version);
    for (var i = 0; i < Math.max(a.length, b.length); i += 1) {
      var x = a[i] || 0;
      var y = b[i] || 0;
      if (x !== y) {
        return x > y;
      }
    }
    return false;
  }

  function cliSection() {
    var card = el("section", "card");
    var right = el("div", "row-actions");
    if (state.cli) {
      if (state.cli.version) {
        var checked = state.latest && !state.latest.error;
        right.appendChild(
          pill(
            "v" +
              state.cli.version +
              (checked && !updateAvailable() ? " · latest" : ""),
            updateAvailable() ? "warn" : "ok",
            null,
            updateAvailable()
              ? "npm has " + state.latest.version + " — press Update"
              : "Installed version",
          ),
        );
      }
      if (updateAvailable()) {
        right.appendChild(
          button(
            "Update",
            function () {
              post({ type: "updateCli" });
            },
            { primary: true, title: "Runs npm install -g --prefix \"$HOME/.local\" agent-desktop@latest" },
          ),
        );
      } else {
        right.appendChild(
          button(
            "Check",
            function () {
              post({ type: "checkUpdate" });
            },
            {
              title: "Asks npm for the newest release",
              disabled: state.busy === "checkUpdate",
            },
          ),
        );
      }
      right.appendChild(
        button(
          "Reinstall",
          function () {
            post({ type: "installCli" });
          },
          { title: "Runs npm install -g --prefix \"$HOME/.local\" agent-desktop" },
        ),
      );
    } else {
      right.appendChild(pill("Not found", "off"));
      right.appendChild(
        button(
          "Install",
          function () {
            post({ type: "installCli" });
          },
          { primary: true, title: "Runs npm install -g --prefix \"$HOME/.local\" agent-desktop" },
        ),
      );
    }
    var desc = state.cli
      ? state.cli.path
      : "Run npm install -g --prefix \"$HOME/.local\" agent-desktop, then press Refresh.";
    if (state.busy === "checkUpdate") {
      desc = "Checking npm…";
    } else if (state.latest && state.latest.error && state.cli) {
      desc = state.cli.path + " · update check failed";
    }
    card.appendChild(row("agent-desktop CLI", desc, right, "path-row"));
    return card;
  }

  /** A grant pill: granted is a fact; anything else runs the CLI's guide. */
  function grantPill(value, pane, label) {
    if (value === true) {
      return pill("Granted", "ok", null, "Reported by agent-desktop");
    }
    var open = function () {
      post({ type: "openPrivacySettings", pane: pane });
    };
    if (value === false) {
      return pill("Grant", "warn", open, "Open agent-desktop's guide");
    }
    if (pane === "automation") {
      return pill("Per app", "unknown", open, "macOS asks per app on first use");
    }
    return pill("Unknown", "unknown", open, "Open agent-desktop's guide");
  }

  function permissionsSection() {
    var group = el("section", "card group");
    if (state.platform !== "darwin") {
      group.appendChild(
        row(
          "Permissions",
          "macOS only; this system asks the OS directly.",
          null,
          "muted-row",
        ),
      );
      return group;
    }
    group.appendChild(
      row(
        "Accessibility",
        "Read and drive UI elements",
        grantPill(state.permissions.accessibility, "accessibility", "Accessibility"),
      ),
    );
    group.appendChild(
      row(
        "Screen Recording",
        "Capture the screen",
        grantPill(
          state.permissions.screenRecording,
          "screen-recording",
          "Screen Recording",
        ),
      ),
    );
    // Automation is not a switch: macOS grants it per source/target app pair,
    // only after the app actually sends Apple Events, so it normally reads
    // "unknown" and the pane has nothing in it yet. Show it only when the CLI
    // reports a real refusal; otherwise the note below explains the absence.
    if (state.permissions.automation === false) {
      group.appendChild(
        row(
          "Automation",
          "Apple Events to another app — macOS asks per app on first use",
          grantPill(state.permissions.automation, "automation", "Automation"),
        ),
      );
    }
    group.appendChild(
      el(
        "div",
        "card-note",
        "Grants belong to the app that launches the CLI, which is VS Code. " +
          "Grant and Unknown open agent-desktop's guide.",
      ),
    );
    if (state.permissions.error) {
      group.appendChild(el("div", "card-note", state.permissions.error));
    }
    return group;
  }

  function footer() {
    var f = el("div", "footer");
    f.appendChild(
      link(
        "agent-desktop docs",
        function () {
          post({ type: "openDocs" });
        },
        "https://github.com/vercel-labs/agent-desktop",
      ),
    );
    if (state.platform === "darwin") {
      f.appendChild(el("span", "sep", "·"));
      f.appendChild(
        link(
          "open permission settings",
          function () {
            post({ type: "openPermissionGuide" });
          },
          "Opens System Settings at the first grant that still needs switching on",
        ),
      );
    }
    f.appendChild(el("span", "sep", "·"));
    f.appendChild(
      el(
        "span",
        "hint",
        "Takes effect in a new conversation.",
      ),
    );
    return f;
  }

  function flashBar() {
    if (!state.flash) {
      return null;
    }
    return el("div", "flash " + (state.flash.tone || ""), state.flash.text);
  }

  // ---------- render ----------

  function render() {
    var scroll = window.scrollY;
    app.textContent = "";
    app.appendChild(el("h1", "title", "Computer Use"));
    app.appendChild(
      el(
        "p",
        "subtitle",
        "Background desktop automation with agent-desktop. Runs headless — " +
          "your pointer and focus stay yours.",
      ),
    );
    var flash = flashBar();
    if (flash) {
      app.appendChild(flash);
    }
    app.appendChild(enableSection());
    app.appendChild(cliSection());
    app.appendChild(permissionsSection());
    app.appendChild(footer());
    window.scrollTo(0, scroll);
  }

  render();
})();
