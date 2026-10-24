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

  var ICON_FILE =
    "M3 1.5A1.5 1.5 0 0 1 4.5 0H9l4 4v10.5A1.5 1.5 0 0 1 11.5 16h-7A1.5 1.5 0 0 1 3 14.5v-13zM10 1.5V4h2.5L10 1.5zM5.5 7.5a.75.75 0 1 0 0 1.5h5a.75.75 0 0 0 0-1.5h-5zm0 3a.75.75 0 1 0 0 1.5h5a.75.75 0 0 0 0-1.5h-5z";
  var ICON_CHEVRON = "M6 4l4 4-4 4";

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
    header.appendChild(icon(ICON_FILE, 14));
    var title = el("span", { flex: "1 1 auto" });
    title.textContent = "Changed files (" + total + ")";
    header.appendChild(title);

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
    files.forEach(function (f) {
      if (!f || typeof f.abs !== "string") return;
      var status = typeof f.status === "string" ? f.status : "modified";
      var label = STATUS_LABELS[status] || status;
      var color = STATUS_COLORS[status] || "var(--app-secondary-foreground,#8b949e)";
      var gone = f.exists === false || status === "deleted";

      var row = el("div", {
        display: "flex",
        alignItems: "center",
        padding: "6px 12px 6px 33px",
        fontSize: "12.5px",
        lineHeight: "1.4",
        color: "var(--app-primary-foreground,var(--vscode-foreground))",
        boxSizing: "border-box",
        cursor: gone ? "default" : "pointer",
        opacity: gone ? ".65" : "1",
      });
      row.setAttribute("role", gone ? "status" : "button");
      row.setAttribute("title", gone ? f.abs + " (file deleted)" : f.abs);

      row.appendChild(dot(color));

      var name = el("span", {
        flex: "1 1 auto",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        fontFamily:
          "var(--app-monospace-font-family,var(--vscode-editor-font-family,monospace))",
        fontSize: "12px",
      });
      name.textContent = typeof f.rel === "string" && f.rel ? f.rel : f.abs;
      row.appendChild(name);

      var badge = el("span", {
        flex: "0 0 auto",
        marginLeft: "10px",
        fontSize: "11px",
        padding: "1px 7px",
        borderRadius: "10px",
        color: color,
        border: "1px solid " + color,
        opacity: ".85",
      });
      badge.textContent = label;
      row.appendChild(badge);

      if (!gone) {
        row.addEventListener("mouseenter", function () {
          row.style.background = "var(--app-list-hover-background,rgba(128,128,128,.12))";
        });
        row.addEventListener("mouseleave", function () {
          row.style.background = "";
        });
        row.addEventListener("click", function () {
          openFile(f.abs, row);
        });
        row.addEventListener("keydown", function (ev) {
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            openFile(f.abs, row);
          }
        });
        row.tabIndex = 0;
      }
      list.appendChild(row);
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
