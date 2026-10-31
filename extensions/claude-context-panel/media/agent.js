/* Renders one agent's transcript in an editor tab, and keeps it live.
   The host sends a `transcript` message (full render) and `patch` messages
   (splice at `from`), each carrying the header meta. Everything is DOM APIs
   and textContent — no framework, no innerHTML. */
(function () {
  "use strict";

  var app = document.getElementById("app");

  function acquire() {
    try {
      if (typeof acquireVsCodeApi === "function") {
        return acquireVsCodeApi();
      }
    } catch (e) {
      /* not in a webview */
    }
    return null;
  }

  var api = acquire();
  if (api) {
    api.postMessage({ type: "ready" });
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) {
      e.className = cls;
    }
    if (text !== undefined && text !== null) {
      e.textContent = text;
    }
    return e;
  }

  function fmtDuration(a, b) {
    if (!a || !b || b <= a) {
      return "";
    }
    var s = Math.round((b - a) / 1000);
    if (s < 60) {
      return s + "s";
    }
    var m = Math.floor(s / 60);
    return m + "m " + (s % 60) + "s";
  }

  // ---------- state ----------

  var head = null; // the sticky header element, rebuilt on meta
  var list = null; // the block container; children map 1:1 to blocks
  var pill = null; // the "N new messages" affordance
  var blocks = []; // the block data behind each child of `list`
  var meta = null;
  var tickTimer = null; // header elapsed refresh while running

  // Sticky-follow: true while the reader is at (or near) the bottom. Growth
  // then scrolls them along; otherwise a pill counts what arrived.
  var pinned = true;
  var pendingNew = 0;
  // Fold state per block key, so patches and re-renders keep disclosure.
  var openKeys = {};

  // Mirror of the host's RESULT_MAX_CHARS: how much of a tool result is in
  // memory, quoted in the truncation note.
  var RESULT_CAP_CHARS = 4096;

  // ---------- header ----------

  function fmtToolName(name) {
    // mcp__server__tool -> server: tool
    return name.replace(/^mcp__/, "").replace(/__/, ": ");
  }

  function applyMeta(m) {
    meta = m;
    if (!head) {
      return;
    }
    head.textContent = "";

    head.appendChild(el("h1", null, m.label || "agent " + String(m.agentId || "").slice(0, 8)));

    var sub = el("div", "head-sub");
    var dot = el("span", "head-dot" + (m.running ? " running" : ""));
    dot.title = m.running ? "Running — the transcript is still being written" : "Finished";
    sub.appendChild(dot);
    if (m.run && m.run.name) {
      sub.appendChild(el("span", null, "workflow " + m.run.name));
    } else if (m.subagentType) {
      sub.appendChild(el("span", null, "subagent · " + m.subagentType));
    }
    if (m.phase) {
      sub.appendChild(el("span", null, "phase " + m.phase));
    }
    var dur = fmtDuration(m.startedAt, m.running ? Date.now() : m.endedAt);
    var durEl = el("span", null, dur || "—");
    durEl.setAttribute("data-role", "elapsed");
    sub.appendChild(durEl);
    var idEl = el("span", null, m.agentId);
    sub.appendChild(idEl);
    head.appendChild(sub);

    if (m.toolCounts && m.toolCounts.length) {
      var chips = el("div", "chips");
      m.toolCounts.forEach(function (c) {
        chips.appendChild(el("span", "chip", fmtToolName(c.name) + " " + c.count));
      });
      head.appendChild(chips);
    }

    // While running, the elapsed line ticks on its own; when the next meta
    // says otherwise the timer is replaced.
    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    if (m.running && m.startedAt) {
      tickTimer = setInterval(function () {
        var e2 = head && head.querySelector('[data-role="elapsed"]');
        if (e2 && meta && meta.running) {
          e2.textContent = fmtDuration(meta.startedAt, Date.now());
        }
      }, 1000);
    }
  }

  // ---------- block builders ----------

  function buildText(b) {
    var box = el("div", "block " + (b.role === "user" ? "user" : "assistant"));
    box.appendChild(el("div", "role", b.role));
    box.appendChild(el("div", "text", b.text));
    return box;
  }

  function buildThinking(b) {
    var box = el("div", "block thinking" + (openKeys[b.key] ? " open" : ""));
    var toggle = el("button", "th-toggle");
    toggle.type = "button";
    var firstLine = (b.text.split("\n").find(function (l) {
      return l.trim();
    }) || "Thinking");
    var preview = firstLine.length > 90 ? firstLine.slice(0, 90) + "…" : firstLine;
    toggle.appendChild(el("span", "th-caret", "▸"));
    toggle.appendChild(el("span", null, "Thinking · " + preview));
    box.appendChild(toggle);
    var body = el("div", "text th-body", b.text);
    box.appendChild(body);
    toggle.addEventListener("click", function () {
      var open = box.classList.toggle("open");
      openKeys[b.key] = open;
      if (open) {
        // A fold the user opened grows the page; follow if they were pinned.
        scrollAfterGrowth();
      }
    });
    return box;
  }

  function buildTool(b) {
    var box = el("div", "block tool-card is-" + b.status);
    var row = el("div", "tool-row");
    var dot = el("span", "tool-dot" + (b.status === "running" ? " pulse" : ""));
    dot.title =
      b.status === "running"
        ? "Running"
        : b.status === "error"
          ? "Failed"
          : "Finished";
    row.appendChild(dot);
    row.appendChild(el("span", "tool-name", fmtToolName(b.name)));
    if (b.diff && (b.diff.added || b.diff.removed)) {
      row.appendChild(
        el("span", "tool-diff", "+" + b.diff.added + " −" + b.diff.removed),
      );
    }
    if (b.endedAt && b.at && b.endedAt > b.at) {
      row.appendChild(el("span", "tool-time", fmtDuration(b.at, b.endedAt)));
    }
    box.appendChild(row);

    if (b.summary) {
      var mono = b.name === "Bash" || b.name === "Shell" || !!b.file;
      box.appendChild(el("div", "tool-detail" + (mono ? " mono" : ""), b.summary));
    }
    if (b.file) {
      var link = el("span", "file-link", b.file);
      link.title = "Open in the editor";
      link.tabIndex = 0;
      link.setAttribute("role", "button");
      var open = function () {
        api.postMessage({ type: "openFile", path: b.file });
      };
      link.addEventListener("click", open);
      link.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          open();
        }
      });
      box.appendChild(link);
    }
    if (b.status === "running") {
      box.appendChild(el("div", "tool-wait", "Running…"));
    } else if (b.result && b.result.trim()) {
      var lines = b.result.split("\n");
      var shown = lines.slice(0, 8).join("\n");
      var folded = lines.length > 8 || b.resultTruncated;
      var pre = el("pre", "tool-result" + (b.status === "error" ? " is-error" : ""), shown);
      box.appendChild(pre);
      if (folded) {
        var more = el("button", "fold-toggle", "Show more (" + b.resultLines + " lines)");
        more.type = "button";
        more.addEventListener("click", function () {
          var isOpen = pre.classList.toggle("unfolded");
          if (isOpen) {
            pre.textContent = b.result;
            more.textContent = "Show less";
            openKeys[b.key + ":r"] = true;
            scrollAfterGrowth();
          } else {
            pre.textContent = shown;
            more.textContent = "Show more (" + b.resultLines + " lines)";
            openKeys[b.key + ":r"] = false;
          }
        });
        box.appendChild(more);
        if (b.resultTruncated) {
          box.appendChild(
            el(
              "div",
              "tool-cap",
              "Result shown to " + RESULT_CAP_CHARS + " of " + b.resultLines + " lines.",
            ),
          );
        }
      }
    }
    return box;
  }

  function buildNote(b) {
    var box = el("div", "block note");
    box.appendChild(el("div", "text", b.text));
    return box;
  }

  function buildBlock(b) {
    if (b.kind === "text") {
      return buildText(b);
    }
    if (b.kind === "thinking") {
      return buildThinking(b);
    }
    if (b.kind === "tool") {
      return buildTool(b);
    }
    return buildNote(b);
  }

  // ---------- scroll ----------

  function nearBottom() {
    var d = document.documentElement;
    return d.scrollHeight - d.scrollTop - d.clientHeight < 48;
  }

  function scrollToBottom() {
    // Sentinel, not measuring: no layout read, and lands past any growth.
    document.documentElement.scrollTop = 1e9;
  }

  /**
   * Follow growth when pinned. Called AFTER the DOM changed; the pre-change
   * pinned flag is what decides, so a fold the user opened does not yank a
   * scrolled-up reader (their fold still grows the page — accepted, it is
   * their own action).
   */
  function scrollAfterGrowth() {
    if (pinned) {
      scrollToBottom();
    }
  }

  function appendAndFollow(parent, node) {
    var wasPinned = pinned;
    parent.appendChild(node);
    if (wasPinned) {
      scrollToBottom();
    }
  }

  function updatePill() {
    if (!pill) {
      return;
    }
    if (pinned || pendingNew <= 0) {
      pill.classList.remove("show");
      pill.textContent = "";
    } else {
      pill.textContent = pendingNew + " new message" + (pendingNew === 1 ? "" : "s");
      pill.classList.add("show");
    }
  }

  // ---------- render / patch ----------

  function ensureShell() {
    if (head) {
      return;
    }
    app.textContent = "";
    head = el("div", "head");
    app.appendChild(head);
    list = el("div", "blocks");
    app.appendChild(list);
    pill = el("button", "new-pill");
    pill.type = "button";
    pill.addEventListener("click", function () {
      pinned = true;
      pendingNew = 0;
      updatePill();
      scrollToBottom();
    });
    app.appendChild(pill);
    window.addEventListener("scroll", function () {
      var at = nearBottom();
      if (at && !pinned) {
        pinned = true;
        pendingNew = 0;
        updatePill();
      } else if (!at && pinned) {
        // Only the user's own scroll unpins; growth scrolls them along.
        pinned = false;
        updatePill();
      }
    });
  }

  function resetRender(msg) {
    ensureShell();
    blocks = [];
    list.textContent = "";
    pinned = true;
    pendingNew = 0;
    applyMeta(msg.meta);
    if (msg.error) {
      list.appendChild(el("div", "empty", "Could not read transcript: " + msg.error));
      updatePill();
      return;
    }
    if (!msg.blocks || !msg.blocks.length) {
      list.appendChild(el("div", "empty", "Transcript is empty."));
      updatePill();
      return;
    }
    msg.blocks.forEach(function (b) {
      blocks.push(b);
      appendAndFollow(list, buildBlock(b));
    });
    updatePill();
  }

  function applyPatch(msg) {
    ensureShell();
    applyMeta(msg.meta);
    // Belt and braces: the scroll event is the primary unpin signal, but a
    // missed or coalesced event must not yank a reader who is mid-scroll.
    // Measure where they actually are at patch time instead of trusting the
    // flag alone.
    var at = nearBottom();
    if (at && !pinned) {
      pinned = true;
      pendingNew = 0;
    } else if (!at && pinned) {
      pinned = false;
    }
    var from = Math.max(0, Math.min(msg.from || 0, blocks.length, list.children.length));
    // Drop the replaced tail. Fold state survives: it is keyed by block key.
    while (list.children.length > from) {
      list.removeChild(list.lastChild);
    }
    blocks.length = from;
    var fresh = 0;
    (msg.blocks || []).forEach(function (b) {
      blocks.push(b);
      appendAndFollow(list, buildBlock(b));
      fresh++;
    });
    if (!pinned && fresh > 0) {
      pendingNew += fresh;
    }
    updatePill();
  }

  window.addEventListener("message", function (event) {
    var msg = event.data;
    if (!msg || typeof msg.type !== "string") {
      return;
    }
    if (msg.type === "transcript") {
      resetRender(msg);
    } else if (msg.type === "patch") {
      applyPatch(msg);
    }
  });
})();
