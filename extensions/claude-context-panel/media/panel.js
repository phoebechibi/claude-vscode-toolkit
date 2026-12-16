/* Claude Cockpit webview script.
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
  // The Memory disclosure inside Context windows; collapsed until opened, and
  // its state survives the rebuild every refresh does.
  var memOpen = false;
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
        // A confirmed empty — the focused tab is a blank Claude session — is
        // what the user just switched to, so clear immediately. An unconfirmed
        // empty is a focus transition (a window opening or closing), which can
        // resolve nothing for one tick and then recover; holding the frame
        // through it is what stopped the flicker.
        emptyStreak++;
        if (!p.emptyConfirmed && emptyStreak < 2) {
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

  /**
   * A rate row's figure. "—" for absent, never "0 tok/s": a session with two
   * output tokens has no speed, and rendering one asserted a measurement that
   * was not taken.
   */
  function fmtRate(rate) {
    // Below one token per second the number rounds to "~0 tok/s", which reads
    // as a measurement of zero rather than an absent one.
    if (typeof rate !== "number" || !isFinite(rate) || rate < 1) {
      return "—";
    }
    return "~" + Math.round(rate) + " tok/s";
  }

  /**
   * The decode estimate, with a fallback for a host that predates it.
   *
   * `rate` is null when nothing was measurable, which must render as an em dash
   * rather than a confident `0`. The fallback keeps an older host's snapshot
   * renderable: its only rate is the end-to-end one.
   */
  function decodeOf(p) {
    var tim = (p && p.timing) || {};
    var d = tim.decode;
    if (d && typeof d === "object") {
      return d;
    }
    return {
      rate: tim.tokensPerSec > 0 ? tim.tokensPerSec : null,
      overheadSec: 0,
      samples: tim.speedSamples || 0,
      promptTokens: 0,
      aggregateRate: tim.tokensPerSec || 0,
      thinkingCoverage: 0,
      source: tim.tokensPerSec > 0 ? "overall" : "none",
      latestRate: null,
      latestPromptTokens: 0,
      latestEndToEnd: false,
      latestSec: 0,
      latestDecodeSec: 0,
      windowRate: null,
      windowSamples: 0,
      windowEndToEnd: null,
      rateCeiling: null,
      rateCapped: false,
    };
  }

  // The two tooltips below are deliberately short. Everything the reader needs
  // to trust the number — which requests it came from, what was divided out,
  // where the end-to-end figure went — fits in two or three lines; a paragraph
  // of method is what the measurement doc is for, and an eight-line tooltip
  // reads as a disclaimer rather than a number.

  /**
   * One line for a rate that hit the model's rated ceiling.
   *
   * The transcript's token counts are the API tokenizer's; when they divide
   * out above the model's own maximum, the displayed figure is capped and the
   * tooltip says so, so a capped number is never passed off as a measurement.
   */
  function ceilingNote(d) {
    if (!d.rateCapped || !d.rateCeiling) {
      return null;
    }
    return (
      "Capped at the rated ~" +
      d.rateCeiling +
      " tok/s for this model (set in claudeContextPanel.ratedOutputSpeed): " +
      "the gateway's token counts divide out faster than the model can emit."
    );
  }

  /** Hover text for the session-wide Response estimate. */
  function sessionTip(d) {
    var lines = [];
    if (d.source === "thinking") {
      lines.push(
        "Session decode rate: thinking tokens over thinking time, " +
          d.samples +
          " requests (" +
          pct(d.thinkingCoverage) +
          " of output).",
      );
    } else if (d.source === "fit") {
      lines.push(
        "Session decode rate: the slope of request time against output over " +
          d.samples +
          " requests. Fixed cost, ~" +
          fmtSecs(d.overheadSec) +
          " a request at the mean prompt, is excluded.",
      );
    } else if (d.source === "overall") {
      lines.push(
        "Session rate, end to end over " +
          (d.samples || 0) +
          " requests — prompt processing included, so it reads low.",
      );
    } else {
      lines.push("No measurable request yet.");
    }
    if (d.aggregateRate >= 1 && d.source !== "overall") {
      lines.push("End to end (what used to be shown): ~" + Math.round(d.aggregateRate) + " tok/s.");
    }
    var cap = ceilingNote(d);
    if (cap) {
      lines.push(cap);
    }
    lines.push("Main conversation only. Click to pin.");
    return lines.join("\n");
  }

  /**
   * Hover text for the Latest Rate row.
   *
   * Two different things can sit behind it: a measured rate from the request's
   * own thinking interval, or — when no recent request timed one — that
   * request's end-to-end rate. The tooltip has to say which, because the second
   * includes prompt processing and reads low.
   */
  function latestTip(d) {
    var lines = [];
    if (d.latestRate === null) {
      lines.push("No request has produced a measurable rate yet.");
    } else if (d.latestEndToEnd && d.latestRate < 1) {
      lines.push(
        "No recent request timed its thinking, and the newest one is too small " +
          "against its " + fmtTokens(d.latestPromptTokens) + " prompt for an end-to-end rate to mean anything.",
      );
    } else if (d.latestEndToEnd) {
      lines.push(
        "No recent request timed its thinking, so this is the newest request " +
          "end to end (~" + fmtTokens(d.latestPromptTokens) + " prompt): prompt processing included, reads low.",
      );
    } else {
      if (d.latestDecodeSec > 0) {
        lines.push(
          fmtSecs(d.latestDecodeSec) +
            " of thinking across a " +
            fmtSecs(d.latestSec) +
            " request (" +
            fmtTokens(d.latestPromptTokens) +
            " prompt excluded).",
        );
      } else {
        lines.push("Measured from the newest request that timed its thinking.");
      }
      lines.push("Follows a slowdown request by request; the session figure does not.");
    }
    var cap = ceilingNote(d);
    if (cap) {
      lines.push(cap);
    }
    lines.push("Click to pin.");
    return lines.join("\n");
  }

  /** Hover text for the Recent (10) row. */
  function windowTip(d) {
    var lines = [];
    if (d.windowRate === null) {
      lines.push("Nothing measurable in the last 10 requests yet.");
    } else if (d.windowSamples === 0) {
      lines.push(
        "No request in the last 10 timed its thinking, so this is their " +
          "end-to-end rate: prompt processing included, reads low.",
      );
    } else {
      lines.push(
        "Thinking tokens over thinking time, pooled across the last 10 requests (" +
          d.windowSamples +
          " timed their thinking).",
      );
      if (d.windowEndToEnd !== null && d.windowEndToEnd >= 1) {
        lines.push(
          "Those same requests end to end: ~" + Math.round(d.windowEndToEnd) + " tok/s.",
        );
      }
      if (d.windowSamples < 5) {
        lines.push("Few samples; treat it as a pointer, not a figure.");
      }
    }
    var cap = ceilingNote(d);
    if (cap) {
      lines.push(cap);
    }
    lines.push("Steadier than Latest Rate. Click to pin.");
    return lines.join("\n");
  }

  /** "1.4 KB" for a memory file's size; one decimal below 10 units only. */
  function fmtBytes(n) {
    if (!n || n < 0) {
      return "—";
    }
    if (n < 1024) {
      return n + " B";
    }
    var kb = n / 1024;
    if (kb < 1024) {
      return (kb < 10 ? kb.toFixed(1) : String(Math.round(kb))) + " KB";
    }
    var mb = kb / 1024;
    return (mb < 10 ? mb.toFixed(1) : String(Math.round(mb))) + " MB";
  }

  /** "12m ago" for a memory file's last write. */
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
   * The headline is token-weighted: cache reads over the whole prompt
   * (uncached input, cache reads and cache writes). That is the figure
   * Claude Code's `/cost`, the provider consoles and router dashboards
   * report, so the panel can be compared with them. The mean of the
   * per-request rates is kept for the tooltip — it answers "what did a
   * typical request hit" — but as a headline it would weight a cold first
   * turn and a one-line answer like a request that read the whole
   * conversation from cache. A main-only figure would hide the agents'
   * usually-different cache behaviour.
   */
  function cacheOf(p) {
    var tk = tokensOf(p);
    var sub = tk.subagents || {};
    var mainRead = tk.cacheRead || 0;
    var subRead = sub.cacheRead || 0;
    var mainPrompt = mainRead + (tk.inputTokens || 0) + (tk.cacheCreation || 0);
    var subPrompt = subRead + (sub.inputTokens || 0) + (sub.cacheCreation || 0);
    var t = (p && p.totals) || {};
    var mainSamples = t.cacheHitSamples || 0;
    var subSamples = sub.cacheHitSamples || 0;
    var samples = mainSamples + subSamples;
    var sum = (t.cacheHitRate || 0) + (sub.cacheHitRate || 0);
    var prompt = mainPrompt + subPrompt;
    return {
      samples: samples,
      rate: prompt > 0 ? (mainRead + subRead) / prompt : null,
      main: mainPrompt > 0 ? mainRead / mainPrompt : null,
      sub: subPrompt > 0 ? subRead / subPrompt : null,
      mean: samples ? sum / samples : null,
    };
  }

  function cacheTip(c) {
    var lines = [
      "Cache reads over the whole prompt: uncached input, cache reads and cache writes.",
      "Main conversation plus subagents.",
    ];
    if (c.main !== null) {
      lines.push("Main " + pct(c.main));
    }
    if (c.sub !== null) {
      lines.push("Subagents " + pct(c.sub));
    }
    if (c.mean !== null) {
      lines.push(
        "Typical request " +
          pct(c.mean) +
          " (mean of " +
          c.samples +
          (c.samples === 1 ? " request)" : " requests)"),
      );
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
    meta.appendChild(el("span", "sub-type", a.agentType || "subagent"));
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
    // Click opens the transcript, the same way a workflow agent row does: the
    // prompt, tool calls and result do not fit a 280px sidebar.
    r.setAttribute("role", "button");
    r.tabIndex = 0;
    r.classList.add("is-action");
    r.addEventListener("click", function () {
      api.postMessage({ type: "openSubagent", agentId: a.agentId });
    });
    r.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        api.postMessage({ type: "openSubagent", agentId: a.agentId });
      }
    });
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
      "Subagent: " + (a.agentType || "subagent") +
        (a.declaredModel ? " (" + a.declaredModel + ")" : ""),
    ].concat(agentDetailLines(a));
    if (a.completion) {
      tip.push("Finished: " + a.completion);
    } else if (!a.running) {
      tip.push("No completion notification recorded.");
    }
    tip.push("Click to open this subagent's transcript.");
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
        "Subagent: " + (d.agentType || "subagent") +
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
      tip.push("Click to open this subagent's transcript.");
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

  function contextTone(r) {
    if (r >= 0.85) {
      return "bad";
    }
    if (r >= 0.6) {
      return "warn";
    }
    return "good";
  }

  /**
   * One colour per context category, shared by the row swatch and the segment
   * of the Context bar, so the bar is readable without a legend. VS Code's
   * chart palette carries a light and a dark variant of each hue, so these
   * follow the theme instead of being fixed.
   */
  var CATEGORY_COLORS = {
    messages: "var(--vscode-charts-blue, #3794ff)",
    systemTools: "var(--vscode-charts-orange, #d18616)",
    skills: "var(--vscode-charts-green, #3c9e4f)",
    systemPrompt: "var(--vscode-charts-yellow, #d7a844)",
    // Not the plain purple: at 9px the theme's lavender sits too close to the
    // yellow swatch next to it. A purple/red mix lands on a raspberry that
    // separates from both while still being derived from theme colours.
    mcpTools:
      "color-mix(in srgb, var(--vscode-charts-purple, #b180d7) 62%, var(--vscode-charts-red, #f14c4c))",
    meta: "var(--vscode-descriptionForeground, #8a8a8a)",
  };

  function categoryColor(key) {
    return CATEGORY_COLORS[key] || "var(--vscode-charts-purple, #b180d7)";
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
    var lab = el("span", "row-label");
    // A colour swatch ties the row to its slice of the Context bar; the
    // measured share itself is already in the value column.
    if (opts.swatch) {
      var sw = el("span", "swatch");
      sw.style.background = opts.swatch;
      lab.appendChild(sw);
    }
    lab.appendChild(document.createTextNode(label));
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
    // An open book: the memory files the session reads from.
    memory: [
      "M8 4.2c-1.2-1-2.8-1.5-5-1.5v9c2.2 0 3.8.5 5 1.5 1.2-1 2.8-1.5 5-1.5v-9c-2.2 0-3.8.5-5 1.5Z",
      "M8 4.2v9",
    ],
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

  /** An outline icon: bare path data drawn on the 16px grid, stroked by CSS. */
  function svgIcon(paths, cls) {
    var ns = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("class", cls);
    svg.setAttribute("aria-hidden", "true");
    paths.forEach(function (d) {
      var p = document.createElementNS(ns, "path");
      p.setAttribute("d", d);
      svg.appendChild(p);
    });
    return svg;
  }

  function sectionIcon(key) {
    var paths = SECTION_ICONS[key];
    return paths ? svgIcon(paths, "sec-icon") : null;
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
      // A confirmed empty means the focused tab IS a blank Claude session:
      // telling the user to "open a Claude tab" would be wrong. The others
      // are the transient states (no Claude tab focused yet, or a window
      // transition), where opening one is exactly the fix.
      app.appendChild(
        el(
          "div",
          "empty",
          p && p.emptyConfirmed
            ? "This is a new conversation. Send a message and its usage appears here."
            : "No Claude Code session detected. Open a Claude tab, or use the pick button to choose one.",
        ),
      );
      return;
    }

    app.appendChild(renderContext(p));

    // Context windows owns the memory list as a sub-item: these are instruction
    // files that occupy context, so they belong inside the breakdown rather
    // than as a peer section. It is collapsed until asked for, because the
    // six-way split is what the section is for. The section still renders when
    // the estimate setting is off but memory exists, so the list never
    // disappears with the categories.
    var hasCats = !!(p.categories && p.categories.length);
    var hasMem = !!(p.memoryDir || (p.memory && p.memory.length));
    if (hasCats || hasMem) {
      app.appendChild(
        section(
          "categories",
          "Context windows",
          hasCats ? fmtTokens(totalOf(p.categories)) : null,
          function (body) {
            if (hasCats) {
              var total = totalOf(p.categories);
              if (total) {
                categoriesByShare(p).forEach(function (c) {
                  // share is a 0..1 ratio; pct() wants that.
                  var share = c.tokens / total;
                  // A zero category is "not present", not "measured at zero",
                  // so show an em dash rather than a confident 0.0%.
                  body.appendChild(
                    row(c.label, c.tokens > 0 ? pct(share) : "—", {
                      swatch: categoryColor(c.key),
                      estimated: !c.exact,
                      title: c.note || undefined,
                    }),
                  );
                });
                // Memory reads as one more line in the split — its label sits
                // in the same column as Messages and Skills — and the cache
                // footnote closes the section below it.
                if (hasMem) {
                  appendMemoryGroup(body, p);
                }
                body.appendChild(divider());
                var cache = cacheOf(p);
                body.appendChild(
                  row("Cache hit rate", cache.rate === null ? "—" : pct(cache.rate), {
                    key: "cache-total",
                    tone: cacheTone(cache.rate),
                    title: cache.rate === null ? undefined : cacheTip(cache),
                  }),
                );
              } else {
                body.appendChild(row("No context recorded yet", "—"));
                if (hasMem) {
                  appendMemoryGroup(body, p);
                }
              }
            } else if (hasMem) {
              appendMemoryGroup(body, p);
            }
          },
        ),
      );
    }

    // The badge is the live figure, so a collapsed section still answers "is it
    // slow right now". Expanded it would only repeat the Latest Rate row, so
    // `hide-badge-open` drops it there: the labelled row carries the figure with
    // the hover/pin tooltip a native badge title cannot, while the badge keeps a
    // native title for the collapsed state.
    var turnStats = section(
      "turnStats",
      "Turn stats",
      { text: fmtRate(decodeOf(p).latestRate), title: latestTip(decodeOf(p)) },
      function (body) {
        var t = p.totals || {};
        var tim = p.timing || {};
        var dec = decodeOf(p);
        body.appendChild(
          row("Latest Rate", fmtRate(dec.latestRate), {
            // An estimated figure is coloured; a plain end-to-end reading is
            // not, so the styling never claims a measurement that is absent.
            estimated: dec.latestRate !== null && !dec.latestEndToEnd,
            title: latestTip(dec),
          }),
        );
        body.appendChild(
          row("Recent (10)", fmtRate(dec.windowRate), {
            estimated: dec.windowRate !== null && dec.windowSamples > 0,
            title: windowTip(dec),
          }),
        );
        body.appendChild(
          row("Response", fmtRate(dec.rate), {
            estimated: dec.source === "fit" || dec.source === "thinking",
            title: sessionTip(dec),
          }),
        );
        body.appendChild(
          row("Whole turn", fmtRate(tim.turnTokensPerSec), {
            title:
              "Output over request time plus tool time — what you actually " +
              "waited for, not how fast the model emitted.",
          }),
        );
        body.appendChild(
          row("Elapsed", fmtSecs(tim.elapsedSec), {
            title:
              "First to last transcript record. The in-flight part of a turn " +
              "appears under Tool time.",
          }),
        );

        // Model time comes from record timestamps and covers every request;
        // thinkingDurationMs is sparse, and now feeds the Response estimate
        // rather than being reported as a duration.
        body.appendChild(
          row("Model time", fmtSecs(tim.modelTimeSec), {
            title:
              "Request record to final record, " +
              (tim.speedSamples || 0) +
              " requests. Includes prompt processing, which is why Response " +
              "is fitted rather than divided out of it.",
          }),
        );
        body.appendChild(
          row("Tool time", fmtSecs(tim.toolTimeSec), {
            title:
              "Assistant message to the next tool result, including waits on " +
              "Task subagents.",
          }),
        );
        body.appendChild(
          row("Your time", fmtSecs(tim.humanTimeSec), {
            title:
              "Last assistant message to your next prompt — your own typing.",
          }),
        );
        body.appendChild(
          row("Idle", fmtSecs(tim.idleSec), {
            title:
              "The remainder: absences, clock jumps and records outside a " +
              "turn. Model + tool + your time + idle equals Elapsed.",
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
          row("Cache", cache.rate === null ? "—" : pct(cache.rate), {
            key: "cache-turn",
            tone: cacheTone(cache.rate),
            title: cache.rate === null ? undefined : cacheTip(cache),
          }),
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
      },
    );
    turnStats.classList.add("hide-badge-open");
    app.appendChild(turnStats);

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
    var unlistedSkills = src.unlistedSkills || 0;
    // Skills split into two different questions, and the row answers the one
    // the Skills editor answers: enabled or switched off. `disable-model-invocation`
    // skills are enabled but not listed to the model, so subtracting them from
    // the numerator made the panel say "34 of 37" while the editor showed all
    // 37 enabled. The listing gap is the tooltip's job now.
    var skillListTip;
    if (unlistedSkills) {
      skillListTip =
        (src.listedSkills != null ? src.listedSkills : src.skills - unlistedSkills) +
        " of " +
        src.skills +
        " are listed to the model. The other " +
        unlistedSkills +
        (unlistedSkills === 1 ? " sets" : " set") +
        " disable-model-invocation, so Claude Code does not list " +
        (unlistedSkills === 1 ? "it" : "them") +
        " — " +
        (unlistedSkills === 1 ? "it runs" : "they run") +
        " as a slash command only and " +
        (unlistedSkills === 1 ? "costs" : "cost") +
        " no context until used:";
      if (src.unlistedSkillNames && src.unlistedSkillNames.length) {
        skillListTip += "\n" + src.unlistedSkillNames.join(", ");
      }
    }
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
        (hidden ? "; " + hidden + " switched off" : "") +
        (unlistedSkills ? "; " + unlistedSkills + " user-invocable only" : "") +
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
        var skillsTips = [];
        if (skillListTip) {
          skillsTips.push(skillListTip);
        }
        if (src.pluginSkills) {
          skillsTips.push(
            src.pluginSkills + " of these come from enabled plugins (named plugin:name).",
          );
        }
        if (hidden) {
          skillsTips.push(
            hidden + " more " + (hidden === 1 ? "is" : "are") + " switched off by skillOverrides.",
          );
        }
        body.appendChild(
          sourceRow(
            "skills",
            "Active skills",
            skillsValue,
            src.usedSkills,
            {
              noun: "skill",
              title: skillsTips.length ? skillsTips.join("\n") : undefined,
            },
          ),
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

  }

  // The header signals, in Claude Code's own vocabulary. Only the three states
  // this extension can actually prove: a live turn, a crashed one, and a
  // stopped session. "Waiting for you" was dropped — an idle live process is
  // indistinguishable from a permission prompt from here, and a permanently
  // blue dot reads as an alarm the session did not raise.
  var SIGNALS = {
    running: "Running — the model is working",
    error: "Stopped mid-turn — the session process is gone",
    stopped: "Stopped",
  };

  function signalOf(p) {
    if (p && p.signal && SIGNALS[p.signal]) {
      return p.signal;
    }
    var st = p && p.session ? p.session.status : "idle";
    return st === "busy" ? "running" : "stopped";
  }

  /** The measurement caveat, shown in the header's info popover. */
  function footnoteText(p) {
    var model = p.last && p.last.model ? p.last.model : "unknown";
    if (p.last && p.last.servedModel && p.last.servedModel !== p.last.model) {
      model += " → " + p.last.servedModel;
    }
    return (
      "Messages and cache figures are exact, read from the session transcript. " +
      "Dimmer values are estimated from enumerable static sources: the exact " +
      "system-prompt / tool-schema / skill split is not written to disk. " +
      "Model: " +
      model +
      (p.last && p.last.windowAssumed ? " (window assumed 200K)" : "") +
      "."
    );
  }

  /**
   * The header's info button: hover shows the footnote, click pins it. It sits
   * in the header because the caveat applies to the whole panel, and the
   * always-visible block at the bottom cost every session a paragraph of
   * vertical space for text read once.
   */
  function renderInfo(p) {
    var wrap = el("div", "hdr-info");
    wrap.tabIndex = 0;
    wrap.setAttribute("role", "button");
    wrap.setAttribute("aria-label", "About these figures");
    wrap.setAttribute("aria-expanded", "false");
    wrap.appendChild(
      svgIcon(
        [
          "M8 1.9a6.1 6.1 0 1 0 0 12.2A6.1 6.1 0 0 0 8 1.9Z",
          "M8 7.1v4.1",
          "M8 4.9v.2",
        ],
        "hdr-info-icon",
      ),
    );
    wrap.appendChild(el("div", "hdr-pop", footnoteText(p)));
    var toggle = function () {
      var on = wrap.classList.toggle("pinned");
      wrap.setAttribute("aria-expanded", on ? "true" : "false");
    };
    wrap.addEventListener("click", toggle);
    wrap.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        toggle();
      } else if (e.key === "Escape") {
        wrap.classList.remove("pinned");
        wrap.setAttribute("aria-expanded", "false");
      }
    });
    return wrap;
  }

  function renderHeader(p, hasSession) {
    var h = el("div", "header");
    // The session title with its dot directly after it. The "Ctx:" prefix was
    // an attempt to make this row stand in for the native view title; VS Code
    // keeps that title, so the prefix only cost width.
    var left = el("div", "session-id");
    var name = hasSession
      ? p.session.title || p.session.sessionId.slice(0, 8)
      : "No session";
    left.appendChild(el("div", "session-name", name));

    // Status dot only. The pick/refresh buttons were removed: they rendered as
    // distorted glyphs in the narrow sidebar and are available as commands.
    var sig = signalOf(p);
    var dot = el("span", "status-dot " + sig);
    dot.title = SIGNALS[sig];
    left.appendChild(dot);
    h.appendChild(left);
    h.appendChild(renderInfo(p));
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

    // The bar is the six-way split, stacked: each segment carries its
    // category's colour, so the bar and the rows explain each other. With no
    // estimates to draw (the setting is off, or nothing measured yet) it
    // falls back to the single tonal fill.
    var bar = el("div", "bar");
    var cats = categoriesByShare(p);
    if (cats.length && win) {
      bar.classList.add("stacked");
      cats.forEach(function (cat) {
        if (!cat.tokens) {
          return;
        }
        var seg = el("div", "bar-seg");
        seg.style.width = ((cat.tokens / win) * 100).toFixed(3) + "%";
        seg.style.background = categoryColor(cat.key);
        seg.title =
          cat.label +
          " · " +
          fmtTokens(cat.tokens) +
          " (" +
          pct(cat.tokens / win) +
          ")";
        bar.appendChild(seg);
      });
    } else {
      var fill = el("div", "bar-fill");
      fill.classList.add("val-" + contextTone(ratio));
      fill.style.width = Math.min(100, ratio * 100).toFixed(2) + "%";
      bar.appendChild(fill);
    }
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

  // ---------- context menu ----------

  /**
   * One shared right-click menu for the panel's rows. A webview has no native
   * menu API and the browser's own menu offers nothing useful here, so rows
   * that want one build this instead. Only one is open at a time; a click
   * outside it, Escape, a scroll or a resize dismisses it.
   */
  var menuEl = null;
  // What had focus when the menu opened, restored only on Escape — a click
  // dismissal moves focus to whatever was clicked, and must not fight it.
  var menuReturnFocus = null;

  function closeMenu() {
    if (!menuEl) {
      return;
    }
    menuEl.remove();
    menuEl = null;
    document.removeEventListener("click", onMenuDismiss);
    window.removeEventListener("keydown", onMenuKey, true);
    window.removeEventListener("scroll", closeMenu, true);
    window.removeEventListener("resize", closeMenu);
  }

  /** Clicks land here only when they missed the menu; its items stop theirs. */
  function onMenuDismiss() {
    closeMenu();
  }

  function onMenuKey(e) {
    if (!menuEl) {
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      var back = menuReturnFocus;
      closeMenu();
      if (back && back.isConnected) {
        back.focus();
      }
      return;
    }
    // Arrows walk the items, Enter activates: the native menu's shape, for a
    // row whose menu was opened from the keyboard instead of a pointer.
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      var items = menuEl.querySelectorAll(".ctx-item");
      var at = Array.prototype.indexOf.call(items, document.activeElement);
      var to = e.key === "ArrowDown" ? at + 1 : at - 1;
      if (to < 0) {
        to = items.length - 1;
      }
      if (to >= items.length) {
        to = 0;
      }
      items[to].focus();
    }
  }

  function showMenu(x, y, items) {
    closeMenu();
    menuEl = el("div", "ctx-menu");
    items.forEach(function (it) {
      var b = el("div", "ctx-item", it.label);
      b.tabIndex = -1;
      b.addEventListener("click", function (e) {
        // Off the document dismiss listener: a menu item's click is its
        // action, not a dismissal.
        e.stopPropagation();
        closeMenu();
        it.run();
      });
      menuEl.appendChild(b);
    });
    document.body.appendChild(menuEl);
    menuReturnFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Clamp inside the viewport — the sidebar can be narrower than the menu,
    // so the menu is what has to give.
    var r = menuEl.getBoundingClientRect();
    menuEl.style.left =
      Math.max(4, Math.min(x, window.innerWidth - r.width - 4)) + "px";
    menuEl.style.top =
      Math.max(4, Math.min(y, window.innerHeight - r.height - 4)) + "px";
    document.addEventListener("click", onMenuDismiss);
    window.addEventListener("keydown", onMenuKey, true);
    window.addEventListener("scroll", closeMenu, true);
    window.addEventListener("resize", closeMenu);
    var first = menuEl.querySelector(".ctx-item");
    if (first) {
      first.focus();
    }
  }

  /**
   * Open a row's menu from a contextmenu event. A keyboard invocation
   * (Shift+F10, the Menu key) reports no pointer, so the menu anchors to the
   * row's own box the way a native menu does.
   */
  function openRowMenu(row, items, e) {
    var x = e.clientX;
    var y = e.clientY;
    if (e.detail === 0 || (!x && !y)) {
      var rc = row.getBoundingClientRect();
      x = rc.left;
      y = rc.bottom;
    }
    e.preventDefault();
    showMenu(x, y, items);
  }

  /**
   * The file-manager verb for this OS. The host's `revealFileInOS` command
   * already picks the right surface (Finder, Explorer, the desktop's file
   * manager); only the label is platform-specific, and the webview can read
   * it straight off the browser.
   */
  function revealLabel() {
    var p =
      (navigator.userAgentData && navigator.userAgentData.platform) ||
      navigator.platform ||
      "";
    if (/^Mac/i.test(p)) {
      return "Reveal in Finder";
    }
    if (/^Win/i.test(p)) {
      return "Reveal in File Explorer";
    }
    return "Reveal in File Manager";
  }

  // ---------- memory ----------

  /**
   * The Memory disclosure inside Context windows. Collapsed by default: the
   * split is what the section is for, and the files are a detail you ask for.
   * The badge is loaded / total, the same fraction the retired view used.
   */
  function appendMemoryGroup(body, p) {
    var files = p.memory || [];
    var loaded = files.filter(function (m) {
      return m.loaded;
    }).length;
    var head = el("div", "mem-head" + (memOpen ? " open" : ""));
    head.tabIndex = 0;
    head.setAttribute("role", "button");
    head.setAttribute("aria-expanded", memOpen ? "true" : "false");
    // The badge is loaded / total, not a plain file count: a file that sits on
    // disk without being loaded occupies no context, which is the one thing
    // this row can say while collapsed. The tooltip spells the fraction out.
    if (files.length) {
      head.title =
        loaded +
        " of " +
        files.length +
        " memory files loaded by this session";
    }
    head.appendChild(el("span", "chev mem-chev", "▼"));
    head.appendChild(el("span", "mem-title", "Memory files"));
    head.appendChild(
      el("span", "mem-badge", files.length ? loaded + "/" + files.length : ""),
    );
    var list = el("div", "mem-list" + (memOpen ? " open" : ""));
    renderMemory(list, files, p.memoryDir);
    var toggle = function () {
      memOpen = !memOpen;
      head.classList.toggle("open", memOpen);
      list.classList.toggle("open", memOpen);
      head.setAttribute("aria-expanded", memOpen ? "true" : "false");
    };
    head.addEventListener("click", toggle);
    head.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        toggle();
      }
    });
    body.appendChild(head);
    body.appendChild(list);
  }

  /**
   * One row per memory file: the relative path, when it was last written, and
   * a dot that is filled when this session actually loaded the file. Loaded
   * files come first from the host, so the eye lands on what is in context.
   * Clicking opens the file; right-click offers open, reveal in the OS file
   * manager and delete. The row is focusable so the panel stays usable
   * without a pointer.
   */
  function renderMemory(body, files, memoryDir) {
    if (!files.length) {
      body.appendChild(
        el(
          "div",
          "empty-line",
          memoryDir
            ? "No memory files in this project."
            : "No memory directory for this project.",
        ),
      );
      return;
    }
    files.forEach(function (m) {
      var r = el(
        "div",
        "mem-row" + (m.loaded ? " loaded" : "") + (m.isIndex ? " is-index" : ""),
      );
      r.tabIndex = 0;
      // Size answers "how much does this weigh in context"; the write time is
      // secondary and moves into the tooltip, where it costs no column.
      var written = fmtAgo(m.modifiedAt);
      r.title =
        (m.loaded
          ? "Loaded by this session"
          : "On disk, not loaded by this session") +
        (written ? " · written " + written : "") +
        " — open " +
        m.path;
      r.appendChild(el("span", "mem-mark"));
      r.appendChild(el("span", "mem-name", m.relative));
      r.appendChild(el("span", "mem-size", fmtBytes(m.bytes)));
      var open = function () {
        api.postMessage({ type: "openFile", path: m.path });
      };
      r.addEventListener("click", open);
      r.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          open();
        }
      });
      r.addEventListener("contextmenu", function (e) {
        openRowMenu(r, [
          { label: "Open", run: open },
          {
            label: revealLabel(),
            run: function () {
              api.postMessage({ type: "revealFile", path: m.path });
            },
          },
          {
            // The ellipsis says a dialog follows. The host shows the modal:
            // a webview cannot show window.confirm (VS Code's iframe sandbox
            // omits allow-modals, so it returns false without asking).
            label: "Delete…",
            run: function () {
              api.postMessage({ type: "deleteMemory", path: m.path });
            },
          },
        ], e);
      });
      body.appendChild(r);
    });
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

  /**
   * The split, largest share first. The host emits a fixed order (messages,
   * prompt, tools, MCP, skills, meta); a reader cares about what dominates the
   * window, and the bar segments follow the same order so a band and its row
   * are always in the same place. Equal shares keep the host's order.
   */
  function categoriesByShare(p) {
    return (p.categories || []).slice().sort(function (a, b) {
      return (b.tokens || 0) - (a.tokens || 0);
    });
  }

  function renderError(msg) {
    app.textContent = "";
    app.appendChild(el("div", "warn-box", "Panel error: " + msg));
  }
})();
