/* Claude Knowledge Panel webview script.
 *
 * Renders the session's task list, plan, skills and memory files. No framework,
 * no network, everything built with DOM APIs and textContent so a session
 * title or a task's text cannot inject markup. Icons are inline SVG
 * (Codicons-style strokes) rather than glyph characters, which render
 * inconsistently across the fallback fonts of a sidebar webview.
 *
 * Workflow runs and background shell processes used to be rendered here; they
 * moved to the Context panel, which is where a running process gets noticed.
 * Their renderer is media/knowledge-section.js, loaded only by that panel.
 */
(function () {
  "use strict";

  var app = document.getElementById("app");
  var collapsed = { todos: false, plan: false, skills: false, memory: false };
  // Which sections the user has clicked. Untouched ones follow their content:
  // empty collapses itself, non-empty expands. A clicked one never changes on
  // its own again, so an opened section stays open across refreshes.
  var touched = { todos: false, plan: false, skills: false, memory: false };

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
    if (msg.type === "snapshot") {
      render(msg.payload);
    } else if (msg.type === "error") {
      renderError(msg.message);
    }
  });

  // ---------- icons (16x16, currentColor) ----------

  var SVGNS = "http://www.w3.org/2000/svg";
  function icon(paths, cls) {
    var svg = document.createElementNS(SVGNS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "14");
    if (cls) {
      svg.setAttribute("class", cls);
    }
    paths.forEach(function (p) {
      var node = document.createElementNS(SVGNS, "path");
      Object.keys(p).forEach(function (k) {
        node.setAttribute(k, p[k]);
      });
      svg.appendChild(node);
    });
    return svg;
  }

  var ICONS = {
    circle: [{ d: "M8 3.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9z", fill: "none", stroke: "currentColor", "stroke-width": "1.2" }],
    dot: [{ d: "M8 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8z", fill: "currentColor" }],
    checkCircle: [
      { d: "M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2z", fill: "none", stroke: "currentColor", "stroke-width": "1.2" },
      { d: "M5.2 8.1l1.9 1.9 3.7-3.9", fill: "none", stroke: "currentColor", "stroke-width": "1.4", "stroke-linecap": "round", "stroke-linejoin": "round" },
    ],
    diamond: [{ d: "M8 3.5L12.5 8 8 12.5 3.5 8z", fill: "none", stroke: "currentColor", "stroke-width": "1.2", "stroke-linejoin": "round" }],
    diamondFill: [{ d: "M8 3.5L12.5 8 8 12.5 3.5 8z", fill: "currentColor" }],
    book: [
      { d: "M3 3.5A1.5 1.5 0 0 1 4.5 2H13v10.5H4.5A1.5 1.5 0 0 0 3 14z", fill: "none", stroke: "currentColor", "stroke-width": "1.2", "stroke-linejoin": "round" },
      { d: "M3 14a1.5 1.5 0 0 1 1.5-1.5H13", fill: "none", stroke: "currentColor", "stroke-width": "1.2", "stroke-linecap": "round" },
    ],
    zap: [{ d: "M9 2L4 9h3.5L7 14l5-7H8.5z", fill: "none", stroke: "currentColor", "stroke-width": "1.2", "stroke-linejoin": "round" }],
    file: [{ d: "M5.5 2H11l3 3v9h-8.5z", fill: "none", stroke: "currentColor", "stroke-width": "1.2", "stroke-linejoin": "round" }, { d: "M11 2v3h3", fill: "none", stroke: "currentColor", "stroke-width": "1.2", "stroke-linejoin": "round" }],
    fileOpen: [{ d: "M3 4.5A1.5 1.5 0 0 1 4.5 3H7l1.5 2h4a1.5 1.5 0 0 1 1.5 1.5V11H3z", fill: "none", stroke: "currentColor", "stroke-width": "1.1", "stroke-linejoin": "round" }, { d: "M3 11h10l-1 3H4z", fill: "none", stroke: "currentColor", "stroke-width": "1.1", "stroke-linejoin": "round" }],
  };

  // ---------- formatting ----------

  function fmtBytes(n) {
    if (!n || n < 1) {
      return "0 B";
    }
    if (n < 1024) {
      return n + " B";
    }
    if (n < 1024 * 1024) {
      return Math.round(n / 1024) + "K";
    }
    return (n / (1024 * 1024)).toFixed(1) + "M";
  }

  function fmtAgo(ms) {
    if (!ms) {
      return "";
    }
    var s = (Date.now() - ms) / 1000;
    if (s < 0) {
      return "just now";
    }
    if (s < 60) {
      return Math.round(s) + "s ago";
    }
    if (s < 3600) {
      return Math.floor(s / 60) + "m ago";
    }
    if (s < 86400) {
      return Math.floor(s / 3600) + "h ago";
    }
    if (s < 86400 * 7) {
      return Math.floor(s / 86400) + "d ago";
    }
    return new Date(ms).toISOString().slice(0, 10);
  }

  // ---------- dom ----------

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

  /**
   * Section headers match the Context panel exactly: a ▼ glyph, a normal-case
   * semibold title, a plain muted badge, no leading icon. The two views sit in
   * the same sidebar, so a divergent header style reads as two extensions.
   * Icons stay inside the sections where they carry meaning.
   */
  function section(key, title, _iconPaths, badge, builder) {
    var s = el("div", "section" + (collapsed[key] ? " collapsed" : ""));
    var head = el("div", "section-head");
    head.appendChild(el("span", "chev", "▼"));
    head.appendChild(el("span", "section-title", title));
    if (badge) {
      head.appendChild(badge);
    }
    head.addEventListener("click", function () {
      collapsed[key] = !collapsed[key];
      // Once the user has clicked a header, their choice sticks: a later
      // refresh must not re-collapse a section they opened, nor re-open one
      // they closed just because its contents changed.
      touched[key] = true;
      s.classList.toggle("collapsed");
    });
    s.appendChild(head);
    var body = el("div", "section-body");
    // One section's builder must never take the rest of the panel with it: a
    // throw here previously aborted render() mid-way, so a single bad row left
    // only the sections before it on screen.
    try {
      builder(body);
    } catch (e) {
      body.textContent = "";
      body.appendChild(el("div", "warn-box", "Could not render this section: " + (e && e.message ? e.message : String(e))));
    }
    s.appendChild(body);
    // An empty section collapses itself until the user asks otherwise. Four
    // expanded headers each saying "no plan file" / "no skills invoked" is a
    // wall of absence; the title plus an empty badge already says it. This is
    // decided per render and only while untouched, so filling in a task list
    // later expands the section on its own.
    if (!touched[key]) {
      var isEmpty = !body.querySelector(".todo, .skill, .file, .card");
      if (isEmpty) {
        collapsed[key] = true;
        s.classList.add("collapsed");
      } else if (collapsed[key]) {
        collapsed[key] = false;
        s.classList.remove("collapsed");
      }
    }
    return s;
  }

  /** Plain header badge, styled in CSS to mirror panel.css's section-badge. */
  function countBadge(text, tone) {
    return el("span", "section-badge" + (tone ? " tone-" + tone : ""), text);
  }

  function emptyState(iconPaths, text) {
    var d = el("div", "empty-state");
    var i = el("span", "empty-icon");
    i.appendChild(icon(iconPaths));
    d.appendChild(i);
    d.appendChild(el("span", null, text));
    return d;
  }

  // ---------- tasks ----------

  function todoRow(t) {
    var r = el("div", "todo" + (t.status === "completed" ? " done" : t.status === "in_progress" ? " active" : ""));
    var mark = el("span", "todo-mark");
    if (t.status === "completed") {
      mark.appendChild(icon(ICONS.checkCircle, "ic-ok"));
    } else if (t.status === "in_progress") {
      var sp = icon(ICONS.dot, "ic-run spin");
      mark.appendChild(sp);
    } else {
      mark.appendChild(icon(ICONS.circle, "ic-idle"));
    }
    r.appendChild(mark);

    var body = el("div", "todo-body");
    body.appendChild(el("div", "todo-text", t.content));
    if (t.status === "in_progress" && t.activeForm && t.activeForm !== t.content) {
      body.appendChild(el("div", "todo-form", t.activeForm));
    }

    var meta = el("div", "row-meta");
    if (t.id && t.id.indexOf("todo-") !== 0) {
      meta.appendChild(el("span", "meta-chip", "#" + t.id));
    }
    if (t.blockedBy && t.blockedBy.length) {
      meta.appendChild(el("span", "meta-chip", "after " + t.blockedBy.map(shortId).join(", ")));
    }
    if (t.blocks && t.blocks.length) {
      meta.appendChild(el("span", "meta-chip", "blocks " + t.blocks.map(shortId).join(", ")));
    }
    if (meta.children.length) {
      body.appendChild(meta);
    }
    r.appendChild(body);
    return r;
  }

  function shortId(id) {
    return "#" + String(id);
  }

  function todoBadge(list) {
    var done = 0;
    var total = 0;
    var running = 0;
    (list.items || []).forEach(function (t) {
      if (t.status === "deleted") {
        return;
      }
      total++;
      if (t.status === "completed") {
        done++;
      }
      if (t.status === "in_progress") {
        running++;
      }
    });
    if (!total) {
      return null;
    }
    var b = countBadge(done + "/" + total, done === total ? "ok" : running ? "run" : "");
    b.title = done + " of " + total + " complete" + (running ? ", " + running + " in progress" : "");
    return b;
  }

  function renderTodos(body, todos) {
    var items = (todos && todos.items) || [];
    if (!items.length) {
      body.appendChild(
        emptyState(
          ICONS.checkCircle,
          todos && todos.source === "none" ? "No task list for this session." : "No task list recorded yet.",
        ),
      );
      return;
    }
    var order = { in_progress: 0, pending: 1, completed: 2, deleted: 3 };
    items
      .slice()
      .sort(function (a, b) {
        var d = (order[a.status] || 9) - (order[b.status] || 9);
        if (d) {
          return d;
        }
        return String(a.id).localeCompare(String(b.id), undefined, { numeric: true });
      })
      .forEach(function (t) {
        body.appendChild(todoRow(t));
      });
  }

  // ---------- plan ----------

  function renderPlan(body, plan) {
    if (!plan) {
      body.appendChild(emptyState(ICONS.book, "No plan file for this session."));
      return;
    }
    var card = el("div", "card plan-card" + (plan.confirmed ? "" : " inferred"));
    card.setAttribute("role", "button");
    card.tabIndex = 0;
    card.title = plan.confirmed ? "Open " + plan.path : "Open " + plan.path + " (path inferred by recency)";

    var head = el("div", "card-head");
    var fi = el("span", "card-icon plan-" + (plan.confirmed ? "on" : "off"));
    fi.appendChild(icon(plan.confirmed ? ICONS.diamondFill : ICONS.diamond));
    head.appendChild(fi);
    var nameWrap = el("div", "card-main");
    nameWrap.appendChild(el("div", "card-title", plan.name));
    nameWrap.appendChild(el("div", "card-sub", (plan.confirmed ? "Named in transcript" : "Inferred · newest file")));
    head.appendChild(nameWrap);
    head.appendChild(el("span", "card-time", fmtAgo(plan.modifiedAt)));
    card.appendChild(head);

    if (plan.preview) {
      card.appendChild(el("div", "card-preview", plan.preview));
    }
    card.appendChild(el("div", "card-path", plan.path + " · " + fmtBytes(plan.bytes)));

    var open = function () {
      api.postMessage({ type: "openFile", path: plan.path });
    };
    card.addEventListener("click", open);
    card.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        open();
      }
    });
    body.appendChild(card);
  }

  // ---------- skills ----------

  function renderSkills(body, skills) {
    if (!skills || !skills.length) {
      body.appendChild(emptyState(ICONS.zap, "No skills invoked this session."));
      return;
    }
    skills.forEach(function (s) {
      var r = el("div", "skill");
      var mk = el("span", "skill-mark");
      mk.appendChild(icon(ICONS.zap));
      r.appendChild(mk);
      var main = el("div", "skill-body");
      var head = el("div", "skill-head");
      head.appendChild(el("span", "skill-name", s.name));
      if (s.count > 1) {
        head.appendChild(countBadge("×" + s.count, "count"));
      }
      if (s.lastAt) {
        head.appendChild(el("span", "skill-time", fmtAgo(s.lastAt)));
      }
      main.appendChild(head);
      if (s.lastArgs) {
        main.appendChild(el("div", "skill-args", s.lastArgs));
      }
      r.appendChild(main);
      body.appendChild(r);
    });
  }

  // ---------- memory ----------

  function renderMemory(body, memory, memoryDir) {
    var files = memory || [];
    if (!files.length) {
      body.appendChild(
        emptyState(ICONS.book, memoryDir ? "No memory files in this project." : "No memory directory for this project."),
      );
      return;
    }
    files.forEach(function (m) {
      var f = el("div", "file" + (m.loaded ? " is-loaded" : ""));
      f.setAttribute("role", "button");
      f.tabIndex = 0;
      f.title = (m.loaded ? "Loaded by this session — open " : "On disk, not loaded by this session — open ") + m.path;
      var mk = el("span", "file-mark" + (m.isIndex ? " index" : ""));
      mk.appendChild(icon(m.loaded ? (m.isIndex ? ICONS.book : ICONS.fileOpen) : ICONS.file));
      f.appendChild(mk);
      f.appendChild(el("span", "file-name", m.relative));
      var time = fmtAgo(m.modifiedAt);
      if (time) {
        f.appendChild(el("span", "file-value", time));
      }
      var open = function () {
        api.postMessage({ type: "openFile", path: m.path });
      };
      f.addEventListener("click", open);
      f.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          open();
        }
      });
      body.appendChild(f);
    });
  }

  // ---------- header ----------

  function renderHeader(p, hasSession) {
    var h = el("div", "header");
    var wrap = el("div", "session-meta");
    var name = hasSession ? p.session.title || p.session.sessionId.slice(0, 8) : "No session";
    wrap.appendChild(el("div", "session-name", name));
    h.appendChild(wrap);
    // The pulsing/grey dot already encodes run state (same as the Context
    // panel header), so no redundant "running"/"idle" text label.
    var st = hasSession ? p.session.status : "idle";
    var dot = el("span", "status-dot " + (st === "busy" ? "busy" : "idle"));
    dot.title = st === "busy" ? "Session is running" : "Session idle";
    h.appendChild(dot);
    return h;
  }

  // ---------- render ----------

  function render(p) {
    app.textContent = "";
    var hasSession = p && p.session && p.session.sessionId;
    app.appendChild(renderHeader(p, hasSession));

    (p && p.warnings ? p.warnings : []).forEach(function (w) {
      app.appendChild(el("div", "warn-box", w));
    });
    ((p && p.todos && p.todos.errors) || []).forEach(function (e) {
      app.appendChild(el("div", "warn-box", e));
    });

    if (!hasSession) {
      app.appendChild(emptyState(ICONS.fileOpen, "No Claude Code session detected. Open a Claude tab, or pick a session."));
      return;
    }

    app.appendChild(section("todos", "Tasks", ICONS.checkCircle, todoBadge(p.todos), function (b) {
      renderTodos(b, p.todos);
    }));

    // The plan card already shows its modified time, so no section badge.
    app.appendChild(section("plan", "Plan", ICONS.book, null, function (b) {
      renderPlan(b, p.plan);
    }));
    app.appendChild(
      section("skills", "Skills", ICONS.zap, p.skills && p.skills.length ? countBadge(String(p.skills.length)) : null, function (b) {
        renderSkills(b, p.skills);
      }),
    );
    var loadedCount = (p.memory || []).filter(function (m) {
      return m.loaded;
    }).length;
    app.appendChild(
      section(
        "memory",
        "Memory",
        ICONS.diamond,
        p.memory && p.memory.length ? countBadge(loadedCount + "/" + p.memory.length, loadedCount ? "ok" : "") : null,
        function (b) {
          renderMemory(b, p.memory, p.memoryDir);
        },
      ),
    );
  }

  function renderError(msg) {
    app.textContent = "";
    app.appendChild(el("div", "warn-box", String(msg || "Unknown error")));
  }
})();
