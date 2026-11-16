/* Claude Cockpit — Computer Use settings page.
 *
 * One provider, three facts about it, each read by the tool itself:
 *
 *   cli          agent-desktop on disk, its version, its own grant report
 *   skill        the agent-desktop skill Claude Code loads, plus its override
 *   legacy       whatever the old Cua / OCU page left wired (retired on enable)
 *
 * host -> webview : { type: "state", platform, cli, skill, permissions,
 *                     supportedSurfaces, residual, pending, busy, flash }
 *                   { type: "stateError", message }
 * webview -> host : { type: "ready" | "refresh" | "activate" | "deactivate" |
 *                     "installCli" | "installSkill" | "openPermissionGuide" |
 *                     "openPrivacySettings" | "openDocs" }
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
    residual: { present: false, labels: [], changes: [] },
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
      state.residual = msg.residual || state.residual;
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
    return !!(state.skill && state.skill.present && state.skill.enabled);
  }

  function installed() {
    return !!state.cli;
  }

  // ---------- sections ----------

  function enableSection() {
    var card = el("section", "card");
    var busy = state.busy === "activate" || state.busy === "deactivate";
    var desc;
    if (!installed()) {
      desc =
        "Install Agent Desktop first — without the binary the skill has " +
        "nothing to call.";
    } else if (busy) {
      desc = state.busy === "activate" ? "Enabling…" : "Disabling…";
    } else if (!state.skill || !state.skill.present) {
      desc =
        "Turning this on installs the agent-desktop skill and loads it in " +
        "new sessions. No MCP server is written.";
    } else if (state.skill.enabled) {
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

  /** The old provider page's leftovers. Only shown when there are any, and
   *  the switch is what retires them — no second button surface. */
  function legacyCard() {
    if (!state.residual.present) {
      return null;
    }
    var card = el("section", "card");
    var r = row(
      "Old providers still wired",
      state.residual.labels.join(" and ") +
        " from the previous version of this page. Switching Computer Use on " +
        "retires that wiring once: " +
        state.residual.changes.join("; ") +
        ". Nothing is uninstalled.",
      null,
      "warn-row",
    );
    card.appendChild(r);
    return card;
  }

  function cliSection() {
    var card = el("section", "card");
    var right = el("div", "row-actions");
    if (state.cli) {
      if (state.cli.version) {
        right.appendChild(pill("v" + state.cli.version, "ok"));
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
    card.appendChild(
      row(
        "agent-desktop CLI",
        state.cli
          ? state.cli.path
          : "Install with npm install -g agent-desktop (or Homebrew), then press Refresh.",
        right,
        "path-row",
      ),
    );
    return card;
  }

  function skillSection() {
    var card = el("section", "card");
    var s = state.skill || { present: false, enabled: true, target: "", shared: false, claudeLinked: false, broken: false };
    var pending = state.pending.agentDesktopSkill;
    var right = el("div", "row-actions");
    right.appendChild(
      pill(
        pending ? "Installing…" : s.present ? (s.enabled ? "On" : "Off") : "Missing",
        pending ? "warn" : s.present ? (s.enabled ? "ok" : "off") : "off",
        null,
        s.target || "",
      ),
    );
    if (!s.present && !pending) {
      right.appendChild(
        button(
          "Install skill",
          function () {
            post({ type: "installSkill" });
          },
          {
            // The skill calls the CLI, so installing it first would only
            // produce a guide that fails on its first command.
            disabled: !installed(),
            title: installed()
              ? "Runs the repo's skills installer in a terminal"
              : "Install the agent-desktop CLI first",
          },
        ),
      );
    }
    var desc = s.present
      ? s.target
      : "Not on disk yet — the installer adds it to your skills directory.";
    if (s.present && s.shared) {
      desc +=
        " That directory is shared with other agents; this switch only changes what Claude Code loads.";
    }
    if (s.present && !s.claudeLinked) {
      desc += " Linked for other agents only — Claude Code does not load it.";
    }
    if (s.broken) {
      desc += " The link points at a directory that is gone.";
    }
    card.appendChild(row("Skill", desc, right, "path-row"));
    return card;
  }

  function grantText(v) {
    return v === true ? "Granted" : v === false ? "Denied" : "Unknown";
  }

  function grantPill(value) {
    if (value === true) {
      return pill("Granted", "ok", null, "Read from agent-desktop itself");
    }
    if (value === false) {
      return pill(
        "Grant",
        "warn",
        function () {
          post({ type: "openPermissionGuide" });
        },
        "Runs agent-desktop permissions --guide in a terminal",
      );
    }
    return pill(
      "Unknown",
      "unknown",
      function () {
        post({ type: "openPermissionGuide" });
      },
      "Click to open the permission guide",
    );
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
        grantPill(state.permissions.accessibility),
      ),
    );
    group.appendChild(
      row(
        "Screen Recording",
        "Capture the screen",
        grantPill(state.permissions.screenRecording),
      ),
    );
    group.appendChild(
      row(
        "Automation",
        "Drive other apps through Apple Events",
        pill(
          grantText(state.permissions.automation),
          state.permissions.automation ? "ok" : "unknown",
        ),
      ),
    );
    group.appendChild(
      el(
        "div",
        "card-note",
        "macOS grants these to the app that launches the CLI — here, VS " +
          "Code. agent-desktop has no helper of its own, so a terminal " +
          "session shows the terminal's grants instead.",
      ),
    );
    if (state.permissions.error) {
      group.appendChild(el("div", "card-note", state.permissions.error));
    }
    group.appendChild(
      row(
        "System Settings",
        "Opens the Accessibility pane directly",
        link("Open", function () {
          post({ type: "openPrivacySettings", pane: "accessibility" });
        }),
      ),
    );
    return group;
  }

  function surfacesCard() {
    if (!state.supportedSurfaces.length) {
      return null;
    }
    var details = el("details", "links");
    details.appendChild(el("summary", null, "Supported surfaces"));
    details.appendChild(
      row(
        "What the CLI can present",
        state.supportedSurfaces.join(", "),
        null,
        "muted-row",
      ),
    );
    var card = el("section", "card");
    card.appendChild(details);
    return card;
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
    f.appendChild(el("span", "sep", "·"));
    f.appendChild(
      el(
        "span",
        "hint",
        "Claude Code reads skill settings when a session starts; open a new " +
          "conversation to see the change.",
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
    var legacy = legacyCard();
    if (legacy) {
      app.appendChild(legacy);
    }
    app.appendChild(enableSection());
    app.appendChild(cliSection());
    app.appendChild(skillSection());
    app.appendChild(permissionsSection());
    var surfaces = surfacesCard();
    if (surfaces) {
      app.appendChild(surfaces);
    }
    app.appendChild(footer());
    window.scrollTo(0, scroll);
  }

  render();
})();
