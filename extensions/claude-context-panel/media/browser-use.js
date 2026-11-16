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
 * host -> webview : { type: "state", platform, app, cli, running,
 *                     skill, sharedSkillRoot, busy, flash }
 *                   { type: "stateError", message }
 * webview -> host : { type: "ready" | "refresh" | "setEnabled" | "openApp" |
 *                     "checkCli" | "upgradeCli" | "openDocs" | "openRepo" |
 *                     "openSkillDir" }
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
    sharedSkillRoot: "",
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
      state.sharedSkillRoot = msg.sharedSkillRoot || "";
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
    var desc =
      "Turning this on lets new Claude Code sessions load the ego-browser "
      + "skill, which teaches the agent to drive ego lite through the "
      + "ego-browser command.";
    if (!present) {
      desc = "Install ego lite first — the skill has no browser to drive "
        + "without it.";
    } else if (busy) {
      desc = state.busy === "enable" ? "Enabling…" : "Disabling…";
    } else if (!state.skill.present) {
      desc += " The skill is not in the skills directory yet; finishing ego "
        + "lite's first-run onboarding creates it.";
    } else if (state.skill.shared) {
      desc += " This machine shares its skills directory with other agents, so "
        + "the link itself stays either way — the switch writes Claude Code's "
        + "own off setting.";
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
          "A desktop browser built for agents to drive, with your own logins "
            + "and tabs. Download it from the repository, then finish its "
            + "first-run onboarding.",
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
            ? "Running — its browser services answer scripts."
            : "Not running. ego-browser cannot reach a page until the app is "
              + "open, though the CLI still installs and upgrades.",
          pill(
            state.running ? "Running" : "Stopped",
            state.running ? "ok" : "off",
          ),
        ),
      );
    }
    var actions = el("div", "row-actions");
    actions.appendChild(
      link(
        "Repository",
        function () {
          post({ type: "openRepo" });
        },
        "https://github.com/citrolabs/ego-lite",
      ),
    );
    group.appendChild(
      row(
        "Install",
        "Download the app for macOS or Windows; Linux is not supported yet.",
        actions,
        "muted-row",
      ),
    );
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
            title: "Runs ego-browser's embedded Node runtime and asks it to "
              + "print a line — proves both halves answer",
          },
        ),
      );
      right.appendChild(
        button(
          "Upgrade",
          function () {
            post({ type: "upgradeCli" });
          },
          { title: "Runs \"ego-browser upgrade\" in a terminal" },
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
            title: "Looks again and asks the CLI to answer",
          },
        ),
      );
    }
    group.appendChild(
      row(
        "ego-browser",
        state.cli
          ? state.cli.path
          : "The command an agent runs. ego lite's onboarding puts it in "
            + "~/.local/bin, which a VS Code started from the Dock often does "
            + "not have on PATH.",
        right,
        "path-row",
      ),
    );
    return group;
  }

  function skillSection() {
    var group = el("section", "card group");
    var skill = state.skill;
    var control;
    if (skill.broken) {
      control = pill("Broken link", "warn", null, skill.target);
    } else if (skill.present) {
      control = pill("Present", "ok", null, skill.target);
    } else {
      control = pill("Missing", "off");
    }
    var desc = skill.present
      ? skill.target
      : "Created by ego lite's first-run onboarding; nothing here recreates it.";
    var r = row(
      "Skill",
      desc,
      control,
      skill.present ? "path-row" : "",
    );
    if (skill.present && skill.shared) {
      var actions = el("div", "row-actions");
      actions.appendChild(
        link(
          "Reveal shared skills",
          function () {
            post({ type: "openSkillDir", path: state.sharedSkillRoot });
          },
          "Opens the skills directory every agent on this machine reads",
        ),
      );
      r.querySelector(".row-text").appendChild(actions);
    }
    group.appendChild(r);
    if (skill.present && skill.shared) {
      group.appendChild(
        row(
          "Shared with other agents",
          "This machine's Claude Code skills directory is a link to the one "
            + "Codex, Cursor and other agents read, so the skill directory "
            + "itself is common. The switch above writes Claude Code's own "
            + "setting and does not change the other agents.",
          pill("Shared", "unknown"),
        ),
      );
    }
    return group;
  }

  function footer() {
    var f = el("div", "footer");
    f.appendChild(
      link(
        "ego lite docs",
        function () {
          post({ type: "openDocs" });
        },
        "https://github.com/citrolabs/ego-lite",
      ),
    );
    f.appendChild(el("span", "sep", "·"));
    f.appendChild(
      el(
        "span",
        "hint",
        "Claude Code loads skills when a session starts; open a new "
          + "conversation to see the change. A project's own skill setting "
          + "can still override this user-level switch.",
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
    app.appendChild(el("h1", "title", "Browser Use"));
    app.appendChild(
      el(
        "p",
        "subtitle",
        "An agent browses in ego lite with the logins and tabs you already "
          + "have, while you keep using the same browser.",
      ),
    );
    var flash = flashBar();
    if (flash) {
      app.appendChild(flash);
    }
    app.appendChild(enableSection());
    app.appendChild(appSection());
    app.appendChild(cliSection());
    app.appendChild(skillSection());
    app.appendChild(footer());
    window.scrollTo(0, scroll);
  }

  render();
})();
