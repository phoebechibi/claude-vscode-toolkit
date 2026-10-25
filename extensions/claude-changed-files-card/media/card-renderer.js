/*cc-changed-files-card-start*/
/**
 * Changed-files card renderer for the Claude Code chat webview (local patch,
 * managed by the "Claude Changed Files Card" VS Code extension).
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
  var STATUS_COLORS = {
    added: "var(--app-diff-addition-foreground,#2ea043)",
    modified: "var(--app-claude-orange,var(--app-accent-color,#d29922))",
    written: "var(--app-accent-color,#2f81f7)",
    deleted: "var(--app-diff-deletion-foreground,#cf222e)",
    renamed: "var(--app-accent-color,#2f81f7)",
    copied: "var(--app-accent-color,#2f81f7)",
    conflict: "var(--app-error-foreground,#cf222e)",
  };

  var SVG_NS = "http://www.w3.org/2000/svg";

  function el(tag, style) {
    var node = document.createElement(tag);
    if (style) {
      for (var k in style) node.style[k] = style[k];
    }
    return node;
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
  // Theme text colors, not the editor's diff backgrounds: gitDecoration is
  // tuned per theme for legibility on any background.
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

  function dot(color) {
    return el("span", {
      display: "inline-block",
      width: "7px",
      height: "7px",
      borderRadius: "50%",
      marginRight: "9px",
      flex: "0 0 auto",
      background: color,
    });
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
      if (typeof f.abs === "string") {
        rows.push({ abs: f.abs, rel: f.rel || f.abs, status: f.status, exists: f.exists });
      } else if (typeof f.p === "string") {
        var abs = typeof f.a === "string"
          ? f.a
          : (payload.cwd ? String(payload.cwd).replace(/\/$/, "") + "/" + f.p : f.p);
        rows.push({ abs: abs, rel: f.p, status: f.s, exists: f.e });
      }
    }
    return { rows: rows, total: typeof payload.more === "number" ? payload.more : rows.length };
  }

  function buildCard(payload) {
    var norm = normalize(payload);
    var files = norm.rows;
    var total = norm.total;

    var card = el("div", {
      border: "1px solid var(--app-list-border-color,var(--app-input-border,rgba(128,128,128,.28)))",
      borderRadius: "8px",
      margin: "8px 0 4px",
      maxWidth: "100%",
      boxSizing: "border-box",
      overflow: "hidden",
      background: "var(--app-badge-background,transparent)",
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
    files.forEach(function (f) {
      if (!f || typeof f.abs !== "string") return;
      var status = typeof f.status === "string" ? f.status : "modified";
      var label = STATUS_LABELS[status] || status;
      var color = STATUS_COLORS[status] || "var(--app-secondary-foreground,#8b949e)";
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

      row.appendChild(dot(color));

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
      rowStats.push({ abs: f.abs, counts: rowCounts });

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

    // Counts paint in after the card so a slow git call never delays it.
    var absList = [];
    rowStats.forEach(function (r) {
      absList.push(r.abs);
    });
    loadStats(absList, function (stats) {
      var add = 0;
      var del = 0;
      for (var i = 0; i < rowStats.length; i++) {
        var st = stats[rowStats[i].abs];
        if (!st) continue;
        rowStats[i].counts.show(st[0] || 0, st[1] || 0);
        add += st[0] || 0;
        del += st[1] || 0;
      }
      headCounts.show(add, del);
    });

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

    var card = buildCard(payload);
    if (pre.parentNode) pre.parentNode.insertBefore(card, pre.nextSibling);
    pre.style.display = "none";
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
      });
      mo.observe(document.body, { childList: true, subtree: true });
    }

    // Safety net for partial-fence finalization and virtualised re-renders.
    setInterval(function () {
      scan(document);
    }, 1500);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
/*cc-changed-files-card-end*/
