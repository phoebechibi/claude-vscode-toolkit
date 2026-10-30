/* Workflow and Background section renderers, shared by both panels.
 *
 * These sections live in the Context panel now, but the renderer is its own file
 * rather than inline in panel.js: it is ~380 lines of tree-walking that has
 * nothing to do with token counts, and panel.js is deliberately about context
 * numbers.
 *
 * There is no module system here — the webview CSP only allows nonce'd scripts,
 * so no ESM import — so this file assigns one global and panel.js reads it.
 * It must therefore be loaded BEFORE panel.js in the shell.
 *
 * Both panels call in with their own callbacks: each webview acquires its own
 * `acquireVsCodeApi()` handle, so `postMessage` cannot be shared.
 */
(function () {
  "use strict";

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
    dot: [{ d: "M8 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8z", fill: "currentColor" }],
    check: [{ d: "M4 8.2l2.4 2.4L12 5", fill: "none", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round", "stroke-linejoin": "round" }],
    x: [{ d: "M5 5l6 6M11 5l-6 6", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round" }],
    ban: [
      { d: "M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2z", fill: "none", stroke: "currentColor", "stroke-width": "1.2" },
      { d: "M4.2 11.8L11.8 4.2", fill: "none", stroke: "currentColor", "stroke-width": "1.3", "stroke-linecap": "round" },
    ],
    // A parent with two children: one run fanning out into subagents.
    workflow: [
      { d: "M5 2.6h6v2.8H5z", fill: "none", stroke: "currentColor", "stroke-width": "1.2", "stroke-linejoin": "round" },
      { d: "M2.6 10.6h4v2.8h-4zM9.4 10.6h4v2.8h-4z", fill: "none", stroke: "currentColor", "stroke-width": "1.2", "stroke-linejoin": "round" },
      { d: "M8 5.4v2.2H4.6v3M8 7.6h3.4v3", fill: "none", stroke: "currentColor", "stroke-width": "1.1", "stroke-linecap": "round" },
    ],
    stop: [{ d: "M4.2 4.2h7.6v7.6H4.2z", fill: "currentColor" }],
  };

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

  function statusPill(text, cls) {
    var p = el("span", "pill pill-" + cls);
    p.appendChild(icon(ICONS.dot, "pill-dot"));
    p.appendChild(el("span", null, text));
    return p;
  }

  function truncate(s, n) {
    s = String(s ?? "");
    return s.length > n ? s.slice(0, n - 1) + "…" : s;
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

  /** Plain header badge, styled in CSS to mirror the Context panel's. */
  function countBadge(text, tone) {
    return el("span", "section-badge" + (tone ? " tone-" + tone : ""), text);
  }

  // ---------- workflow runs ----------

  function workflowBadge(runs) {
    var list = runs || [];
    if (!list.length) {
      return null;
    }
    var live = list.filter(function (r) {
      return r.status === "running";
    }).length;
    var short = list.filter(function (r) {
      return r.status === "incomplete";
    }).length;
    if (live) {
      return countBadge(live + " running · " + list.length, "run");
    }
    if (short) {
      return countBadge(short + " incomplete · " + list.length, "err");
    }
    return countBadge(String(list.length));
  }

  /** done/total for one run, or for one phase inside it. */
  function tally(agents) {
    var done = 0;
    (agents || []).forEach(function (a) {
      if (a.state === "done") {
        done++;
      }
    });
    return { done: done, total: (agents || []).length };
  }

  function allAgents(r) {
    var out = [];
    (r.phases || []).forEach(function (p) {
      out = out.concat(p.agents || []);
    });
    return out.concat(r.orphanAgents || []);
  }

  /**
   * A run is a three-level tree: the run, its phases, and each phase's agents.
   * Collapsed it is one line — name plus done/total — matching how the run reads
   * in the CLI; expanding reveals the phase groups and, under each, its agents.
   *
   * `openState` is the caller's per-run-id map, so expansion survives a refresh.
   * `tipFor` supplies the hover text; the caller owns the number formatting, so
   * these rows show exactly the figures the Subagents section shows.
   */
  function renderWorkflows(body, runs, openState, onOpenAgent, tipFor) {
    if (!runs || !runs.length) {
      return;
    }
    runs.forEach(function (r) {
      var groups = (r.phases || []).slice();
      if (r.orphanAgents && r.orphanAgents.length) {
        groups.push({ title: "Ungrouped", agents: r.orphanAgents });
      }
      var open = !!openState[r.runId];
      var wrap = el("div", "wf" + (open ? " wf-open" : ""));

      var head = el("div", "wf-head");
      head.setAttribute("role", "button");
      head.tabIndex = 0;
      head.setAttribute("aria-expanded", open ? "true" : "false");

      var mark = el("span", "wf-mark");
      if (r.status === "running") {
        mark.appendChild(icon(ICONS.dot, "ic-run spin"));
      } else if (r.status === "failed") {
        mark.appendChild(icon(ICONS.x, "ic-fail"));
      } else if (r.status === "killed") {
        mark.appendChild(icon(ICONS.ban, "ic-killed"));
      } else if (r.status === "incomplete") {
        mark.appendChild(icon(ICONS.ban, "ic-stale"));
        mark.title = "stopped with subagents that never reported a result";
      } else {
        mark.appendChild(icon(ICONS.check, "ic-ok"));
      }
      head.appendChild(mark);

      var main = el("div", "wf-body");
      var line = el("div", "task-line");
      line.appendChild(el("div", "wf-name", r.name || r.runId));
      // Status sits inline, so a collapsed run is one line for every status:
      // a three-line description under every run made the list 3x as tall and
      // said nothing the run name did not.
      if (r.status === "running") {
        line.appendChild(statusPill("running", "st-running"));
      } else if (r.status === "failed") {
        line.appendChild(statusPill("failed", "st-failed"));
      } else if (r.status === "killed") {
        line.appendChild(statusPill("killed", "st-killed"));
      } else if (r.status === "incomplete") {
        line.appendChild(statusPill("no result", "st-no-result"));
      }
      var t = tally(allAgents(r));
      var countCls =
        "wf-count" + (t.total === 0 ? "" : t.done >= t.total ? " is-complete" : " is-pending");
      line.appendChild(el("span", countCls, t.done + "/" + t.total));
      line.appendChild(el("span", "task-chev", "▶"));
      main.appendChild(line);
      head.appendChild(main);
      wrap.appendChild(head);

      var detail = el("div", "wf-detail");
      if (r.description) {
        detail.appendChild(el("div", "wf-desc", truncate(r.description, 160)));
      }
      if (r.error) {
        var err = el("div", "warn-box wf-error");
        err.title = r.error;
        err.textContent = truncate(r.error.replace(/\s+/g, " ").trim(), 160);
        detail.appendChild(err);
      }
      groups.forEach(function (g) {
        var gt = tally(g.agents);
        var phase = el("div", "wf-phase");
        var phead = el("div", "wf-phase-head");
        phead.appendChild(el("span", "wf-phase-title", g.title));
        phead.appendChild(
          el(
            "span",
            "wf-count" + (gt.total === 0 ? "" : gt.done >= gt.total ? " is-complete" : " is-pending"),
            gt.done + "/" + gt.total,
          ),
        );
        phase.appendChild(phead);
        g.agents.forEach(function (a) {
          phase.appendChild(agentRow(a, r, onOpenAgent, tipFor));
        });
        detail.appendChild(phase);
      });

      if (!detail.children.length) {
        detail.appendChild(el("div", "detail-text", "No subagents recorded yet."));
      }
      wrap.appendChild(detail);

      var toggle = function () {
        if (openState[r.runId]) {
          delete openState[r.runId];
        } else {
          openState[r.runId] = true;
        }
        var isOpen = !!openState[r.runId];
        wrap.classList.toggle("wf-open", isOpen);
        head.setAttribute("aria-expanded", isOpen ? "true" : "false");
      };
      head.addEventListener("click", toggle);
      head.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          toggle();
        }
      });

      body.appendChild(wrap);
    });
  }

  /**
   * One agent row.
   *
   * Clicking opens a real editor panel (AgentTranscriptPanel). An agent's work
   * — its prompt, every tool call, its structured result — cannot be read at
   * 280px, and an inline expansion here cost more vertical space than the whole
   * phase it belongs to. The host resolves the transcript directory from its
   * own snapshot, so the row only sends the run and agent ids.
   */
  function agentRow(a, run, onOpenAgent, tipFor) {
    var row = el(
      "div",
      "wf-agent" + (a.state === "done" ? " is-done" : "") + (a.superseded ? " is-superseded" : ""),
    );
    row.appendChild(agentMark(a, run));
    var label = el("span", "wf-agent-label", a.label);
    // A retry of the same label is otherwise indistinguishable from the first
    // attempt — same text, same phase — so the attempt number is spelled out.
    if (a.attempt) {
      label.appendChild(el("span", "wf-attempt", "retry " + a.attempt));
    }
    row.appendChild(label);

    var open = a.agentId ? el("span", "task-chev", "▶") : null;
    if (open) {
      row.appendChild(open);
    }
    var title = a.agentId ? "Open this subagent's transcript" : "No transcript recorded";
    if (a.superseded) {
      title = "Abandoned, a later attempt took over — " + title;
    }
    // The caller's tip carries the transcript figures. Native title tooltips
    // are unreliable inside a webview and would stack on top of the custom
    // one, so the label moves to aria-label while the tip is showing.
    var tip = tipFor ? tipFor(a, run) : null;
    if (tip) {
      row.setAttribute("data-tip", tip);
      row.classList.add("wf-hintable");
      row.setAttribute("aria-label", title);
    } else {
      row.title = title;
    }
    if (a.agentId && onOpenAgent) {
      row.setAttribute("role", "button");
      row.tabIndex = 0;
      row.classList.add("is-action");
      var go = function () {
        onOpenAgent(run.runId, a.agentId);
      };
      row.addEventListener("click", function (ev) {
        ev.stopPropagation();
        go();
      });
      row.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          go();
        }
      });
    } else {
      row.setAttribute("aria-disabled", "true");
    }
    return row;
  }

  /**
   * One agent's leading indicator.
   *
   * The journal only records started/result, so there is no real "progress"
   * state: an undone agent in a *running* run is in flight (pulsing dot), but
   * the same undone agent once the run ended was aborted — a hollow circle
   * there read as pending work that would never finish. An attempt a retry
   * replaced gets its own muted mark (struck-through label already marks it).
   */
  function agentMark(a, run) {
    var mark = el("span", "wf-agent-mark");
    if (a.state === "done") {
      mark.appendChild(icon(ICONS.check, "ic-ok"));
    } else if (a.state === "error") {
      mark.appendChild(icon(ICONS.x, "ic-fail"));
    } else if (a.superseded) {
      mark.appendChild(icon(ICONS.ban, "ic-superseded"));
    } else if (run.status === "running") {
      mark.appendChild(icon(ICONS.dot, "ic-run spin"));
    } else {
      mark.appendChild(icon(ICONS.ban, "ic-aborted"));
    }
    return mark;
  }

  // ---------- background tasks ----------

  function backgroundBadge(tasks) {
    var live = (tasks || []).filter(function (t) {
      return t.status === "running" && !t.stale;
    }).length;
    var total = (tasks || []).length;
    if (!total) {
      return null;
    }
    return countBadge(live ? live + " running · " + total : String(total), live ? "run" : "");
  }

  /** Stable per-task key: the runtime id when there is one, else the tool_use id. */
  function bgKey(t) {
    return t.taskId || t.useId;
  }

  /**
   * One-line title for a collapsed row. A command is reduced to what identifies
   * it — the server/port/purpose — not 200 characters of shell.
   */
  function bgTitle(t) {
    var s = (t.label || "").trim();
    if (!s) {
      return t.taskId || t.useId.slice(0, 8);
    }
    var one = s.split(/\r?\n/)[0].trim();
    if (one.length <= 64) {
      return one;
    }
    return one.slice(0, 63) + "…";
  }

  function renderBackground(body, tasks, openState, onKillTask, onOpenFile) {
    if (!tasks || !tasks.length) {
      return;
    }
    tasks.forEach(function (t) {
      var key = bgKey(t);
      var open = !!openState[key];
      var r = el(
        "div",
        "task task-" + t.status + (t.stale ? " task-stale" : "") + (open ? " task-open" : ""),
      );
      // Two stacked layers: the clickable head line, then the expansion. Both
      // live in a block container — a single flex row would squeeze the detail
      // into the remaining horizontal space instead of putting it underneath.
      var headRow = el("div", "task-head");
      headRow.setAttribute("role", "button");
      headRow.tabIndex = 0;
      headRow.setAttribute("aria-expanded", open ? "true" : "false");

      var mark = el("span", "task-mark");
      if (t.stale) {
        mark.appendChild(icon(ICONS.ban, "ic-stale"));
        mark.title = "stopped with no completion recorded";
      } else if (t.status === "running") {
        mark.appendChild(icon(ICONS.dot, "ic-run spin"));
      } else if (t.status === "completed") {
        mark.appendChild(icon(ICONS.check, "ic-ok"));
      } else if (t.status === "failed") {
        mark.appendChild(icon(ICONS.x, "ic-fail"));
      } else {
        mark.appendChild(icon(ICONS.ban, "ic-killed"));
      }
      headRow.appendChild(mark);

      var main = el("div", "task-body");
      // Collapsed, a row is one line: the title (or id) plus its status, so a
      // dozen servers stay scannable. The command itself is in the expansion.
      var labelRow = el("div", "task-line");
      labelRow.appendChild(el("div", "task-label", bgTitle(t)));
      labelRow.appendChild(el("span", "task-chev", "▶"));

      var meta = el("div", "row-meta");
      if (t.status === "running") {
        meta.appendChild(statusPill("running", "st-running"));
      } else if (t.stale) {
        meta.appendChild(statusPill("no result", "st-no-result"));
      } else if (t.status === "failed") {
        meta.appendChild(statusPill("failed", "st-failed"));
      } else if (t.status === "killed") {
        meta.appendChild(statusPill("killed", "st-killed"));
      }
      // completed gets no status pill — the green check already says it.
      var when = t.endedAt ? fmtAgo(t.endedAt) : t.startedAt ? fmtAgo(t.startedAt) : "";
      if (when) {
        meta.appendChild(el("span", "meta-when", when));
      }
      if (t.taskId) {
        meta.appendChild(el("span", "meta-chip", t.taskId));
      }
      main.appendChild(labelRow);
      if (meta.children.length) {
        main.appendChild(meta);
      }
      headRow.appendChild(main);

      // Expanded: the concrete content — what was actually run, plus whatever
      // the engine reported back.
      var detail = el("div", "task-detail");
      var cmd = (t.command || "").trim();
      if (cmd && cmd !== t.label) {
        detail.appendChild(el("div", "detail-label", "Command"));
        detail.appendChild(el("div", "detail-cmd", cmd));
      }
      if (t.summary) {
        detail.appendChild(el("div", "detail-label", "Result"));
        detail.appendChild(el("div", "detail-text", t.summary));
      }
      if (t.outputFile) {
        // Path text only. The document icon that used to lead this row reads as
        // a "copy" affordance at 14px in a 260px sidebar — two overlapping
        // rectangles — and it is not one: the row opens the file. A bare
        // clickable path says what it does without the borrowed glyph.
        var out = el("div", "detail-file");
        out.appendChild(el("span", "detail-file-path", t.outputFile));
        out.title = "Open output file";
        out.addEventListener("click", function (ev) {
          ev.stopPropagation();
          if (onOpenFile) {
            onOpenFile(t.outputFile);
          }
        });
        detail.appendChild(out);
      }
      if (!detail.children.length) {
        detail.appendChild(
          el("div", "detail-text", cmd || "(no command captured)"),
        );
      }
      r.appendChild(headRow);
      r.appendChild(detail);

      var toggle = function () {
        if (openState[key]) {
          delete openState[key];
        } else {
          openState[key] = true;
        }
        var isOpen = !!openState[key];
        r.classList.toggle("task-open", isOpen);
        headRow.setAttribute("aria-expanded", isOpen ? "true" : "false");
      };
      headRow.addEventListener("click", toggle);
      headRow.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          toggle();
        }
      });

      if (t.status === "running" && !t.stale && t.liveProcess && onKillTask) {
        var stop = el("button", "task-stop");
        stop.type = "button";
        stop.title = "Force-stop this background process";
        var si = el("span", "task-stop-icon");
        si.appendChild(icon(ICONS.stop));
        stop.appendChild(si);
        stop.addEventListener("click", function (ev) {
          ev.stopPropagation();
          onKillTask(t.taskId || "", t.useId);
        });
        headRow.appendChild(stop);
      }
      body.appendChild(r);
    });
  }

  window.ClaudeKnowledgeSections = {
    icon: icon,
    ICONS: ICONS,
    workflowBadge: workflowBadge,
    renderWorkflows: renderWorkflows,
    backgroundBadge: backgroundBadge,
    renderBackground: renderBackground,
  };
})();
