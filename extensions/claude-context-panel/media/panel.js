/* Claude Context Panel webview script.
 *
 * The extension host posts `{type:"snapshot", payload}` messages; this script
 * renders them. No framework, no network. Everything is built with DOM APIs and
 * textContent so injected session titles cannot introduce markup.
 */
(function () {
  "use strict";

  var app = document.getElementById("app");
  // Workflow and Background default to EXPANDED (false), unlike Context
  // sources: they carry live state (a running process, an in-flight run) that
  // should be visible the moment the section appears. The sections themselves
  // are only rendered when the session has something in them, so an idle
  // conversation is not padded with two empty headers.
  // Workflow stays expanded: an in-flight run is state worth seeing. Background
  // starts collapsed — a finished server or build is reference history, and its
  // badge ("1 running · 3") already carries the part that matters.
  var collapsed = {
    categories: false,
    turnStats: false,
    subagents: false,
    workflow: false,
    background: true,
    sources: true,
  };
  var lastPayload = null;
  // Per-run and per-task expansion, keyed by run id / task id, so an expansion
  // survives the rebuild every refresh does.
  var wfOpen = {};
  var bgOpen = {};
  // Renderers for the two sections that moved here from the Knowledge view.
  // Loaded by knowledge-section.js, which the shell pulls in before this file.
  var K = window.ClaudeKnowledgeSections || null;

  // VS Code injects `acquireVsCodeApi` as a global into every webview iframe
  // (see workbench/contrib/webview/browser/pre/index.html). It may only be
  // acquired once, so grab the handle here and reuse it.
  //
  // Do NOT name a local helper `acquireVsCodeApi`: a function declaration is
  // hoisted and would shadow the injected global for the whole IIFE, so every
  // call would silently hit the fallback and the host would never hear from us.
  var api = (function () {
    try {
      if (typeof acquireVsCodeApi === "function") {
        return acquireVsCodeApi();
      }
    } catch (e) {
      /* fall through */
    }
    // Opened outside a webview (e.g. directly in a browser): no host to talk to.
    return { postMessage: function () {} };
  })();

  // Tell the host we are ready to receive snapshots. This is the handshake that
  // starts the refresh timer, so it must never be swallowed.
  api.postMessage({ type: "ready" });

  // A populated view is never torn down by ONE empty snapshot. Opening or
  // closing a window can make the host resolve no session for a single refresh
  // tick while focus transitions; the next tick has the right answer again.
  // Clearing on that tick (and rebuilding a frame later) was the residual
  // flicker. Two consecutive empties are required before the view clears, so a
  // genuinely ended session still does, after at most two ticks.
  var emptyStreak = 0;
  // Signature of the last painted payload (everything except builtAt), so a
  // refresh that changed nothing visible does not rebuild the tree.
  var lastRenderSig = "";
  var lastRendered = null;
  // While the pointer is inside the webview a repaint is deferred. Rebuilding
  // the DOM under the cursor removes the hovered row for a frame, which drops
  // :hover and is exactly why the custom tooltips flashed once per tick.
  var hovering = false;
  var pendingPayload = null;
  // Rows whose tooltip was pinned by a click; keyed by row label so the pin
  // survives the rebuild the next refresh does.
  var tipOpen = {};

  document.body.addEventListener("mouseenter", function () {
    hovering = true;
  });
  document.body.addEventListener("mouseleave", function () {
    hovering = false;
    if (pendingPayload) {
      var p = pendingPayload;
      pendingPayload = null;
      paint(p);
    }
  });

  function signature(p) {
    if (!p) {
      return "";
    }
    try {
      var copy = {};
      for (var k in p) {
        if (k !== "builtAt") {
          copy[k] = p[k];
        }
      }
      // The host stamps the session with Date.now() on every build; keeping it
      // would make every refresh look changed and rebuild the tree each tick.
      if (copy.session) {
        var session = {};
        for (var sk in copy.session) {
          if (sk !== "lastUpdated") {
            session[sk] = copy.session[sk];
          }
        }
        copy.session = session;
      }
      return JSON.stringify(copy);
    } catch (e) {
      return "";
    }
  }

  function sameSession(a, b) {
    return !!(a && b && a.session && b.session && a.session.sessionId === b.session.sessionId);
  }

  function paint(p) {
    lastRenderSig = signature(p);
    lastRendered = p;
    var top = document.documentElement.scrollTop || document.body.scrollTop || 0;
    try {
      render(p);
    } catch (e) {
      // render() clears the tree first, so a throw leaves a blank panel. Let
      // the next tick retry rather than skipping it as "unchanged".
      lastRenderSig = "";
      console.error("claude-context-panel: render failed", e);
      return;
    }
    document.documentElement.scrollTop = top;
    document.body.scrollTop = top;
  }

  window.addEventListener("message", function (event) {
    var msg = event.data;
    if (!msg || typeof msg !== "object") {
      return;
    }
    if (msg.type === "snapshot") {
      var p = msg.payload;
      var hasSession = !!(p && p.session && p.session.sessionId);
      var hadSession = !!(
        lastPayload && lastPayload.session && lastPayload.session.sessionId
      );
      if (!hasSession && hadSession) {
        emptyStreak++;
        if (emptyStreak < 2) {
          return; // hold the previous frame for one tick
        }
      } else {
        emptyStreak = 0;
      }
      lastPayload = p;
      if (signature(p) === lastRenderSig) {
        return; // no visible change
      }
      // Never defer a session switch: showing the wrong conversation for as
      // long as the pointer rests on the panel is worse than a repaint.
      if (hovering && sameSession(p, lastRendered)) {
        pendingPayload = p;
        return;
      }
      paint(p);
    } else if (msg.type === "error") {
      // Transient errors while we have content are likewise ignored; an empty
      // view still shows them.
      if (lastPayload && lastPayload.session) {
        return;
      }
      renderError(msg.message);
    }
  });

  // ---------- formatting ----------

  function fmtTokens(n) {
    if (n === null || n === undefined || isNaN(n)) {
      return "0";
    }
    if (n >= 1e6) {
      return trim(n / 1e6) + "M";
    }
    if (n >= 1e3) {
      return trim(n / 1e3) + "K";
    }
    return String(Math.round(n));
  }

  function trim(v) {
    return v >= 100 ? String(Math.round(v)) : v.toFixed(1);
  }

  function fmtSecs(s) {
    if (!s || s < 1) {
      return "0.0s";
    }
    if (s < 60) {
      return s.toFixed(1) + "s";
    }
    var m = Math.floor(s / 60);
    var rem = Math.round(s % 60);
    if (m < 60) {
      return m + "m " + rem + "s";
    }
    // Past an hour, minutes alone stop being readable: a real session's elapsed
    // time rendered as "1342m 28s", which nobody parses as 22 hours.
    var h = Math.floor(m / 60);
    return h + "h " + (m % 60) + "m";
  }

  function fmtRate(rps) {
    if (!rps || rps <= 0) {
      return "—";
    }
    return "~" + Math.round(rps) + " tok/s";
  }

  /**
   * Token consumption for the whole session.
   *
   * `tokens` is the host's breakdown (main transcript + subagents). The
   * fallback keeps an older host's snapshot renderable: it has no subagent
   * figures and only the raw totals.
   */
  function tokensOf(p) {
    if (p && p.tokens) {
      return p.tokens;
    }
    var t = (p && p.totals) || {};
    var input = t.inputTokens || 0;
    var output = t.outputTokens || 0;
    var cacheRead = t.cacheRead || 0;
    var cacheCreation = t.cacheCreation || 0;
    var total = input + output + cacheRead + cacheCreation;
    return {
      inputTokens: input,
      outputTokens: output,
      cacheRead: cacheRead,
      cacheCreation: cacheCreation,
      total: total,
      grandTotal: total,
      requests: t.requests || 0,
      subagents: {
        inputTokens: 0,
        outputTokens: 0,
        cacheRead: 0,
        cacheCreation: 0,
        total: 0,
        requests: 0,
        files: 0,
      },
    };
  }

  /** Hover/pin text for the Tokens row: the two scopes and the cache split. */
  function tokenTip(p) {
    var tk = tokensOf(p);
    var sub = tk.subagents || {};
    var lines = [
      "Total " + fmtTokens(tk.grandTotal) + " tokens",
      "Main " +
        fmtTokens(tk.total) +
        "  ·  in " +
        fmtTokens(tk.inputTokens) +
        " · out " +
        fmtTokens(tk.outputTokens),
    ];
    if ((sub.total || 0) > 0) {
      lines.push(
        "Subagents " +
          fmtTokens(sub.total) +
          "  ·  in " +
          fmtTokens(sub.inputTokens) +
          " · out " +
          fmtTokens(sub.outputTokens) +
          " (" +
          (sub.files || 0) +
          " files)",
      );
    }
    lines.push(
      "Cache read " +
        fmtTokens((tk.cacheRead || 0) + (sub.cacheRead || 0)) +
        " · write " +
        fmtTokens((tk.cacheCreation || 0) + (sub.cacheCreation || 0)),
    );
    lines.push(
      "Requests " +
        tk.requests +
        ((sub.requests || 0) ? " (+" + sub.requests + " subagent)" : ""),
    );
    lines.push("Click to pin.");
    return lines.join("\n");
  }

  /** Cost breakdown, with a fallback for a host that predates it. */
  function costOf(p) {
    if (p && p.cost) {
      return p.cost;
    }
    return {
      totalUsd: p ? p.costUsd : null,
      mainUsd: p ? p.costUsd : null,
      subagentsUsd: null,
      byModel: {},
      unpricedModels: (p && p.unpricedModels) || [],
    };
  }

  /**
   * Cache hit rate across main and subagent requests.
   *
   * The per-request ratios are summed in the host; dividing by the combined
   * sample count is an average over every API request the session made, which
   * is what the label claims. A main-only figure would hide the agents'
   * usually-different cache behaviour.
   */
  function cacheOf(p) {
    var t = (p && p.totals) || {};
    var sub = (p && p.tokens && p.tokens.subagents) || {};
    var mainSamples = t.cacheHitSamples || 0;
    var subSamples = sub.cacheHitSamples || 0;
    var samples = mainSamples + subSamples;
    var sum = (t.cacheHitRate || 0) + (sub.cacheHitRate || 0);
    return {
      samples: samples,
      main: mainSamples ? t.cacheHitRate / mainSamples : null,
      sub: subSamples ? sub.cacheHitRate / subSamples : null,
      avg: samples ? sum / samples : null,
    };
  }

  function cacheTip(c) {
    var lines = ["Average over every request: main conversation plus subagents."];
    if (c.main !== null) {
      lines.push("Main " + pct(c.main));
    }
    if (c.sub !== null) {
      lines.push("Subagents " + pct(c.sub));
    }
    lines.push("Higher is cheaper and faster.");
    return lines.join("\n");
  }

  /** "2 running · 7" badge for the Subagents section. */
  function subagentBadge(list) {
    var running = list.filter(function (a) {
      return a.running;
    }).length;
    return {
      text: running ? running + " running · " + list.length : String(list.length),
      title:
        "Task subagents in this session. A subagent writes its own transcript, " +
        "so the main conversation's numbers stay still while it runs.",
    };
  }

  /**
   * Configured tier only, e.g. "opus" or "inherit".
   *
   * The compact sub-meta line has no room for the served backend, and the
   * alias is the part that answers "which tier is this agent set to". The
   * backend that actually answered (and the spawn-time override) live in the
   * row tooltip.
   */
  function agentModelLabel(a) {
    return a.declaredModel || a.model || a.servedModel || "";
  }

  /**
   * Context fill as its own line under a subagent's facts.
   *
   * "ctx 34%" used to be the fifth item on the facts line, which pushed that
   * line past the sidebar's width: the row truncated at whatever did not fit,
   * and on a narrow panel that was the context figure. A running agent's fill
   * is the one number that moves while you watch, so it gets a track of its own
   * — label, bar, percentage — toned like the Context bar at the top of the
   * panel (green → amber → red), and the facts line keeps only static counts.
   */
  function subagentContext(last) {
    var used = last.inputTokens + last.cacheRead + last.cacheCreation;
    var ratio = last.windowSize > 0 ? used / last.windowSize : 0;
    var tone = contextTone(ratio);

    var line = el("div", "sub-ctx");
    line.appendChild(el("span", "sub-ctx-label", "ctx"));
    var track = el("div", "sub-ctx-track");
    // The bar repeats the percentage beside it, so it is not read out twice.
    track.setAttribute("aria-hidden", "true");
    var fill = el("span", "sub-ctx-fill val-" + tone);
    fill.style.width = Math.min(100, ratio * 100).toFixed(2) + "%";
    track.appendChild(fill);
    line.appendChild(track);
    line.appendChild(el("span", "sub-ctx-pct val-" + tone, pct(ratio)));
    return line;
  }

  /** One compact subagent row: state, label, and the figures that move. */
  function subagentRow(a) {
    var r = el("div", "sub-row");
    var state = a.running
      ? "running"
      : a.completion === "failed" || a.completion === "killed"
        ? "failed"
        : a.completion === "completed"
          ? "done"
          : "unknown";
    var dot = el("span", "sub-dot " + state);
    dot.title =
      state === "running"
        ? "Running now"
        : state === "failed"
          ? a.completion === "killed"
            ? "Killed"
            : "Failed"
          : state === "done"
            ? "Completed"
            : "No completion notification recorded";
    r.appendChild(dot);

    var body = el("div", "sub-body");
    var line = el("div", "sub-line");
    line.appendChild(el("span", "sub-name", a.description || a.agentType));
    line.appendChild(
      el(
        "span",
        "sub-value",
        a.running ? fmtSecs(a.elapsedSec) : fmtTokens(a.tokens ? a.tokens.total : 0),
      ),
    );
    body.appendChild(line);

    // Facts line. The type is its own span so it can be the thing that gets
    // ellipsized: on a narrow sidebar a long type ("savvy-flow:savvy-heavy")
    // would otherwise take the requests and cost with it, and those are the
    // figures the line exists for.
    var meta = el("div", "sub-meta");
    meta.appendChild(el("span", "sub-type", a.agentType || "agent"));
    var facts = [];
    var modelLabel = agentModelLabel(a);
    if (modelLabel) {
      facts.push(modelLabel);
    }
    facts.push((a.requests || 0) + " req");
    if (a.costUsd !== null && a.costUsd !== undefined) {
      facts.push(fmtCost(a.costUsd));
    }
    meta.appendChild(el("span", "sub-facts", " · " + facts.join(" · ")));
    body.appendChild(meta);

    if (a.last && a.last.windowSize) {
      body.appendChild(subagentContext(a.last));
    }
    r.appendChild(body);

    r.setAttribute("data-tip", subagentTip(a));
    r.classList.add("sub-hintable");
    return r;
  }

  /**
   * Transcript-derived figures shared by Task subagents and workflow agents.
   *
   * Both write the same per-request records, so the numbers mean the same
   * thing; only the lifecycle line differs, and that is added by the caller.
   */
  function agentDetailLines(a) {
    var tip = [
      "Elapsed " + fmtSecs(a.elapsedSec),
      "Requests " + (a.requests || 0),
      "Tokens " + fmtTokens(a.tokens ? a.tokens.total : 0),
    ];
    // The caller's spawn-time override is not the configured tier; show it
    // separately when it exists and differs.
    if (a.model && a.declaredModel && a.model !== a.declaredModel) {
      tip.push("Spawn override: " + a.model);
    }
    if (a.servedModels && a.servedModels.length) {
      tip.push(
        "Served: " +
          a.servedModels
            .map(function (m) {
              return m.model + " ×" + m.requests;
            })
            .join(", "),
      );
    } else if (a.servedModel) {
      tip.push("Served: " + a.servedModel);
    }
    if (a.last) {
      var u = a.last.inputTokens + a.last.cacheRead + a.last.cacheCreation;
      tip.push(
        "Context " +
          fmtTokens(u) +
          " / " +
          fmtTokens(a.last.windowSize) +
          (a.last.windowSize > 0 ? " (" + pct(u / a.last.windowSize) + ")" : "") +
          (a.last.windowAssumed ? " · window assumed" : ""),
      );
    }
    return tip;
  }

  /** Tooltip for a direct Task subagent row. */
  function subagentTip(a) {
    var tip = [
      a.description || a.agentType,
      "Agent: " + (a.agentType || "agent") +
        (a.declaredModel ? " (" + a.declaredModel + ")" : ""),
    ].concat(agentDetailLines(a));
    if (a.completion) {
      tip.push("Finished: " + a.completion);
    } else if (!a.running) {
      tip.push("No completion notification recorded.");
    }
    return tip.join("\n");
  }

  /** Lifecycle word for a workflow agent, matching the row's leading mark. */
  function workflowAgentState(a, run) {
    if (a.superseded) {
      return "abandoned (a later attempt took over)";
    }
    if (a.state === "done") {
      return "completed";
    }
    if (a.state === "error") {
      return "failed";
    }
    return run.status === "running" ? "running" : "aborted";
  }

  /**
   * Tooltip for a workflow agent row.
   *
   * A workflow agent has no Task completion notification, so its lifecycle
   * comes from the journal while its figures come from the transcript. Rows
   * with neither are left to their plain label.
   */
  function workflowAgentTip(a, run) {
    var d = a.details;
    if (!d && !a.error && !a.cached && !a.superseded) {
      return null;
    }
    var tip = [a.label + (a.attempt ? " (retry " + a.attempt + ")" : "")];
    if (a.phase) {
      tip.push("Phase: " + a.phase);
    }
    if (d) {
      tip.push(
        "Agent: " + (d.agentType || "agent") +
          (d.declaredModel ? " (" + d.declaredModel + ")" : ""),
      );
      tip = tip.concat(agentDetailLines(d));
    }
    tip.push("State: " + workflowAgentState(a, run));
    if (a.error) {
      tip.push("Error: " + a.error);
    }
    if (a.cached) {
      tip.push("Replayed from a cached prior run.");
    }
    if (a.agentId) {
      tip.push("Click to open this agent's transcript.");
    }
    return tip.join("\n");
  }

  /** Hover/pin text for the Cost row: scopes, models, and what is missing. */
  function costTip(p) {
    var c = costOf(p);
    var lines = ["Total " + fmtCost(c.totalUsd)];
    if (c.mainUsd !== null && c.mainUsd !== undefined) {
      lines.push("Main " + fmtCost(c.mainUsd));
    }
    if ((c.subagentsUsd || 0) > 0) {
      lines.push("Subagents " + fmtCost(c.subagentsUsd));
    }
    var models = Object.keys(c.byModel || {})
      .filter(function (m) {
        return (c.byModel[m] || 0) > 0;
      })
      .sort(function (a, b) {
        return c.byModel[b] - c.byModel[a];
      });
    models.slice(0, 4).forEach(function (m) {
      lines.push(m + " " + fmtCost(c.byModel[m]));
    });
    if (models.length > 4) {
      lines.push("+" + (models.length - 4) + " more model(s)");
    }
    var pr = (p && p.pricing) || {};
    if (c.unpricedModels && c.unpricedModels.length) {
      lines.push("Unpriced: " + c.unpricedModels.join(", "));
      lines.push(
        "Add a rate in " +
          (pr.userFile || "~/.claude/context-panel-pricing.json") +
          (pr.fetchEnabled ? "" : " or enable claudeContextPanel.pricingFetch"),
      );
    } else if (pr.overrideCount) {
      lines.push("Prices: " + pr.source + " (" + pr.overrideCount + " models)");
    }
    lines.push("Click to pin.");
    return lines.join("\n");
  }

  function fmtCost(usd) {
    if (usd === null || usd === undefined) {
      return "?";
    }
    if (usd === 0) {
      return "$0";
    }
    if (usd < 0.01) {
      return "$" + usd.toFixed(4);
    }
    return "$" + usd.toFixed(2);
  }

  /**
   * Format a 0..1 ratio as a percentage string.
   * 0.8696 -> "87.0%", 0.0004 -> "<0.1%"
   */
  function pct(v) {
    if (!isFinite(v) || v < 0) {
      return "0%";
    }
    var scaled = v * 100;
    if (scaled > 0 && scaled < 0.1) {
      return "<0.1%";
    }
    return (Math.round(scaled * 10) / 10).toFixed(1) + "%";
  }

  // Semantic tones for metrics with an intrinsic good→bad direction.
  // Returns "" (neutral) or one of good/ok/warn/bad → green/blue/amber/red.
  // Only metrics that genuinely have a direction are coloured; durations,
  // counts, token totals and cost stay neutral because they have none.
  function cacheTone(r) {
    if (r === null || r === undefined || !isFinite(r)) {
      return "";
    }
    if (r >= 0.7) {
      return "good";
    }
    if (r >= 0.5) {
      return "ok";
    }
    if (r >= 0.3) {
      return "warn";
    }
    return "bad";
  }

  function ttftTone(s) {
    if (!s || !isFinite(s)) {
      return "";
    }
    if (s <= 5) {
      return "good";
    }
    if (s <= 12) {
      return "ok";
    }
    if (s <= 25) {
      return "warn";
    }
    return "bad";
  }

  function contextTone(r) {
    if (r >= 0.85) {
      return "bad";
    }
    if (r >= 0.6) {
      return "warn";
    }
    return "good";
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

  function row(label, value, opts) {
    opts = opts || {};
    var r = el("div", "row");
    if (opts.bar) {
      r.appendChild(el("div", "mini-bar"));
      r.lastChild.appendChild(el("span", opts.estimated ? "est" : null));
      r.lastChild.firstChild.style.width = opts.bar + "%";
    }
    var lab = el("span", "row-label", label);
    r.appendChild(lab);
    // Exact and estimated values are told apart by colour, not by a glyph: the
    // tilde character stacked a second "this is approximate" signal on top of
    // the dotted underline that marks a tooltip, so the two affordances meant
    // different things on different rows and readers could not tell which was
    // which. Colour is the single channel now; the underline stays a tooltip
    // affordance and nothing else.
    var val = el(
      "span",
      "row-value" +
        (opts.estimated ? " est" : "") +
        (opts.tone ? " val-" + opts.tone : ""),
      value,
    );
    r.appendChild(val);
    // A custom tooltip qualifies this specific number (e.g. a partial cost)
    // without taking a banner line. Native `title` tooltips are unreliable in
    // a sidebar webview (slow, and suppressed in some shells), so this is a
    // CSS hover that also pins on click.
    if (opts.title) {
      r.setAttribute("data-tip", opts.title);
      r.classList.add("hintable");
      var key = opts.key || label;
      if (tipOpen[key]) {
        r.classList.add("tip-open");
      }
      r.addEventListener("click", function () {
        tipOpen[key] = !tipOpen[key];
        r.classList.toggle("tip-open", !!tipOpen[key]);
      });
    }
    return r;
  }

  /**
   * One Context sources row.
   *
   * The value stays the static enumeration ("33 of 36"); what the session
   * used lives in the tooltip, one aligned line per item: the context that
   * use occupied in tabular figures, and the call count only where it says
   * more than "once" — or where no size could be measured and the count is
   * all there is. This row needs a DOM tooltip rather than the data-tip
   * pseudo-element because the list needs real layout (column alignment and
   * ellipsis on a long plugin-qualified name). Hover shows it, click pins it,
   * the same contract as every other row tooltip.
   */
  function sourceRow(key, label, value, used, opts) {
    used = used || [];
    opts = opts || {};
    var r = row(label, value, {});
    if (!opts.title && !used.length) {
      return r;
    }
    r.classList.add("hintable");
    if (tipOpen[key]) {
      r.classList.add("tip-open");
    }
    r.addEventListener("click", function () {
      tipOpen[key] = !tipOpen[key];
      r.classList.toggle("tip-open", !!tipOpen[key]);
    });

    var tip = el("div", "tip-pop");
    if (opts.title) {
      tip.appendChild(el("div", "tip-prose", opts.title));
    }
    if (used.length) {
      var total = used.reduce(function (a, u) {
        return a + (u.tokens || 0);
      }, 0);
      var head = el("div", "tip-used-head");
      head.appendChild(el("span", null, "Used this session"));
      head.appendChild(
        el(
          "span",
          "tip-used-agg",
          used.length +
            " " +
            (opts.noun || "item") +
            (used.length === 1 ? "" : "s") +
            (total ? " · ~" + fmtTokens(total) : ""),
        ),
      );
      tip.appendChild(head);
      used.forEach(function (u) {
        var line = el("div", "tip-used-row");
        line.appendChild(el("span", "tip-used-name", u.name));
        // Three columns, always present, so the figures line up even when a
        // row carries only one of them.
        line.appendChild(
          el("span", "tip-used-fig", u.tokens ? "~" + fmtTokens(u.tokens) : ""),
        );
        line.appendChild(
          el(
            "span",
            "tip-used-count",
            u.tokens ? (u.count > 1 ? "×" + u.count : "") : "×" + u.count,
          ),
        );
        tip.appendChild(line);
      });
    }
    r.appendChild(tip);
    return r;
  }

  // One outline icon per section, drawn as 16x16 SVG so it takes the theme's
  // foreground colour through `currentColor` — a shipped image could not.
  // Kept as bare path data rather than files: these are 13px marks inside a
  // header, not artwork, and inline paths cost no extra webview resources.
  var SECTION_ICONS = {
    // Stacked layers: the six-way split of the context window.
    categories: ["M8 2 14 5 8 8 2 5Z", "M2 8l6 3 6-3", "M2 11l6 3 6-3"],
    // A pulse line: response rates over time.
    turnStats: ["M1.5 8h3l2-5 3 10 2-5h3"],
    // Two figures: the agents the session delegated to.
    subagents: [
      "M6 3.3a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4Z",
      "M2 13c0-2.2 1.8-3.6 4-3.6s4 1.4 4 3.6",
      "M11.6 4.5a1.7 1.7 0 1 0 0 3.4 1.7 1.7 0 0 0 0-3.4Z",
      "M11.6 9.4c1.7 0 3 1.1 3 2.9",
    ],
    // A hierarchy: run -> phases -> agents.
    workflow: [
      "M6 1.8h4v3.2H6z",
      "M1.5 11h4v3.2h-4z",
      "M10.5 11h4v3.2h-4z",
      "M8 5v3M8 8H3.5v3M8 8h4.5v3",
    ],
    // A terminal window: background shell processes.
    background: [
      "M1.5 2.5h13v11h-13z",
      "M4 6l2.2 2L4 10",
      "M8.2 10h3.4",
    ],
    // A plug: the sources that feed the context window.
    sources: ["M5 2v3M11 2v3", "M3.5 5h9v2.5a4.5 4.5 0 0 1-9 0Z", "M8 11.5V14"],
  };

  function sectionIcon(key) {
    var paths = SECTION_ICONS[key];
    if (!paths) {
      return null;
    }
    var ns = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("class", "sec-icon");
    svg.setAttribute("aria-hidden", "true");
    paths.forEach(function (d) {
      var p = document.createElementNS(ns, "path");
      p.setAttribute("d", d);
      svg.appendChild(p);
    });
    return svg;
  }

  function section(key, title, badge, builder) {
    var s = el("div", "section" + (collapsed[key] ? " collapsed" : ""));
    var head = el("div", "section-head");
    var icon = sectionIcon(key);
    if (icon) {
      head.appendChild(icon);
    }
    head.appendChild(el("span", "section-title", title));
    // The fold arrow trails its title ("Context sources ▼") instead of leading
    // it: with a section icon in front, a leading chevron read as a second,
    // unrelated mark; after the title it reads as that title's control.
    head.appendChild(el("span", "chev", "▼"));
    if (badge) {
      // A badge may be:
      //   - a plain string
      //   - { text, title } for a compact summary whose shorthand needs
      //     explaining on hover (e.g. "25/35 skills")
      //   - a ready-made DOM node, which is what the Workflow/Background badge
      //     builders return (they need tone classes like `tone-run` to colour a
      //     running count, and there is no reason to rebuild that here).
      if (typeof badge === "object" && badge.nodeType) {
        head.appendChild(badge);
      } else {
        var badgeText = typeof badge === "object" ? badge.text : badge;
        var badgeEl = el("span", "section-badge", badgeText);
        if (typeof badge === "object" && badge.title) {
          badgeEl.title = badge.title;
        }
        head.appendChild(badgeEl);
      }
    }
    head.addEventListener("click", function () {
      collapsed[key] = !collapsed[key];
      s.classList.toggle("collapsed");
    });
    s.appendChild(head);
    var body = el("div", "section-body");
    builder(body);
    s.appendChild(body);
    return s;
  }

  // ---------- render ----------

  function render(p) {
    app.textContent = "";

    var hasSession = p && p.session && p.session.sessionId;
    app.appendChild(renderHeader(p, hasSession));

    if (p && p.warnings && p.warnings.length) {
      p.warnings.forEach(function (w) {
        app.appendChild(el("div", "warn-box", w));
      });
    }

    // Enumeration failures are worth a box: they make a low count look
    // authoritative when it is actually incomplete.
    var srcErrs = (p && p.sources && p.sources.errors) || [];
    srcErrs.forEach(function (e) {
      app.appendChild(el("div", "warn-box", "Context source: " + e));
    });

    // Informational notes (a partial cost, an estimated split) are attached as
    // tooltips on the field they qualify rather than stacked as banners.

    if (!hasSession) {
      app.appendChild(
        el(
          "div",
          "empty",
          "No Claude Code session detected. Open a Claude tab, or use the pick button to choose one.",
        ),
      );
      return;
    }

    app.appendChild(renderContext(p));

    if (p.categories && p.categories.length) {
      app.appendChild(
        section("categories", "Context windows", fmtTokens(totalOf(p.categories)), function (body) {
          var total = totalOf(p.categories);
          if (!total) {
            body.appendChild(row("No context recorded yet", "—"));
            return;
          }
          p.categories.forEach(function (c) {
            // share is a 0..1 ratio; pct() and the bar width both want that.
            var share = total > 0 ? c.tokens / total : 0;
            // A zero category is "not present", not "measured at zero", so show
            // an em dash rather than a confident 0.0%.
            body.appendChild(
              row(c.label, c.tokens > 0 ? pct(share) : "—", {
                bar: share * 100,
                estimated: !c.exact,
                title: c.note || undefined,
              }),
            );
          });
          body.appendChild(divider());
          var cache = cacheOf(p);
          body.appendChild(
            row("Average cache hit rate", cache.avg === null ? "—" : pct(cache.avg), {
              key: "cache-total",
              tone: cacheTone(cache.avg),
              title: cache.avg === null ? undefined : cacheTip(cache),
            }),
          );
        }),
      );
    }

    app.appendChild(
      section("turnStats", "Turn stats", fmtRate(p.timing && p.timing.turnTokensPerSec), function (body) {
        var t = p.totals || {};
        var tim = p.timing || {};
        body.appendChild(
          row("Response", fmtRate(tim.tokensPerSec), {
            title: tim.speedSamples
              ? "Model generation only, over " +
                  tim.speedSamples +
                  " requests that produced output. Excludes tool execution. " +
                  "Main conversation only; subagent generation is counted inside " +
                  "tool time and shown per agent under Subagents."
              : undefined,
          }),
        );
        body.appendChild(
          row("Whole turn", fmtRate(tim.turnTokensPerSec), {
            title:
              "Same tokens over generation plus tool execution — what you " +
              "actually waited for per turn. Main conversation only; a Task " +
              "call's tool time already includes the subagent's runtime.",
          }),
        );
        body.appendChild(
          row("Elapsed", fmtSecs(tim.elapsedSec), {
            title:
              "Wall clock between the first and last transcript record. The " +
              "in-flight part of a turn appears under Tool time and as each " +
              "running subagent's own timer.",
          }),
        );

        // Model time comes from record timestamps and covers every request,
        // unlike the old thinkingDurationMs sum which covered 22% of them.
        body.appendChild(
          row("Model time", fmtSecs(tim.modelTimeSec), {
            title:
              "Measured from transcript timestamps, covering all " +
              (tim.speedSamples || 0) +
              " requests that produced output. (" +
              (t.modelTimeSamples || 0) +
              " requests also reported thinkingDurationMs; older builds " +
              "summed that field alone and so under-reported by ~5x.) " +
              "Main conversation only.",
          }),
        );
        body.appendChild(
          row("Tool time", fmtSecs(tim.toolTimeSec), {
            title:
              "Time from an assistant message to the tool result that follows " +
              "it, including waiting for async Task subagents and in-flight " +
              "tool calls. Excludes your own typing, reported separately.",
          }),
        );
        body.appendChild(
          row("Your time", fmtSecs(tim.humanTimeSec), {
            title:
              "Time between the last assistant message and your next prompt. " +
              "Previously counted as tool time.",
          }),
        );
        body.appendChild(
          row("Average TTFT", tim.ttftSamples ? fmtSecs(tim.ttftMedianSec) : "—", {
            tone: tim.ttftSamples ? ttftTone(tim.ttftMedianSec) : "",
            title: tim.ttftSamples
              ? "Median latency over " +
                  tim.ttftSamples +
                  " tool-triggered turns (green ≤5s, blue ≤12s, amber ≤25s, " +
                  "red beyond). Turns you started yourself are excluded: " +
                  "they measure typing, not latency. Main conversation only."
              : undefined,
          }),
        );
        var tk = tokensOf(p);
        body.appendChild(
          row("Tokens", fmtTokens(tk.grandTotal), {
            key: "tokens",
            title: tokenTip(p),
          }),
        );
        var cache = cacheOf(p);
        body.appendChild(
          row(
            "Cache",
            cache.avg === null
              ? "—"
              : pct(cache.avg) + " of " + cache.samples + " req",
            {
              key: "cache-turn",
              tone: cacheTone(cache.avg),
              title: cache.avg === null ? undefined : cacheTip(cache),
            },
          ),
        );
        var cd = costOf(p);
        body.appendChild(
          row("Cost", fmtCost(cd.totalUsd), {
            key: "cost",
            title: costTip(p),
          }),
        );
        var subReq = (tk.subagents && tk.subagents.requests) || 0;
        body.appendChild(
          row("Requests", String((t.requests || 0) + subReq), {
            key: "requests",
            title:
              "API requests: main " +
              (t.requests || 0) +
              (subReq ? " · subagents " + subReq : ""),
          }),
        );
      }),
    );

    // Task subagents. They write their own transcripts, so without this section
    // a long delegated task looks like a frozen panel: the main conversation
    // has no new records until the agent reports back.
    if (p.subagents && p.subagents.length) {
      app.appendChild(
        section("subagents", "Subagents", subagentBadge(p.subagents), function (body) {
          p.subagents.forEach(function (a) {
            body.appendChild(subagentRow(a));
          });
        }),
      );
    }

    // Workflow runs and background shell processes — what the session is
    // *doing*, which belongs beside the turn stats rather than in the Knowledge
    // view next to the plan and memory files. Both are omitted entirely when
    // the session has none: a conversation that never started a background
    // process should not carry an empty section for it.
    if (K && p.workflows && p.workflows.length) {
      app.appendChild(
        section("workflow", "Workflow", K.workflowBadge(p.workflows), function (body) {
          K.renderWorkflows(
            body,
            p.workflows,
            wfOpen,
            function (runId, agentId) {
              api.postMessage({ type: "openAgent", runId: runId, agentId: agentId });
            },
            workflowAgentTip,
          );
        }),
      );
    }
    if (K && p.background && p.background.length) {
      app.appendChild(
        section("background", "Background", K.backgroundBadge(p.background), function (body) {
          K.renderBackground(
            body,
            p.background,
            bgOpen,
            function (taskId, useId) {
              api.postMessage({ type: "killTask", taskId: taskId, useId: useId });
            },
            function (filePath) {
              api.postMessage({ type: "openFile", path: filePath });
            },
          );
        }),
      );
    }

    var src = p.sources || {};
    var installed = src.installedSkills;
    var hidden = src.hiddenSkills || 0;
    // Collapsed-state summary: the ACTIVE counts, which is what the session
    // can use right now — "33 skills · 7 MCP". The installed/enabled gap used
    // to be folded in here as a fraction; the rows carry their own "33 of 36"
    // values now, so the badge does not repeat it. MCP is appended only when
    // configured, and the full breakdown stays in the badge tooltip.
    var badgeText = (src.skills || 0) + " skills";
    if (src.mcpServers) {
      badgeText += " · " + src.mcpServers + " MCP";
    }
    var badge = {
      text: badgeText,
      title:
        src.skills +
        " of " +
        (installed || src.skills) +
        " skills enabled" +
        (hidden ? "; " + hidden + " disabled" : "") +
        (src.mcpServers ? "; " + src.mcpServers + " MCP server(s)" : "") +
        (src.installedPlugins
          ? "; " + (src.plugins || 0) + " of " + src.installedPlugins + " plugins"
          : ""),
    };
    app.appendChild(
      section("sources", "Context sources", badge, function (body) {
        // Zero counts read as "none configured" with an em dash, not as a
        // measured value of zero.
        var skillsValue = src.skills
          ? String(src.skills) + (installed ? " of " + installed : "")
          : "—";
        body.appendChild(
          sourceRow("skills", "Active skills", skillsValue, src.usedSkills, {
            noun: "skill",
            title: src.pluginSkills
              ? src.pluginSkills +
                " of these are provided by enabled plugins (skills are listed " +
                "to the model as plugin:name)."
              : undefined,
          }),
        );
        // MCP's defined/active split mirrors skills' installed/enabled one: the
        // gap is what `.mcp.json` approval or `disabledMcpServers` keeps off.
        // An older host sends no total, and then the active count stands alone.
        var mcpTotal = src.installedMcpServers || 0;
        var mcpOff = mcpTotal - src.mcpServers;
        body.appendChild(
          sourceRow(
            "mcp",
            "MCP servers",
            mcpTotal
              ? src.mcpServers + " of " + mcpTotal
              : src.mcpServers
                ? String(src.mcpServers)
                : "—",
            src.usedMcpServers,
            {
              noun: "server",
              title: mcpOff > 0
                ? mcpOff +
                  " of " +
                  mcpTotal +
                  " defined servers " +
                  (mcpOff === 1 ? "is" : "are") +
                  " disabled or awaiting .mcp.json approval."
                : undefined,
            },
          ),
        );

        // Plugins are their own row rather than folded away: they explain why
        // the skill/MCP counts differ from what is on disk under ~/.claude.
        var pluginValue = src.installedPlugins
          ? (src.plugins || 0) + " of " + src.installedPlugins
          : "—";
        var pluginTip;
        if (src.installedPlugins) {
          pluginTip = pluginValue + " enabled";
          if (src.pluginNames && src.pluginNames.length) {
            pluginTip += "\n" + src.pluginNames.join(", ");
          }
          if (src.pluginSkills) {
            pluginTip += "\nSkills from plugins: " + src.pluginSkills;
          }
          if (src.pluginMcpServers) {
            pluginTip += "\nMCP servers from plugins: " + src.pluginMcpServers;
          }
        }
        body.appendChild(
          sourceRow("plugins", "Plugins", pluginValue, src.usedPlugins, {
            noun: "plugin",
            title: pluginTip,
          }),
        );
      }),
    );

    app.appendChild(
      el(
        "div",
        "footnote",
        "Messages and cache figures are exact, read from the session transcript. " +
          "Dimmer values are estimated from enumerable static sources: the exact " +
          "system-prompt / tool-schema / skill split is not written to disk. " +
          "Model: " +
          (p.last && p.last.model ? p.last.model : "unknown") +
          (p.last && p.last.windowAssumed ? " (window assumed 200K)" : "") +
          ".",
      ),
    );
  }

  function renderHeader(p, hasSession) {
    var h = el("div", "header");
    var name = hasSession
      ? p.session.title || p.session.sessionId.slice(0, 8)
      : "No session";
    h.appendChild(el("div", "session-name", name));

    // Status dot only. The pick/refresh buttons were removed: they rendered as
    // distorted glyphs in the narrow sidebar and are available as commands.
    var dot = el("span", "status-dot");
    var st = hasSession ? p.session.status : "idle";
    dot.classList.add(st === "busy" ? "busy" : "idle");
    dot.title = st === "busy" ? "Session is running" : "Session idle";
    h.appendChild(dot);
    return h;
  }

  function renderContext(p) {
    var c = el("div", "ctx");
    var last = p.last;
    var used = last
      ? last.inputTokens + last.cacheRead + last.cacheCreation
      : 0;
    var win = last ? last.windowSize : 0;
    var ratio = win ? used / win : 0;

    var top = el("div", "ctx-top");
    top.appendChild(el("span", "ctx-label", "Context"));
    var pctEl = el("span", "ctx-pct", pct(ratio));
    pctEl.classList.add("val-" + contextTone(ratio));
    top.appendChild(pctEl);
    c.appendChild(top);

    var bar = el("div", "bar");
    var fill = el("div", "bar-fill");
    fill.classList.add("val-" + contextTone(ratio));
    fill.style.width = Math.min(100, ratio * 100).toFixed(2) + "%";
    bar.appendChild(fill);
    c.appendChild(bar);

    var sub = el("div", "ctx-sub");
    sub.appendChild(el("span", null, fmtTokens(used) + " / " + fmtTokens(win)));
    sub.appendChild(
      el(
        "span",
        null,
        last
          ? fmtTokens(last.inputTokens) + "↑ · " + fmtTokens(last.cacheRead) + " cached"
          : "—",
      ),
    );
    c.appendChild(sub);
    return c;
  }

  function divider() {
    var d = el("div", "row");
    d.style.borderTop = "1px solid var(--vscode-panel-border, rgba(128,128,128,.25))";
    d.style.margin = "5px 0";
    d.style.minHeight = "0";
    return d;
  }

  function totalOf(categories) {
    return (categories || []).reduce(function (a, c) {
      return a + (c.tokens || 0);
    }, 0);
  }

  function renderError(msg) {
    app.textContent = "";
    app.appendChild(el("div", "warn-box", "Panel error: " + msg));
  }
})();
