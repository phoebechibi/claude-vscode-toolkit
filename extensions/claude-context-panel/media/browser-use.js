/* Claude Cockpit — Browser Use settings page.
 *
 * Facts about agent-browser, each read from the tool itself:
 *   cli       `agent-browser` on PATH and the version line it prints
 *   browser   the Chrome `agent-browser doctor` reports it will drive
 *   sessions  the live sessions its own `session list` names
 *   skill     the skill Claude Code loads, and the override that switches it
 *
 * There is no desktop app and no MCP server here, so the page has no second
 * switch to offer: the only real one is the skill, and it is written to
 * settings rather than to the skill files, which are shared with other agents.
 *
 * The skill has no card of its own. It is not independently switchable, and
 * the one toggle's copy already says when it is missing, unlinked or shared;
 * a card would only restate the path.
 *
 * host -> webview : { type: "state", platform, cli, browser, sessions,
 *                     skill, latest, pending, busy, flash }
 *                   { type: "stateError", message }
 * webview -> host : { type: "ready" | "refresh" | "setEnabled" | "installSkill" |
 *                     "installCli" | "checkCli" | "checkUpdate" | "updateCli" |
 *                     "installBrowser" | "openDocs" | "openSessionTerminal" }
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
    browser: null, // { name, version }
    sessions: null, // [name] | null (not read / could not be asked)
    skill: {
      present: false,
      claudeLinked: false,
      enabled: true,
      target: "",
      shared: false,
      broken: false,
    },
    latest: null, // { version, error } — newest npm release, once checked
    pending: { skill: false },
    busy: null, // "enable" | "disable" | "check" | "checkUpdate" | ...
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
      state.cli = msg.cli || null;
      state.browser = msg.browser || null;
      state.sessions = Array.isArray(msg.sessions) ? msg.sessions : null;
      state.skill = msg.skill || state.skill;
      state.latest = msg.latest || null;
      state.pending = msg.pending || { skill: false };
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
    b.setAttribute("aria-label", title || "Enable Browser Use");
    if (title) {
      b.title = title;
    }
    b.disabled = !!disabled || !!state.busy;
    b.addEventListener("click", function () {
      if (b.disabled) {
        return;
      }
      post({ type: "setEnabled", enabled: !on });
    });
    return b;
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

  function skillOn() {
    return !!(state.skill.present && state.skill.enabled && state.skill.claudeLinked);
  }

  // ---------- sections ----------

  function enableSection() {
    var card = el("section", "card");
    var busy = state.busy === "enable" || state.busy === "disable";
    var s = state.skill;
    var desc;
    if (!state.cli) {
      desc = "Install agent-browser first.";
    } else if (busy) {
      desc = state.busy === "enable" ? "Enabling…" : "Disabling…";
    } else if (state.pending.skill) {
      desc = "Installing the skill — press Refresh when it finishes.";
    } else if (s.broken) {
      desc = "Skill entry is broken — reinstall the skill.";
    } else if (!s.present) {
      desc = "On installs the agent-browser skill for new sessions.";
    } else if (!s.claudeLinked) {
      desc = "Installed for other agents, not linked into Claude Code.";
    } else if (s.enabled) {
      desc =
        "On — new sessions load the agent-browser skill." +
        (s.shared ? " The skills directory is shared with other agents." : "");
    } else {
      desc = "Off for Claude Code.";
    }
    var right = el("div", "row-actions");
    right.appendChild(toggle(skillOn(), !state.cli || busy, "Enable Browser Use"));
    if (state.cli && !s.present) {
      right.appendChild(
        button(
          "Install skill",
          function () {
            post({ type: "installSkill" });
          },
          { title: "Runs the skills.sh installer in a terminal" },
        ),
      );
    }
    card.appendChild(row("Enable Browser Use", desc, right));
    return card;
  }

  function cliSection() {
    var card = el("section", "card");
    var right = el("div", "row-actions");
    if (state.cli) {
      if (state.cli.version) {
        var checked = state.latest && !state.latest.error;
        right.appendChild(
          pill(
            "v" + state.cli.version + (checked && !updateAvailable() ? " · latest" : ""),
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
            { primary: true, title: "Runs npm install -g --prefix \"$HOME/.local\" agent-browser@latest" },
          ),
        );
      } else {
        right.appendChild(
          button(
            "Check",
            function () {
              post({ type: "checkUpdate" });
            },
            { title: "Asks npm for the newest release", disabled: state.busy === "checkUpdate" },
          ),
        );
      }
    } else {
      right.appendChild(pill("Not on PATH", "warn"));
      right.appendChild(
        button(
          "Install",
          function () {
            post({ type: "installCli" });
          },
          { primary: true, title: "Runs npm install -g --prefix \"$HOME/.local\" agent-browser" },
        ),
      );
    }
    var desc = state.cli ? state.cli.path : "Run npm install -g --prefix \"$HOME/.local\" agent-browser, then press Refresh.";
    if (state.busy === "checkUpdate") {
      desc = "Checking npm…";
    } else if (state.latest && state.latest.error && state.cli) {
      desc = state.cli.path + " · update check failed";
    }
    card.appendChild(row("agent-browser CLI", desc, right, "path-row"));
    return card;
  }

  function browserSection() {
    var group = el("section", "card group");
    var right = el("div", "row-actions");
    if (state.browser) {
      right.appendChild(
        pill(state.browser.version || "Installed", "ok", null, state.browser.name),
      );
      group.appendChild(
        row(
          state.browser.name,
          "The browser agent-browser drives.",
          right,
        ),
      );
    } else {
      right.appendChild(pill("Not installed", "off"));
      if (state.cli) {
        right.appendChild(
          button(
            "Download",
            function () {
              post({ type: "installBrowser" });
            },
            { title: "Runs agent-browser install" },
          ),
        );
      }
      group.appendChild(
        row(
          "Browser",
          "agent-browser install downloads Chrome for Testing; an existing Chrome is also used.",
          right,
        ),
      );
    }
    // Only a platform whose session list was readable gets a truth claim;
    // elsewhere the row is left out rather than showing a false "None".
    if (state.sessions !== null) {
      var live = state.sessions.length;
      group.appendChild(
        row(
          "Sessions",
          live
            ? state.sessions.join(", ")
            : "No live session — a page appears when an agent opens one.",
          pill(live ? live + " live" : "None", live ? "ok" : "off"),
        ),
      );
    }
    return group;
  }

  function footer() {
    var f = el("div", "footer");
    f.appendChild(
      link(
        "agent-browser docs",
        function () {
          post({ type: "openDocs" });
        },
        "https://agent-browser.dev",
      ),
    );
    f.appendChild(el("span", "sep", "·"));
    f.appendChild(el("span", "hint", "Takes effect in a new conversation."));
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
    app.appendChild(el("h1", "title", "Browser Use"));
    app.appendChild(
      el("p", "subtitle", "Let an agent drive a browser with agent-browser."),
    );
    var flash = flashBar();
    if (flash) {
      app.appendChild(flash);
    }
    app.appendChild(enableSection());
    app.appendChild(cliSection());
    app.appendChild(browserSection());
    app.appendChild(footer());
    window.scrollTo(0, scroll);
  }

  render();
})();
