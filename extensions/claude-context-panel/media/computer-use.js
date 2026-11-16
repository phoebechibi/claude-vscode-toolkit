/* Claude Cockpit — Computer Use settings page.
 *
 * One provider drives the desktop at a time. Three exist:
 *
 *   agent-desktop  skill + CLI, no MCP; macOS grants belong to the launching app
 *   cua            `cua-computer-use` MCP + the cua-driver skill pack + daemon
 *   ocu            `open-computer-use` MCP + its skill, 9 tools
 *
 * host -> webview : { type: "state", platform, selected, summaries, detail,
 *                     pending: { agentDesktopSkill }, busy, flash }
 *                   { type: "stateError", message }
 * webview -> host : { type: "ready" | "refresh" | "selectProvider" |
 *                     "activateProvider" | "deactivateProvider" |
 *                     "installProvider" | "installSkill" |
 *                     "openPermissionGuide" | "openDocs" |
 *                     "openPrivacySettings" | "updateSkill" }
 *
 * Everything rendered is what the host read from the tools themselves. This
 * file never infers "enabled" from a pill: `summaries[id]` carries the verdict
 * and `note` the reason, so the page and the switcher can never disagree.
 */
(function () {
  "use strict";

  var app = document.getElementById("app");
  var ORDER = ["agent-desktop", "cua", "ocu"];
  var state = {
    platform: "",
    selected: "agent-desktop",
    summaries: {},
    detail: null,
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
      if (ORDER.indexOf(msg.selected) >= 0) {
        state.selected = msg.selected;
      }
      state.summaries = msg.summaries || {};
      // A detail for a provider other than the selection is a stale answer to
      // a click the user already moved past; keep the loading placeholder.
      state.detail =
        msg.detail && msg.detail.id === state.selected ? msg.detail : null;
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

  // ---------- shared controls ----------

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

  /** on/off switch for one provider. Turning off never prompts; turning on
   *  asks the host, which owns the confirmation and the cleanup. */
  function toggle(id, on, disabled, title) {
    var b = el("button", "switch" + (on ? " on" : ""));
    b.type = "button";
    b.setAttribute("role", "switch");
    b.setAttribute("aria-checked", on ? "true" : "false");
    b.setAttribute("aria-label", title || "Enable Computer Use");
    if (title) {
      b.title = title;
    }
    b.disabled = !!disabled || !!state.busy;
    b.addEventListener("click", function (e) {
      e.stopPropagation();
      if (b.disabled) {
        return;
      }
      post({ type: on ? "deactivateProvider" : "activateProvider", id: id });
    });
    return b;
  }

  function installButton(id, label) {
    return button(
      label,
      function () {
        post({ type: "installProvider", id: id });
      },
      { title: "Shows the exact command, then runs it in a terminal" },
    );
  }

  // ---------- provider rows ----------

  function summaryOf(id) {
    return state.summaries[id] || null;
  }

  function statusPill(s) {
    if (!s) {
      return pill("Reading…", "unknown");
    }
    if (!s.installed) {
      return pill("Not installed", "off");
    }
    if (s.active) {
      return s.attention ? pill("Active", "warn") : pill("Active", "ok");
    }
    if (s.attention) {
      return pill("Needs attention", "warn");
    }
    return pill("Installed", "off");
  }

  function providerDescriptions() {
    return {
      "agent-desktop":
        "Vercel Labs · accessibility tree, headless by default, no MCP server",
      cua: "trycua · background daemon with its own Accessibility grant",
      ocu: "iFurySt · 9 MCP tools and a JavaScript API",
    };
  }

  function providerRow(id) {
    var s = summaryOf(id);
    var selected = state.selected === id;
    // A div with a button role, not a <button>: the switch inside is a real
    // button and interactive elements cannot nest.
    var b = el("div", "provider" + (selected ? " selected" : ""));
    b.setAttribute("role", "button");
    b.setAttribute("tabindex", "0");
    b.setAttribute("aria-pressed", selected ? "true" : "false");
    if (s) {
      b.setAttribute(
        "aria-label",
        s.label + (s.active ? ", active" : s.note ? ", " + s.note : ""),
      );
    }
    function choose() {
      if (state.selected === id) {
        return;
      }
      state.selected = id;
      state.detail = null;
      render();
      post({ type: "selectProvider", id: id });
    }
    b.addEventListener("click", choose);
    b.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        choose();
      }
    });

    b.appendChild(el("span", "radio"));

    var text = el("div", "provider-text");
    var nameRow = el("div", "provider-name");
    nameRow.appendChild(el("span", null, s ? s.label : id));
    if (id === "agent-desktop") {
      nameRow.appendChild(el("span", "tag", "default"));
    }
    if (s && s.version) {
      nameRow.appendChild(el("span", "row-desc", "v" + s.version));
    }
    text.appendChild(nameRow);
    text.appendChild(
      el("div", "provider-desc", providerDescriptions()[id] || ""),
    );
    if (s && s.note) {
      text.appendChild(el("div", "provider-note", s.note));
    }
    b.appendChild(text);

    var actions = el("div", "provider-actions");
    if (state.pending.agentDesktopSkill && id === "agent-desktop" && !s?.active) {
      actions.appendChild(pill("Installing…", "warn"));
    } else {
      actions.appendChild(statusPill(s));
    }
    if (s && !s.installed) {
      actions.appendChild(installButton(id, "Install"));
    } else {
      actions.appendChild(
        toggle(
          id,
          !!(s && s.active),
          !s,
          (s && s.active ? "Turn off " : "Turn on ") + (s ? s.label : id),
        ),
      );
    }
    b.appendChild(actions);
    return b;
  }

  function banner() {
    var active = ORDER.filter(function (id) {
      var s = summaryOf(id);
      return s && s.active;
    });
    var sel = summaryOf(state.selected);
    if (active.length > 1) {
      var warn = el("div", "banner warn");
      warn.appendChild(
        el(
          "span",
          "banner-text",
          active.length +
            " providers are wired at once. Keep one: switching turns the others off.",
        ),
      );
      if (sel && !sel.active) {
        warn.appendChild(
          button("Switch to " + sel.label, function () {
            post({ type: "activateProvider", id: state.selected });
          }),
        );
      }
      return warn;
    }
    if (active.length === 1 && active[0] !== state.selected && sel) {
      var b = el("div", "banner");
      b.appendChild(
        el(
          "span",
          "banner-text",
          summaryOf(active[0]).label + " is currently active.",
        ),
      );
      b.appendChild(
        button("Switch to " + sel.label, function () {
          post({ type: "activateProvider", id: state.selected });
        }),
      );
      return b;
    }
    return null;
  }

  // ---------- skill row (shared shape) ----------

  function skillRow(id, skill, installLabel) {
    if (!skill) {
      return null;
    }
    var pending = state.pending.agentDesktopSkill && id === "agent-desktop";
    var control = el("div", "row-actions");
    var pillText = pending
      ? "Installing…"
      : skill.present
        ? skill.enabled
          ? "On"
          : "Off"
        : "Missing";
    control.appendChild(
      pill(
        pillText,
        pending ? "warn" : skill.present ? (skill.enabled ? "ok" : "off") : "off",
        null,
        skill.target || skill.root || "",
      ),
    );
    if (!skill.present && !pending) {
      control.appendChild(
        button(
          installLabel || "Install skill",
          function () {
            post({ type: "installSkill", id: id });
          },
          { title: "Runs the repo's skills installer in a terminal" },
        ),
      );
    }
    var desc = skill.present
      ? skill.target
      : "Not on disk yet — the installer adds it to your skills directory.";
    if (skill.present && skill.shared) {
      desc +=
        " That directory is shared with other agents; this switch only changes what Claude Code loads.";
    }
    if (skill.present && !skill.claudeLinked) {
      desc += " Linked for other agents only — Claude Code does not load it.";
    }
    return row("Skill", desc, control, "path-row");
  }

  // ---------- agent-desktop ----------

  function grantText(v) {
    return v === true ? "Granted" : v === false ? "Denied" : "Unknown";
  }

  function grantPill(v, guide) {
    if (v === true) {
      return pill("Granted", "ok", null, "Read from agent-desktop itself");
    }
    if (v === false) {
      return pill("Grant", "warn", guide, "Opens the provider's permission guide");
    }
    return pill("Unknown", "unknown", guide, "Click to open the permission guide");
  }

  function agentDesktopSection(d) {
    var out = [];
    var s = d.summary;
    var guide = function () {
      post({ type: "openPermissionGuide", id: "agent-desktop" });
    };

    var enable = el("section", "card");
    enable.appendChild(
      row(
        "Enable Agent Desktop",
        s.active
          ? "Active — the agent reads the snapshot/ref guide from the skill and runs the CLI. Without an MCP server, the tools cost no context until the skill tells the agent to run it."
          : !d.cli
            ? "Install the CLI first — without the binary the skill has nothing to call."
            : state.busy === "activate"
              ? "Enabling…"
              : "Turning this on loads the agent-desktop skill in new sessions. No MCP server is written.",
        toggle("agent-desktop", s.active, !d.cli, "Enable Agent Desktop"),
      ),
    );
    out.push(enable);

    var cliCard = el("section", "card");
    var cliControl = el("div", "row-actions");
    if (d.cli) {
      if (d.cli.version) {
        cliControl.appendChild(pill("v" + d.cli.version, "ok"));
      }
      cliControl.appendChild(installButton("agent-desktop", "Reinstall"));
    } else {
      cliControl.appendChild(pill("Not found", "off"));
      cliControl.appendChild(installButton("agent-desktop", "Install"));
    }
    cliCard.appendChild(
      row(
        "agent-desktop CLI",
        d.cli
          ? d.cli.path
          : "Install with npm install -g agent-desktop (or Homebrew), then press Refresh.",
        cliControl,
        "path-row",
      ),
    );
    out.push(cliCard);

    var skill = skillRow("agent-desktop", d.skill);
    if (skill) {
      var skillCard = el("section", "card");
      skillCard.appendChild(skill);
      out.push(skillCard);
    }

    if (state.platform === "darwin") {
      var perms = el("section", "card group");
      perms.appendChild(
        row(
          "Accessibility",
          "Read and drive UI elements",
          grantPill(d.permissions.accessibility, guide),
        ),
      );
      perms.appendChild(
        row(
          "Screen Recording",
          "Capture the screen",
          grantPill(d.permissions.screenRecording, guide),
        ),
      );
      perms.appendChild(
        row(
          "Automation",
          "Drive other apps through Apple Events",
          pill(
            grantText(d.permissions.automation),
            d.permissions.automation ? "ok" : "unknown",
          ),
        ),
      );
      perms.appendChild(
        el(
          "div",
          "card-note",
          "macOS grants these to the app that launches the CLI — here, VS " +
            "Code. agent-desktop has no helper of its own, so a terminal " +
            "session shows the terminal's grants instead.",
        ),
      );
      if (d.permissions.error) {
        perms.appendChild(el("div", "card-note", d.permissions.error));
      }
      perms.appendChild(
        row(
          "System Settings",
          "Opens the Accessibility pane directly",
          link("Open", function () {
            post({ type: "openPrivacySettings", pane: "accessibility" });
          }),
        ),
      );
      out.push(perms);
    }

    if (d.supportedSurfaces && d.supportedSurfaces.length) {
      var details = el("details", "links");
      details.appendChild(el("summary", null, "Supported surfaces"));
      details.appendChild(
        row(
          "What the CLI can present",
          d.supportedSurfaces.join(", "),
          null,
          "muted-row",
        ),
      );
      var card = el("section", "card");
      card.appendChild(details);
      out.push(card);
    }
    return out;
  }

  // ---------- Cua ----------

  function cuaSkillSection(d) {
    var group = el("section", "card group");
    var links = d.skillLinks;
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
          pill(missing + " missing", "warn", function () {
            post({ type: "updateSkill", id: "cua" });
          }, "Click to refresh the pack, which re-creates the links"),
        );
      }
    } else {
      actions.appendChild(
        pill(
          d.skill.present ? "Linked" : "Missing",
          d.skill.present ? "ok" : "off",
        ),
      );
    }
    actions.appendChild(
      button(
        "Update pack",
        function () {
          post({ type: "updateSkill", id: "cua" });
        },
        {
          disabled: state.busy === "skill",
          title: "Runs \"cua-driver skills update\" — refreshes the guide the agent reads",
        },
      ),
    );
    group.appendChild(
      row(
        "Skill pack",
        d.skill.enabled
          ? "Teaches the agent the driver's own workflow: snapshot, act on an " +
            "element token, verify from fresh state. The same pack is linked " +
            "into every agent the driver finds, not only Claude Code."
          : "The pack is linked but switched off for Claude Code; switching " +
            "Cua on restores it.",
        actions,
      ),
    );
    if (!links) {
      group.appendChild(
        row(
          "Claude Code",
          "The driver did not answer a link report; this is the directory " +
            "Claude Code reads.",
          pill(d.skill.present ? "Linked" : "Missing", d.skill.present ? "ok" : "off"),
        ),
      );
      return group;
    }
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
                post({ type: "updateSkill", id: "cua" });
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

  function permissionRow(title, desc, value, pane, paneLabel) {
    var control;
    if (value === true) {
      control = pill("Granted", "ok", null, "Granted through the CuaDriver daemon");
    } else if (value === false) {
      control = pill(
        "Grant",
        "warn",
        function () {
          post({ type: "openPermissionGuide", id: "cua" });
        },
        "Runs \"cua-driver permissions grant\" in a terminal — the macOS " +
          "dialogs then name Cua Driver, not VS Code",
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

  function cuaSection(d) {
    var out = [];
    var s = d.summary;

    var enable = el("section", "card");
    var desc = s.active
      ? "Active — the cua-computer-use MCP server is registered with Claude " +
        "Code and the skill pack is installed."
      : !d.installed
        ? "Install Cua Driver first — without the binary there is nothing " +
          "for the MCP server to start."
        : state.busy
          ? "Working…"
          : "Turning this on registers the cua-computer-use MCP server and " +
            "installs the skill pack.";
    enable.appendChild(
      row(
        "Enable Cua Driver",
        desc,
        toggle("cua", s.active, !d.installed, "Enable Cua Driver"),
      ),
    );
    out.push(enable);

    if (state.platform === "darwin") {
      var perms = el("section", "card group");
      perms.appendChild(
        permissionRow(
          "Accessibility",
          "Read/drive UI elements + synthesize input",
          d.permissions.accessibility,
          "accessibility",
          "System Settings",
        ),
      );
      perms.appendChild(
        permissionRow(
          "Screen Recording",
          "Capture the screen",
          d.permissions.screenRecording,
          "screen-recording",
          "System Settings",
        ),
      );
      if (d.permissions.error) {
        perms.appendChild(el("div", "card-note", d.permissions.error));
      }
      out.push(perms);
    }

    var driver = el("section", "card");
    var right = el("div", "row-actions");
    if (d.installed) {
      right.appendChild(pill("v" + d.installed.version, "ok"));
      right.appendChild(installButton("cua", "Reinstall"));
    } else {
      right.appendChild(pill("Not installed", "off"));
      right.appendChild(installButton("cua", "Install"));
    }
    driver.appendChild(
      row(
        "Cua Driver",
        d.installed
          ? d.installed.path
          : "Background driver for macOS app control. Installs CuaDriver.app, " +
            "which holds its own Accessibility and Screen Recording grants.",
        right,
        "path-row",
      ),
    );
    out.push(driver);

    out.push(cuaSkillSection(d));
    return out;
  }

  // ---------- OCU ----------

  function ocuSection(d) {
    var out = [];
    var s = d.summary;

    var enable = el("section", "card");
    enable.appendChild(
      row(
        "Enable Open Computer Use",
        s.active
          ? "Active — the open-computer-use MCP server gives the agent nine " +
            "tools; the skill explains how to drive them."
          : !d.cli
            ? "Install the CLI first — the npm package carries the MCP server."
            : "Turning this on registers the open-computer-use MCP server and " +
              "switches its skill on.",
        toggle("ocu", s.active, !d.cli, "Enable Open Computer Use"),
      ),
    );
    out.push(enable);

    var cli = el("section", "card");
    var cliRight = el("div", "row-actions");
    if (d.cli) {
      if (d.cli.version) {
        cliRight.appendChild(pill("v" + d.cli.version, "ok"));
      }
      cliRight.appendChild(installButton("ocu", "Reinstall"));
    } else {
      cliRight.appendChild(pill("Not found", "off"));
      cliRight.appendChild(installButton("ocu", "Install"));
    }
    cli.appendChild(
      row(
        "ocu CLI",
        d.cli ? d.cli.path : "Install with npm install -g open-computer-use.",
        cliRight,
        "path-row",
      ),
    );
    out.push(cli);

    var mcp = el("section", "card");
    mcp.appendChild(
      row(
        "MCP server",
        d.mcp.present
          ? "open-computer-use is defined at user scope" +
            (d.mcp.enabled ? "." : ", but disabled for this project.")
          : "No user-scope definition yet; switching OCU on writes one.",
        pill(
          d.mcp.present ? (d.mcp.enabled ? "Registered" : "Disabled") : "Missing",
          d.mcp.present ? (d.mcp.enabled ? "ok" : "off") : "off",
        ),
      ),
    );
    out.push(mcp);

    var skill = skillRow("ocu", d.skill, "Install skill");
    if (skill) {
      var skillCard = el("section", "card");
      skillCard.appendChild(skill);
      out.push(skillCard);
    }

    if (state.platform === "darwin") {
      var perms = el("section", "card group");
      var guide = function () {
        post({ type: "openPermissionGuide", id: "ocu" });
      };
      perms.appendChild(
        row(
          "Accessibility",
          "Granted to OCU's own helper app, not VS Code",
          grantPill(d.permissions.accessibility, guide),
        ),
      );
      perms.appendChild(
        row(
          "Screen Recording",
          "Granted to OCU's own helper app",
          grantPill(d.permissions.screenRecording, guide),
        ),
      );
      perms.appendChild(
        row(
          "Permission guide",
          "Runs \"ocu doctor\" in a terminal and launches its onboarding",
          button("Run doctor", guide),
        ),
      );
      if (d.permissions.error) {
        perms.appendChild(el("div", "card-note", d.permissions.error));
      }
      out.push(perms);
    }
    return out;
  }

  /** Every section builder returns a list, so one provider can contribute
   *  several cards without the caller caring how many. */
  function detailSections() {
    var d = state.detail;
    if (!d) {
      return [el("div", "card-note", "Reading this provider…")];
    }
    if (d.id === "agent-desktop") {
      return agentDesktopSection(d);
    }
    if (d.id === "cua") {
      return cuaSection(d);
    }
    return ocuSection(d);
  }

  function footer() {
    var f = el("div", "footer");
    f.appendChild(
      link(
        "Provider docs",
        function () {
          post({ type: "openDocs", id: state.selected });
        },
        "Opens the selected provider's documentation",
      ),
    );
    f.appendChild(el("span", "sep", "·"));
    f.appendChild(
      el(
        "span",
        "hint",
        "Claude Code reads MCP configuration and skill settings when a " +
          "session starts; open a new conversation to see the change.",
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
          "your pointer and focus stay yours. Pick one provider; switching " +
          "turns the others off without uninstalling anything.",
      ),
    );
    var flash = flashBar();
    if (flash) {
      app.appendChild(flash);
    }
    var b = banner();
    if (b) {
      app.appendChild(b);
    }
    var list = el("div", "providers");
    for (var i = 0; i < ORDER.length; i++) {
      list.appendChild(providerRow(ORDER[i]));
    }
    app.appendChild(list);
    var sections = detailSections();
    for (var j = 0; j < sections.length; j++) {
      app.appendChild(sections[j]);
    }
    app.appendChild(footer());
    window.scrollTo(0, scroll);
  }

  render();
})();
