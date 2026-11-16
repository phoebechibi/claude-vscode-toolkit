/* Claude Cockpit — Computer Use settings page.
 *
 * Three facts about Cua Driver, each reported by the driver itself:
 *   install      the version and path it answers `--version` with
 *   permissions  Accessibility / Screen Recording, read through its daemon
 *   wiring       the `cua-computer-use` MCP server and the agent skill pack
 *
 * host -> webview : { type: "state", platform, installed, permissions,
 *                     enabled, present, skillLinked, skillLinks, busy, flash }
 *                   { type: "stateError", message }
 * webview -> host : { type: "ready" | "refresh" | "setEnabled" |
 *                     "installDriver" | "grantPermissions" |
 *                     "openPrivacySettings" | "openDocs" | "updateSkill" }
 */
(function () {
  "use strict";

  var app = document.getElementById("app");
  var state = {
    platform: "",
    installed: null, // { path, version }
    permissions: {
      accessibility: null,
      screenRecording: null,
      directCapture: null,
      error: "",
    },
    enabled: false,
    present: false,
    skillLinked: false,
    skillLinks: null, // [{ agent, state, path }] | null
    busy: null, // "enable" | "disable" | "skill"
    flash: null, // { text, tone: "ok" | "error" }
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
      state.installed = msg.installed || null;
      state.permissions = msg.permissions || state.permissions;
      state.enabled = !!msg.enabled;
      state.present = !!msg.present;
      state.skillLinked = !!msg.skillLinked;
      state.skillLinks = Array.isArray(msg.skillLinks) ? msg.skillLinks : null;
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

  // ---------- rows ----------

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
    var dot = el("span", "dot");
    p.appendChild(dot);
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
    b.disabled = !!(opts && opts.disabled);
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
    b.disabled = !!disabled;
    b.addEventListener("click", function () {
      if (b.disabled) {
        return;
      }
      post({ type: "setEnabled", enabled: !on });
    });
    return b;
  }

  // ---------- sections ----------

  function enableSection() {
    var card = el("section", "card");
    var installed = !!state.installed;
    var busy = state.busy === "enable" || state.busy === "disable";
    var desc = "Turning this on registers the cua-computer-use MCP server with "
      + "Claude Code and installs the Cua Driver skill pack.";
    if (!installed) {
      desc = "Install Cua Driver first — without the binary there is nothing "
        + "for the MCP server to start.";
    } else if (busy) {
      desc = state.busy === "enable" ? "Enabling…" : "Disabling…";
    } else if (!state.skillLinked) {
      desc += " The skill pack link is missing; Update pack below restores it "
        + "without touching the MCP server.";
    } else if (state.enabled && !state.present) {
      desc = "The toggle is on but no user-level server definition was found.";
    }
    card.appendChild(
      row(
        "Enable Computer Use",
        desc,
        toggle(state.enabled, !installed || busy, "Enable Computer Use"),
      ),
    );
    return card;
  }

  /** One grant row: the pill is the action when the grant is missing. */
  function permissionRow(title, desc, value, pane, paneLabel) {
    var control;
    if (value === true) {
      control = pill("Granted", "ok", null, "Granted through the CuaDriver daemon");
    } else if (value === false) {
      control = pill(
        "Grant",
        "warn",
        function () {
          post({ type: "grantPermissions" });
        },
        "Runs \"cua-driver permissions grant\" in a terminal — the macOS dialogs " +
          "then name Cua Driver, not VS Code",
      );
    } else {
      control = pill(
        "Unknown",
        "unknown",
        function () {
          post({ type: "refresh" });
        },
        "The driver's daemon has not reported yet; click to check again",
      );
    }
    var r = row(title, desc, control);
    // A second, quieter way in for users who prefer the Settings pane. A
    // granted row gets no link: the row already answered the question, and a
    // permanent "System Settings" under it reads like an unfinished step.
    if (value !== true) {
      var actions = el("div", "row-actions");
      actions.appendChild(
        link(
          paneLabel,
          function () {
            post({ type: "openPrivacySettings", pane: pane });
          },
          "Open this pane in System Settings",
        ),
      );
      r.querySelector(".row-text").appendChild(actions);
    }
    return r;
  }

  function permissionsSection() {
    var group = el("section", "card group");
    if (state.platform !== "darwin") {
      group.appendChild(
        row(
          "Permissions",
          "Accessibility and Screen Recording are macOS grants. On this system "
            + "the driver asks the OS directly; there is nothing to grant here.",
          null,
          "muted-row",
        ),
      );
      return group;
    }
    group.appendChild(
      permissionRow(
        "Accessibility",
        "Read/drive UI elements + synthesize input",
        state.permissions.accessibility,
        "accessibility",
        "System Settings",
      ),
    );
    group.appendChild(
      permissionRow(
        "Screen Recording",
        "Capture the screen",
        state.permissions.screenRecording,
        "screen-recording",
        "System Settings",
      ),
    );
    if (state.permissions.error) {
      var note = el("div", "card-note", state.permissions.error);
      group.appendChild(note);
    }
    return group;
  }

  /** The driver's own link report, one line per agent it detected.
   *
   * The pack is linked into every agent's skills directory, not just Claude
   * Code's, so a single "Installed" pill hid drift in the others. Rows come
   * from `cua-driver skills status`; when that read failed the fallback is the
   * one link this panel can see for itself, clearly marked as such. */
  function skillSection() {
    var group = el("section", "card group");
    var links = state.skillLinks;
    var linked = 0;
    var missing = 0;
    var agents = 0;
    if (links) {
      for (var i = 0; i < links.length; i++) {
        if (links[i].state !== "absent") {
          agents += links[i].agents ? links[i].agents.length : 1;
        }
        if (links[i].state === "linked") {
          linked++;
        } else if (links[i].state === "missing") {
          missing++;
        }
      }
    }
    var actions = el("div", "row-actions");
    if (links) {
      actions.appendChild(
        pill(
          linked + (linked === 1 ? " link" : " links"),
          linked ? "ok" : "off",
          null,
          "Files on disk the driver linked its pack to; agents sharing a " +
            "skills directory share one link",
        ),
      );
      if (missing) {
        actions.appendChild(
          pill(
            missing + " missing",
            "warn",
            function () {
              post({ type: "updateSkill" });
            },
            "Click to refresh the pack, which re-creates the links",
          ),
        );
      }
    } else {
      actions.appendChild(
        pill(
          state.skillLinked ? "Linked" : "Missing",
          state.skillLinked ? "ok" : "off",
        ),
      );
    }
    actions.appendChild(
      button(
        "Update pack",
        function () {
          post({ type: "updateSkill" });
        },
        {
          disabled: state.busy === "skill",
          title: "Runs \"cua-driver skills update\" — refreshes the guide the " +
            "agent reads",
        },
      ),
    );
    group.appendChild(
      row(
        "Skill pack",
        "Teaches the agent the driver's own workflow: snapshot, act on an "
          + "element token, verify from fresh state. The same pack is linked "
          + "into every agent the driver finds, not only Claude Code.",
        actions,
      ),
    );
    if (!links) {
      group.appendChild(
        row(
          "Claude Code",
          "The driver did not answer a link report; this is the directory "
            + "Claude Code reads.",
          pill(
            state.skillLinked ? "Linked" : "Missing",
            state.skillLinked ? "ok" : "off",
          ),
        ),
      );
      return group;
    }
    // Folded by default: the per-link list is the answer to "why is this
    // scattered?", not the headline. Links that resolve to the same file are
    // one row naming every agent that reaches it, because `~/.claude/skills`
    // is often the same directory as `~/.agents/skills`. `absent` rows stay so
    // a future agent directory is not silently missing from the count.
    var details = el("details", "links");
    details.appendChild(
      el(
        "summary",
        null,
        agents > links.length
          ? "Agent links — " + agents + " agents over " + links.length + " links"
          : "Agent links",
      ),
    );
    for (var j = 0; j < links.length; j++) {
      var l = links[j];
      var control =
        l.state === "linked"
          ? pill("Linked", "ok", null, l.target || l.path)
          : l.state === "missing"
            ? pill("Missing", "warn", function () {
                post({ type: "updateSkill" });
              }, "Click to refresh the pack, which re-creates the link")
            : pill("Absent", "off", null, l.path);
      details.appendChild(
        row(
          l.agents.join(", "),
          l.path || "Agent directory not present",
          control,
          l.state === "absent" ? "muted-row" : "",
        ),
      );
    }
    group.appendChild(details);
    return group;
  }

  function driverSection() {
    var group = el("section", "card group");
    var installed = state.installed;
    var right;
    if (installed) {
      right = el("div", "row-actions");
      right.appendChild(pill("v" + installed.version, "ok"));
      right.appendChild(
        button(
          "Reinstall",
          function () {
            post({ type: "installDriver" });
          },
          {
            title: "Runs the official installer in a terminal; it also upgrades",
          },
        ),
      );
    } else {
      right = el("div", "row-actions");
      right.appendChild(pill("Not installed", "off"));
      right.appendChild(
        button(
          "Install",
          function () {
            post({ type: "installDriver" });
          },
          {
            primary: true,
            title: "Runs the official installer in a terminal",
          },
        ),
      );
    }
    group.appendChild(
      row(
        "Cua Driver",
        installed
          ? installed.path
          : "Background driver for macOS app control. Installs CuaDriver.app, "
            + "which holds its own Accessibility and Screen Recording grants.",
        right,
        "path-row",
      ),
    );
    return group;
  }

  function footer() {
    var f = el("div", "footer");
    f.appendChild(
      link(
        "Cua Driver docs",
        function () {
          post({ type: "openDocs" });
        },
        "https://cua.ai/docs/cua-driver",
      ),
    );
    f.appendChild(el("span", "sep", "·"));
    f.appendChild(
      el(
        "span",
        "hint",
        "Claude Code reads MCP configuration when a session starts; open a new "
          + "conversation to see the tools.",
      ),
    );
    return f;
  }

  function flashBar() {
    if (!state.flash) {
      return null;
    }
    var f = el("div", "flash " + (state.flash.tone || ""));
    f.textContent = state.flash.text;
    return f;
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
        "An agent can click, type and read in apps you are not looking at — "
          + "your pointer and focus stay yours.",
      ),
    );
    var flash = flashBar();
    if (flash) {
      app.appendChild(flash);
    }
    app.appendChild(enableSection());
    app.appendChild(permissionsSection());
    app.appendChild(driverSection());
    app.appendChild(skillSection());
    app.appendChild(footer());
    window.scrollTo(0, scroll);
  }

  render();
})();
