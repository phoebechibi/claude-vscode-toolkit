/* Claude Cockpit — Computer Use settings page.
 *
 * One provider, three facts about it, each read by the tool itself:
 *
 *   cli          agent-desktop on disk, its version, its own grant report
 *   skill        the agent-desktop skill Claude Code loads, plus its override
 *
 * The skill is not a card of its own: it has no independent switch (the
 * top toggle writes it) and every actionable state it can be in — missing,
 * switched off, for other agents only — already changes that toggle's label
 * and description. Its own card would only repeat the file path.
 *
 * host -> webview : { type: "state", platform, cli, skill, permissions,
 *                     supportedSurfaces, latest, pending, busy, flash }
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
    supportedSurfaces: [],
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
      state.supportedSurfaces = Array.isArray(msg.supportedSurfaces)
        ? msg.supportedSurfaces
        : [];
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
      desc =
        "Install Agent Desktop first — without the binary the skill has " +
        "nothing to call.";
    } else if (busy) {
      desc = state.busy === "activate" ? "Enabling…" : "Disabling…";
    } else if (pending) {
      desc =
        "Its skill is installing in a terminal. Press Refresh when it finishes.";
    } else if (!s.present) {
      desc =
        "Turning this on installs the agent-desktop skill and loads it in " +
        "new sessions. No MCP server is written.";
    } else if (s.broken) {
      desc =
        "The skill link points at a directory that is gone. Reinstall the " +
        "skill to repair it.";
    } else if (!s.claudeLinked) {
      desc =
        "The skill is installed for other agents but not linked into Claude " +
        "Code, so turning this on would load nothing until it is installed here.";
    } else if (s.enabled) {
      desc =
        "Enabled — new sessions load the agent-desktop skill, which teaches " +
        "the snapshot/ref loop and runs the CLI. No MCP server, so its 57 " +
        "commands cost no context until the skill uses one.";
    } else {
      desc =
        "Installed but switched off for Claude Code. Turning it on clears " +
        "the override; a project's own setting can still keep it off there.";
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
            { primary: true, title: "Runs npm install -g agent-desktop@latest in a terminal" },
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
          { title: "Runs npm install -g agent-desktop in a terminal" },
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
          { primary: true, title: "Runs npm install -g agent-desktop in a terminal" },
        ),
      );
    }
    var desc = state.cli
      ? state.cli.path
      : "Install with npm install -g agent-desktop (or Homebrew), then press Refresh.";
    if (state.busy === "checkUpdate") {
      desc = "Checking npm for the newest release…";
    } else if (state.latest && state.latest.error && state.cli) {
      desc = state.cli.path + " · update check failed (npm unreachable)";
    }
    card.appendChild(row("agent-desktop CLI", desc, right, "path-row"));
    return card;
  }

  /** A grant pill: granted is a fact, anything else jumps to the pane that
   *  owns it, where the app that launches the CLI is switched on. */
  function grantPill(value, pane, label) {
    if (value === true) {
      return pill("Granted", "ok", null, "Read from agent-desktop itself");
    }
    var open = function () {
      post({ type: "openPrivacySettings", pane: pane });
    };
    var title =
      "Runs agent-desktop's own guide — a panel over System Settings naming the app to add";
    if (value === false) {
      return pill("Grant", "warn", open, title);
    }
    if (pane === "automation") {
      return pill("Per app", "unknown", open, title);
    }
    return pill("Unknown — open", "unknown", open, title);
  }

  function permissionsSection() {
    var group = el("section", "card group");
    if (state.platform !== "darwin") {
      group.appendChild(
        row(
          "Permissions",
          "Accessibility and Screen Recording are macOS grants. On this " +
            "system the CLI asks the OS directly; there is nothing to grant here.",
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
        "macOS grants these to the app that launches the CLI — here, VS " +
          "Code. Grant and Unknown open agent-desktop's own guide, which " +
          "covers Accessibility and Screen Recording. Automation (Apple " +
          "Events) is asked per app the first time the agent drives another " +
          "app, and most sessions never need it. agent-desktop has no helper " +
          "of its own, so a terminal session shows the terminal's grants " +
          "instead.",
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
        "Claude Code reads skill settings when a session starts; open a new " +
          "conversation to see the change." +
          (state.supportedSurfaces.length
            ? " Surfaces: " + state.supportedSurfaces.join(", ") + "."
            : ""),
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
        "An agent can click, type and read in apps you are not looking at — " +
          "your pointer and focus stay yours. agent-desktop reads the " +
          "accessibility tree and runs headless by default.",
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
