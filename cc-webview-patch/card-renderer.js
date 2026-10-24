/*cc-changed-files-card-start*/
/**
 * Changed-files card renderer for the Claude Code chat webview (local patch).
 *
 * The Stop hook (~/.claude/hooks/changed-files.js) makes the model end a turn
 * with a ```changed-files fence containing JSON:
 *   {"version":1,"files":[{"abs":"...","rel":"...","status":"modified",...}]}
 *
 * This script upgrades every such fence into a native-looking card whose rows
 * open the file through the webview's own open_file RPC (window.__ccFileOpen,
 * installed by a one-line patch next to the RPC class). It is intentionally
 * framework-free: a MutationObserver reconciles the DOM, so React's streaming
 * re-renders (which recreate <pre> nodes) just bring the card back.
 */
(function () {
  "use strict";
  if (window.__ccCfCardInstalled) return;
  window.__ccCfCardInstalled = true;

  var LANG_CLASS = "language-changed-files";
  var CARD_FLAG = "ccCfCard";
  var STATUS_LABELS = {
    added: "新增",
    modified: "修改",
    written: "写入",
    deleted: "删除",
    renamed: "重命名",
    copied: "复制",
    conflict: "冲突",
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

  function el(tag, style) {
    var node = document.createElement(tag);
    if (style) {
      for (var k in style) node.style[k] = style[k];
    }
    return node;
  }

  function fileGlyph() {
    // 14px document-with-lines glyph, inherits header text color.
    var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "14");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("fill", "currentColor");
    svg.innerHTML =
      '<path d="M3 1.5A1.5 1.5 0 0 1 4.5 0H9l4 4v10.5A1.5 1.5 0 0 1 11.5 16h-7A1.5 1.5 0 0 1 3 14.5v-13zM10 1.5V4h2.5L10 1.5zM5.5 7.5a.75.75 0 1 0 0 1.5h5a.75.75 0 0 0 0-1.5h-5zm0 3a.75.75 0 1 0 0 1.5h5a.75.75 0 0 0 0-1.5h-5z"/>';
    return svg;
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

  function openFile(abs) {
    if (typeof window.__ccFileOpen === "function") {
      try {
        window.__ccFileOpen(abs);
      } catch (e) {
        /* ignore: host not reachable (webview torn down) */
      }
    }
  }

  function buildCard(payload) {
    var files = Array.isArray(payload.files) ? payload.files : [];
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

    var header = el("div", {
      display: "flex",
      alignItems: "center",
      gap: "7px",
      padding: "8px 12px",
      fontSize: "12.5px",
      fontWeight: "600",
      color: "var(--app-primary-foreground,var(--vscode-foreground))",
      borderBottom: files.length
        ? "1px solid var(--app-list-border-color,var(--app-input-border,rgba(128,128,128,.2)))"
        : "none",
    });
    header.appendChild(fileGlyph());
    header.appendChild(document.createTextNode("本轮修改文件（" + files.length + "）"));
    card.appendChild(header);

    files.forEach(function (f) {
      if (!f || typeof f.abs !== "string") return;
      var status = typeof f.status === "string" ? f.status : "modified";
      var label = STATUS_LABELS[status] || status;
      var color = STATUS_COLORS[status] || "var(--app-secondary-foreground,#8b949e)";
      var gone = f.exists === false || status === "deleted";

      var row = el("div", {
        display: "flex",
        alignItems: "center",
        padding: "6px 12px",
        fontSize: "12.5px",
        lineHeight: "1.4",
        color: "var(--app-primary-foreground,var(--vscode-foreground))",
        boxSizing: "border-box",
        cursor: gone ? "default" : "pointer",
        opacity: gone ? ".65" : "1",
      });
      row.setAttribute("role", gone ? "status" : "button");
      row.setAttribute("title", gone ? f.abs + "（文件已删除）" : f.abs);

      row.appendChild(dot(color));

      var name = el("span", {
        flex: "1 1 auto",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        fontFamily: "var(--app-monospace-font-family,var(--vscode-editor-font-family,monospace))",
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
          openFile(f.abs);
        });
        row.addEventListener("keydown", function (ev) {
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            openFile(f.abs);
          }
        });
        row.tabIndex = 0;
      }
      card.appendChild(row);
    });

    return card;
  }

  function upgradeOne(codeNode) {
    var pre = codeNode.parentElement;
    if (!pre || pre.tagName !== "PRE") return;

    // Already upgraded for this exact node?
    var existing = pre.nextElementSibling;
    if (existing && existing.dataset && existing.dataset[CARD_FLAG] === "1") {
      if (pre.style.display !== "none") pre.style.display = "none";
      return;
    }

    var payload;
    try {
      payload = JSON.parse(codeNode.textContent || "");
    } catch (e) {
      // Still streaming a partial fence, or not our payload. Leave it visible.
      return;
    }
    if (!payload || payload.version !== 1 || !Array.isArray(payload.files)) return;
    if (!payload.files.every(function (f) { return f && typeof f.abs === "string"; })) return;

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

    // Safety net for partial-fence finalization and virtualised re-renders
    // that the observer can race. Cheap: querySelectorAll over <pre>s only.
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
