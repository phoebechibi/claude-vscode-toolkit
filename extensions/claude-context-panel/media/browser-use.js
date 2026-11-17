/* Claude Cockpit — Browser Use settings page.
 *
 * Three facts about ego lite, each read from a different place:
 *   app      the desktop app on disk, version from its bundle
 *   cli      `ego-browser` on PATH and what its embedded Node runtime answers
 *   skill    the skill Claude Code loads, and the user override that switches it
 *
 * There is no MCP server and no OS grant here, so the page has no second
 * switch to offer: the only real one is the skill, and it is written to
 * settings rather than to the symlink the app owns.
 *
 * The skill has no card of its own. It is not independently switchable, and
 * the one toggle's copy already says when it is missing or shared; a card
 * would only restate the path. The shared-directory fact is likewise one
 * clause in that description rather than a row and a link.
 *
 * host -> webview : { type: "state", platform, app, cli, running,
 *                     skill, busy, flash }
 *                   { type: "stateError", message }
 * webview -> host : { type: "ready" | "refresh" | "setEnabled" | "openApp" |
 *                     "checkCli" | "upgradeCli" | "openRepo" }
 */
(function () {
  "use strict";

  var app = document.getElementById("app");
  var state = {
    platform: "",
    app: null, // { path, version }
    cli: null, // { path, version }
    running: null, // true | false | null (not read on this platform)
    skill: {
      present: false,
      enabled: true,
      target: "",
      shared: false,
      broken: false,
    },
    busy: null, // "enable" | "disable" | "check"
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
      state.app = msg.app || null;
      state.cli = msg.cli || null;
      state.running =
        msg.running === true ? true : msg.running === false ? false : null;
      state.skill = msg.skill || state.skill;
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
    b.setAttribute("aria-label", title || "Enable Browser Use");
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
    var present = !!state.app || !!state.cli;
    var busy = state.busy === "enable" || state.busy === "disable";
    var desc = "On loads the ego-browser skill in new sessions.";
    if (!present) {
      desc = "Install ego lite first.";
    } else if (busy) {
      desc = state.busy === "enable" ? "Enabling…" : "Disabling…";
    } else if (state.skill.broken) {
      desc = "Skill link is broken — finish ego lite's onboarding.";
    } else if (!state.skill.present) {
      desc = "On loads the skill; ego lite's onboarding creates it.";
    }
    card.appendChild(
      row(
        "Enable Browser Use",
        desc,
        toggle(
          state.skill.enabled,
          !present || !state.skill.present || state.skill.broken || busy,
          "Enable Browser Use",
        ),
      ),
    );
    return card;
  }

  function appSection() {
    var group = el("section", "card group");
    var right = el("div", "row-actions");
    if (state.app) {
      right.appendChild(
        pill(state.app.version ? "v" + state.app.version : "Installed", "ok"),
      );
      right.appendChild(
        button(
          "Open",
          function () {
            post({ type: "openApp" });
          },
          { title: "Brings ego lite to the front" },
        ),
      );
      group.appendChild(row("ego lite", state.app.path, right, "path-row"));
    } else {
      right.appendChild(pill("Not installed", "off"));
      group.appendChild(
        row(
          "ego lite",
          "Download it from the repository and finish its onboarding.",
          right,
        ),
      );
    }
    // Only a platform whose process table this page reads gets a truth claim;
    // elsewhere the row is left out rather than showing a false "Stopped".
    if (state.running !== null) {
      group.appendChild(
        row(
          "Browser",
          state.running
            ? "Running."
            : "Open the app before a script can reach a page.",
          pill(
            state.running ? "Running" : "Stopped",
            state.running ? "ok" : "off",
          ),
        ),
      );
    }
    return group;
  }

  function cliSection() {
    var group = el("section", "card group");
    var right = el("div", "row-actions");
    if (state.cli) {
      right.appendChild(pill(state.cli.version || "On PATH", "ok"));
      right.appendChild(
        button(
          "Check",
          function () {
            post({ type: "checkCli" });
          },
          {
            disabled: state.busy === "check",
            title: "Runs the CLI's health check",
          },
        ),
      );
      right.appendChild(
        button(
          "Upgrade",
          function () {
            post({ type: "upgradeCli" });
          },
          { title: "Runs ego-browser upgrade" },
        ),
      );
    } else {
      right.appendChild(pill("Not on PATH", "warn"));
      right.appendChild(
        button(
          "Check",
          function () {
            post({ type: "checkCli" });
          },
          {
            disabled: state.busy === "check",
            title: "Looks again and runs the health check",
          },
        ),
      );
    }
    group.appendChild(
      row(
        "ego-browser",
        state.cli
          ? state.cli.path
          : "Not on PATH — ego lite's onboarding installs it to ~/.local/bin.",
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
        "ego lite repository",
        function () {
          post({ type: "openRepo" });
        },
        "https://github.com/citrolabs/ego-lite",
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
    var f = el("div", "flash " + (state.flash.tone || ""));
    f.textContent = state.flash.text;
    return f;
  }

  // ---------- render ----------

  function render() {
    var scroll = window.scrollY;
    app.textContent = "";
    app.appendChild(el("h1", "title", "Browser Use"));
    app.appendChild(
      el(
        "p",
        "subtitle",
        "Let an agent drive ego lite with your existing logins and tabs.",
      ),
    );
    var flash = flashBar();
    if (flash) {
      app.appendChild(flash);
    }
    app.appendChild(enableSection());
    app.appendChild(appSection());
    app.appendChild(cliSection());
    app.appendChild(footer());
    window.scrollTo(0, scroll);
  }

  render();
})();
