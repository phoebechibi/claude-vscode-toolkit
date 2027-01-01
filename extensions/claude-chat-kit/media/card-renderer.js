/*cc-changed-files-card-start*/
/**
 * Changed-files card renderer for the Claude Code chat webview (local patch,
 * managed by the "Claude Chat Kit" VS Code extension).
 *
 * The Stop hook makes the model end a turn with a ```changed-files fence:
 *   {"version":1,"files":[{"abs":"...","rel":"...","status":"modified",...}]}
 * This script upgrades each fence into a native-looking, COLLAPSED card:
 * only the header ("Changed files (N)") shows until clicked. Rows open the file
 * via window.__ccFileOpen (installed next to the webview's RPC class by the
 * extension's patcher). Framework-free; a MutationObserver + interval keep
 * the card reconciled across React's streaming re-renders.
 */
(function () {
  "use strict";
  if (window.__ccCfCardInstalled) return;
  window.__ccCfCardInstalled = true;

  var LANG_CLASS = "language-changed-files";
  var CARD_FLAG = "ccCfCard";
  var LIST_MAX_HEIGHT = "260px";

  var STATUS_LABELS = {
    added: "Added",
    modified: "Modified",
    written: "Written",
    deleted: "Deleted",
    renamed: "Renamed",
    copied: "Copied",
    conflict: "Conflict",
  };
  var SVG_NS = "http://www.w3.org/2000/svg";

  function el(tag, style) {
    var node = document.createElement(tag);
    if (style) {
      for (var k in style) node.style[k] = style[k];
    }
    return node;
  }

  // Claude Code 2.1.339's "new look" (`claudeCode.newLook`) marks the body
  // with `data-look="new"` and redraws the transcript: a dot column instead of
  // the old mark lane, a full-width prompt block instead of the right-hugging
  // bubble, and its own back-to-bottom button. Layers that describe the old
  // geometry ask this before painting.
  function newLook() {
    return !!(
      document &&
      document.body &&
      document.body.getAttribute &&
      document.body.getAttribute("data-look") === "new"
    );
  }

  function icon(pathD, size) {
    var svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("fill", "currentColor");
    var p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", pathD);
    svg.appendChild(p);
    return svg;
  }

  var ICON_CHEVRON = "M6 4l4 4-4 4";
  // Status marks, drawn as outlines in the theme's own foreground. The shape
  // says what happened to the file; nothing here is coloured, so a reader who
  // cannot tell the diff green from the diff red still reads the same list.
  var ICON_STATUS = {
    added: "M8 3v10M3 8h10",
    written: "M8 3v10M3 8h10",
    modified: "M2.5 13.5l1-3.5 6.6-6.6a1.4 1.4 0 012 2L5.5 12l-3 .5z",
    deleted: "M3.5 3.5l9 9M12.5 3.5l-9 9",
    renamed: "M2 8h9M8 5l3 3-3 3",
    copied: "M5.5 5.5h7v7h-7zM3.5 3.5h6v1.5",
    conflict: "M8 2.5v6M8 11.5v1",
  };
  // Counts keep the diff colours the reader already knows from the editor:
  // the mark says what happened, the counts say how much, and the familiar
  // green/red pair is the fastest way to scan the size of a change.
  var ADD_COLOR =
    "var(--vscode-gitDecoration-addedResourceForeground,var(--app-diff-addition-foreground,#2ea043))";
  var DEL_COLOR =
    "var(--vscode-gitDecoration-deletedResourceForeground,var(--app-diff-deletion-foreground,#cf222e))";
  var LINK_COLOR =
    "var(--app-link-foreground,var(--vscode-textLink-foreground,#4daafc))";
  var MONO =
    "var(--app-monospace-font-family,var(--vscode-editor-font-family,monospace))";

  // "./+12 -3" pair, right-aligned in a row or in the header.
  function counts(size, marginLeft) {
    var wrap = el("span", {
      flex: "0 0 auto",
      marginLeft: marginLeft || "10px",
      fontFamily: MONO,
      fontSize: size || "11px",
      whiteSpace: "nowrap",
    });
    var add = el("span", { color: ADD_COLOR });
    var del = el("span", { color: DEL_COLOR, marginLeft: "4px" });
    wrap.appendChild(add);
    wrap.appendChild(del);
    return {
      wrap: wrap,
      show: function (a, d) {
        // A zero side is noise; an unchanged-vs-HEAD file stays blank.
        add.textContent = a > 0 ? "+" + a : "";
        del.textContent = d > 0 ? "-" + d : "";
      },
    };
  }

  // Line counts come from the host (git numstat), so they cover edits made
  // through Bash and manual edits too, and they arrive after the card paints.
  function loadStats(paths, apply) {
    if (typeof window.__ccFileStats !== "function") return;
    var pending;
    try {
      pending = window.__ccFileStats(paths);
    } catch (e) {
      return;
    }
    if (!pending || typeof pending.then !== "function") return;
    pending.then(
      function (res) {
        if (res && res.stats) apply(res.stats);
      },
      function () {
        /* counts are decoration: silence is fine */
      }
    );
  }

  // A status mark in front of the name. The wrapper keeps the row's leading
  // rhythm identical to the old 7px dot (14px box + 7px gap) so nothing else
  // in the row had to move.
  function statusIcon(status) {
    var wrap = el("span", {
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      width: "14px",
      height: "14px",
      marginRight: "7px",
      flex: "0 0 auto",
      color: "var(--app-secondary-foreground,var(--vscode-descriptionForeground,#8b949e))",
      opacity: ".9",
    });
    var svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("width", "12");
    svg.setAttribute("height", "12");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.6");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    var p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", ICON_STATUS[status] || ICON_STATUS.modified);
    svg.appendChild(p);
    wrap.appendChild(svg);
    return wrap;
  }

  function openFile(abs, row) {
    if (typeof window.__ccFileOpen === "function") {
      try {
        window.__ccFileOpen(abs);
        return;
      } catch (e) {
        /* fall through to hint */
      }
    }
    // Patcher inactive (window not reloaded after install): make the failure
    // visible instead of swallowing the click.
    if (row) {
      row.setAttribute("title", "Click-to-open is not active yet: run Developer: Reload Window first");
      var t = row.querySelector("[data-ccf-hint]");
      if (!t) {
        var h = el("span", {
          flex: "0 0 auto",
          marginLeft: "8px",
          fontStyle: "italic",
          opacity: ".7",
          fontSize: "11px",
        });
        h.setAttribute("data-ccf-hint", "1");
        h.textContent = "Reload required";
        row.appendChild(h);
      }
    }
  }

  // A row opens its own diff, not the plain file: the row is the review
  // entry point a reader actually reaches for. Plain open stays available on
  // the per-row icon (and on modifier-click).
  function openDiff(abs, title, row, openable) {
    function fallback() {
      // A deleted file has no editor to fall back to.
      if (openable !== false) openFile(abs, row);
    }
    if (typeof window.__ccReviewFiles !== "function") {
      fallback(); // bridge missing: keep the old behaviour
      return;
    }
    var pending;
    try {
      pending = window.__ccReviewFiles([abs], title || abs);
    } catch (e) {
      fallback();
      return;
    }
    if (pending && typeof pending.then === "function") {
      pending.then(
        function (res) {
          // Nothing to diff (unchanged since HEAD, too large, binary): a
          // no-op click would read as broken, so open the file instead.
          if (!res || res.opened === 0) fallback();
        },
        fallback
      );
    }
  }

  // ---- aggregate review -------------------------------------------------
  // The card already knows the absolute path of every file it lists. The host
  // patch turns those paths into a native multi-diff: old side from
  // `git show HEAD:<path>`, new side from the working tree. No webview
  // snapshots are involved, so files changed through Bash are covered too.

  function reviewAction(files, total) {
    if (files.length < 2) return null;
    var label = "Review " + files.length;
    var hint =
      "Review " + files.length + " of " + total + " changed files against HEAD";
    var btn = el("span", {
      flex: "0 0 auto",
      fontSize: "11px",
      fontWeight: "600",
      padding: "2px 8px",
      borderRadius: "999px",
      border: "1px solid var(--app-input-border,rgba(128,128,128,.35))",
      color: "var(--app-link-foreground,var(--vscode-textLink-foreground,#4daafc))",
      cursor: "pointer",
      userSelect: "none",
    });
    btn.setAttribute("role", "button");
    btn.tabIndex = 0;
    btn.textContent = label;
    btn.title = hint;

    var busy = false;
    function idle() {
      busy = false;
      btn.textContent = label;
      btn.title = hint;
    }
    function flash(text, title, ms) {
      btn.textContent = text;
      btn.title = title;
      setTimeout(idle, ms);
    }

    function go(ev) {
      if (ev) {
        if (ev.repeat) return;
        ev.preventDefault();
        ev.stopPropagation();
      }
      if (busy) return;
      if (typeof window.__ccReviewFiles !== "function") {
        flash("Reload required", "Run Developer: Reload Window first", 1800);
        return;
      }
      var paths = [];
      for (var i = 0; i < files.length; i++) {
        if (files[i] && typeof files[i].abs === "string" && files[i].abs) {
          paths.push(files[i].abs);
        }
      }
      if (!paths.length) {
        flash("No files", "This card has no absolute paths to review.", 1800);
        return;
      }
      busy = true;
      try {
        var pending = window.__ccReviewFiles(
          paths,
          "Review changes (" + paths.length + " files)"
        );
        if (pending && typeof pending.then === "function") {
          pending.then(
            function (res) {
              if (res && res.opened === 0) {
                busy = false;
                flash("Nothing to diff", "None of these files differ from HEAD.", 2600);
              } else {
                idle();
              }
            },
            function (e) {
              busy = false;
              flash("Review failed", String((e && e.message) || e || "unknown error"), 4000);
            }
          );
        } else {
          idle();
        }
      } catch (e) {
        busy = false;
        flash("Review failed", String((e && e.message) || e || "unknown error"), 4000);
      }
    }

    btn.addEventListener("click", go);
    btn.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter" || ev.key === " ") go(ev);
    });
    return btn;
  }

  // Normalise v1 ({abs,rel,status,exists}) and v2 compact
  // ({cwd, files:[{p,a,s,e}], more?}) to one row shape.
  function normalize(payload) {
    var rows = [];
    var raw = Array.isArray(payload.files) ? payload.files : [];
    for (var i = 0; i < raw.length; i++) {
      var f = raw[i];
      if (!f) continue;
      // `add`/`del` are the turn's own edit sizes, counted by the hook from the
      // tool inputs. They survive a commit; the HEAD-relative stats do not.
      var add = typeof f.add === "number" && f.add > 0 ? f.add : 0;
      var del = typeof f.del === "number" && f.del > 0 ? f.del : 0;
      if (typeof f.abs === "string") {
        rows.push({ abs: f.abs, rel: f.rel || f.abs, status: f.status, exists: f.exists, add: add, del: del });
      } else if (typeof f.p === "string") {
        var abs = typeof f.a === "string"
          ? f.a
          : (payload.cwd ? String(payload.cwd).replace(/\/$/, "") + "/" + f.p : f.p);
        rows.push({ abs: abs, rel: f.p, status: f.s, exists: f.e, add: add, del: del });
      }
    }
    return { rows: rows, total: typeof payload.more === "number" ? payload.more : rows.length };
  }

  function buildCard(payload) {
    var norm = normalize(payload);
    var files = norm.rows;
    var total = norm.total;
    // A card with no rows is a frame with nothing in it ("Changed files (0)").
    // Nothing ever produces one on purpose: the hook skips empty payloads, so
    // this is a fabricated or half-written fence.
    if (!files.length) return null;

    // The surface stays the chat's own: every colour in the rows (foreground,
    // gitDecoration, textLink) is calibrated for the editor background, while
    // --app-badge-background is a chip fill (#616161 in Dark Modern) that
    // leaves the deleted count at 1.35:1 and the title at 3.9:1.
    var card = el("div", {
      border: "1px solid var(--app-list-border-color,var(--app-input-border,rgba(128,128,128,.28)))",
      borderRadius: "8px",
      margin: "8px 0 4px",
      maxWidth: "100%",
      boxSizing: "border-box",
      overflow: "hidden",
    });
    card.dataset[CARD_FLAG] = "1";

    // ---- header (collapsed by default; click toggles the list) ----
    var header = el("div", {
      display: "flex",
      alignItems: "center",
      gap: "7px",
      padding: "7px 12px",
      fontSize: "12.5px",
      fontWeight: "600",
      color: "var(--app-primary-foreground,var(--vscode-foreground))",
      cursor: "pointer",
      userSelect: "none",
    });
    header.setAttribute("role", "button");
    header.tabIndex = 0;
    header.setAttribute("aria-expanded", "false");

    var chev = icon(ICON_CHEVRON, 12);
    chev.style.transition = "transform .12s ease";
    chev.style.flex = "0 0 auto";
    chev.style.opacity = ".7";
    header.appendChild(chev);
    var title = el("span", { flex: "1 1 auto", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" });
    title.textContent = "Changed files (" + total + ")";
    header.appendChild(title);
    var headCounts = counts("11.5px", "2px");
    header.appendChild(headCounts.wrap);
    var review = reviewAction(files, total);
    if (review) header.appendChild(review);

    var list = el("div", {
      display: "none",
      maxHeight: LIST_MAX_HEIGHT,
      overflowY: "auto",
      borderTop: "1px solid var(--app-list-border-color,var(--app-input-border,rgba(128,128,128,.2)))",
    });

    function setExpanded(open) {
      list.style.display = open ? "block" : "none";
      chev.style.transform = open ? "rotate(90deg)" : "";
      header.setAttribute("aria-expanded", open ? "true" : "false");
    }
    header.addEventListener("click", function () {
      setExpanded(list.style.display === "none");
    });
    header.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        setExpanded(list.style.display === "none");
      }
    });
    header.addEventListener("mouseenter", function () {
      header.style.background = "var(--app-list-hover-background,rgba(128,128,128,.12))";
    });
    header.addEventListener("mouseleave", function () {
      header.style.background = "";
    });

    card.appendChild(header);

    // ---- rows (hidden until expanded) ----
    var rowStats = [];
    var turnAdd = 0;
    var turnDel = 0;
    files.forEach(function (f) {
      if (!f || typeof f.abs !== "string") return;
      var status = typeof f.status === "string" ? f.status : "modified";
      var label = STATUS_LABELS[status] || status;
      var gone = f.exists === false || status === "deleted";
      var rel = typeof f.rel === "string" && f.rel ? f.rel : f.abs;

      var row = el("div", {
        display: "flex",
        alignItems: "center",
        padding: "6px 12px 6px 33px",
        fontSize: "12.5px",
        lineHeight: "1.4",
        color: "var(--app-primary-foreground,var(--vscode-foreground))",
        boxSizing: "border-box",
        cursor: gone ? "default" : "pointer",
        opacity: gone ? ".7" : "1",
      });
      row.setAttribute("role", gone ? "group" : "button");
      if (!gone) row.tabIndex = 0;
      row.setAttribute(
        "title",
        label + ": " + f.abs + (gone ? "" : "\nClick opens the file; Review shows its diff")
      );

      row.appendChild(statusIcon(status));

      var name = el("span", {
        flex: "1 1 auto",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        fontFamily: MONO,
        fontSize: "12px",
        textDecoration: gone ? "line-through" : "",
      });
      name.textContent = rel;
      row.appendChild(name);

      var rowCounts = counts("11px", "10px");
      row.appendChild(rowCounts.wrap);
      var counted = f.add > 0 || f.del > 0;
      if (counted) {
        rowCounts.show(f.add, f.del);
        turnAdd += f.add;
        turnDel += f.del;
      }
      rowStats.push({ abs: f.abs, counts: rowCounts, counted: counted });

      var rowReview = el("span", {
        flex: "0 0 auto",
        marginLeft: "6px",
        fontSize: "10.5px",
        fontWeight: "600",
        padding: "1px 7px",
        borderRadius: "999px",
        color: LINK_COLOR,
        cursor: "pointer",
        userSelect: "none",
        opacity: ".85",
      });
      rowReview.setAttribute("role", "button");
      rowReview.tabIndex = 0;
      rowReview.textContent = "Review";
      rowReview.title = "Open " + rel + " as a diff against HEAD";
      rowReview.addEventListener("mouseenter", function () {
        rowReview.style.opacity = "1";
        rowReview.style.background = "var(--app-list-hover-background,rgba(128,128,128,.14))";
      });
      rowReview.addEventListener("mouseleave", function () {
        rowReview.style.opacity = ".85";
        rowReview.style.background = "";
      });
      rowReview.addEventListener("click", function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        openDiff(f.abs, rel, row, !gone);
      });
      rowReview.addEventListener("keydown", function (ev) {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          ev.stopPropagation();
          openDiff(f.abs, rel, row, !gone);
        }
      });
      row.appendChild(rowReview);

      row.addEventListener("mouseenter", function () {
        row.style.background = "var(--app-list-hover-background,rgba(128,128,128,.12))";
      });
      row.addEventListener("mouseleave", function () {
        row.style.background = "";
      });
      if (!gone) {
        row.addEventListener("click", function () {
          openFile(f.abs, row);
        });
        row.addEventListener("keydown", function (ev) {
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            openFile(f.abs, row);
          }
        });
      }
      list.appendChild(row);
    });

    // The hook's per-turn numbers paint with the card; anything it could not
    // count (a Bash edit, a file written outside the turn) falls back to git
    // against HEAD, which arrives a tick later.
    if (turnAdd > 0 || turnDel > 0) headCounts.show(turnAdd, turnDel);
    var absList = [];
    rowStats.forEach(function (r) {
      if (!r.counted) absList.push(r.abs);
    });
    if (absList.length) {
      loadStats(absList, function (stats) {
        var add = turnAdd;
        var del = turnDel;
        for (var i = 0; i < rowStats.length; i++) {
          if (rowStats[i].counted) continue;
          var st = stats[rowStats[i].abs];
          if (!st) continue;
          rowStats[i].counts.show(st[0] || 0, st[1] || 0);
          add += st[0] || 0;
          del += st[1] || 0;
        }
        headCounts.show(add, del);
      });
    }

    if (total > files.length) {
      var more = el("div", {
        padding: "6px 12px 6px 33px",
        fontSize: "11.5px",
        opacity: ".65",
      });
      more.textContent = "…" + (total - files.length) + " more not listed";
      list.appendChild(more);
    }

    card.appendChild(list);
    return card;
  }

  function upgradeOne(codeNode) {
    var pre = codeNode.parentElement;
    if (!pre || pre.tagName !== "PRE") return;

    var existing = pre.nextElementSibling;
    if (existing && existing.dataset && existing.dataset[CARD_FLAG] === "1") {
      if (pre.style.display !== "none") pre.style.display = "none";
      return;
    }

    var payload;
    try {
      payload = JSON.parse(codeNode.textContent || "");
    } catch (e) {
      return; // still streaming a partial fence, or not our payload
    }
    if (!payload || (payload.version !== 1 && payload.version !== 2) || !Array.isArray(payload.files)) {
      return;
    }
    var valid = payload.files.every(function (f) {
      return f && (typeof f.abs === "string" || typeof f.p === "string");
    });
    if (!valid) return;

    // No bridge at all: this page cannot fetch cards, so the fence is the only
    // delivery channel there is. Anything else needs one round trip before a
    // fence can be classified.
    var canAsk = typeof window.__ccCards === "function";
    if (canAsk && !CARDS.probed) return;

    // A fence is only redundant when the card for its OWN turn is already on
    // screen — then the real card sits right after the message row and this is
    // the model echoing the payload from its own context. Fences from turns
    // the hook delivered while the page had no capability claim are the only
    // copy of those cards; hiding them (as this used to, wholesale, once the
    // host answered at all) made an opened history flash a card and then lose
    // it. The turn is identified by the message row the fence renders in.
    if (canAsk && CARDS.live && fenceTurnHasCard(codeNode)) {
      pre.style.display = "none";
      return;
    }

    if (!payload.files.length) {
      pre.style.display = "none";
      return;
    }

    var card = buildCard(payload);
    if (!card) {
      pre.style.display = "none";
      return;
    }
    // Marked so the card can be withdrawn when the real card for this turn
    // arrives (and re-rendered if React drops it).
    card.setAttribute("data-ccf-fence", "1");
    if (pre.parentNode) pre.parentNode.insertBefore(card, pre.nextSibling);
    pre.style.display = "none";
  }

  // Does this fence's turn already carry a card mounted by the host? Cards
  // land directly after the message row (mountPayloadCard), so the row's next
  // element is the place to look. The row is found by walking up to the
  // bookmark marker rather than through a selector: `closest` is not part of
  // the small DOM stub the suites use, and this is the same walk.
  function fenceTurnHasCard(codeNode) {
    var row = null;
    try {
      for (var n = codeNode; n && n.nodeType === 1; n = n.parentNode) {
        if (n.getAttribute && n.getAttribute("data-bookmark-uuid")) {
          row = n;
          break;
        }
      }
    } catch (e) {
      row = null;
    }
    var next = row && row.nextElementSibling;
    return !!(next && next.getAttribute && next.getAttribute("data-ccf-card-ts"));
  }

  // The host's card for a turn supersedes a fence-derived card for the same
  // turn; take the fence copy out when the real one is placed.
  function dropFenceCardsIn(row) {
    try {
      var nodes = row && row.querySelectorAll ? row.querySelectorAll("[data-ccf-fence]") : [];
      for (var i = 0; i < nodes.length; i++) {
        var n = nodes[i];
        if (n && n.parentNode) n.parentNode.removeChild(n);
      }
    } catch (e) { /* nothing to withdraw */ }
  }

  function scan(root) {
    var nodes;
    try {
      nodes = (root && root.querySelectorAll ? root : document).querySelectorAll(
        "code." + LANG_CLASS,
      );
    } catch (e) {
      return;
    }
    for (var i = 0; i < nodes.length; i++) upgradeOne(nodes[i]);
  }

  // ---- cards written by the hook -----------------------------------------
  // The Stop hook writes the payload next to the session's edit state instead
  // of asking the model to print it, so a turn that changed files no longer
  // costs an extra model turn. The host cannot push, so the page asks for the
  // tail and re-mounts whatever a React re-render dropped.
  var ROW_SEL = "[data-transcript-message]";
  var CARD_TS = "data-ccf-card-ts";
  var CARDS = {
    last: 0,
    at: 0,
    fetching: false,
    announced: 0,
    announcedKey: "",
    merged: 0,
    // Whether the host answered a card request at all: `probed` after the first
    // round trip, `live` once one succeeded. A fence is only a delivery channel
    // for a page the host cannot serve.
    probed: false,
    live: false,
  };
  var ANNOUNCE_MS = 60000;
  // Retries after the host says it could not name the session yet. Long enough
  // not to hammer the state file, short enough that the claim lands well before
  // the first turn of a new conversation ends.
  var ANNOUNCE_RETRY_MS = 5000;

  function mountPayloadCard(rec, newest) {
    if (!rec || typeof rec.ts !== "number" || !rec.payload) return;
    if (rec.ts > CARDS.last) CARDS.last = rec.ts;
    try {
      if (document.querySelector("[" + CARD_TS + '="' + rec.ts + '"]')) return;
    } catch (e) {
      return;
    }
    var card = buildCard(rec.payload);
    if (!card) return;
    card.setAttribute(CARD_TS, String(rec.ts));
    // The hook names the message the card belongs under. Attaching it there
    // rather than at the end means a reload puts every card back under its own
    // turn instead of stacking the recent ones at the bottom.
    var row = null;
    if (typeof rec.uuid === "string") {
      try {
        row = document.querySelector('[data-bookmark-uuid="' + rec.uuid + '"]');
      } catch (e) {
        row = null;
      }
    }
    if (row && row.parentNode) {
      // The authoritative card for this turn replaces any fence-derived copy
      // of it that the history carried.
      dropFenceCardsIn(row);
      row.parentNode.insertBefore(card, row.nextSibling);
      return;
    }
    // Its turn is not on screen (trimmed away, or not painted yet). Only the
    // newest card may go to the end; older ones would read as this turn's.
    if (!newest) return;
    var rows = document.querySelectorAll(ROW_SEL);
    var last = rows.length ? rows[rows.length - 1] : null;
    if (last && last.parentNode) {
      last.parentNode.insertBefore(card, last.nextSibling);
      return;
    }
    var box = messagesBox();
    if (box) box.appendChild(card);
  }

  // ---- one card per run ---------------------------------------------------
  // A single prompt can end more than once: the model yields while a background
  // subagent works and the CLI resumes when it reports back, and the Stop hook
  // writes a card at every one of those stops. Mounting each one immediately
  // chopped the transcript into card-text-card-text, and the last card was only
  // the tail of the same piece of work. Cards are therefore held while the
  // session is still working and merged into ONE card once the run settles,
  // placed under its final turn; a new prompt closes the run early. Turn the
  // merge off with `window.__ccfCardMerge = false` (the cardPerTurn setting).
  var HELD = [];
  var HELD_AT = 0; // last time a card was held or the run was last busy
  var BUSY_AT = 0; // last observation of the session working
  // Long enough to cover the gap between a Stop and the CLI resuming for a
  // background subagent; short enough that the card lands with the answer
  // instead of trailing it by a noticeable pause.
  var SETTLE_MS = 4000;
  // When this page's renderer started. A card written before it is part of a
  // conversation that was already over when the tab opened, not a run this
  // page is watching settle — mounting it at once is the point of opening
  // the conversation.
  var BOOT = new Date().getTime();

  function heldHas(ts) {
    for (var i = 0; i < HELD.length; i++) if (HELD[i].ts === ts) return true;
    return false;
  }

  function cardsBusy() {
    var s = window.__ccSession;
    if (!s) return false;
    try {
      var b = s.busy;
      if (b && (b.peek ? b.peek() : b.value)) return true;
    } catch (e) { /* older view model */ }
    // The main turn is over while a background subagent keeps running: the Stop
    // hook has already written a card, but the run is not finished.
    try {
      if (typeof s.runningAgentCallIds === "function") {
        var set = s.runningAgentCallIds();
        if (set && typeof set.size === "number" && set.size > 0) return true;
      }
    } catch (e) { /* not exposed on this build */ }
    return false;
  }

  function messageIndex() {
    var s = window.__ccSession;
    var ms = s && s.messages && s.messages.value;
    if (!ms || !ms.length) return null;
    var idx = Object.create(null);
    var n = 0;
    for (var i = 0; i < ms.length; i++) {
      var r = ms[i];
      if (r && typeof r.uuid === "string" && r.uuid) {
        idx[r.uuid] = i;
        n++;
      }
    }
    return n ? { list: ms, idx: idx } : null;
  }

  // Text the CLI injects as a user row but the reader never typed: the queue's
  // task notifications (a background subagent reporting back), skill and
  // slash-command frames, shell passthrough, reminders. The official view keeps
  // its own copy of this list to answer "what was the real prompt"; the same
  // list is what tells a new task from a re-entry of the current one.
  var SYSTEM_ROW_PREFIXES = [
    "<local-command-stdout>",
    "<local-command-stderr>",
    "<system-reminder>",
    "<bash-input>",
    "<bash-stdout>",
    "<bash-stderr>",
    "<task-notification>",
    "<tick>",
    "<command-name>",
    "<command-message>",
  ];

  function isInjectedText(t) {
    var s = String(t || "").replace(/^\s+/, "");
    if (!s) return false;
    for (var i = 0; i < SYSTEM_ROW_PREFIXES.length; i++) {
      if (s.indexOf(SYSTEM_ROW_PREFIXES[i]) === 0) return true;
    }
    return false;
  }

  // A view row wraps every block in a container whose `.content` is the raw
  // API block; a transcript record carries the raw block itself.
  function rawBlock(b) {
    if (!b) return null;
    var c = b.content;
    return c && typeof c === "object" && typeof c.type === "string" ? c : b;
  }

  // A user row that carries a real prompt is the only thing that starts a new
  // run. Both shapes reach this list — the view's own rows (`_X`: `.type` plus
  // `.content` of `Y8` blocks) and the transcript records the history splice
  // inserts (`.message.content`) — and reading only the record shape made every
  // boundary invisible, so several tasks merged into one card.
  function promptRow(r) {
    if (!r || r.type !== "user") return false;
    if (r.isSynthetic === true || r.notAPrompt === true || r.hiddenFromChat === true) return false;
    if (r.compactMetadata) return false;
    if (r.origin !== undefined) return !!r.origin && r.origin.kind === "human";
    var c = Array.isArray(r.content) ? r.content : r.message && r.message.content;
    if (typeof c === "string") return !isInjectedText(c);
    if (!Array.isArray(c) || !c.length) return false;
    var text = "";
    for (var i = 0; i < c.length; i++) {
      var raw = rawBlock(c[i]);
      if (!raw) continue;
      if (raw.type !== "text") return false; // tool_result / tool_use companion
      if (raw.text) text += String(raw.text);
    }
    if (!text.trim()) return false;
    return !isInjectedText(text);
  }

  // true only when a prompt can be ruled out between the two turns; an unknown
  // uuid is treated as a different run, so nothing is ever merged on a guess.
  function sameRun(m, a, b) {
    if (!m || !a || !b || !a.uuid || !b.uuid) return false;
    var ia = m.idx[a.uuid];
    var ib = m.idx[b.uuid];
    if (ia === undefined || ib === undefined) return false;
    if (ia > ib) {
      var t = ia;
      ia = ib;
      ib = t;
    }
    for (var i = ia + 1; i < ib; i++) {
      if (promptRow(m.list[i])) return false;
    }
    return true;
  }

  // The run we are collecting was closed by a fresh prompt: there is a prompt
  // row after the last held card's turn.
  function runClosedByPrompt() {
    var m = messageIndex();
    if (!m || !HELD.length) return false;
    var last = HELD[HELD.length - 1];
    var from = last && last.uuid ? m.idx[last.uuid] : undefined;
    if (from === undefined) return false;
    for (var i = m.list.length - 1; i > from; i--) {
      if (promptRow(m.list[i])) return true;
    }
    return false;
  }

  // Files are keyed by path so a run that touched the same file three times
  // shows one row with the summed counts; the newest status wins.
  function mergeRecords(recs) {
    var byKey = Object.create(null);
    var order = [];
    var cwd = "";
    var uuid = null;
    var ts = 0;
    var more = 0;
    for (var i = 0; i < recs.length; i++) {
      var r = recs[i];
      var p = (r && r.payload) || {};
      if (p.cwd) cwd = p.cwd;
      if (r.uuid) uuid = r.uuid;
      if (r.ts > ts) ts = r.ts;
      if (typeof p.more === "number" && p.more > more) more = p.more;
      var files = p.files || [];
      for (var j = 0; j < files.length; j++) {
        var f = files[j] || {};
        // Older payloads on disk have no absolute path: prefix the segment's
        // own cwd, or two cwds that share a relative name would fold into one
        // row and the merged count would under-report.
        var key = String(f.a || ((p.cwd ? p.cwd + "/" : "") + (f.p || "")));
        var cur = byKey[key];
        if (!cur) {
          cur = {};
          for (var k in f) cur[k] = f[k];
          cur.__cwd = p.cwd || "";
          byKey[key] = cur;
          order.push(key);
          continue;
        }
        if (f.s) cur.s = f.s;
        if (f.e !== undefined) cur.e = f.e;
        if (typeof f.add === "number" || typeof f.del === "number") {
          cur.add = (cur.add || 0) + (f.add || 0);
          cur.del = (cur.del || 0) + (f.del || 0);
          if (!cur.add) delete cur.add;
          if (!cur.del) delete cur.del;
        }
      }
    }
    var out = [];
    for (var i = 0; i < order.length; i++) {
      var cur = byKey[order[i]];
      var home = cur.__cwd;
      delete cur.__cwd;
      // A file from another working directory must stay clickable after the
      // merge folded it into the last card's cwd.
      if (home && cwd && home !== cwd && !cur.a && cur.p) cur.a = home + "/" + cur.p;
      out.push(cur);
    }
    if (out.length > 200) {
      more = Math.max(more, out.length);
      out = out.slice(0, 200);
    }
    var payload = { version: 2, cwd: cwd, files: out };
    if (more) payload.more = more;
    var rec = { ts: ts, payload: payload };
    if (uuid) rec.uuid = uuid;
    return rec;
  }

  function groupByRun(recs) {
    var m = messageIndex();
    var groups = [];
    var cur = [];
    for (var i = 0; i < recs.length; i++) {
      if (!cur.length || sameRun(m, cur[cur.length - 1], recs[i])) {
        cur.push(recs[i]);
        continue;
      }
      groups.push(cur);
      cur = [recs[i]];
    }
    if (cur.length) groups.push(cur);
    return groups;
  }

  function flushHeld(newest) {
    if (!HELD.length) return;
    var groups = groupByRun(HELD);
    var top = 0;
    for (var i = 0; i < groups.length; i++) {
      var rec = groups[i].length === 1 ? groups[i][0] : mergeRecords(groups[i]);
      if (rec.ts > top) top = rec.ts;
      mountPayloadCard(rec, !!newest && i === groups.length - 1);
    }
    // The watermark keeps the fetch tail from re-holding segments that have
    // already been folded into a mounted summary.
    if (top > CARDS.merged) CARDS.merged = top;
    HELD = [];
    HELD_AT = 0;
  }

  function pollCards() {
    if (typeof window.__ccCards !== "function") return;
    // No `window.__ccSessionId` guard here on purpose: a brand-new conversation
    // has no session id until the CLI names it, and the view never re-enters
    // getSession to learn it. The host resolves the session from the request's
    // own channel, so asking without an id is valid — and refusing to ask was
    // what made the first turn of every new conversation fall back to the model
    // echo.
    var now = new Date().getTime();
    // Announce before the visibility check: the hook only trusts a claim for a
    // few minutes, and a turn that runs longer than that with the tab in the
    // background used to go back through the model. A hidden page stays alive
    // and keeps its claim fresh; a closed one stops.
    var key = String(window.__ccChannelId || "") + "|" + String(window.__ccSessionId || "");
    // Re-announce periodically, and at once when the page finally learns which
    // session it is (the id lands with the first prompt).
    var due = !CARDS.announced || now - CARDS.announced > ANNOUNCE_MS;
    if (!due && key !== CARDS.announcedKey && now - CARDS.announced > ANNOUNCE_RETRY_MS) due = true;
    if (due) {
      CARDS.announced = now;
      CARDS.announcedKey = key;
      if (typeof window.__ccCardCap === "function") {
        try {
          var cap = window.__ccCardCap();
          // ok:false means the host could not name a session yet; drop the key
          // so a later poll retries instead of waiting a whole interval.
          if (cap && typeof cap.then === "function") {
            cap.then(
              function (r) {
                if (!r || r.ok !== true) CARDS.announcedKey = "";
              },
              function () {
                CARDS.announcedKey = "";
              }
            );
          }
        } catch (e) {
          /* the fence path stays in place */
        }
      }
    }
    if (document.hidden) return;
    if (CARDS.fetching) return;
    if (now - CARDS.at < 1200) return;
    CARDS.at = now;
    CARDS.fetching = true;
    var pending;
    try {
      pending = window.__ccCards(0);
    } catch (e) {
      CARDS.fetching = false;
      return;
    }
    if (!pending || typeof pending.then !== "function") {
      CARDS.fetching = false;
      return;
    }
    pending.then(
      function (res) {
        CARDS.fetching = false;
        // The host answered: from here on a fence in the transcript is model
        // noise, not a delivery. A response without our type is not proof (an
        // older host, whose base case answers something else).
        CARDS.probed = true;
        if (res && res.type === "cc_cards_response") {
          // `sid` is the session the host read the file for. Present but empty
          // means the host could not name this page's session: the hook has
          // no capability claim, so the next card arrives as a fence, and the
          // fence must stay renderable. An older host omits the field and
          // keeps the old behaviour.
          var named = res.sid === undefined ||
            (typeof res.sid === "string" && res.sid.length > 0);
          // No wholesale fence drop here: a served transcript can still hold
          // fence-delivered cards for turns the hook never wrote to disk.
          // `live` only says "a card on screen may supersede a fence"; the
          // comparison is made per turn, in upgradeOne and mountPayloadCard.
          if (named) CARDS.live = true;
        }
        var list = (res && res.cards) || [];
        var now2 = new Date().getTime();
        // Off: one card per Stop, mounted the moment it is fetched.
        if (window.__ccfCardMerge === false) {
          for (var i = 0; i < list.length; i++) {
            mountPayloadCard(list[i], i === list.length - 1);
          }
          return;
        }
        var busy = cardsBusy();
        if (busy) BUSY_AT = now2;
        for (var i = 0; i < list.length; i++) {
          var rec = list[i];
          if (!rec || typeof rec.ts !== "number" || !rec.payload) continue;
          if (rec.ts > CARDS.last) CARDS.last = rec.ts;
          if (rec.ts <= CARDS.merged) continue;
          if (heldHas(rec.ts)) continue;
          try {
            if (document.querySelector("[" + CARD_TS + '="' + rec.ts + '"]')) continue;
          } catch (e) {
            continue;
          }
          HELD.push(rec);
          HELD_AT = now2;
        }
        if (!HELD.length) return;
        // A fresh prompt closed the run being collected: show it now rather
        // than folding it into the next run's summary. Checked before the busy
        // gate — the next task starts working at once, so waiting for it to go
        // idle is what let several tasks settle as one late card.
        if (runClosedByPrompt()) {
          flushHeld(false);
          return;
        }
        if (busy) return;
        var newest = HELD[HELD.length - 1];
        // A snapshot written before this page opened belongs to a run that is
        // already over: mount it now instead of making an opened conversation
        // wait out the merge window. Everything else keeps the hold alive, so
        // a Stop that may still be resumed by a background subagent lands as
        // one card under the final turn.
        if (newest && newest.ts < BOOT) {
          flushHeld(true);
          return;
        }
        var touch = Math.max(HELD_AT, BUSY_AT);
        if (now2 - touch < SETTLE_MS) return;
        flushHeld(true);
      },
      function () {
        CARDS.fetching = false;
        // A host that cannot answer still gets the fence path, so a refused
        // request counts as probed-but-not-live — but a later success wins.
        CARDS.probed = true;
      }
    );
  }

  // ---- pre-compaction history -------------------------------------------
  // Normally the recovered turns are spliced into the transcript itself (see
  // the getSession wrapper), which is where they belong. This block is the
  // fallback for when that splice could not run: it lists the same turns above
  // the first visible one so the session is never silently truncated.
  var HIST_ATTR = "data-ccf-history";
  var HIST = { channel: undefined, busy: false, tried: 0, done: false, data: null, open: false };

  function messagesBox() {
    try {
      return document.querySelector('[class*="messagesContainer_"]');
    } catch (e) {
      return null;
    }
  }

  function timeLabel(ts) {
    if (!ts) return "";
    var d = new Date(ts);
    if (isNaN(d.getTime())) return "";
    try {
      return d.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch (e) {
      return "";
    }
  }

  // Pasted text and fenced blocks are the bulk of a lost turn; keep both
  // readable without a markdown renderer.
  function appendRich(parent, text) {
    var parts = String(text).split("```");
    for (var i = 0; i < parts.length; i++) {
      var chunk = parts[i];
      if (!chunk) continue;
      if (i % 2 === 1) {
        var nl = chunk.indexOf("\n");
        if (nl >= 0) chunk = chunk.slice(nl + 1); // drop the info string
        var pre = el("pre", {
          margin: "6px 0",
          padding: "8px 10px",
          borderRadius: "6px",
          background: "var(--app-input-background,rgba(128,128,128,.1))",
          overflowX: "auto",
          fontFamily: MONO,
          fontSize: "11.5px",
          lineHeight: "1.5",
        });
        var code = el("code");
        code.textContent = chunk.replace(/\s+$/, "");
        pre.appendChild(code);
        parent.appendChild(pre);
      } else {
        var body = chunk.replace(/^\n+/, "").replace(/\n+$/, "");
        if (!body) continue;
        var p = el("div", { whiteSpace: "pre-wrap", wordBreak: "break-word" });
        p.textContent = body;
        parent.appendChild(p);
      }
    }
  }

  // The host sends transcript records (the same shape the injection uses), so
  // the fallback block reads them instead of carrying a second copy of the text.
  function recordRow(rec) {
    var m = {
      role: (rec && rec.message && rec.message.role) || "user",
      ts: rec && rec.timestamp,
      text: "",
      tools: rec && rec.tools && rec.tools.length ? rec.tools : [],
    };
    var blocks = (rec && rec.message && rec.message.content) || [];
    var parts = [];
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      if (b && b.type === "text" && typeof b.text === "string") parts.push(b.text);
    }
    m.text = parts.join("\n\n");
    // Thought-only turns and the tool-result companions carry nothing this
    // block can draw; they belong to the transcript, not to a history row.
    if (!m.text.trim() && !m.tools.length) return null;
    return m;
  }

  // The tool calls a restored turn made, as one muted line each: the fallback
  // block is read-only, so "Read src/foo.ts" is enough context to follow it.
  function toolRows(parent, tools) {
    for (var i = 0; i < tools.length; i++) {
      var t = tools[i] || {};
      var row = el("div", {
        display: "flex",
        alignItems: "baseline",
        gap: "6px",
        marginTop: "4px",
        paddingLeft: "8px",
        borderLeft: "2px solid var(--app-input-border,rgba(128,128,128,.35))",
        fontFamily: MONO,
        fontSize: "11.5px",
        lineHeight: "1.5",
        opacity: ".72",
      });
      var name = el("span", { fontWeight: "600", flex: "0 0 auto" });
      name.textContent = String(t.name || "Tool");
      row.appendChild(name);
      var detail = el("span", {
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
      });
      detail.textContent = String(t.detail || "");
      row.appendChild(detail);
      parent.appendChild(row);
    }
  }

  function historyRow(m) {
    var row = el("div", {
      padding: "8px 12px",
      borderTop: "1px solid var(--app-input-border,rgba(128,128,128,.16))",
    });
    var meta = el("div", {
      display: "flex",
      alignItems: "baseline",
      gap: "8px",
      fontSize: "10.5px",
      opacity: ".6",
      marginBottom: "3px",
    });
    var who = el("span", {
      fontWeight: "700",
      letterSpacing: ".03em",
      color:
        m.role === "user"
          ? "var(--app-claude-orange,var(--app-accent-color,#d29922))"
          : "",
    });
    who.textContent = m.role === "user" ? "You" : "Claude";
    meta.appendChild(who);
    var when = timeLabel(m.ts);
    if (when) {
      var t = el("span");
      t.textContent = when;
      meta.appendChild(t);
    }
    row.appendChild(meta);

    var body = el("div", {
      fontSize: "12.5px",
      lineHeight: "1.55",
      color: "var(--app-primary-foreground,var(--vscode-foreground))",
    });
    appendRich(body, m.text);
    if (m.tools && m.tools.length) toolRows(body, m.tools);
    row.appendChild(body);
    return row;
  }

  function buildHistory(res) {
    var boundary = res.boundary || {};
    var rows = [];
    for (var r0 = 0; r0 < (res.records || []).length; r0++) {
      var row0 = recordRow(res.records[r0]);
      if (row0) rows.push(row0);
    }
    var total = boundary.count || rows.length;

    // No badge fill here either: the header and rows use the same
    // editor-relative theme tokens as the changed-files card.
    var block = el("div", {
      border: "1px solid var(--app-input-border,rgba(128,128,128,.28))",
      borderRadius: "8px",
      margin: "10px 0 6px",
      overflow: "hidden",
    });
    block.setAttribute(HIST_ATTR, "1");

    var header = el("div", {
      display: "flex",
      alignItems: "center",
      gap: "7px",
      padding: "7px 12px",
      fontSize: "12.5px",
      fontWeight: "600",
      cursor: "pointer",
      userSelect: "none",
      color: "var(--app-secondary-foreground,var(--vscode-foreground))",
    });
    header.setAttribute("role", "button");
    header.setAttribute("aria-expanded", "false");
    header.tabIndex = 0;

    var chev = icon(ICON_CHEVRON, 12);
    chev.style.transition = "transform .12s ease";
    chev.style.flex = "0 0 auto";
    chev.style.opacity = ".7";
    header.appendChild(chev);

    var label = el("span", {
      flex: "1 1 auto",
      overflow: "hidden",
      textOverflow: "ellipsis",
      whiteSpace: "nowrap",
    });
    label.textContent =
      "Earlier conversation · " +
      total +
      " message" +
      (total === 1 ? "" : "s") +
      " before compaction" +
      (boundary.truncated ? " (showing " + rows.length + ")" : "");
    header.appendChild(label);

    var body = el("div", {
      display: "none",
      maxHeight: "60vh",
      overflowY: "auto",
      borderTop: "1px solid var(--app-input-border,rgba(128,128,128,.2))",
    });
    for (var i = 0; i < rows.length; i++) {
      body.appendChild(historyRow(rows[i]));
    }
    if (rows.length) body.firstChild.style.borderTop = "0";

    function setOpen(open) {
      HIST.open = open;
      body.style.display = open ? "block" : "none";
      chev.style.transform = open ? "rotate(90deg)" : "";
      header.setAttribute("aria-expanded", open ? "true" : "false");
    }
    header.addEventListener("click", function () {
      setOpen(body.style.display === "none");
    });
    header.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        setOpen(body.style.display === "none");
      }
    });
    header.addEventListener("mouseenter", function () {
      header.style.background = "var(--app-list-hover-background,rgba(128,128,128,.12))";
    });
    header.addEventListener("mouseleave", function () {
      header.style.background = "";
    });

    // Find has to be able to open this, or its hits are matches nobody can see.
    block.ccfOpen = setOpen;
    block.appendChild(header);
    block.appendChild(body);
    setOpen(HIST.open);
    return block;
  }

  // ---- load earlier ------------------------------------------------------
  // The splice carries one page at a time; the rest of the lost half stays on
  // disk until asked for, so opening a long session does not paint a thousand
  // rows nobody is looking at.
  var EARLIER_ATTR = "data-ccf-earlier";

  function earlierBar() {
    var bar = el("div", {
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      gap: "6px",
      margin: "8px auto 10px",
      padding: "6px 12px",
      fontSize: "12px",
      borderRadius: "999px",
      width: "fit-content",
      alignSelf: "center",
      cursor: "pointer",
      userSelect: "none",
      transition: "opacity .15s ease, border-color .15s ease",
      color: "var(--app-secondary-foreground,#8b949e)",
      border: "1px dashed var(--app-input-border,rgba(128,128,128,.35))",
    });
    bar.setAttribute(EARLIER_ATTR, "1");
    bar.__ccfPage = Number(window.__ccHistPage) || 1;
    bar.setAttribute("role", "button");
    bar.setAttribute("tabindex", "0");
    bar.textContent = "Load earlier conversation";
    function go(ev) {
      if (ev && ev.preventDefault) ev.preventDefault();
      loadEarlier(bar);
    }
    bar.addEventListener("click", go);
    bar.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter" || ev.key === " ") go(ev);
    });
    bar.addEventListener("mouseenter", function () {
      if (bar.__ccfBusy) return;
      bar.style.borderColor = "var(--app-secondary-foreground,#8b949e)";
    });
    bar.addEventListener("mouseleave", function () {
      if (bar.__ccfBusy) return;
      bar.style.borderColor = "";
    });
    return bar;
  }

  // Three dots that breathe, so the wait reads as "fetching" instead of a
  // frozen label. Inline keyframes, injected once per document.
  function loadingDots() {
    var wrap = el("span", { display: "inline-flex", alignItems: "center", gap: "3px" });
    try {
      if (!document.getElementById("ccf-earlier-anim")) {
        var style = document.createElement("style");
        style.id = "ccf-earlier-anim";
        style.textContent =
          "@keyframes ccfPulse{0%,80%,100%{opacity:.25}40%{opacity:1}}" +
          "[data-ccf-earlier] .ccf-dot{width:4px;height:4px;border-radius:50%;" +
          "background:currentColor;animation:ccfPulse 1.1s ease-in-out infinite}" +
          "[data-ccf-earlier] .ccf-dot:nth-child(2){animation-delay:.15s}" +
          "[data-ccf-earlier] .ccf-dot:nth-child(3){animation-delay:.3s}";
        (document.head || document.body || document.documentElement).appendChild(style);
      }
    } catch (e) {
      /* a document without a head still gets the label */
    }
    for (var i = 0; i < 3; i++) {
      var dot = el("span");
      dot.className = "ccf-dot";
      dot.style.display = "inline-block";
      wrap.appendChild(dot);
    }
    return wrap;
  }

  function resetBar(bar) {
    if (!bar) return;
    bar.__ccfBusy = false;
    bar.__ccfPage = Number(window.__ccHistPage) || 1;
    bar.style.opacity = "";
    bar.style.cursor = "pointer";
    bar.style.borderColor = "";
    bar.textContent = "Load earlier conversation";
  }

  // Rebuild the transcript in place from raw records when the hook left us the
  // tail it used. This is the cheap path: no host re-read, no CLI launch, so a
  // page arrives without the session visibly restarting.
  function earlierLoad(session) {
    var fetchPage = window.__ccHistFetch;
    var tail = window.__ccHistTail;
    var page = Number(window.__ccHistPage) || 1;
    if (typeof fetchPage !== "function" || !tail || !tail.length) return reloadSession(session);
    if (!session || typeof session.loadFromMessages !== "function") return reloadSession(session);
    return fetchPage(page).then(function (h) {
      var recs = (h && h.records) || [];
      if (!recs.length) return reloadSession(session);
      var seen = Object.create(null);
      var add = [];
      var i;
      for (i = 0; i < tail.length; i++) if (tail[i] && tail[i].uuid) seen[tail[i].uuid] = 1;
      for (i = 0; i < recs.length; i++) {
        var n = recs[i];
        if (n && n.uuid && seen[n.uuid]) break;
        add.push(n);
      }
      if (!add.length) return reloadSession(session);
      window.__ccRowExtra = add.length;
      window.__ccHistMore = !!(h && h.boundary && h.boundary.more);
      window.__ccHistState = "injected";
      session.loadFromMessages(add.concat(tail), false);
      return true;
    }, function () {
      return reloadSession(session);
    });
  }

  function loadEarlier(bar) {
    if (bar && bar.__ccfBusy) return;
    var session = window.__ccSession;
    var page = Number(window.__ccHistPage) || 1;
    if (page >= 40) {
      toast("That is all of the transcript there is.");
      return;
    }
    var box = messagesBox();
    // Where the reader is now, in content coordinates: the new page is painted
    // above the viewport, so the height it adds is exactly the scroll offset
    // that keeps the same rows under the reader's eyes.
    var before = box ? { h: box.scrollHeight || 0, top: box.scrollTop || 0 } : null;
    window.__ccHistPage = page + 1;
    window.__ccHistMore = false;
    if (bar) {
      bar.__ccfBusy = true;
      bar.style.cursor = "default";
      bar.style.opacity = ".75";
      bar.style.borderColor = "var(--app-input-border,rgba(128,128,128,.35))";
      bar.textContent = "";
      bar.appendChild(loadingDots());
      var label = el("span");
      label.textContent = "Loading earlier turns…";
      bar.appendChild(label);
    }
    var pending = earlierLoad(session);
    if (!pending || typeof pending.then !== "function") {
      if (bar) bar.__ccfBusy = false;
      toast("Could not reload the session — reopen the chat tab.");
      return;
    }
    var anchored = false;
    function anchor() {
      if (anchored || !before) return;
      var grown = messagesBox();
      if (!grown) return;
      var added = (grown.scrollHeight || 0) - before.h;
      if (added <= 0) return;
      grown.scrollTop = before.top + added;
      anchored = true;
    }
    // A reload that never settles would otherwise leave the pill spinning for
    // good; give it a few seconds and put the button back.
    try {
      setTimeout(function () {
        if (bar && bar.__ccfBusy) resetBar(bar);
      }, 8000);
    } catch (e) {}
    pending.then(
      function () {
        anchor();
        if (bar) bar.__ccfBusy = false;
        // Markdown and tool rows settle a frame later; re-anchor once.
        try {
          setTimeout(anchor, 120);
        } catch (e) {}
      },
      function () {
        resetBar(bar);
        toast("Could not load earlier turns — reopen the chat tab.");
      },
    );
  }

  function mountEarlier() {
    var have = null;
    try {
      have = document.querySelector("[" + EARLIER_ATTR + "]");
    } catch (e) {
      return false;
    }
    if (window.__ccHistState !== "injected" || !window.__ccHistMore) {
      if (have && have.parentNode) have.parentNode.removeChild(have);
      return false;
    }
    var page = Number(window.__ccHistPage) || 1;
    if (have && have.__ccfPage !== page) {
      if (have.parentNode) have.parentNode.removeChild(have);
      have = null;
    }
    if (have) return true;
    var box = messagesBox();
    if (!box || !box.firstChild) return false;
    box.insertBefore(earlierBar(), box.firstChild);
    return true;
  }
  function mountHistory() {
    var res = HIST.data;
    if (!res || !res.records || !res.records.length) return false;
    // The transcript splice reports what it did. "injected" and "none" both
    // mean the view is complete; this block only stands in for a splice that
    // could not run.
    if (window.__ccHistState !== "error") return false;
    if (document.querySelector("[" + HIST_ATTR + "]")) return true; // still mounted
    var box = messagesBox();
    if (!box) return false;
    // Inserting above the transcript pushes it down; a reader who was pinned to
    // the newest turn should stay there rather than drift by the block height.
    var pinned = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    box.insertBefore(buildHistory(res), box.firstChild);
    if (pinned) box.scrollTop = box.scrollHeight;
    return true;
  }

  function requestHistory() {
    // The splice is the primary path; polling for the fallback block only
    // asks the host to re-read the transcript for nothing.
    if (window.__ccHistState === "injected") {
      HIST.done = true;
      return;
    }
    if (HIST.done || HIST.busy) return;
    if (typeof window.__ccHistory !== "function") return;
    HIST.busy = true;
    HIST.tried++;
    var pending;
    try {
      pending = window.__ccHistory();
    } catch (e) {
      HIST.busy = false;
      return;
    }
    if (!pending || typeof pending.then !== "function") {
      HIST.busy = false;
      return;
    }
    pending.then(
      function (res) {
        HIST.busy = false;
        if (!res) return;
        if (res.ready !== true) {
          // No channel id yet: the view has not sent anything for this
          // session. Retry while the session is still settling.
          if (HIST.tried < 20) setTimeout(requestHistory, 2000);
          return;
        }
        HIST.done = true;
        HIST.data = res;
        mountHistory();
      },
      function () {
        HIST.busy = false;
      }
    );
  }

  // A new session is a new channel; the old transcript must not linger.
  function syncChannel() {
    var id = window.__ccChannelId;
    if (typeof id !== "string" || !id || HIST.channel === id) return;
    var switched = HIST.channel !== undefined;
    HIST.channel = id;
    if (switched) {
      HIST.done = false;
      HIST.tried = 0;
      HIST.data = null;
      // Another session has its own rows; the old anchor means nothing there.
      PILL.armed = false;
      PILL.from = null;
      PILL.base = 0;
      paintPill(false, "");
      // A row the reader had left folded belongs to the old session; the new
      // one must not open by remembering it. The state map alone is not
      // enough: the pass only dresses a root the first time it tags it, so
      // the rendered rows must shed their tag to be read again.
      TOOL.open = Object.create(null);
      TOOL.order = [];
      var tagged;
      try {
        tagged = document.querySelectorAll("[" + TOOL_ATTR + "]");
      } catch (e) {
        tagged = [];
      }
      for (var t = 0; t < tagged.length; t++) {
        var node = tagged[t];
        if (!node) continue;
        if (typeof node.removeAttribute === "function") node.removeAttribute(TOOL_ATTR);
        else delete node.attrs[TOOL_ATTR];
      }
      var old = document.querySelector("[" + HIST_ATTR + "]");
      if (old && old.parentNode) old.parentNode.removeChild(old);
    }
    if (!HIST.done) requestHistory();
  }

  // ---- tool rows ---------------------------------------------------------
  // The official renderer draws every tool call as <summary>header</summary>
  // plus a body (input grid + output preview) that is always open, so ten calls
  // fill a screen before the answer even starts. Collapse the body behind the
  // header, leave a one-line preview of what it did, and let a click open the
  // full record. Rows still running have no body yet and stay as they are.
  var TOOL_ATTR = "data-ccf-tool";
  var TOOL_WIRED = "data-ccf-fold-wired";
  var TOOL = { open: Object.create(null), order: [], styled: false, syncing: false };

  function toolStyles() {
    if (TOOL.styled) return;
    TOOL.styled = true;
    if (!document || !document.head || !document.createElement) return;
    var style = document.createElement("style");
    style.id = "ccf-tool-style";
    style.textContent =
      "[" + TOOL_ATTR + "] > [class*='toolSummary_']{cursor:pointer}" +
      // A folded row hides its whole record behind the header. The record is
      // not always the header's sibling: the new look's engine frame wraps it
      // in its own element, so the rule reaches it as a descendant. `display`
      // is the property the host's own body is laid out with, so the value
      // after the fold opens needs an `!important` of its own to come back.
      "[" + TOOL_ATTR + "='0'] [class*='toolBody_']{display:none!important}" +
      // A timed row becomes a single flex line: the official summary is a
      // 2-line clamp box, so a duration appended after the secondary line
      // landed on its own second line, below the description's baseline. Here
      // the name, the description and the duration share one baseline; the
      // description clips at the right edge instead of wrapping.
      "[" + TOOL_ATTR + "='0'][data-ccf-ms] > [class*='toolSummary_']{" +
      "display:flex;flex-wrap:nowrap;align-items:baseline;overflow:hidden;" +
      "-webkit-line-clamp:unset;line-clamp:unset}" +
      "[" + TOOL_ATTR + "='0'][data-ccf-ms] > [class*='toolSummary_'] > [class*='toolNameText_']{" +
      "flex:0 0 auto;white-space:nowrap}" +
      "[" + TOOL_ATTR + "='0'][data-ccf-ms] > [class*='toolSummary_'] > [class*='toolNameTextSecondary']{" +
      "flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" +
      "word-break:normal;overflow-wrap:normal}" +
      // Expanded labelled records ("IN"/"OUT" rows): the words go away and the
      // distinction moves into the type colour — the command bright with a
      // gutter prompt, the output in the secondary colour. Rows carry
      // data-ccf-io from syncToolIo; rows without a label are untouched.
      // The grid columns belong to ZUQaOA's generic record; the wrappers that
      // carry labels today (wt7pFA, YJLtuw) lay their own rows out and bring
      // their own gutter style, so overriding a grid they do not use left the
      // command nested a couple characters beside the output.
      "[data-ccf-io]{border-top:0;padding:2px 4px}" +
      "[data-ccf-io] > [class*='toolBodyRowLabel_']{display:none}" +
      "[data-ccf-io] > [class*='toolBodyRowContent_']{padding:2px 4px}" +
      "[data-ccf-io='in'] > [class*='toolBodyRowContent_']{" +
      "color:var(--vscode-foreground,inherit)}" +
      "[data-ccf-io='out'] > [class*='toolBodyRowContent_']{" +
      "color:var(--app-secondary-foreground,var(--vscode-descriptionForeground,inherit))}" +
      // The shell prompt lives in the gutter, so a wrapped command stays
      // aligned with the first line instead of under the "$".
      "[data-ccf-io='in'][class*='inputRow_'] > [class*='toolBodyRowContent_']{" +
      "position:relative;padding-left:2ch}" +
      "[data-ccf-io='in'][class*='inputRow_'] > [class*='toolBodyRowContent_']::before{" +
      "content:\"$\";position:absolute;left:0;opacity:.5}" +
      // Inline text at the end of the row: the duration sits where the old
      // manual preview used to, after the official description. In the flex
      // line the secondary description takes the free space, so the duration
      // stays at the right edge instead of wrapping to a second line.
      "." + TOOL_MS + "{margin-left:8px;font-size:10.5px;font-weight:400;opacity:.5;" +
      "font-variant-numeric:tabular-nums;white-space:nowrap;flex:0 0 auto}";
    document.head.appendChild(style);
  }

  // Rows are re-created on every React render, so "this one was open" has to be
  // remembered by content rather than by node identity. The signature reads
  // the whole record head: two Edit calls on the same file can start
  // identically, and a shorter key brought a row back already open because an
  // older one had been opened.
  function toolSignature(summary, body) {
    var name = "";
    var nm = summary.querySelector ? summary.querySelector("[class*='toolNameText_']") : null;
    if (nm) name = String(nm.textContent || "");
    var text = String((body && body.textContent) || "").replace(/\s+/g, " ").trim();
    return (name + "|" + text.slice(0, 320)).slice(0, 340);
  }

  // The record is not always the header's sibling: the new look's engine
  // frame wraps it in its own element between the two. It is found by class
  // anywhere under the row, preferring one that follows the header in
  // document order. Rows still running have no record and stay as is.
  function toolBodyOf(summary) {
    if (!summary) return null;
    var root = summary.parentNode;
    if (!root || !root.querySelectorAll) return null;
    var cands = null;
    try { cands = root.querySelectorAll("[class*='toolBody_']"); } catch (e) { return null; }
    for (var i = 0; i < cands.length; i++) {
      if (String(cands[i].className || "").indexOf("toolBodyGrid_") >= 0) continue;
      return cands[i];
    }
    return null;
  }

  function setToolOpen(root, summary, sig, open) {
    root.setAttribute(TOOL_ATTR, open ? "1" : "0");
    if (summary.setAttribute) summary.setAttribute("aria-expanded", open ? "true" : "false");
    TOOL.open[sig] = open;
    TOOL.order.push(sig);
    while (TOOL.order.length > 300) delete TOOL.open[TOOL.order.shift()];
  }

  // New-look builds give a Bash call its own fold: a "N lines, command and
  // output" control (marked by data-command-fold on its label, with the
  // control carrying aria-expanded) that hides the record with the `hidden`
  // attribute. Our fold keeps its state in TOOL.open and hides the record with
  // a style rule, so the two must move together: opening our row alone leaves
  // the host's `hidden` in place, and the host's own click leaves our rule
  // hiding the record. The markers are data attributes, not minified names.
  function hostFoldControl(root) {
    if (!root || !root.querySelectorAll) return null;
    var marks;
    try { marks = root.querySelectorAll("[data-command-fold]"); } catch (e) { return null; }
    for (var i = 0; i < marks.length; i++) {
      var n = marks[i];
      while (n && n !== root) {
        if (n.getAttribute && n.getAttribute("aria-expanded") !== null) return n;
        n = n.parentNode;
      }
    }
    return null;
  }

  function hostFoldTarget(target, root) {
    for (var n = target; n && n !== root; n = n.parentNode) {
      if (!n.getAttribute || n.getAttribute("aria-expanded") === null) continue;
      if (n.querySelector && n.querySelector("[data-command-fold]")) return n;
    }
    return null;
  }

  function hostFoldOpen(ctl) {
    return !!ctl && ctl.getAttribute("aria-expanded") === "true";
  }

  function syncHostFold(root, open) {
    var ctl = hostFoldControl(root);
    if (!ctl || hostFoldOpen(ctl) === !!open) return false;
    TOOL.syncing = true;
    try {
      if (typeof ctl.click === "function") ctl.click();
      else if (ctl.dispatchEvent && typeof Event === "function") {
        ctl.dispatchEvent(new Event("click", { bubbles: true }));
      }
    } finally {
      TOOL.syncing = false;
    }
    return true;
  }

  function toggleToolRow(root, summary, sig) {
    var next = root.getAttribute(TOOL_ATTR) !== "1";
    setToolOpen(root, summary, sig, next);
    syncHostFold(root, next);
  }

  function applyToolRow(root, summary, body) {
    var sig = toolSignature(summary, body);
    var open = TOOL.open[sig] === true;
    // The expand caret that used to sit before the tool name is gone: the
    // rail mark in the gutter now says what ran, and the row's own cursor +
    // aria-expanded carry the affordance. Two arrows for one row read as
    // clutter once both exist. The row keeps the host's own summary line
    // (name + description); no preview text is added.

    summary.setAttribute("role", "button");
    summary.tabIndex = 0;
    if (root.getAttribute(TOOL_WIRED) !== "1") {
      root.setAttribute(TOOL_WIRED, "1");
      // Capture so aria-expanded still holds the state the click is about to
      // leave: the host's own handler (React's bubble delegation) has not run.
      root.addEventListener("click", function (ev) {
        if (TOOL.syncing) return;
        var ctl = hostFoldTarget(ev && ev.target, root);
        if (!ctl || !root.querySelector) return;
        var rowSummary = root.querySelector("[class*='toolSummary_']");
        if (!rowSummary) return;
        setToolOpen(root, rowSummary,
          toolSignature(rowSummary, toolBodyOf(rowSummary)), !hostFoldOpen(ctl));
      }, true);
    }
    summary.addEventListener("click", function (ev) {
      // Let the row's own controls (a secondary line, a link) do their job.
      var t = ev && ev.target;
      if (t && t.closest && t.closest("a,[role='button']:not([class*='toolSummary_'])")) return;
      if (ev && ev.preventDefault) ev.preventDefault();
      toggleToolRow(root, summary, sig);
    });
    summary.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter" || ev.key === " ") {
        if (ev.preventDefault) ev.preventDefault();
        toggleToolRow(root, summary, sig);
      }
    });
    setToolOpen(root, summary, sig, open);
    syncHostFold(root, open);
  }

  // ---- how long each tool took -------------------------------------------
  // The transcript knows (tool_use line → matching tool_result line), the DOM
  // does not: no row carries the call id. Both lists are chronological, so the
  // page walks them from the newest end — the tail is the part both are sure
  // to share — and pairs row N with the Nth-from-last call of the same name.
  var TOOL_MS = "ccf-tool-ms";
  var TIMES = { cache: null, at: 0, fetching: false };

  function fmtMs(ms) {
    if (ms < 1000) return Math.round(ms) + "ms";
    var s = ms / 1000;
    return (s < 10 ? s.toFixed(1) : String(Math.round(s))) + "s";
  }

  function toolRowName(summary) {
    var nm = summary.querySelector ? summary.querySelector("[class*='toolNameText_']") : null;
    return nm ? String(nm.textContent || "").trim() : "";
  }

  // The tool_use id is not an attribute of the row, but React keeps its props
  // on the DOM node. Reading it makes the pairing exact instead of name-based;
  // any failure (a different React, a different tree) just returns null and
  // the name matching below takes over.
  function reactToolId(root) {
    try {
      var fiber = null;
      for (var k in root) {
        if (k.indexOf("__reactFiber$") === 0) {
          fiber = root[k];
          break;
        }
      }
      for (var depth = 0; fiber && depth < 6; depth++, fiber = fiber.return) {
        var props = fiber.memoizedProps;
        if (!props) continue;
        var c = props.content;
        if (c && typeof c.id === "string" && c.id) return c.id;
        var t = props.toolUse;
        if (t && typeof t.id === "string" && t.id) return t.id;
      }
    } catch (e) {
      /* private API: the name fallback is the contract */
    }
    return null;
  }

  function annotateToolTimes() {
    if (!TIMES.cache || !TIMES.cache.length) return;
    var rows;
    try {
      rows = document.querySelectorAll("[" + TOOL_ATTR + "]");
    } catch (e) {
      return;
    }
    // The host answers newest first; the rows are walked from the newest end
    // too. Exact ids when React exposes them, otherwise the call of the same
    // name nearest to the cursor.
    var byId = Object.create(null);
    var used = Object.create(null);
    var total = TIMES.cache.length;
    var cur = 0;
    for (var x = 0; x < total; x++) byId[TIMES.cache[x].id] = TIMES.cache[x];

    for (var i = rows.length - 1; i >= 0; i--) {
      var root = rows[i];
      var summary = root.querySelector ? root.querySelector("[class*='toolSummary_']") : null;
      if (!summary) continue;
      var hit = null;
      var id = reactToolId(root);
      if (id) {
        if (byId[id] && !used[id]) {
          hit = byId[id];
          used[id] = 1;
        }
      } else {
        var name = toolRowName(summary);
        if (!name) continue;
        var k = cur;
        while (k < total && (TIMES.cache[k].name !== name || used[TIMES.cache[k].id])) k++;
        // A row with no matching call left (still running, or not from this
        // session) stays unlabelled; it must not steal the alignment of the
        // older rows below it.
        if (k >= total) continue;
        hit = TIMES.cache[k];
        cur = k + 1;
        used[hit.id] = 1;
      }
      if (!hit) continue;
      if (root.getAttribute("data-ccf-ms") === "1") continue;
      root.setAttribute("data-ccf-ms", "1");
      var span = document.createElement("span");
      span.className = TOOL_MS;
      span.textContent = "· " + fmtMs(hit.ms);
      // At the end of the summary, where the old manual preview used to be:
      // the official name + description stay untouched, and the row's flex
      // rule (keyed on data-ccf-ms) keeps the duration on the same line.
      summary.appendChild(span);
    }
  }

  function fetchToolTimes() {
    // Same rule as the cards: the host names the session from the channel, so
    // a page that has not learned its own id yet can still ask.
    if (typeof window.__ccToolTimes !== "function") return;
    if (TIMES.fetching) return;
    var now = new Date().getTime();
    if (TIMES.cache && now - TIMES.at < 20000) return;
    TIMES.fetching = true;
    var pending;
    try {
      pending = window.__ccToolTimes(0);
    } catch (e) {
      TIMES.fetching = false;
      return;
    }
    if (!pending || typeof pending.then !== "function") {
      TIMES.fetching = false;
      return;
    }
    pending.then(
      function (res) {
        TIMES.fetching = false;
        TIMES.cache = res && Array.isArray(res.tools) ? res.tools : [];
        TIMES.at = new Date().getTime();
        annotateToolTimes();
      },
      function () {
        TIMES.fetching = false;
      }
    );
  }

  // Tag each labelled record row with what its label says ("IN"/"OUT"), so the
  // stylesheet can drop the words and carry the distinction in colour instead.
  // Runs every pass: React re-creates the rows while a result streams in, and
  // a fresh row must not fall back to the labelled look.
  function syncToolIo() {
    if (window.__ccfToolRows === false) return;
    var rows;
    try {
      rows = document.querySelectorAll("[class*='toolBodyRow_']");
    } catch (e) {
      return;
    }
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      if (!row || !row.setAttribute || row.getAttribute("data-ccf-io")) continue;
      var label = row.querySelector ? row.querySelector("[class*='toolBodyRowLabel_']") : null;
      var t = label ? String(label.textContent || "").trim().toLowerCase() : "";
      if (t) row.setAttribute("data-ccf-io", t);
    }
  }

  function syncToolRows() {
    if (window.__ccfToolRows === false) return;
    syncToolIo();
    if (!document || !document.body) return;
    var rows;
    try {
      rows = document.querySelectorAll("[class*='toolSummary_']");
    } catch (e) {
      return;
    }
    for (var i = 0; i < rows.length; i++) {
      var summary = rows[i];
      var root = summary.parentNode;
      if (!root || !root.getAttribute || root.getAttribute(TOOL_ATTR) !== null) continue;
      var body = toolBodyOf(summary);
      if (!body) continue;
      toolStyles();
      applyToolRow(root, summary, body);
    }
  }

  // ---- compaction summary ------------------------------------------------
  // The CLI writes the summary it hands the model into the transcript as a
  // `user` line, and the official view paints it as a prompt — ten thousand
  // words "from you" that you never typed. Fold it into a labelled row; the
  // text is still there, one click away.
  var SUMMARY_ATTR = "data-ccf-summary";
  var SUMMARY_HEAD = "This session is being continued from a previous conversation";
  var SUMMARY = { styled: false, count: 0 };

  function summaryStyles() {
    if (SUMMARY.styled) return;
    SUMMARY.styled = true;
    if (!document || !document.head || !document.createElement) return;
    var style = document.createElement("style");
    style.id = "ccf-summary-style";
    style.textContent =
      "[data-ccf-summary]{margin:6px 0}" +
      "[data-ccf-summary='0'] [data-ccf-summary-body]{display:none!important}" +
      // Expanded, it must not read as something typed: no bubble chrome, a
      // dashed frame and a system-ish face instead.
      "[data-ccf-summary] [data-ccf-summary-body]{background:transparent!important;" +
      "border:1px dashed var(--app-input-border,rgba(128,128,128,.35))!important;" +
      "border-radius:6px!important;padding:8px 10px!important;font-size:11.5px!important;" +
      "line-height:1.5!important;max-height:60vh;overflow:auto}" +
      ".ccf-summary-bar{display:flex;align-items:center;gap:7px;padding:6px 10px;border-radius:6px;" +
      "cursor:pointer;user-select:none;font-size:11.5px;line-height:1.4;" +
      "color:var(--app-secondary-foreground,inherit);" +
      "border:1px dashed var(--app-input-border,rgba(128,128,128,.35))}" +
      "[data-ccf-summary='1'] > .ccf-summary-bar{border-style:solid}" +
      ".ccf-summary-bar:hover{background:var(--app-list-hover-background,rgba(128,128,128,.12))}" +
      ".ccf-summary-bar .ccf-chev{flex:0 0 auto;opacity:.65;transition:transform .12s ease}" +
      "[data-ccf-summary='1'] > .ccf-summary-bar .ccf-chev{transform:rotate(90deg)}";
    document.head.appendChild(style);
  }

  function decorateSummary(row, bubble, text) {
    summaryStyles();
    row.setAttribute(SUMMARY_ATTR, "0");
    // Only the bubble, not whatever else the row might hold.
    bubble.setAttribute("data-ccf-summary-body", "1");
    var bar = el("div", {});
    bar.className = "ccf-summary-bar";
    bar.setAttribute("role", "button");
    bar.setAttribute("aria-expanded", "false");
    bar.tabIndex = 0;
    var chev = icon(ICON_CHEVRON, 11);
    chev.setAttribute("class", "ccf-chev");
    bar.appendChild(chev);
    var label = el("span", { flex: "1 1 auto" });
    label.textContent =
      "Compacted summary · " +
      Math.max(1, Math.round(text.length / 1000)) +
      "k characters, written by Claude Code — show it";
    bar.appendChild(label);
    function setOpen(open) {
      row.setAttribute(SUMMARY_ATTR, open ? "1" : "0");
      bar.setAttribute("aria-expanded", String(open));
      label.textContent =
        "Compacted summary · " +
        Math.max(1, Math.round(text.length / 1000)) +
        "k characters, written by Claude Code" +
        (open ? " — hide it" : " — show it");
    }
    function toggle() {
      setOpen(row.getAttribute(SUMMARY_ATTR) !== "1");
    }
    bar.addEventListener("click", toggle);
    bar.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter" || ev.key === " ") {
        if (ev.preventDefault) ev.preventDefault();
        toggle();
      }
    });
    // Find opens it the same way it opens the other folded boxes.
    row.ccfOpen = setOpen;
    if (row.insertBefore) row.insertBefore(bar, row.firstChild);
    else row.appendChild(bar);
    SUMMARY.count++;
  }

  function syncSummaryRows() {
    var rows = messageRows();
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      if (!row.getAttribute) continue;
      var marked = row.getAttribute(SUMMARY_ATTR) !== null;
      if (marked) {
        var bar = row.querySelector ? row.querySelector(".ccf-summary-bar") : null;
        var body = row.querySelector ? row.querySelector("[data-ccf-summary-body]") : null;
        if (bar && body) continue;
        if (typeof row.removeAttribute === "function") row.removeAttribute(SUMMARY_ATTR);
        else continue;
      }
      var bubble = null;
      try {
        bubble = row.querySelector ? row.querySelector('[class*="userMessage_"]') : null;
      } catch (e) {
        bubble = null;
      }
      if (!bubble || !bubble.textContent) continue;
      var text = String(bubble.textContent).replace(/^\s+/, "");
      if (text.indexOf(SUMMARY_HEAD) !== 0) continue;
      decorateSummary(row, bubble, text);
    }
  }

  // ---- turn rail ---------------------------------------------------------
  // One short bar per prompt on a vertically centred lane at the left edge.
  // Bars share one edge and vary in length, and the pointer raises a wave
  // across its two neighbours, so the column reads as a stair-step ramp
  // instead of a uniform stack. The lit bar is the turn at the top of the
  // view; clicking jumps, hovering opens a brief.
  var RAIL_ATTR = "data-ccf-rail";
  var RAIL_ITEM_H = 12;
  var RAIL_ITEM_GAP = 1;
  var RAIL_PAD = 6;
  var RAIL_SEP_H = 7;
  var RAIL_WAVE_RADIUS = 2;
  // full / compact / edge, chosen by the width the transcript actually gets.
  var RAIL_MODES = {
    full: { lane: 30, resting: 8, active: 16, expanded: 24 },
    compact: { lane: 24, resting: 6, active: 12, expanded: 18 },
    edge: { lane: 18, resting: 4, active: 10, expanded: 14 },
  };
  var RAIL = {
    node: null,
    items: [],   // { node, bar, row }
    rows: [],
    count: -1,
    cut: 0,      // recovered prompts before the compaction boundary
    active: -1,
    pointer: null,
    seen: null,  // rows already reached, so unvisited turns stand out
    styled: false,
    tip: null,
    mode: "full",
    box: null,
  };

  function railStyles() {
    if (RAIL.styled) return;
    RAIL.styled = true;
    if (!document || !document.head || !document.createElement) return;
    var style = document.createElement("style");
    style.id = "ccf-rail-style";
    style.textContent =
      // Old look: the lane runs down the transcript's left gutter. New look:
      // the left gutter is the dot column and the rows start there, so the
      // same lane hangs over the prompt blocks; it runs down the right gutter
      // instead. Data-side is written by placeRail on every pass, so a look
      // switch in the same window repaints.
      "[data-ccf-rail]{display:flex;flex-direction:column;align-items:flex-start;overflow-y:auto;" +
      "overflow-x:hidden;padding:6px 0;box-sizing:border-box;scrollbar-width:none}" +
      "[data-ccf-rail][data-side='right']{align-items:flex-end}" +
      "[data-ccf-rail]::-webkit-scrollbar{width:0;height:0}" +
      "[data-ccf-item]{display:flex;align-items:center;justify-content:flex-start;width:100%;" +
      "cursor:pointer;flex:0 0 auto;outline:none}" +
      "[data-ccf-rail][data-side='right'] [data-ccf-item]{justify-content:flex-end}" +
      "[data-ccf-tick]{display:block;height:1px;border-radius:999px;" +
      "transform-origin:left center;" +
      "transition:transform .18s cubic-bezier(.22,1,.36,1),background-color .18s ease,opacity .18s ease," +
      "height .18s ease}" +
      // On the right side the bar grows inward from the transcript's edge, so
      // the stair-step still reads as bars sharing one edge.
      "[data-ccf-rail][data-side='right'] [data-ccf-tick]{transform-origin:right center}" +
      "[data-ccf-item]:focus-visible [data-ccf-tick]{box-shadow:0 0 0 1px var(--vscode-focusBorder,#4daafc)}" +
      "[data-ccf-item][data-ccf-near='1']{animation:ccf-rail-pulse 1.6s ease-in-out infinite}" +
      "[data-ccf-sep]{flex:0 0 auto;width:64%;height:1px;margin:3px 0;" +
      "border-top:1px dashed var(--app-secondary-foreground,#8b949e);opacity:.45}" +
      "@keyframes ccf-rail-pulse{0%,100%{opacity:.85}50%{opacity:1}}" +
      "[data-ccf-tip]{position:fixed;z-index:6;pointer-events:none;" +
      "width:min(320px,calc(100vw - 88px));padding:10px 14px;border-radius:10px;" +
      "font-size:13px;line-height:1.5;white-space:normal;text-align:left;transform:translateY(-50%);" +
      "background:var(--app-input-background,var(--vscode-editorWidget-background,#252526));" +
      "color:var(--app-primary-foreground,var(--vscode-foreground,#ddd));" +
      "border:1px solid var(--app-input-border,var(--vscode-editorWidget-border,rgba(128,128,128,.35)));" +
      "box-shadow:0 8px 24px rgba(0,0,0,.32)}" +
      "[data-ccf-tip] .ccf-tip-turn{font-size:11px;font-weight:600;letter-spacing:.02em;opacity:.55;" +
      "margin-bottom:4px}" +
      "[data-ccf-tip] .ccf-tip-title{font-size:12.5px;font-weight:600;margin-bottom:5px}" +
      "[data-ccf-tip] .ccf-tip-body{opacity:.78;display:-webkit-box;-webkit-line-clamp:3;" +
      "-webkit-box-orient:vertical;overflow:hidden}";
    document.head.appendChild(style);
  }

  // The splice counts the recovered prompts it put in front of the session;
  // the divider marks where those end and the post-compaction turns begin.
  function histCut() {
    if (window.__ccHistState !== "injected") return 0;
    var n = Number(window.__ccHistCut);
    return isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }

  function railModeName(width) {
    if (!width || width >= 470) return "full";
    if (width >= 330) return "compact";
    return "edge";
  }

  function turnRows() {
    var out = [];
    try {
      var all = document.querySelectorAll("[data-transcript-message]");
      for (var i = 0; i < all.length; i++) {
        var n = all[i];
        if (n.getAttribute("data-testid") === "assistant-message") continue;
        out.push(n);
      }
    } catch (e) {
      /* no transcript yet */
    }
    return out;
  }

  // The brief reads like a conversation entry: the prompt's first line as a
  // title, the rest as a clamped excerpt.
  function turnParts(row) {
    var lines = String(row.textContent || "").replace(/\r/g, "").split("\n");
    var title = "";
    var i = 0;
    while (i < lines.length && !title) {
      title = lines[i].replace(/\s+/g, " ").trim();
      i++;
    }
    var rest = lines.slice(i).join(" ").replace(/\s+/g, " ").trim();
    if (!title) title = "Turn";
    if (title.length > 60) {
      rest = (title.slice(60) + " " + rest).trim();
      title = title.slice(0, 60) + "…";
    }
    if (rest.length > 240) rest = rest.slice(0, 240) + "…";
    return { title: title, body: rest };
  }

  function turnLabel(row) {
    var p = turnParts(row);
    return p.body ? p.title + " — " + p.body : p.title;
  }

  function railNode() {
    var rail = RAIL.node;
    if (rail && rail.parentNode === document.body) return rail;
    rail = el("div", {
      position: "fixed",
      zIndex: "5",
      pointerEvents: "auto",
      boxSizing: "border-box",
    });
    rail.setAttribute(RAIL_ATTR, "1");
    rail.addEventListener("mousemove", onRailMove);
    rail.addEventListener("keydown", onRailKey);
    rail.addEventListener("mouseleave", function () {
      RAIL.pointer = null;
      paintBars();
      hideTip();
    });
    document.body.appendChild(rail);
    RAIL.node = rail;
    RAIL.items = [];
    RAIL.rows = [];
    RAIL.count = -1;
    RAIL.cut = 0;
    RAIL.active = -1;
    RAIL.pointer = null;
    RAIL.seen = typeof WeakSet === "function" ? new WeakSet() : null;
    return rail;
  }

  function placeRail(box) {
    var rail = RAIL.node;
    if (!rail || !box.getBoundingClientRect) return;
    var r = box.getBoundingClientRect();
    if (!r || !r.height) return;
    RAIL.mode = railModeName(r.width);
    var mode = RAIL_MODES[RAIL.mode];
    var want =
      RAIL.rows.length * (RAIL_ITEM_H + RAIL_ITEM_GAP) +
      (RAIL.cut ? RAIL_SEP_H : 0) +
      RAIL_PAD * 2;
    var maxH = Math.max(120, Math.round(r.height * 0.64));
    var h = Math.min(want, maxH);
    // The old look's transcript starts at a 30px gutter, so the lane fits
    // there without touching a row. The new look starts its rows at the dot
    // column, and its prompt blocks run the full width of the transcript: the
    // same lane on the left hangs over the prompts (text painted underneath
    // it), so the lane moves to the transcript's right edge and the bars grow
    // inward from it. The scrollbar it would once have fought is themed to
    // appear on scroll only.
    var side = newLook() ? "right" : "left";
    rail.setAttribute("data-side", side);
    rail.style.top = Math.round(r.top + (r.height - h) / 2) + "px";
    rail.style.width = mode.lane + "px";
    rail.style.height = Math.round(h) + "px";
    if (side === "right") {
      rail.style.left = "auto";
      rail.style.right = Math.round(
        Math.max(0, (window.innerWidth || 0) - (r.right - 4)),
      ) + "px";
    } else {
      rail.style.left = Math.round(r.left + 4) + "px";
      rail.style.right = "auto";
    }
    rail.setAttribute("data-ccf-mode", RAIL.mode);
  }

  function tipNode() {
    if (RAIL.tip && RAIL.tip.parentNode === document.body) return RAIL.tip;
    var tip = el("div", { display: "none" });
    tip.setAttribute("data-ccf-tip", "1");
    document.body.appendChild(tip);
    RAIL.tip = tip;
    return tip;
  }

  function showTip(item, index) {
    var tip = tipNode();
    var parts = turnParts(RAIL.rows[index]);
    tip.textContent = "";
    var turn = el("div", {});
    turn.className = "ccf-tip-turn";
    turn.textContent = "Turn " + (index + 1) + " of " + RAIL.rows.length;
    tip.appendChild(turn);
    var title = el("div", {});
    title.className = "ccf-tip-title";
    title.textContent = parts.title;
    tip.appendChild(title);
    if (parts.body) {
      var body = el("div", {});
      body.className = "ccf-tip-body";
      body.textContent = parts.body;
      tip.appendChild(body);
    }
    tip.style.display = "block";
    if (item.getBoundingClientRect) {
      var r = item.getBoundingClientRect();
      var half = 60;
      var top = Math.min((window.innerHeight || 800) - half, Math.max(half, r.top + r.height / 2));
      tip.style.top = Math.round(top) + "px";
      // The brief opens away from the lane: right of a bar on the left side,
      // left of one on the right, so it never covers the bars it describes.
      var right = RAIL.node && RAIL.node.getAttribute && RAIL.node.getAttribute("data-side") === "right";
      if (right) {
        tip.style.left = "auto";
        tip.style.right = Math.round(
          Math.max(0, (window.innerWidth || 0) - (r.left || 0) + 8),
        ) + "px";
      } else {
        tip.style.left = Math.round((r.right || 0) + 8) + "px";
        tip.style.right = "auto";
      }
    }
  }

  function hideTip() {
    if (RAIL.tip) RAIL.tip.style.display = "none";
  }

  // Bars share the lane's edge and scale from it, so a longer bar reaches
  // further into the transcript: the wave below turns that into a stair-step
  // ramp. The origin itself is CSS (left or right, per the lane's side).
  function waveFactor(index) {
    var mode = RAIL_MODES[RAIL.mode];
    if (RAIL.pointer === null) return 1;
    var distance = Math.abs(index - RAIL.pointer);
    if (distance >= RAIL_WAVE_RADIUS) return 1;
    var proximity = 1 - distance / RAIL_WAVE_RADIUS;
    var eased = Math.pow(Math.sin((proximity * Math.PI) / 2), 2);
    return 1 + (mode.expanded / mode.resting - 1) * eased;
  }

  // Only touch bars whose shape or colour actually changed: this runs on every
  // pointer move and every scroll tick, and a long session has 600 of them.
  function paintBars() {
    var mode = RAIL_MODES[RAIL.mode];
    var near = RAIL.pointer === null ? -1 : Math.round(RAIL.pointer);
    for (var i = 0; i < RAIL.items.length; i++) {
      var item = RAIL.items[i];
      var bar = item.bar;
      var active = i === RAIL.active;
      var factor = active ? mode.active / mode.resting : waveFactor(i);
      var bg = active
        ? "var(--app-claude-orange,var(--app-accent-color,#d29922))"
        : i === near
          ? "var(--app-primary-foreground,var(--vscode-foreground,#ddd))"
          : "var(--app-secondary-foreground,#8b949e)";
      // Visited turns fade so the ones you have not reached yet read first.
      var seen = !!(RAIL.seen && item.row && RAIL.seen.has(item.row));
      var opacity = active || i === near ? "1" : seen ? ".38" : ".65";
      var key = factor + "|" + active + "|" + bg + "|" + opacity + "|" + mode.resting;
      if (item.key === key) continue;
      item.key = key;
      bar.style.width = mode.resting + "px";
      bar.style.transform = "scaleX(" + factor.toFixed(3) + ")";
      bar.style.height = active ? "2px" : "1px";
      bar.style.background = bg;
      bar.style.opacity = opacity;
      item.node.setAttribute("data-ccf-active", active ? "1" : "0");
      // Roving tabindex: the rail is one tab stop, arrows/j/k move inside it.
      item.node.tabIndex = active || (RAIL.active < 0 && i === 0) ? 0 : -1;
      var nearNow = i === near ? "1" : "0";
      if (item.near !== nearNow) {
        item.near = nearNow;
        item.node.setAttribute("data-ccf-near", nearNow);
      }
    }
  }

  // The compaction divider is extra height in the lane, so the pointer has to
  // skip over it or every bar after it would answer to the one above.
  function itemTop(i) {
    var y = RAIL_PAD + i * (RAIL_ITEM_H + RAIL_ITEM_GAP);
    if (RAIL.cut && i >= RAIL.cut) y += RAIL_SEP_H;
    return y;
  }

  function indexAt(offset) {
    var y = offset;
    if (RAIL.cut) {
      var sepTop = RAIL_PAD + RAIL.cut * (RAIL_ITEM_H + RAIL_ITEM_GAP);
      if (y >= sepTop + RAIL_SEP_H) y -= RAIL_SEP_H;
      else if (y >= sepTop) y = sepTop;
    }
    return (y - RAIL_PAD - RAIL_ITEM_H / 2) / (RAIL_ITEM_H + RAIL_ITEM_GAP);
  }

  function onRailMove(ev) {
    var rail = RAIL.node;
    if (!rail || !rail.getBoundingClientRect || RAIL.rows.length === 0) return;
    var r = rail.getBoundingClientRect();
    var offset = (ev.clientY || 0) - r.top + (rail.scrollTop || 0);
    var index = indexAt(offset);
    if (!isFinite(index)) return;
    var next = Math.min(RAIL.rows.length - 1, Math.max(0, index));
    if (next === RAIL.pointer) return;
    RAIL.pointer = next;
    paintBars();
  }

  // Centre the current turn in the band when it falls outside, so the turns
  // around it stay reachable instead of the marker pinning itself to an edge.
  function ensureActiveVisible() {
    var rail = RAIL.node;
    if (!rail || RAIL.active < 0) return;
    var height = rail.clientHeight || 0;
    if (!height) return;
    var top = itemTop(RAIL.active);
    var seen = rail.scrollTop || 0;
    if (top >= seen && top + RAIL_ITEM_H <= seen + height) return;
    rail.scrollTop = Math.max(0, top + RAIL_ITEM_H / 2 - height / 2);
  }

  function markSeen(i) {
    if (RAIL.seen && RAIL.rows[i]) RAIL.seen.add(RAIL.rows[i]);
  }

  function setRailActive(i) {
    markSeen(i);
    if (RAIL.active === i) return;
    RAIL.active = i;
    paintBars();
    ensureActiveVisible();
  }

  function focusItem(i) {
    var item = RAIL.items[i];
    if (item && item.node && item.node.focus) item.node.focus();
  }

  // j/k and the arrows walk the rail, ⌘/Ctrl + arrow and Home/End jump to the
  // ends. Only reachable while the rail itself has focus, so typing in the
  // composer is never intercepted.
  function onRailKey(ev) {
    if (!ev || typeof ev.key !== "string" || !RAIL.rows.length) return;
    var last = RAIL.rows.length - 1;
    var cur = RAIL.active < 0 ? 0 : RAIL.active;
    var mod = ev.metaKey || ev.ctrlKey;
    var next = null;
    var k = ev.key;
    if (mod && k === "ArrowUp") next = 0;
    else if (mod && k === "ArrowDown") next = last;
    else if (k === "Home") next = 0;
    else if (k === "End") next = last;
    else if (k === "ArrowDown" || k === "j") next = Math.min(last, cur + 1);
    else if (k === "ArrowUp" || k === "k") next = Math.max(0, cur - 1);
    if (next === null) return;
    if (ev.preventDefault) ev.preventDefault();
    jumpToTurn(next);
    focusItem(next);
  }

  function jumpToTurn(i) {
    var row = RAIL.rows[i];
    var box = messagesBox();
    if (!row || !box) return;
    hideTip();
    if (row.getBoundingClientRect && box.getBoundingClientRect) {
      // Scroll the transcript, not the page: scrollIntoView would move the
      // panel's own ancestors too.
      box.scrollTop += row.getBoundingClientRect().top - box.getBoundingClientRect().top - 8;
    } else if (row.scrollIntoView) {
      row.scrollIntoView();
    }
    setRailActive(i);
  }

  function markCurrentTurn() {
    var box = messagesBox();
    if (!box || !RAIL.rows.length || !box.getBoundingClientRect) return;
    var top = box.getBoundingClientRect().top + 12;
    var active = 0;
    for (var i = 0; i < RAIL.rows.length; i++) {
      var row = RAIL.rows[i];
      var r = row.getBoundingClientRect ? row.getBoundingClientRect() : null;
      if (!r) break;
      if (r.top <= top) active = i;
      else break;
    }
    // Never let the rail scroll itself while scrolling the transcript.
    if (active !== RAIL.active) {
      RAIL.active = active;
      markSeen(active);
      paintBars();
      ensureActiveVisible();
    }
  }

  function clearRail() {
    var node = RAIL.node;
    if (node && node.parentNode) node.parentNode.removeChild(node);
    RAIL.node = null;
    RAIL.items = [];
    RAIL.rows = [];
    RAIL.count = -1;
    RAIL.more = -1;
    RAIL.active = -1;
    RAIL.pointer = null;
    hideTip();
  }

  function syncRail() {
    if (!document || !document.body) return;
    var box = messagesBox();
    if (!box) return clearRail();
    var rows = turnRows();
    // A single prompt has nothing to navigate.
    if (rows.length < 2) return clearRail();

    railStyles();
    var rail = railNode();
    if (!box.__ccfScrollHooked) {
      box.__ccfScrollHooked = 1;
      box.addEventListener("scroll", markCurrentTurn, { passive: true });
    }
    var cut = histCut();
    var cutIdx = cut > 0 && cut < rows.length ? cut : 0;
    var moreNow = window.__ccHistMore ? 1 : 0;
    if (rows.length !== RAIL.count || RAIL.items.length !== rows.length ||
        cutIdx !== RAIL.cut || moreNow !== RAIL.more) {
      while (rail.firstChild) rail.removeChild(rail.firstChild);
      RAIL.items = [];
      RAIL.rows = rows;
      RAIL.count = rows.length;
      RAIL.cut = cutIdx;
      RAIL.active = -1;
      RAIL.pointer = null;
      var mode = RAIL_MODES[RAIL.mode];
      RAIL.more = moreNow;
      if (RAIL.reported !== moreNow) {
        RAIL.reported = moreNow;
        try {
          var conn = window.__ccSession && window.__ccSession.connection && window.__ccSession.connection.value;
          if (conn && typeof conn.sendRequest === "function") {
            conn.sendRequest({
              type: "cc_hist_report",
              data: { why: "rail", turns: rows.length, more: moreNow, mode: RAIL.mode },
            });
          }
        } catch (e) {}
      }
      // Turns still on disk are part of the session's shape: show the gap as a
      // dashed tick that loads them, instead of pretending the transcript
      // starts where the loaded half does.
      if (moreNow) {
        // Sticky: the lane scrolls to follow the reader, and the one mark that
        // must never scroll away is the one saying "there is more above".
        var ghost = el("div", {
          height: RAIL_ITEM_H + "px",
          marginBottom: RAIL_ITEM_GAP + "px",
          flex: "0 0 auto",
          position: "sticky",
          top: "0",
          zIndex: "2",
          cursor: "pointer",
          opacity: ".7",
        });
        ghost.setAttribute("data-ccf-ghost", "1");
        ghost.setAttribute("aria-label", "Load earlier turns");
        ghost.title = "Earlier turns are not loaded yet — click to load them";
        ghost.tabIndex = 0;
        var gbar = el("span", {
          display: "block",
          width: mode.resting + 4 + "px",
          height: "0px",
          borderTop: "2px dashed var(--app-secondary-foreground,#8b949e)",
          pointerEvents: "none",
        });
        ghost.appendChild(gbar);
        ghost.addEventListener("click", function (ev) {
          if (ev) {
            if (ev.preventDefault) ev.preventDefault();
            if (ev.stopPropagation) ev.stopPropagation();
          }
          loadEarlier(null);
        });
        ghost.addEventListener("keydown", function (ev) {
          if (ev.key === "Enter" || ev.key === " ") {
            if (ev.preventDefault) ev.preventDefault();
            loadEarlier(null);
          }
        });
        rail.appendChild(ghost);
      }
      for (var i = 0; i < rows.length; i++) {
        (function (idx) {
          var item = el("div", {
            height: RAIL_ITEM_H + "px",
            marginBottom: RAIL_ITEM_GAP + "px",
            flex: "0 0 auto",
          });
          item.setAttribute("data-ccf-item", "1");
          item.setAttribute("aria-label", turnLabel(rows[idx]));
          item.tabIndex = 0;
          var bar = el("span", {
            width: mode.resting + "px",
            height: "1px",
            borderRadius: "999px",
            background: "var(--app-secondary-foreground,#8b949e)",
            opacity: ".65",
            pointerEvents: "none",
          });
          bar.setAttribute("data-ccf-tick", "1");
          item.appendChild(bar);
          item.addEventListener("mouseenter", function () {
            // The wave follows the item the pointer landed on. The lane's own
            // mousemove also answers, but a move that never crosses the rail
            // itself delivers none; the step then stayed flat while the brief
            // opened. The item index is the integer form of the pointer.
            RAIL.pointer = idx;
            paintBars();
            showTip(item, idx);
          });
          item.addEventListener("mouseleave", hideTip);
          item.addEventListener("focus", function () {
            showTip(item, idx);
          });
          item.addEventListener("blur", hideTip);
          item.addEventListener("click", function (ev) {
            if (ev) {
              if (ev.preventDefault) ev.preventDefault();
              if (ev.stopPropagation) ev.stopPropagation();
            }
            jumpToTurn(idx);
          });
          item.addEventListener("keydown", function (ev) {
            if (ev.key === "Enter" || ev.key === " ") {
              if (ev.preventDefault) ev.preventDefault();
              jumpToTurn(idx);
            }
          });
          rail.appendChild(item);
          RAIL.items.push({ node: item, bar: bar, row: rows[idx] });
          // One break in the column where the recovered turns end.
          if (cutIdx && idx === cutIdx - 1) {
            var sep = el("div");
            sep.setAttribute("data-ccf-sep", "1");
            sep.setAttribute("aria-hidden", "true");
            sep.title = "Compaction boundary";
            rail.appendChild(sep);
          }
        })(i);
      }
    }
    placeRail(box);
    paintBars();
    markCurrentTurn();
  }

  // ---- back to latest ----------------------------------------------------
  // The official transcript follows new output on its own but gives you no way
  // back once you scroll away. A pill appears after you have left the bottom
  // by about a screen, counts the messages that arrived meanwhile, and jumps
  // back on click (or Enter/Space while focused).
  var PILL_ATTR = "data-ccf-pill";
  var PILL = {
    node: null,
    styled: false,
    armed: false,
    from: null, // last message row when the reader left the bottom
    base: 0,    // row count at that moment, for when that row is gone
    text: "",
    box: null,
  };

  function pillStyles() {
    if (PILL.styled) return;
    PILL.styled = true;
    if (!document || !document.head || !document.createElement) return;
    var style = document.createElement("style");
    style.id = "ccf-pill-style";
    style.textContent =
      // The new look ships its own back-to-bottom button (`jump_…` class on a
      // module-suffixed name, placed above the composer), so this pill stays
      // off there: two arrows side by side said the same thing twice. The
      // official one carries the message count already.
      "body[data-look='new'] [data-ccf-pill]{display:none!important}" +
      "[data-ccf-pill]{position:fixed;z-index:6;display:none;align-items:center;justify-content:center;" +
      "width:28px;height:28px;padding:0;border-radius:50%;cursor:pointer;user-select:none;" +
      "transform:translateX(-50%);outline:none;" +
      "background:var(--app-input-background,var(--vscode-editorWidget-background,#252526));" +
      "color:var(--app-primary-foreground,var(--vscode-foreground,#ddd));" +
      "border:1px solid var(--app-input-border,var(--vscode-editorWidget-border,rgba(128,128,128,.35)));" +
      "box-shadow:0 6px 20px rgba(0,0,0,.28)}" +
      "[data-ccf-pill][data-ccf-on='1']{display:flex}" +
      "[data-ccf-pill]:hover{border-color:var(--vscode-focusBorder,#4daafc)}" +
      "[data-ccf-pill]:focus-visible{box-shadow:0 0 0 1px var(--vscode-focusBorder,#4daafc)," +
      "0 6px 20px rgba(0,0,0,.28)}" +
      "[data-ccf-pill] svg{flex:0 0 auto;opacity:.7}" +
      "[data-ccf-pill]:active{transform:translateX(-50%) scale(.94)}" +
      "[data-ccf-pill][data-ccf-new='1'] svg{opacity:1;" +
      "color:var(--app-claude-orange,var(--app-accent-color,#d29922))}";
    document.head.appendChild(style);
  }

  // Every message row, answers included — the rail deliberately keeps only the
  // prompts, but "what arrived while I was away" includes replies.
  function messageRows() {
    var out = [];
    try {
      var all = document.querySelectorAll("[data-transcript-message]");
      for (var i = 0; i < all.length; i++) out.push(all[i]);
    } catch (e) {
      /* no transcript yet */
    }
    return out;
  }

  // The button is a bare arrow; the count lives in the label the screen
  // reader and the tooltip read, not in text that costs width.
  function paintPill(show, text) {
    var node = PILL.node;
    if (!node) return;
    var on = show ? "1" : "0";
    if (node.getAttribute("data-ccf-on") !== on) node.setAttribute("data-ccf-on", on);
    if (text !== PILL.text) {
      PILL.text = text;
      node.setAttribute("aria-label", text);
      node.setAttribute("title", text);
    }
  }

  function pillNode() {
    if (PILL.node && PILL.node.parentNode === document.body) return PILL.node;
    pillStyles();
    var node = el("div");
    node.setAttribute(PILL_ATTR, "1");
    node.setAttribute("role", "button");
    node.tabIndex = 0;
    node.appendChild(icon("M4 6l4 4 4-4", 14));
    node.addEventListener("click", function (ev) {
      if (ev) {
        if (ev.preventDefault) ev.preventDefault();
        if (ev.stopPropagation) ev.stopPropagation();
      }
      toLatest();
    });
    node.addEventListener("keydown", function (ev) {
      if (ev && (ev.key === "Enter" || ev.key === " ")) {
        if (ev.preventDefault) ev.preventDefault();
        toLatest();
      }
    });
    document.body.appendChild(node);
    PILL.node = node;
    PILL.text = "";
    return node;
  }

  function toLatest() {
    var box = PILL.box || messagesBox();
    PILL.armed = false;
    PILL.from = null;
    paintPill(false, "");
    if (!box) return;
    if (box.scrollTo) {
      try {
        box.scrollTo({ top: box.scrollHeight, behavior: "smooth" });
        return;
      } catch (e) {
        /* fall through to the assignment below */
      }
    }
    box.scrollTop = box.scrollHeight;
  }

  // The composer is painted over the bottom of the transcript — the official
  // layout gives the message list a trailing spacer of the composer's height
  // and floats the input on top of it — so the scroll box's own bottom is
  // behind the input. Anchor to the composer's top instead and fall back to a
  // fixed clearance when the markup has no element we recognise.
  var PILL_CLEARANCE = 100;

  function composerTop(box) {
    var wrap = box.parentElement;
    if (!wrap) return 0;
    var kids = wrap.children || [];
    var best = 0;
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i];
      if (k === box || !k.getBoundingClientRect) continue;
      if (String(k.className || "").indexOf("inputContainer_") < 0) continue;
      var r = k.getBoundingClientRect();
      if (r && r.height > 0 && r.top > 0 && (best === 0 || r.top < best)) best = r.top;
    }
    return best;
  }

  function placePill(box) {
    var node = PILL.node;
    if (!node || !box.getBoundingClientRect) return;
    var r = box.getBoundingClientRect();
    if (!r || !r.height) return;
    var floor = r.top + r.height - PILL_CLEARANCE;
    var top = composerTop(box) || floor;
    if (top > floor) top = floor;
    if (top < r.top + 30) top = r.top + 30;
    node.style.top = Math.round(top - 40) + "px";
    node.style.left = Math.round(r.left + r.width / 2) + "px";
  }

  // Rows appended after the reader left the bottom. React can unmount the row
  // that was on screen (the transcript virtualises), so fall back to the count
  // taken at departure instead of giving up.
  function arrivedSince() {
    var rows = messageRows();
    if (PILL.from) {
      for (var i = rows.length - 1; i >= 0; i--) {
        if (rows[i] === PILL.from) return rows.length - 1 - i;
      }
    }
    return Math.max(0, rows.length - PILL.base);
  }

  function syncPill() {
    if (!document || !document.body) return;
    // The new look draws its own back-to-bottom button; the pill would sit
    // beside it and say the same thing twice (see pillStyles).
    if (newLook()) {
      if (PILL.node) paintPill(false, "");
      return;
    }
    var box = messagesBox();
    if (!box) return paintPill(false, "");
    PILL.box = box;
    if (!box.__ccfPillHooked) {
      box.__ccfPillHooked = 1;
      if (box.addEventListener) {
        box.addEventListener(
          "scroll",
          function () {
            // The bubble pass skips its layout reads while this is fresh.
            box.__ccfScrollAt = Date.now();
            probeScroll(box);
            syncPill();
          },
          { passive: true },
        );
      }
    }
    var height = box.clientHeight || 0;
    var total = box.scrollHeight || 0;
    var away = total - (box.scrollTop || 0) - height;
    // Nothing scrolls in a short transcript, and a NaN from a box mid-layout
    // must not park a pill over the messages.
    if (!height || !isFinite(away) || away < 24 || total <= height + 40) {
      PILL.armed = false;
      PILL.from = null;
      return paintPill(false, "");
    }
    if (away > Math.max(200, height)) {
      if (!PILL.armed) {
        PILL.armed = true;
        var rows = messageRows();
        PILL.from = rows.length ? rows[rows.length - 1] : null;
        PILL.base = rows.length;
      }
      var n = arrivedSince();
      pillNode();
      placePill(box);
      if (PILL.node) PILL.node.setAttribute("data-ccf-new", n > 0 ? "1" : "0");
      var news = n === 0 ? "" : n === 1 ? "1 new message — " : n + " new messages — ";
      return paintPill(true, news + "jump to the latest");
    }
    // Between the two thresholds: keep whatever was showing, so a small nudge
    // does not make the pill flicker.
    if (!PILL.armed) paintPill(false, "");
    else placePill(box);
  }

  // ---- edit & rewind this turn -------------------------------------------
  // The official fork entry branches into a new session.
  // This one stays put: the transcript of THIS session is cut back to the
  // reply before the prompt, the CLI is stopped so the view's relaunch resumes
  // from the shortened file, and the prompt is handed back as a draft. Files
  // the turn changed are not rolled back.
  var REWIND_KEY = "ccf.rewindDraft";
  var REWIND_LABEL = "Edit & rewind this turn";
  var REWIND = { toast: null, timer: 0, busy: false };
  // The entry is anchored on the menu's own markup, not on the official
  // label: 2.1.337 renamed "Fork conversation from here" to "Fork session
  // from here", and the old exact-string match then found nothing — the entry
  // disappeared from every prompt menu. Labels are read only to prefer the
  // fork option; the first option is the fallback if the wording changes
  // again.

  function toast(text) {
    if (!document || !document.body) return;
    if (!REWIND.toast || REWIND.toast.parentNode !== document.body) {
      var node = el("div", {
        position: "fixed",
        zIndex: "9",
        left: "50%",
        bottom: "120px",
        transform: "translateX(-50%)",
        maxWidth: "min(320px,80vw)",
        padding: "8px 12px",
        borderRadius: "8px",
        fontSize: "12px",
        lineHeight: "1.4",
        background: "var(--app-input-background,var(--vscode-editorWidget-background,#252526))",
        color: "var(--app-primary-foreground,var(--vscode-foreground,#ddd))",
        border: "1px solid var(--app-input-border,var(--vscode-editorWidget-border,rgba(128,128,128,.35)))",
        boxShadow: "0 6px 20px rgba(0,0,0,.3)",
      });
      node.setAttribute("data-ccf-toast", "1");
      document.body.appendChild(node);
      REWIND.toast = node;
    }
    REWIND.toast.textContent = text;
    REWIND.toast.style.display = "block";
    if (REWIND.timer) clearTimeout(REWIND.timer);
    REWIND.timer = setTimeout(function () {
      if (REWIND.toast) REWIND.toast.style.display = "none";
    }, 4000);
  }

  function draftStore() {
    try {
      return window.localStorage || null;
    } catch (e) {
      return null;
    }
  }

  function stashDraft(text) {
    var store = draftStore();
    if (!store) return;
    try {
      store.setItem(REWIND_KEY, JSON.stringify({ t: Date.now(), text: text }));
    } catch (e) {
      /* full or blocked; the rewind still works, only the draft is lost */
    }
  }

  function clearDraft() {
    var store = draftStore();
    if (!store) return;
    try {
      store.removeItem(REWIND_KEY);
    } catch (e) {
      /* ignore */
    }
  }

  function composerBox() {
    try {
      return (
        document.querySelector('[contenteditable="true"][class*="messageInput_"]') ||
        document.querySelector('[class*="messageInput_"][contenteditable]') ||
        document.querySelector('[class*="messageInput_"]')
      );
    } catch (e) {
      return null;
    }
  }

  // React owns the composer, so the text has to arrive as input. insertText
  // goes through the browser's own editing path and is seen as typing; only
  // fall back to a direct assignment when it is unavailable.
  function fillComposer(box, text) {
    if (!box) return false;
    try {
      if (box.focus) box.focus();
    } catch (e) {
      /* ignore */
    }
    var ok = false;
    try {
      var sel = window.getSelection ? window.getSelection() : null;
      if (sel && document.createRange) {
        var range = document.createRange();
        range.selectNodeContents(box);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      ok = document.execCommand ? document.execCommand("insertText", false, text) : false;
    } catch (e) {
      ok = false;
    }
    if (!ok) {
      box.textContent = text;
      try {
        box.dispatchEvent(new Event("input", { bubbles: true }));
      } catch (e) {
        /* ignore */
      }
    }
    return true;
  }

  // Hand the prompt back after the reload, once the composer exists.
  function restoreDraft() {
    var store = draftStore();
    if (!store) return;
    var raw = null;
    try {
      raw = store.getItem(REWIND_KEY);
    } catch (e) {
      return;
    }
    if (!raw) return;
    var saved = null;
    try {
      saved = JSON.parse(raw);
    } catch (e) {
      saved = null;
    }
    if (!saved || typeof saved.text !== "string" || !(Date.now() - saved.t < 180000)) {
      clearDraft();
      return;
    }
    var tries = 0;
    function attempt() {
      var box = composerBox();
      if (box) {
        clearDraft();
        fillComposer(box, saved.text);
        return;
      }
      if (++tries < 40) setTimeout(attempt, 250);
      else clearDraft();
    }
    attempt();
  }

  // Rewinding throws away a turn, so it asks first — one small panel in the
  // same chrome the host uses, no native confirm (which the webview drops).
  function askRewind(onOk) {
    if (!document || !document.body) return;
    var overlay = el("div", {
      position: "fixed",
      inset: "0",
      zIndex: "9",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      background: "rgba(0,0,0,.35)",
    });
    overlay.setAttribute("data-ccf-confirm", "1");
    var box = el("div", {
      width: "min(380px,86vw)",
      padding: "16px 18px 14px",
      borderRadius: "10px",
      background: "var(--app-input-background,var(--vscode-editorWidget-background,#252526))",
      color: "var(--app-primary-foreground,var(--vscode-foreground,#ddd))",
      border: "1px solid var(--app-input-border,var(--vscode-editorWidget-border,rgba(128,128,128,.35)))",
      boxShadow: "0 12px 40px rgba(0,0,0,.4)",
      fontSize: "13px",
      lineHeight: "1.5",
    });
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-label", "Rewind this turn");
    var title = el("div", { fontSize: "13.5px", fontWeight: "600", marginBottom: "6px" });
    title.textContent = "Rewind this turn?";
    var body = el("div", { fontSize: "12.5px", opacity: ".82", marginBottom: "14px" });
    body.textContent =
      "This prompt and everything after it leave the conversation — the session " +
      "restarts from the reply before it, and the prompt goes back to the input " +
      "box. The removed turns are saved beside the transcript. Files this turn " +
      "changed are not rolled back.";
    var buttons = el("div", { display: "flex", justifyContent: "flex-end", gap: "8px" });
    function button(label, primary) {
      var b = el("button", {
        padding: "5px 12px",
        borderRadius: "6px",
        fontSize: "12.5px",
        cursor: "pointer",
        fontFamily: "inherit",
        color: primary ? "#fff" : "inherit",
        background: primary
          ? "var(--app-claude-orange,var(--app-accent-color,#d29922))"
          : "transparent",
        border: primary
          ? "1px solid transparent"
          : "1px solid var(--app-input-border,var(--vscode-editorWidget-border,rgba(128,128,128,.45)))",
      });
      b.textContent = label;
      return b;
    }
    var cancel = button("Cancel", false);
    var ok = button("Rewind & edit", true);
    ok.setAttribute("data-ccf-confirm-ok", "1");
    function close() {
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      if (document.removeEventListener) document.removeEventListener("keydown", onKey);
    }
    function onKey(ev) {
      if (ev && ev.key === "Escape") close();
    }
    cancel.addEventListener("click", close);
    ok.addEventListener("click", function (ev) {
      if (ev && ev.preventDefault) ev.preventDefault();
      close();
      onOk();
    });
    overlay.addEventListener("click", function (ev) {
      if (ev && ev.target === overlay) close();
    });
    if (document.addEventListener) document.addEventListener("keydown", onKey);
    buttons.appendChild(cancel);
    buttons.appendChild(ok);
    box.appendChild(title);
    box.appendChild(body);
    box.appendChild(buttons);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    try {
      ok.focus();
    } catch (e) {
      /* ignore */
    }
  }

  // loadFromServer keeps its first promise in this slot for the life of the
  // session, so every later call returns that already-settled promise and
  // never re-reads the transcript. Clearing it is the only way to ask again.
  function reloadSession(session) {
    if (!session || typeof session.loadFromServer !== "function") return null;
    try {
      session.loadingPromise = undefined;
    } catch (e) {
      return null;
    }
    try {
      return session.loadFromServer({ retry: true });
    } catch (e) {
      return null;
    }
  }

  // The transcript under the view has been rewritten; the CLI is gone, so the
  // session must launch again to pick it up — and its in-memory message list
  // has to be rebuilt from the shortened file, which restarting alone does
  // not do (that is why the rewound turn lingered until the window reopened).
  function restartSession() {
    var session = window.__ccSession;
    if (!session || typeof session.restartClaude !== "function") {
      toast("Transcript cut. Reload the window to continue.");
      return;
    }
    toast("Rewinding…");
    var done = false;
    function after() {
      if (done) return;
      done = true;
      var reloaded = reloadSession(session);
      if (!reloaded || typeof reloaded.then !== "function") {
        toast("Turn rewound — reload the window to refresh the transcript.");
        setTimeout(restoreDraft, 600);
        return;
      }
      reloaded.then(
        function () {
          toast("Turn rewound — edit the prompt and send again.");
          setTimeout(restoreDraft, 400);
        },
        function () {
          toast("Turn rewound. Reload the window if the old messages remain.");
          setTimeout(restoreDraft, 400);
        },
      );
    }
    try {
      var pending = session.restartClaude();
      if (pending && typeof pending.then === "function") pending.then(after, after);
      else after();
    } catch (e) {
      after();
    }
  }

  function rewindRow(row) {
    var rows = messageRows();
    var at = null;
    var i;
    for (i = 0; i < rows.length; i++) if (rows[i] === row) break;
    for (i = i - 1; i >= 0; i--) {
      var uuid = rows[i].getAttribute("data-bookmark-uuid");
      if (uuid) {
        at = uuid;
        break;
      }
    }
    if (!at) return toast("There is no earlier reply to rewind to.");
    if (typeof window.__ccRewind !== "function") return toast("Rewind is not available in this build.");
    if (REWIND.busy) return;
    var text = promptText(row);
    if (!text) return toast("Could not read that prompt.");
    askRewind(function () {
      REWIND.busy = true;
      stashDraft(text);
      toast("Rewinding…");
      window.__ccRewind(window.__ccChannelId, at).then(
        function (res) {
          if (!res || res.ok !== true) {
            REWIND.busy = false;
            clearDraft();
            toast((res && res.error) || "Rewind failed.");
            return;
          }
          REWIND.busy = false;
          restartSession();
        },
        function () {
          REWIND.busy = false;
          clearDraft();
          toast("Rewind failed.");
        },
      );
    });
  }

  // The official menu is the natural home for this: same place as Fork, same
  // styling, and nothing is added to the transcript when it is closed.
  //
  // The entry is found by the menu's own markup — an open popup holding
  // `popupOption_`/`optionText_` buttons inside a prompt row — not by the fork
  // label's English text. 2.1.337 renamed "Fork conversation from here" to
  // "Fork session from here", and the exact-label match then found nothing,
  // which silently removed the entry from every menu. The label is still read
  // to prefer the fork option when the official build reorders its entries,
  // but a menu whose wording changes again keeps the entry regardless: the
  // first option is the fallback.
  function injectRewindOption(popup, option, row) {
    if (typeof option.cloneNode !== "function") return;
    var item = option.cloneNode(true);
    var label = item.querySelector ? item.querySelector('[class*="optionText_"]') : null;
    if (!label) return;
    label.textContent = REWIND_LABEL;
    item.setAttribute("data-ccf-rewind-item", "1");
    item.addEventListener("click", function (ev) {
      if (ev) {
        if (ev.preventDefault) ev.preventDefault();
        if (ev.stopPropagation) ev.stopPropagation();
      }
      rewindRow(row);
    });
    popup.setAttribute("data-ccf-rewind", "1");
    popup.insertBefore(item, option);
  }

  function syncRewindMenu() {
    if (window.__ccfRewind === false) return;
    var options;
    try {
      options = document.querySelectorAll('[class*="popupOption_"]');
    } catch (e) {
      return;
    }
    var popups = [];
    var rows = [];
    var i;
    for (i = 0; i < options.length; i++) {
      var popup = options[i].parentElement;
      if (!popup) continue;
      // The entry is a clone of an official option, so it carries
      // `popupOption_` too: look for it, not just for the popup's flag. React
      // can rebuild the children while the popup element itself persists, and
      // a flag-only guard would then block the entry for the rest of the open.
      var injected = null;
      try {
        injected = popup.querySelector ? popup.querySelector('[data-ccf-rewind-item]') : null;
      } catch (e2) {
        injected = null;
      }
      if (injected || popup.getAttribute("data-ccf-rewind") === "1") continue;
      // Only a prompt's message menu: the composer's popups use another
      // module and have no transcript row above them.
      var row = popup.closest ? popup.closest("[data-transcript-message]") : null;
      if (!row || popups.indexOf(popup) >= 0) continue;
      popups.push(popup);
      rows.push(row);
    }
    for (i = 0; i < popups.length; i++) {
      var kids = popups[i].children || [];
      var first = null;
      var fork = null;
      for (var k = 0; k < kids.length; k++) {
        var child = kids[k];
        if (!child || String(child.className || "").indexOf("popupOption_") < 0) continue;
        if (!first) first = child;
        var text = String(child.textContent || "").replace(/\s+/g, " ").trim();
        if (/\bFork\b/.test(text)) {
          fork = child;
          break;
        }
      }
      var option = fork || first;
      if (!option) continue;
      injectRewindOption(popups[i], option, rows[i]);
    }
  }

  // ---- prompt bubble ------------------------------------------------------
  // The official prompt is a full-width block, and its message-actions circle
  // is pinned to the bubble's top-right corner, outside the bubble's box. That
  // corner is what the polish layer's `content-visibility:auto` used to clip
  // (its paint containment cut the circle in half, and the clipped half stopped
  // taking clicks). The polish layer now leaves prompt rows alone; this pass
  // settles the shape without relying on overflow: the bubble hugs its text up
  // to the panel width, and the actions get their own line under it, revealed
  // on hover or keyboard focus. Copy and expand join the official actions; the
  // menu keeps its popup, which opens below the new footer.
  var BUBBLE_STYLE_ID = "ccf-bubble-style";
  var BUBBLE = { styled: false };
  var COPY_LABEL = "Copy prompt";
  var EXPAND_LABEL = "Expand prompt";
  var COLLAPSE_LABEL = "Collapse prompt";
  // Official 20px glyphs, so the added buttons read as the same family.
  var ICON_COPY_20 = [
    "M15.988 3.012A2.25 2.25 0 0 1 18 5.25v6.5A2.25 2.25 0 0 1 15.75 14H13.5v-3.379a3 3 0 0 0-.879-2.121l-3.12-3.121a3 3 0 0 0-1.402-.791 2.252 2.252 0 0 1 1.913-1.576A2.25 2.25 0 0 1 12.25 1h1.5a2.25 2.25 0 0 1 2.238 2.012ZM11.5 3.25a.75.75 0 0 1 .75-.75h1.5a.75.75 0 0 1 .75.75v.25h-3v-.25Z",
    "M3.5 6A1.5 1.5 0 0 0 2 7.5v9A1.5 1.5 0 0 0 3.5 18h7a1.5 1.5 0 0 0 1.5-1.5v-5.879a1.5 1.5 0 0 0-.44-1.06L8.44 6.439A1.5 1.5 0 0 0 7.378 6H3.5Z",
  ];
  var ICON_CHECK_20 = [
    "M16.704 4.153a.75.75 0 0 1 .143 1.052l-8 10.5a.75.75 0 0 1-1.127.075l-4.5-4.5a.75.75 0 0 1 1.06-1.06l3.894 3.893 7.48-9.817a.75.75 0 0 1 1.05-.143Z",
  ];
  var ICON_EXPAND = [
    "M12.5 3.5h4v4M16.5 3.5l-5 5",
    "M7.5 16.5h-4v-4M3.5 16.5l5-5",
  ];
  var ICON_COLLAPSE = [
    "M16.5 7.5l-5-5M16.5 3.5v4h-4",
    "M3.5 12.5l5 5M3.5 16.5v-4h4",
  ];

  function bubbleStyles() {
    if (BUBBLE.styled) return;
    BUBBLE.styled = true;
    if (!document || !document.head || !document.createElement) return;
    // Keyed to the view's own markup, not to our tags: the sheet is injected at
    // start-up, so a prompt is laid out correctly on its first paint. Styling
    // rows only once they were tagged restyled history as it mounted, and the
    // transcript lurched while it loaded and scrolled.
    //
    // Old look only. The new look (Claude Code 2.1.339, `claudeCode.newLook`)
    // renders the prompt as its own block — a full-width rounded "document"
    // with a stamp and a sender line, built from `expandableContainer_` inside
    // the row instead of the old `userMessage_` bubble. These rules describe a
    // right-hugging chat bubble and rewrite the row's sticky header; applied
    // there they fought the official layout and left the prompt misshapen.
    // The whole layer is therefore gated on the body, and the new look keeps
    // the official prompt as shipped. The gate matches every body without
    // `data-look="new"`, so the old look is unchanged.
    var gate = "body:not([data-look='new']) ";
    var row =
      "[data-transcript-message][class*='userMessageContainer_'][class]" +
      ":not([data-ccf-summary])";
    var box = row + " > [class*='userMessageContainer_'][class]";
    var bubble = box + " > [class*='userMessage_']:not([class*='Attachments_'])";
    var style = document.createElement("style");
    style.id = BUBBLE_STYLE_ID;
    style.textContent =
      // The view marks every prompt row `stickyHeader_` (`position:sticky`
      // plus a full-width gradient cap). Left in place, the hugging bubble
      // looked like it floated over the transcript. The row stays in flow with
      // its official spacing untouched, and the bubble moves to the right of a
      // fit-content box, the way a sent message reads in a chat.
      gate + row + "{position:static;background-image:none}" +
      // margin-left:auto right-aligns a fit-content box in a block row (the
      // official `.stickyMode_x .userMessageContainer_x{display:block}` makes
      // the row block, not flex) and in a flex one alike.
      // The bottom padding is the footer's reserved strip. It is part of the
      // box, so the pointer stays inside the hover target while travelling
      // from the bubble down to the buttons, and the buttons no longer paint
      // over the first line of the assistant reply below.
      gate + box + "{position:relative;display:flex;flex-direction:column;align-items:flex-end;" +
      "width:fit-content;max-width:85%;margin-left:auto;align-self:flex-end;" +
      "padding-bottom:22px}" +
      gate + bubble + "{display:inline-block;width:auto;max-width:100%;box-sizing:border-box;" +
      "padding:10px 14px;border:1px solid var(--app-input-border,rgba(128,128,128,.3));" +
      // Half the border colour, so the line is there without drawing a frame.
      "border-color:color-mix(in srgb,var(--app-input-border,rgba(128,128,128,.3)) 55%,transparent);" +
      "border-radius:14px;cursor:text}" +
      // Out of flow on purpose: the footer must not take part in the row's
      // height or the box's width while the transcript scrolls, or hovering a
      // row during a scroll nudges the layout around.
      // The footer sits inside the box's reserved bottom strip (bottom:0, not
      // top:100%), so it cannot cover the reply. The hold attribute is set by
      // armBubbleHover() when the pointer leaves: it keeps the buttons live
      // for a moment, because a control that starts fading as soon as the
      // cursor leaves the bubble is impossible to reach without a steady hand.
      gate + "[data-ccf-bubble] [data-ccf-msg-actions]{position:absolute;top:auto;bottom:0;right:0;" +
      "display:flex;align-items:center;justify-content:flex-end;gap:2px;" +
      "height:20px;opacity:0;pointer-events:none;" +
      "transition:opacity .14s ease}" +
      "[data-ccf-bubble-box]:hover [data-ccf-msg-actions]," +
      "[data-ccf-bubble]:focus-within [data-ccf-msg-actions]," +
      "[data-ccf-bubble-box][data-ccf-actions-hold='1'] [data-ccf-msg-actions]," +
      // An open menu must not fade out when the pointer leaves the row.
      "[data-ccf-msg-actions]:has(> [class*='actionButton_'][aria-expanded='true'])" +
      "{opacity:1;pointer-events:auto}" +
      "[data-ccf-msg-actions] > button{display:flex;align-items:center;justify-content:center;" +
      "box-sizing:border-box;width:20px;height:20px;padding:2px;border:0;border-radius:4px;" +
      "background:transparent;color:var(--app-secondary-foreground," +
      "var(--vscode-descriptionForeground,#8b949e));cursor:pointer;opacity:1;font:inherit}" +
      "[data-ccf-msg-actions] > button:hover{color:var(--app-primary-foreground," +
      "var(--vscode-foreground,#ddd));background:var(--app-secondary-background," +
      "rgba(128,128,128,.16))}" +
      "[data-ccf-msg-actions] > button:focus-visible{outline:1px solid " +
      "var(--vscode-focusBorder,#4daafc);outline-offset:1px}" +
      "[data-ccf-msg-actions] > button svg{display:block;width:14px;height:14px}" +
      "[data-ccf-userbtn='expand'] .ccf-ico-collapse,[data-ccf-copied='1'] .ccf-ico-copy{" +
      "display:none}" +
      "[data-ccf-bubble][data-ccf-expanded='1'] [data-ccf-userbtn='expand'] .ccf-ico-expand{" +
      "display:none}" +
      "[data-ccf-bubble][data-ccf-expanded='1'] [data-ccf-userbtn='expand'] .ccf-ico-collapse{" +
      "display:block}" +
      "[data-ccf-msg-actions] .ccf-ico-check{display:none}" +
      "[data-ccf-msg-actions] [data-ccf-copied='1'] .ccf-ico-check{display:block}" +
      "[data-ccf-bubble]:not([data-ccf-overflow='1']) [data-ccf-userbtn='expand']{" +
      "display:none}" +
      gate + "[data-ccf-bubble][data-ccf-expanded='1'] [data-ccf-bubble-box] > [class*='userMessage_']{" +
      "max-height:none;overflow:visible}";
    // The new look keeps its own prompt chrome untouched: the official layout,
    // width, bubble geometry and sender line are left exactly as shipped (2.1.348
    // draws your messages as right-hugging bubbles, and that is kept). The one
    // thing chat-kit changes is the official sticky header: the prompt row
    // leaves `position:sticky` (and its full-width gradient cap) so the prompt
    // scrolls with the conversation instead of floating pinned over the reply.
    // The row keeps position:relative: the host's action button and the stamp
    // are absolute children that expect it as their containing block.
    var nrow = "body[data-look='new'] [data-transcript-message]" +
      "[class*='userMessageContainer_'][class]:not([data-ccf-summary])";
    style.textContent +=
      // `top:auto` neutralises the host's pin offsets. A prompt long enough to
      // fold carries `[data-folds][data-tall]`, and the host then sets
      // `top:calc(var(--pinned-height) + 20px - var(--header-height))` — a
      // large negative number that only ever made sense on the
      // `position:sticky` row it was written for: it holds the row that far
      // above the scrollport so the one-line clone can show. With the row back
      // in flow (relative) the same offset became a real upward shift, and a
      // long prompt painted over the tail of the reply above it. It is
      // `!important` because the host's own pin rules (`[data-tall]`,
      // `[data-unpinned]`) tie with this selector on specificity, so a sheet
      // that loads after ours would otherwise move the row again. `auto`, not
      // `0`: the row keeps the exact place the transcript gave it.
      nrow + "{position:relative;top:auto!important;background-image:none}" +
      // The turn header portals a one-line clone of the prompt into the row
      // while it counts as pinned (`[data-pinned-line]`); with the row back
      // in flow that clone has nothing to pin to and only repeats the prompt.
      nrow + " > [data-pinned-line]{display:none!important}";
    document.head.appendChild(style);
  }

  function icon20(paths, stroke) {
    var svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 20 20");
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "14");
    svg.setAttribute("aria-hidden", "true");
    if (stroke) {
      svg.setAttribute("fill", "none");
      svg.setAttribute("stroke", "currentColor");
      svg.setAttribute("stroke-width", "1.5");
      svg.setAttribute("stroke-linecap", "round");
      svg.setAttribute("stroke-linejoin", "round");
    } else {
      svg.setAttribute("fill", "currentColor");
    }
    for (var i = 0; i < paths.length; i++) {
      var p = document.createElementNS(SVG_NS, "path");
      p.setAttribute("d", paths[i]);
      svg.appendChild(p);
    }
    return svg;
  }

  function userButton(kind, label, nodes, onClick) {
    var btn = el("button", {});
    btn.setAttribute("type", "button");
    btn.className = "ccf-userbtn";
    btn.setAttribute("data-ccf-userbtn", kind);
    btn.setAttribute("title", label);
    btn.setAttribute("aria-label", label);
    for (var i = 0; i < nodes.length; i++) btn.appendChild(nodes[i]);
    btn.addEventListener("click", onClick);
    return btn;
  }

  // The bubble, without the attachments row or the containers around it.
  function bubbleOf(row) {
    if (!row || !row.querySelectorAll) return null;
    var nodes = row.querySelectorAll('[class*="userMessage_"]');
    for (var i = 0; i < nodes.length; i++) {
      var cls = String(nodes[i].className || "");
      if (cls.indexOf("Container_") >= 0 || cls.indexOf("Attachments_") >= 0) continue;
      return nodes[i];
    }
    return null;
  }

  // The prompt text only. The official "Show more" control lives inside the
  // bubble, so plain textContent would copy its label into the draft (or the
  // clipboard); walk the tree and leave the controls and attachments out.
  function promptText(row) {
    var box = bubbleOf(row) || row;
    if (!box) return "";
    var parts = [];
    (function walk(node) {
      if (!node) return;
      if (node.nodeType === 3) {
        parts.push(String(node.nodeValue || ""));
        return;
      }
      if (node.nodeType && node.nodeType !== 1) return;
      var cls = String(node.className || "");
      if (
        cls.indexOf("expandButton_") >= 0 ||
        cls.indexOf("collapseButton_") >= 0 ||
        cls.indexOf("userMessageAttachments_") >= 0
      ) {
        return;
      }
      var kids = node.childNodes;
      if (kids && kids.length) {
        for (var i = 0; i < kids.length; i++) walk(kids[i]);
        return;
      }
      var children = node.children;
      if (children && children.length) {
        for (var j = 0; j < children.length; j++) walk(children[j]);
        return;
      }
      if (typeof node.textContent === "string") parts.push(node.textContent);
    })(box);
    return parts.join("").replace(/ /g, " ").trim();
  }

  function copyPrompt(row, btn) {
    var text = promptText(row);
    if (!text) return;
    function done(ok) {
      if (!ok) {
        toast("Could not copy the prompt.");
        return;
      }
      btn.setAttribute("data-ccf-copied", "1");
      btn.setAttribute("title", "Copied");
      btn.setAttribute("aria-label", "Copied");
      if (btn._ccfCopyTimer) clearTimeout(btn._ccfCopyTimer);
      btn._ccfCopyTimer = setTimeout(function () {
        btn.removeAttribute("data-ccf-copied");
        btn.setAttribute("title", COPY_LABEL);
        btn.setAttribute("aria-label", COPY_LABEL);
      }, 1400);
    }
    var nav = typeof navigator !== "undefined" ? navigator : null;
    var api = nav && nav.clipboard;
    if (!api || typeof api.writeText !== "function") return done(false);
    try {
      var pending = api.writeText(text);
      if (pending && typeof pending.then === "function") {
        pending.then(function () { done(true); }, function () { done(false); });
      } else {
        done(true);
      }
    } catch (e) {
      done(false);
    }
  }

  // The bubble scrolls inside a 40vh cap, so a very long prompt hides its own
  // end. Measure only when the pointer or keyboard focus arrives: the sync
  // pass never reads layout, and a short prompt keeps the expand slot hidden.
  /**
   * Keep the footer alive briefly after the pointer leaves the bubble.
   *
   * The buttons sit under the bubble in space the box reserves for them, so a
   * straight move down never leaves the hover target. A move along the bubble
   * then down, or a short overshoot, used to hide the row before the cursor
   * arrived; a 350 ms hold makes the return trip possible without pinning the
   * footer open (it still fades once the hold expires).
   */
  function armBubbleHover(box) {
    if (!box || box.__ccfHoverArmed) return;
    box.__ccfHoverArmed = true;
    var timer = 0;
    box.addEventListener("mouseleave", function () {
      if (timer) clearTimeout(timer);
      box.setAttribute("data-ccf-actions-hold", "1");
      timer = setTimeout(function () {
        timer = 0;
        box.removeAttribute("data-ccf-actions-hold");
      }, 350);
    });
    box.addEventListener("mouseenter", function () {
      if (timer) {
        clearTimeout(timer);
        timer = 0;
      }
      box.removeAttribute("data-ccf-actions-hold");
    });
  }

  function measureBubble(row) {
    if (row.getAttribute("data-ccf-expanded") === "1") return;
    // scrollHeight reads force layout. Measuring when the row is mounted is
    // fine; measuring while the transcript is moving is not — it stalls the
    // scroll. The pass measures again after the scroll settles.
    var box = messagesBox();
    if (box && Date.now() - (box.__ccfScrollAt || 0) < 250) return;
    var bubble = bubbleOf(row);
    if (!bubble || typeof bubble.scrollHeight !== "number") return;
    var overflow = bubble.scrollHeight > bubble.clientHeight + 1;
    row.setAttribute("data-ccf-overflow", overflow ? "1" : "0");
  }

  function toggleExpanded(row, btn) {
    var open = row.getAttribute("data-ccf-expanded") === "1";
    row.setAttribute("data-ccf-expanded", open ? "0" : "1");
    btn.setAttribute("title", open ? EXPAND_LABEL : COLLAPSE_LABEL);
    btn.setAttribute("aria-label", open ? EXPAND_LABEL : COLLAPSE_LABEL);
    if (open) measureBubble(row);
    else row.setAttribute("data-ccf-overflow", "1");
  }

  function ensureUserActions(row, actions) {
    if (!actions.querySelector('[data-ccf-userbtn="copy"]')) {
      var copyIcon = icon20(ICON_COPY_20, false);
      copyIcon.setAttribute("class", "ccf-ico-copy");
      var checkIcon = icon20(ICON_CHECK_20, false);
      checkIcon.setAttribute("class", "ccf-ico-check");
      var copyBtn = userButton("copy", COPY_LABEL, [copyIcon, checkIcon], function (ev) {
        if (ev && ev.preventDefault) ev.preventDefault();
        copyPrompt(row, copyBtn);
      });
      // In front of the official trigger, so the visual order (copy, actions,
      // expand) is also the keyboard order.
      actions.insertBefore(copyBtn, actions.firstChild || null);
    }
    if (!actions.querySelector('[data-ccf-userbtn="expand"]')) {
      var expandIcon = icon20(ICON_EXPAND, true);
      expandIcon.setAttribute("class", "ccf-ico-expand");
      var collapseIcon = icon20(ICON_COLLAPSE, true);
      collapseIcon.setAttribute("class", "ccf-ico-collapse");
      var expandBtn = userButton("expand", EXPAND_LABEL, [expandIcon, collapseIcon], function (ev) {
        if (ev && ev.preventDefault) ev.preventDefault();
        toggleExpanded(row, expandBtn);
      });
      actions.appendChild(expandBtn);
    }
  }

  function syncUserBubbles() {
    // The bubble layer is the old look's layout (see bubbleStyles). The new
    // look draws the prompt itself and has its own action row, so nothing here
    // may tag or reposition it.
    if (newLook()) return;
    var rows = messageRows();
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      if (!row || !row.getAttribute || !row.querySelectorAll) continue;
      // One string test per row: assistant rows (the bulk of a transcript) are
      // skipped before any query runs.
      var rowClass = String(row.className || "");
      if (rowClass.indexOf("userMessageContainer_") < 0) continue;
      // Every prompt row carries the view's `stickyHeader_` class (the whole
      // prompt sticks while its reply scrolls past). It is not a pinned
      // duplicate, so it must be treated like any other prompt.
      // The compaction summary is a `user` line too, but it is not a prompt.
      if (row.getAttribute(SUMMARY_ATTR) !== null) continue;
      var bubbles;
      try {
        bubbles = row.querySelectorAll('[class*="userMessage_"]');
      } catch (e) {
        continue;
      }
      for (var j = 0; j < bubbles.length; j++) {
        var bubble = bubbles[j];
        var cls = String(bubble.className || "");
        if (cls.indexOf("Container_") >= 0 || cls.indexOf("Attachments_") >= 0) continue;
        // A slash-command row hangs its bubble straight under the row, with no
        // inner container; it is a notice, not a prompt.
        if (bubble.parentNode === row) continue;
        var box = bubble.parentNode;
        if (!box || !box.setAttribute) continue;
        row.setAttribute("data-ccf-bubble", "1");
        box.setAttribute("data-ccf-bubble-box", "1");
        armBubbleHover(box);
        var actions = null;
        try {
          actions = box.querySelector("[data-ccf-msg-actions]");
        } catch (e2) {
          actions = null;
        }
        if (!actions) {
          // The official trigger's class is the only stable hook (its `title`
          // is English prose). It is a direct child of the action container,
          // which is a direct child of the box; look at the box's own children
          // so a button inside the bubble cannot be mistaken for it.
          var kids = box.children || [];
          for (var k = 0; k < kids.length; k++) {
            var trigger = null;
            try {
              trigger = kids[k].querySelector ? kids[k].querySelector('[class*="actionButton_"]') : null;
            } catch (e3) {
              trigger = null;
            }
            if (trigger && kids[k].setAttribute) {
              actions = kids[k];
              actions.setAttribute("data-ccf-msg-actions", "1");
              break;
            }
          }
        }
        if (actions) ensureUserActions(row, actions);
      }
      // Measured as part of the pass, never on hover: a hover during a scroll
      // forced a synchronous layout on every row that slid under the pointer.
      if (row.getAttribute("data-ccf-bubble") === "1") measureBubble(row);
    }
  }

  // ---- scroll probe (temporary) ------------------------------------------
  // Silent, and read from the Claude Chat Kit output channel: reports whether
  // the transcript's scrollHeight moves while the view opens or scrolls, and
  // by how much. Used to tell layout jitter from scroll-position jitter; gone
  // in the next release.
  function probeSend(info) {
    try {
      var conn =
        window.__ccSession && window.__ccSession.connection && window.__ccSession.connection.value;
      if (conn && typeof conn.sendRequest === "function") {
        conn.sendRequest({ type: "cc_hist_report", data: info });
      }
    } catch (e) {
      /* diagnostic only */
    }
  }
  function probeOpen() {
    var box = messagesBox();
    if (!box) {
      probeOpen.tries = (probeOpen.tries || 0) + 1;
      if (probeOpen.tries < 20) setTimeout(probeOpen, 500);
      return;
    }
    probeOpen.tries = 0;
    var heights = [];
    var last = -1;
    var n = 0;
    function tick() {
      box = messagesBox() || box;
      var h = box.scrollHeight || 0;
      if (h !== last) {
        last = h;
        heights.push(Math.round(h));
      }
      if (++n < 16) setTimeout(tick, 250);
      else
        probeSend({
          why: "open",
          heights: heights,
          top: Math.round(box.scrollTop || 0),
          rows: messageRows().length,
        });
    }
    tick();
  }
  var SCROLLP = { run: null, timer: 0 };
  function probeScroll(box) {
    if (typeof clearTimeout !== "function") return;
    var h = box.scrollHeight || 0;
    if (!SCROLLP.run) {
      SCROLLP.run = { h: h, min: h, max: h, changes: 0, from: Math.round(box.scrollTop || 0) };
    } else {
      if (h !== SCROLLP.run.h) {
        SCROLLP.run.changes++;
        SCROLLP.run.h = h;
      }
      if (h < SCROLLP.run.min) SCROLLP.run.min = h;
      if (h > SCROLLP.run.max) SCROLLP.run.max = h;
    }
    if (SCROLLP.timer) clearTimeout(SCROLLP.timer);
    SCROLLP.timer = setTimeout(function () {
      var r = SCROLLP.run || {};
      SCROLLP.run = null;
      r.why = "scroll";
      r.to = Math.round(box.scrollTop || 0);
      r.rows = messageRows().length;
      probeSend(r);
    }, 600);
  }

  // ---- find in conversation ----------------------------------------------
  // ⌘F over the transcript. Highlights come from the CSS Custom Highlight
  // API: React re-renders replace nodes, so wrapping matches in spans would be
  // wiped (and would fight the tool rows and cards we own).
  var FIND = {
    bar: null,
    input: null,
    count: null,
    matches: [],
    index: -1,
    query: null,
    styled: false,
    open: false,
    timer: 0,
    history: null,
    historyFor: null,
    historyCache: null,
    older: null,
    composing: false,
  };
  var FIND_MAX = 400;
  var FIND_SKIP = {
    "data-ccf-find": 1,
    "data-ccf-rail": 1,
    "data-ccf-tip": 1,
    "data-ccf-pill": 1,
    "data-ccf-toast": 1,
    "data-ccf-confirm": 1,
    "data-ccf-msg-actions": 1,
  };

  function findStyles() {
    if (FIND.styled) return;
    FIND.styled = true;
    if (!document || !document.head || !document.createElement) return;
    var style = document.createElement("style");
    style.id = "ccf-find-style";
    style.textContent =
      "[data-ccf-find]{position:fixed;z-index:8;display:none;align-items:center;gap:4px;" +
      "height:30px;padding:0 4px 0 10px;border-radius:8px;box-sizing:border-box;" +
      "background:var(--app-input-background,var(--vscode-editorWidget-background,#252526));" +
      "color:var(--app-primary-foreground,var(--vscode-foreground,#ddd));" +
      "border:1px solid var(--app-input-border,var(--vscode-editorWidget-border,rgba(128,128,128,.35)));" +
      "box-shadow:0 6px 20px rgba(0,0,0,.28);font-size:12px}" +
      "[data-ccf-find][data-ccf-on='1']{display:flex}" +
      "[data-ccf-find] input{width:148px;height:22px;padding:0 6px;border-radius:5px;outline:none;font:inherit;" +
      "color:inherit;background:var(--app-input-background,var(--vscode-input-background,#1f1f1f));" +
      "border:1px solid var(--app-input-border,var(--vscode-input-border,rgba(128,128,128,.4)))}" +
      "[data-ccf-find] input:focus{border-color:var(--vscode-focusBorder,#4daafc)}" +
      "[data-ccf-find] button{width:20px;height:20px;padding:0;border:0;border-radius:5px;cursor:pointer;" +
      "background:transparent;color:inherit;opacity:.7;font:inherit;line-height:1}" +
      "[data-ccf-find] button:hover{opacity:1;background:rgba(128,128,128,.18)}" +
      ".ccf-find-count{min-width:40px;max-width:112px;text-align:center;opacity:.65;" +
      "font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
      "::highlight(ccf-find){background-color:rgba(210,153,34,.3)}" +
      "::highlight(ccf-find-current){background-color:var(--app-claude-orange,var(--app-accent-color,#d29922));" +
      "color:#111}";
    document.head.appendChild(style);
  }

  function readerOnly(node) {
    if (!node || node.nodeType !== 1) return false;
    var cls = String(node.className || "");
    if (cls.indexOf("visuallyHidden") >= 0 || cls.indexOf("visually-hidden") >= 0) return true;
    if (cls.indexOf("screenReader") >= 0 || cls.indexOf("sr-only") >= 0) return true;
    if (node.getAttribute && node.getAttribute("aria-hidden") === "true") return true;
    return false;
  }

  function findTextNodes(root, out) {
    var kids = root.childNodes || [];
    for (var i = 0; i < kids.length; i++) {
      var node = kids[i];
      if (node.nodeType === 3) {
        if (String(node.nodeValue || "").trim()) out.push(node);
        continue;
      }
      if (node.nodeType !== 1) continue;
      var skip = false;
      for (var key in FIND_SKIP) {
        if (node.hasAttribute && node.hasAttribute(key)) {
          skip = true;
          break;
        }
      }
      // The transcript keeps a screen-reader copy of every prompt (a visually
      // hidden heading that repeats "You said: …"). Counting it makes two
      // matches point at the same characters.
      if (!skip && readerOnly(node)) skip = true;
      if (!skip) findTextNodes(node, out);
    }
  }

  // A hit counts only if it can be put in front of the reader. Everything we
  // own that hides text (collapsed tool rows, the earlier-conversation block,
  // folded code) opens on demand, so it stays; a container we cannot open does
  // not, or the counter promises hits that are not there when you get to them.
  function openable(node) {
    if (!node || node.nodeType !== 1) return false;
    if (node.getAttribute && node.getAttribute(TOOL_ATTR) === "0") return true;
    if (node.hasAttribute && node.hasAttribute("data-command-shut")) return true;
    if (node.hasAttribute && node.hasAttribute(HIST_ATTR)) return true;
    if (node.tagName === "DETAILS" && node.open === false) return true;
    if (node.className && String(node.className).indexOf("cc-folded") >= 0) return true;
    if (node.getAttribute && node.getAttribute(SUMMARY_ATTR) === "0") return true;
    return false;
  }

  function unreachable(node, root) {
    var api = window.getComputedStyle;
    var outermostHidden = -1;
    var openAt = -1;
    var i = 0;
    for (var n = node && node.nodeType === 3 ? node.parentNode : node; n && n !== root; n = n.parentNode, i++) {
      if (!n || n.nodeType !== 1) continue;
      if (openAt < 0 && openable(n)) openAt = i;
      if (typeof api !== "function") continue;
      var cs = null;
      try {
        cs = api.call(window, n);
      } catch (e) {
        cs = null;
      }
      if (cs && cs.display === "none") outermostHidden = i;
    }
    if (outermostHidden < 0) return false;
    if (openAt < 0) return true;
    // Hidden deeper than the box we can open is restored by opening it.
    return outermostHidden >= openAt;
  }

  function findMatches(root, query) {
    var out = [];
    var text = String(query || "");
    if (!root || !text) return out;
    var nodes = [];
    findTextNodes(root, nodes);
    var needle = text.toLowerCase();
    for (var i = 0; i < nodes.length && out.length < FIND_MAX; i++) {
      var hay = String(nodes[i].nodeValue || "").toLowerCase();
      if (hay.indexOf(needle) < 0) continue;
      if (unreachable(nodes[i], root)) continue;
      var at = 0;
      var hit;
      while ((hit = hay.indexOf(needle, at)) >= 0) {
        out.push({ node: nodes[i], start: hit, end: hit + text.length });
        at = hit + Math.max(1, text.length);
        if (out.length >= FIND_MAX) break;
      }
    }
    return out;
  }

  function findRange(match) {
    if (!match || !document.createRange) return null;
    try {
      var range = document.createRange();
      range.setStart(match.node, match.start);
      range.setEnd(match.node, match.end);
      return range;
    } catch (e) {
      return null;
    }
  }

  function paintFind() {
    var api = window.CSS;
    if (!api || !api.highlights || typeof Highlight !== "function") return false;
    var all = new Highlight();
    var current = null;
    for (var i = 0; i < FIND.matches.length; i++) {
      var range = findRange(FIND.matches[i]);
      if (!range) continue;
      if (i === FIND.index) current = range;
      else all.add(range);
    }
    api.highlights.set("ccf-find", all);
    if (current) {
      var only = new Highlight();
      only.add(current);
      api.highlights.set("ccf-find-current", only);
    } else {
      api.highlights.delete("ccf-find-current");
    }
    return true;
  }

  function clearFindPaint() {
    var api = window.CSS;
    if (!api || !api.highlights) return;
    api.highlights.delete("ccf-find");
    api.highlights.delete("ccf-find-current");
  }

  function rowOf(node) {
    var el = node && node.nodeType === 3 ? node.parentNode : node;
    try {
      return el && el.closest ? el.closest("[data-transcript-message]") : null;
    } catch (e) {
      return null;
    }
  }

  function updateFindCount() {
    if (!FIND.count) return;
    var total = FIND.matches.length;
    var older = olderMatches().length;
    var text = total ? FIND.index + 1 + "/" + total : "0/0";
    if (total && !older) {
      // Two hits in one message look like the same place on screen; say so
      // rather than letting the arrow seem broken. Only when there is nothing
      // else to say: the bar is a single line and the close button must stay
      // inside the window.
      var row = rowOf(FIND.matches[FIND.index].node);
      var here = 0;
      if (row) {
        for (var i = 0; i < total; i++) if (rowOf(FIND.matches[i].node) === row) here++;
      }
      if (here > 1) text += " · " + here + " here";
    }
    if (older) text += " · " + older + " older";
    FIND.count.textContent = text;
    FIND.count.title = text;
    paintOlder(total);
    placeFind(messagesBox());
  }

  // A hit can sit inside something the reader has collapsed — a tool row body,
  // a folded code block, a closed <details> (the official thinking block) or
  // an official "Show more" — where the text is in the DOM but not rendered,
  // so scrolling to it shows nothing. Open those boxes before measuring.
  function expandToolRowAt(root) {
    if (!root || !root.querySelector) return false;
    var summary = root.querySelector("[class*='toolSummary_']");
    var body = toolBodyOf(summary);
    if (!body) return false;
    setToolOpen(root, summary, toolSignature(summary, body), true);
    syncHostFold(root, true);
    return true;
  }

  // A hit inside a host-folded Bash record may sit in a row we already
  // consider open (our state survived a re-render) while the host's own
  // command fold is shut; walking up to the row finds its control.
  function expandHostFold(node) {
    var el = node && node.nodeType === 3 ? node.parentNode : node;
    for (var n = el, depth = 0; n && depth < 12; n = n.parentNode, depth++) {
      if (!n.querySelectorAll) continue;
      var ctl = hostFoldControl(n);
      if (!ctl) continue;
      if (!n.querySelector || !n.querySelector("[class*='toolSummary_']")) continue;
      syncHostFold(n, true);
      return true;
    }
    return false;
  }

  function expandFoldedCode(node) {
    var wrap = null;
    try {
      wrap = node && node.closest ? node.closest(".cc-foldable.cc-folded") : null;
    } catch (e) {
      wrap = null;
    }
    if (!wrap) return false;
    var kids = wrap.children || [];
    for (var i = 0; i < kids.length; i++) {
      var cls = String(kids[i].className || "");
      if (cls.indexOf("cc-codelabel") < 0) continue;
      // The fold handler lives in the polish bundle; clicking its header is
      // the one coupling-free way to reach it.
      if (typeof kids[i].click === "function") kids[i].click();
      else if (kids[i].dispatchEvent && typeof Event === "function") {
        kids[i].dispatchEvent(new Event("click", { bubbles: true }));
      }
      return true;
    }
    return false;
  }

  function expandShowMore(node) {
    var row = null;
    try {
      row = node && node.closest ? node.closest("[data-transcript-message]") : null;
    } catch (e) {
      row = null;
    }
    var button = row && row.querySelector ? row.querySelector('[class*="expandButton"]') : null;
    if (!button) return false;
    if (typeof button.click === "function") button.click();
    else if (button.dispatchEvent && typeof Event === "function") {
      button.dispatchEvent(new Event("click", { bubbles: true }));
    }
    return true;
  }

  function expandAround(node) {
    var el = node && node.nodeType === 3 ? node.parentNode : node;
    if (!el) return;
    var details = null;
    try {
      details = el.closest ? el.closest("details") : null;
    } catch (e) {
      details = null;
    }
    if (details && !details.open) details.open = true;
    var root = null;
    try {
      root = el.closest ? el.closest("[" + TOOL_ATTR + "='0']") : null;
    } catch (e) {
      root = null;
    }
    if (root) expandToolRowAt(root);
    expandHostFold(el);
    expandFoldedCode(el);
    var hist = null;
    try {
      hist = el.closest ? el.closest("[" + HIST_ATTR + "]") : null;
    } catch (e) {
      hist = null;
    }
    if (hist && typeof hist.ccfOpen === "function") hist.ccfOpen(true);
    var summary = null;
    try {
      summary = el.closest ? el.closest("[" + SUMMARY_ATTR + "]") : null;
    } catch (e) {
      summary = null;
    }
    if (summary && typeof summary.ccfOpen === "function") summary.ccfOpen(true);
  }

  function hasBox(range) {
    if (!range) return false;
    if (typeof range.getClientRects !== "function") return true;
    return range.getClientRects().length > 0;
  }

  // The earlier-conversation block and long tool output scroll inside
  // themselves, so the outer transcript can be positioned perfectly and the
  // line still be out of view.
  function scrollInner(match, range, box) {
    var el = match.node && match.node.nodeType === 3 ? match.node.parentNode : match.node;
    for (var a = el; a && a !== box; a = a.parentNode) {
      if (!a.getBoundingClientRect || !a.clientHeight) continue;
      if (a.scrollHeight <= a.clientHeight + 4) continue;
      var ar = a.getBoundingClientRect();
      var rr = range.getBoundingClientRect();
      if (!ar || !rr) continue;
      if (rr.top >= ar.top + 4 && rr.bottom <= ar.top + a.clientHeight - 4) continue;
      a.scrollTop += rr.top - ar.top - Math.max(24, a.clientHeight / 3);
      range = findRange(match) || range;
    }
    return range;
  }

  // Returns false when the hit cannot be put on screen at all, so callers can
  // move on instead of stopping on a highlight nobody can see.
  function revealMatch() {
    var match = FIND.matches[FIND.index];
    var box = messagesBox();
    if (!match || !box || !box.getBoundingClientRect) return false;
    expandAround(match.node);
    var range = findRange(match);
    if (!range || !range.getBoundingClientRect) return false;
    // Anything still unrendered after that (an official Show more, say) gets
    // one generic attempt before giving up on the scroll.
    if (!hasBox(range)) {
      if (!expandShowMore(match.node)) return false;
      range = findRange(match);
      if (!hasBox(range)) return false;
    }
    range = scrollInner(match, range, box);
    var r = range.getBoundingClientRect();
    var br = box.getBoundingClientRect();
    if (!r || !br) return false;
    var height = box.clientHeight || br.height || 0;
    // Park the line a third of the way down rather than only when it is off
    // screen: two hits in one message are both "visible", and without the
    // nudge stepping between them looks like nothing happened.
    var band = br.top + Math.max(24, height / 3);
    if (Math.abs(r.top - band) < 16) return true;
    box.scrollTop += r.top - band;
    return true;
  }

  // Step until something can actually be shown; a hit that cannot be revealed
  // is not a place to stop.
  function stepTo(step) {
    var total = FIND.matches.length;
    if (!total) return false;
    for (var k = 0; k < total; k++) {
      FIND.index = (FIND.index + step + total) % total;
      if (revealMatch()) return true;
    }
    return false;
  }

  function gotoMatch(step) {
    if (!FIND.matches.length) return;
    stepTo(step);
    paintFind();
    updateFindCount();
  }

  function sameSpot(a, b) {
    return !!a && !!b && a.node === b.node && a.start === b.start;
  }

  // The transcript grows while the bar is open, so the search re-runs behind
  // the reader's back. A re-run must not lose the match they stepped to: the
  // same text node and offset wins, otherwise the ordinal is kept.
  function historyMatches() {
    var h = FIND.history;
    if (!h || h.q !== FIND.query) return [];
    return h.matches || [];
  }

  // Matches that sit above the loaded window: the only ones a click can
  // actually bring into view.
  function olderMatches() {
    var page = Number(window.__ccHistPage) || 1;
    return historyMatches().filter(function (m) { return (Number(m.page) || 1) > page; });
  }

  function paintOlder(painted) {
    var older = olderMatches().length;
    var all = historyMatches().length;
    var btn = FIND.older;
    // Nothing painted and nothing above the window means the query only lives
    // in rows the DOM cannot reach; the button is still the way there.
    var offer = older > 0 || (all > 0 && !painted);
    if (btn) {
      btn.style.display = offer ? "" : "none";
      btn.textContent = offer ? (older > 0 ? "⤒" + older : "⤒") : "⤒";
      btn.title = older > 0
        ? "Load " + older + " earlier match" + (older === 1 ? "" : "es")
        : "Load the page holding this match";
    }
    if (FIND.count && offer && !older) FIND.count.textContent += " · in history";
  }

  // The find bar can only see what is painted. Ask the host what the rest of
  // the transcript holds, and let one click load the page that has it.
  function askHistory(query) {
    var q = String(query || "").trim();
    FIND.history = null;
    if (q.length < 3 || typeof window.__ccHistFind !== "function") return;
    if (!FIND.historyCache) FIND.historyCache = Object.create(null);
    if (FIND.historyCache[q]) {
      FIND.history = FIND.historyCache[q];
      return;
    }
    if (FIND.historyBusy === q) return;
    FIND.historyBusy = q;
    var pending;
    try {
      pending = window.__ccHistFind(q);
    } catch (e) {
      FIND.historyBusy = null;
      return;
    }
    if (!pending || typeof pending.then !== "function") {
      FIND.historyBusy = null;
      return;
    }
    pending.then(
      function (res) {
        FIND.historyBusy = null;
        var hit = { q: q, matches: (res && res.matches) || [] };
        FIND.historyCache[q] = hit;
        if (FIND.query !== q) return;
        FIND.history = hit;
        updateFindCount();
      },
      function () {
        FIND.historyBusy = null;
      },
    );
  }

  function gotoOlderMatch() {
    var matches = olderMatches();
    if (!matches.length) matches = historyMatches();
    if (!matches.length) return;
    var page = Number(matches[0].page) || 1;
    var have = Number(window.__ccHistPage) || 1;
    if (page <= have) {
      // Already on that page: the rows are here, they just did not match as
      // text the find bar can read. Re-run it once the view has settled.
      setTimeout(function () {
        if (FIND.open && FIND.query) runFind(FIND.query, true);
      }, 80);
      return;
    }
    window.__ccHistPage = page;
    window.__ccHistMore = true;
    var pending = earlierLoad(window.__ccSession);
    if (!pending || typeof pending.then !== "function") return;
    pending.then(function () {
      setTimeout(function () {
        if (FIND.open && FIND.query) runFind(FIND.query, true);
      }, 80);
    });
  }

  function runFind(query, reveal) {
    var box = messagesBox();
    var keep = FIND.matches[FIND.index];
    var text = String(query || "");
    var changed = text !== FIND.query;
    FIND.query = text;
    FIND.matches = findMatches(box, text);
    var index = -1;
    if (FIND.matches.length) {
      index = 0;
      if (!changed && keep) {
        var carried = -1;
        for (var i = 0; i < FIND.matches.length; i++) {
          if (sameSpot(FIND.matches[i], keep)) {
            carried = i;
            break;
          }
        }
        if (carried >= 0) index = carried;
        else if (FIND.index >= 0 && FIND.index < FIND.matches.length) index = FIND.index;
      }
    }
    FIND.index = index;
    if (reveal !== false && FIND.matches.length && !revealMatch()) {
      // The hit at the cursor cannot be shown; the next one can.
      stepTo(1);
    }
    paintFind();
    updateFindCount();
    askHistory(text);
  }

  function scheduleFind() {
    if (!FIND.open) return;
    if (FIND.timer) clearTimeout(FIND.timer);
    FIND.timer = setTimeout(function () {
      FIND.timer = 0;
      if (!FIND.open || FIND.composing) return;
      var value = FIND.input ? FIND.input.value : "";
      // Only a new query moves the viewport; a refresh of the same one leaves
      // the reader where they stepped to.
      runFind(value, String(value || "") !== FIND.query);
    }, 120);
  }

  function placeFind(box) {
    var bar = FIND.bar;
    if (!bar || !box || !box.getBoundingClientRect) return;
    var r = box.getBoundingClientRect();
    if (!r || !r.height) return;
    var width = bar.offsetWidth || 250;
    var room = Math.max(120, r.width - 20);
    bar.style.maxWidth = room + "px";
    var left = Math.round(r.left + r.width - Math.min(width, room) - 10);
    bar.style.top = Math.round(r.top + 8) + "px";
    bar.style.left = Math.max(r.left + 8, left) + "px";
  }

  function openFind() {
    if (!document || !document.body) return;
    findStyles();
    if (!FIND.bar || FIND.bar.parentNode !== document.body) {
      var bar = el("div");
      bar.setAttribute("data-ccf-find", "1");
      bar.setAttribute("role", "search");
      var input = el("input");
      input.setAttribute("type", "text");
      input.setAttribute("placeholder", "Find in conversation");
      input.setAttribute("aria-label", "Find in conversation");
      var count = el("span");
      count.className = "ccf-find-count";
      var prev = el("button");
      prev.textContent = "↑";
      prev.title = "Previous match";
      var next = el("button");
      next.textContent = "↓";
      next.title = "Next match";
      var older = el("button");
      older.textContent = "⤒";
      older.title = "Search unloaded history";
      older.setAttribute("data-ccf-older", "1");
      older.style.display = "none";
      var close = el("button");
      close.textContent = "×";
      close.title = "Close find";
      input.addEventListener("input", scheduleFind);
      // An IME owns the keystrokes until it commits. Swallowing Enter left the
      // pinyin (with its `'` separators) in the box and searched for that, so
      // a Chinese query found nothing and the bar looked broken.
      input.addEventListener("compositionstart", function () {
        FIND.composing = true;
      });
      input.addEventListener("compositionend", function () {
        FIND.composing = false;
        scheduleFind();
      });
      input.addEventListener("keydown", function (ev) {
        if (!ev) return;
        if (ev.isComposing || ev.keyCode === 229) return;
        if (ev.key === "Enter") {
          if (ev.preventDefault) ev.preventDefault();
          // With nothing painted, Enter is the reader asking "then where is it".
          if (!FIND.matches.length && historyMatches().length) gotoOlderMatch();
          else gotoMatch(ev.shiftKey ? -1 : 1);
        } else if (ev.key === "Escape") {
          if (ev.preventDefault) ev.preventDefault();
          if (ev.stopPropagation) ev.stopPropagation();
          closeFind();
        }
      });
      prev.addEventListener("click", function () { gotoMatch(-1); });
      next.addEventListener("click", function () { gotoMatch(1); });
      close.addEventListener("click", closeFind);
      bar.appendChild(input);
      bar.appendChild(count);
      bar.appendChild(prev);
      bar.appendChild(next);
      bar.appendChild(older);
      bar.appendChild(close);
      older.addEventListener("click", gotoOlderMatch);
      document.body.appendChild(bar);
      FIND.bar = bar;
      FIND.input = input;
      FIND.count = count;
      FIND.older = older;
    }
    FIND.open = true;
    FIND.bar.setAttribute("data-ccf-on", "1");
    var box = messagesBox();
    if (box) placeFind(box);
    try {
      FIND.input.focus();
      if (FIND.input.select) FIND.input.select();
    } catch (e) {
      /* ignore */
    }
    if (FIND.input.value) runFind(FIND.input.value);
    else {
      FIND.matches = [];
      FIND.index = -1;
      updateFindCount();
      clearFindPaint();
    }
  }

  function closeFind() {
    FIND.open = false;
    if (FIND.timer) {
      clearTimeout(FIND.timer);
      FIND.timer = 0;
    }
    FIND.matches = [];
    FIND.index = -1;
    clearFindPaint();
    if (FIND.bar) FIND.bar.setAttribute("data-ccf-on", "0");
    var box = composerBox();
    if (box) {
      try {
        box.focus();
      } catch (e) {
        /* ignore */
      }
    }
  }

  function onFindKey(ev) {
    if (!ev || typeof ev.key !== "string") return;
    var mod = ev.metaKey || ev.ctrlKey;
    if (mod && !ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === "f") {
      if (ev.preventDefault) ev.preventDefault();
      if (ev.stopPropagation) ev.stopPropagation();
      openFind();
      return;
    }
    if (ev.key === "Escape" && FIND.open) {
      if (ev.preventDefault) ev.preventDefault();
      closeFind();
    }
  }

  window.__ccfFind = { open: openFind, close: closeFind, run: runFind, state: FIND, summaries: syncSummaryRows };
  window.__ccfBubbles = { sync: syncUserBubbles, state: BUBBLE };
  window.__ccfCards = {
    poll: pollCards,
    mount: mountPayloadCard,
    scan: scan,
    fetch: fetchToolTimes,
    annotate: annotateToolTimes,
    state: CARDS,
    times: TIMES,
    // Run-summary internals, for tests: the held segments, their settle clock,
    // and the merge itself.
    hold: {
      list: function () { return HELD; },
      reset: function () { HELD = []; HELD_AT = 0; BUSY_AT = 0; },
      at: function (h, b) { if (h !== undefined) HELD_AT = h; if (b !== undefined) BUSY_AT = b; },
      flush: flushHeld,
      settle: SETTLE_MS,
    },
  };

  function start() {
    if (!document || !document.body) return;
    scan(document);

    if (typeof MutationObserver === "function") {
      var mo = new MutationObserver(function (mutations) {
        for (var i = 0; i < mutations.length; i++) {
          var added = mutations[i].addedNodes;
          for (var j = 0; j < added.length; j++) {
            var n = added[j];
            if (n.nodeType !== 1) continue;
            if (n.classList && n.classList.contains(LANG_CLASS)) {
              upgradeOne(n);
            } else if (n.querySelector) {
              scan(n);
            }
          }
        }
        // Collapse freshly mounted tool rows before the browser paints them.
        // The interval below already did this, but up to 1.5 s later — the row
        // appeared expanded, then shrank when the pass reached it, which is
        // what made the transcript jump on open and while scrolling. The
        // callback runs before paint, so the collapsed shape is the first one
        // the row is ever seen in.
        syncToolRows();
        // Only worth recounting while the reader is away from the bottom.
        if (PILL.armed) syncPill();
        syncRewindMenu();
        syncSummaryRows();
        syncUserBubbles();
        if (FIND.open) scheduleFind();
      });
      mo.observe(document.body, { childList: true, subtree: true });
    }

    // Safety net for partial-fence finalization and virtualised re-renders.
    setInterval(function () {
      scan(document);
      pollCards();
      fetchToolTimes();
      syncToolRows();
      if (TIMES.cache) annotateToolTimes();
      syncSummaryRows();
      syncUserBubbles();
      syncChannel();
      // React can drop the block while re-rendering the transcript.
      if (HIST.data && !document.querySelector("[" + HIST_ATTR + "]")) mountHistory();
      mountEarlier();
      syncRail();
      syncPill();
      syncRewindMenu();
      // The transcript grows under an open find; keep the hits and the count
      // in step with it.
      if (FIND.open) scheduleFind();
    }, 1500);

    if (typeof window.addEventListener === "function") {
      window.addEventListener("resize", function () {
        var box = messagesBox();
        if (box) placeRail(box);
        syncPill();
        if (FIND.open && box) placeFind(box);
      });
    }

    // Capture phase: the composer and the transcript both see keydown, and
    // ⌘F should open the find bar before either of them acts on it.
    if (typeof document.addEventListener === "function") {
      document.addEventListener("keydown", onFindKey, true);
    }

    requestHistory();
    mountEarlier();
    pollCards();
    fetchToolTimes();
    syncToolRows();
    syncSummaryRows();
    syncUserBubbles();
    syncRail();
    syncPill();
    syncRewindMenu();
    restoreDraft();
    // Only a real page has rAF; the node test harnesses do not schedule it.
    if (typeof requestAnimationFrame === "function") setTimeout(probeOpen, 400);
  }

  // Injected at bundle evaluation, not on DOMContentLoaded: the sheet has to
  // be in place before the app's first paint, or the transcript shows the
  // official bubble for a frame and then reflows.
  bubbleStyles();

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
/*cc-changed-files-card-end*/

