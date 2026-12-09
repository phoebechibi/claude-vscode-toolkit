/**
 * Session manager tweaks for the Claude Code VS Code webview (local patch).
 *
 * ## The one rule (three crashes taught it)
 *
 * React 18 renders this panel's children as arrays it reconciles by index.
 * Every attempt to help it by touching its subtree has crashed the panel:
 *
 *   inserting a node we made between its children → "Cannot read properties
 *   of undefined (reading 'key')";
 *   moving its buttons elsewhere                  → "Failed to execute
 *   'insertBefore' on 'Node': … is not a child of this node";
 *   moving its rows elsewhere                     → "Failed to execute
 *   'removeChild' on 'Node': … is not a child of this node".
 *
 * So this script NEVER inserts into, removes from, or moves anything inside
 * React's subtree. Everything is done with:
 *
 *   - attributes set on rows React rendered (attributes are not children);
 *   - CSS pseudo-elements, which are not DOM nodes at all;
 *   - ONE wrapper of our own appended after React's last child, positioned
 *     with inline `order` (React never reconciles a trailing node it did not
 *     render);
 *   - clicking the host's own unmoved buttons to run their real handlers;
 *   - attributes + CSS `order`/`position:sticky` on the host's own section
 *     rows: the Account & usage header becomes a bar pinned to the panel
 *     floor, its expanded body floats above it, and the Session manager
 *     header is hidden (annotatePanel below).
 *
 * Date grouping in particular is pure CSS: the first row of each bucket is
 * switched to `flex-direction:column`, which turns its `::before` into a
 * block-level child that occupies its own line above the row's content.
 * Nothing is inserted, so there is nothing for React to trip over.
 */
(function () {
  "use strict";

  var FLAG = "__ccSessionTweaks";
  var TAG = "data-stw";

  // Host CSS-module class PREFIXES only — hashed suffixes change per build.
  var SESSION_ITEM = '[class*="sessionItem_"]';
  var SESSION_TIME = '[class*="sessionTime_"]';
  var HEADER_ROW = '[class*="headerRow_"]';
  var SESSIONS_BODY = '[class*="sessionsBody_"]';
  var SEARCH_ROW_ACTIONS = '[class*="searchRowActions_"]';
  var SEARCH_TOGGLE = '[class*="searchToggleButton_"]';
  var SEARCH_INPUT = '[class*="searchInput_"]';
  var STATUS_FILTER_BUTTON = '[class*="statusFilterMenuButton_"]';
  var GROUP_HEADER = '[class*="groupHeader_"]';
  // The host's own per-group wrapper around the header and its rows (and the
  // `[data-folder]` box the ungrouped and archived rows sit in). Every row
  // used to be a direct child of the list; newer builds wrap each user group,
  // so the visual `order` below would only sort inside one group.
  var GROUP_SECTION = '[class*="groupSection_"]';
  var FOLDER = "[data-folder]";
  // The panel's own section chrome, above the session list.
  var SECTION_HEADER = '[class*="sectionHeader_"]';
  var SECTION_LABEL = '[class*="sectionLabel_"]';
  var SECTION_TOGGLE = '[class*="sectionToggle_"]';
  var USAGE_BODY = '[class*="accountUsageBody_"]';
  var STATUS_DOT = "[data-status-dot]";
  // New group lives in the host's searchRowTail, not searchRowActions, so the
  // lookup has to span the whole search row.
  var HOST_ACTIONS = '[class*="searchRow_"] button';

  var STRIP_ATTR = "data-stw-strip";
  var MIRROR_ATTR = "data-stw-mirror";

  function inScope(): boolean {
    return window.IS_SESSION_LIST_ONLY === true;
  }

  /**
   * Claude Code's second renderer. The host serves the same bundle for both
   * looks and marks the new one on the body (`data-look="new"`); its class
   * names are the same module prefixes, only with another hash suffix.
   *
   * The new look rearranges the panel around the list: no `headerRow_`, no
   * "Session manager" section header, no `sectionLabel_` rows, an Account
   * footer element instead of a section header, and rows that already reserve
   * their own status-dot column. Every rule below that hides a host control or
   * draws our own gutter is therefore old-look-only, and the strip attaches to
   * the sessions body instead of a header row that no longer exists.
   */
  function isNewLook(): boolean {
    return !!document.body && document.body.getAttribute("data-look") === "new";
  }

  if (window[FLAG]) return;
  window[FLAG] = true;

  // --------------------------------------------------------------- settings --

  var options = {
    searchButton: true,
    modeSwitcher: true,
    inactiveIndicator: true,
    separatePanelBackgrounds: true,
    defaultMode: "timeline" as "timeline" | "group",
  };

  var baked = (window as unknown as { __ccStweaksOpts?: unknown }).__ccStweaksOpts;
  if (baked && typeof baked === "object") {
    var b = baked as Record<string, unknown>;
    if (typeof b.searchButton === "boolean") options.searchButton = b.searchButton;
    if (typeof b.modeSwitcher === "boolean") options.modeSwitcher = b.modeSwitcher;
    if (typeof b.inactiveIndicator === "boolean") {
      options.inactiveIndicator = b.inactiveIndicator;
    }
    if (typeof b.separatePanelBackgrounds === "boolean") {
      options.separatePanelBackgrounds = b.separatePanelBackgrounds;
    }
    // "project" is the pre-rename id for Timeline mode.
    if (b.defaultMode === "group") options.defaultMode = "group";
    else if (b.defaultMode === "timeline" || b.defaultMode === "project") {
      options.defaultMode = "timeline";
    }
  }

  var mode: "timeline" | "group" = options.defaultMode;

  // Names of host sections (user groups and "Archived sessions") WE expanded
  // on entering Timeline, so switching back to Group can restore their
  // collapsed state. A collapsed section's rows are not in the DOM at all, and
  // Timeline hides the headers that would expand them — without this, every
  // session inside a collapsed group silently vanishes in Timeline mode.
  var expandedByUs: Record<string, true> = Object.create(null);
  var EXPAND_PREFIX = "Expand ";
  var COLLAPSE_PREFIX = "Collapse ";

  function setMode(next: "timeline" | "group"): void {
    if (mode === next) return;
    mode = next;
    if (document.body) document.body.setAttribute(TAG + "-mode", mode);
    refreshSegButtons();
    annotateRows();
    if (mode === "group") restoreCollapsedSections();
  }

  /**
   * Timeline shows every session regardless of the host's group structure, so
   * any section the host has collapsed (its rows are absent from the DOM) must
   * be expanded. The headers are display:none in Timeline, but a programmatic
   * .click() still fires the host's React toggle.
   *
   * Two collapse signals, because the newer look stopped writing titles:
   *   - `title="Expand …"` names the group (the classic look), so the same
   *     group can be collapsed again on the way back to Group;
   *   - `aria-expanded="false"` is the structural state every build so far
   *     publishes. Its key is the header's position in the whole list (a
   *     header has no siblings of its own in the newer look — it sits alone
   *     in its group box — so a sibling index would be the same for every
   *     group). The name is tried first, and only where it is unique.
   */
  function expandCollapsedSections(): void {
    if (mode !== "timeline") return;
    var headers = document.querySelectorAll(GROUP_HEADER);
    for (var i = 0; i < headers.length; i++) {
      var el = headers[i];
      // Already expanded: the sync pass that revealed its rows comes straight
      // back here, and the 1.5s interval may land on a header whose state
      // React has not rewritten yet. Clicking it again would re-collapse it.
      if (el.getAttribute("aria-expanded") === "true") continue;
      var title = el.getAttribute("title") || "";
      if (title.indexOf(EXPAND_PREFIX) === 0) {
        expandedByUs[title.slice(EXPAND_PREFIX.length)] = true;
        (el as HTMLElement).click();
        continue;
      }
      // A header that publishes neither signal is a build this rescue does not
      // understand; clicking it on a guess could fold a group whose rows the
      // list needs. Leave it out instead.
      if (el.getAttribute("aria-expanded") !== "false") continue;
      var name = headerText(el);
      expandedByUs[
        name && countNamed(headers, name) === 1 ? name : "section-" + i
      ] = true;
      (el as HTMLElement).click();
    }
  }

  /**
   * The header's own visible name: text-bearing leaf children only, with the
   * session count (the group's last child) dropped. A group named `2` would
   * otherwise be remembered as `22`. The name is an identity, not display
   * copy, so a wrong guess only costs a section that stays folded.
   */
  function headerText(el: Element): string {
    var name = "";
    var kids = (el as HTMLElement).children;
    for (var i = 0; i < kids.length; i++) {
      var child = kids[i];
      if (i === kids.length - 1 && child.children.length === 0) continue;
      if (child.children.length > 0) continue;
      name += child.textContent || "";
    }
    return name.trim();
  }

  function countNamed(headers: NodeListOf<Element>, name: string): number {
    var n = 0;
    for (var i = 0; i < headers.length; i++) {
      if (headerText(headers[i]) === name) n++;
    }
    return n;
  }

  /**
   * Click a header that is expanded, so its section folds again. Matched by
   * title first (unambiguous), then by a name no other group shares, then by
   * the position the header held in the whole list.
   */
  function collapseHeader(want: string, key: string): boolean {
    var headers = document.querySelectorAll(GROUP_HEADER);
    var at = -1;
    if (key.indexOf("section-") === 0) {
      at = parseInt(key.slice("section-".length), 10);
      if (isNaN(at)) at = -1;
    }
    var byName: Element | null = null;
    var named = 0;
    for (var i = 0; i < headers.length; i++) {
      var el = headers[i];
      // Only an expanded header folds; clicking a collapsed one would open it.
      if (el.getAttribute("aria-expanded") === "false") continue;
      if ((el.getAttribute("title") || "") === want) {
        (el as HTMLElement).click();
        return true;
      }
      if (at < 0 && headerText(el) === key) {
        byName = el;
        named++;
      }
    }
    if (byName && named === 1) {
      (byName as HTMLElement).click();
      return true;
    }
    if (at >= 0 && at < headers.length) {
      var el2 = headers[at];
      if (el2.getAttribute("aria-expanded") !== "false") {
        (el2 as HTMLElement).click();
        return true;
      }
    }
    return false;
  }

  /** Re-collapse exactly the sections we auto-expanded, after returning to Group. */
  function restoreCollapsedSections(): void {
    var names = Object.keys(expandedByUs);
    for (var i = 0; i < names.length; i++) {
      delete expandedByUs[names[i]];
      collapseHeader(COLLAPSE_PREFIX + names[i], names[i]);
    }
  }

  function refreshSegButtons(): void {
    var all = document.querySelectorAll("[data-stw-segbtn]");
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      var on = el.getAttribute("data-stw-segbtn") === mode;
      el.classList.toggle("is-on", on);
      el.setAttribute("aria-pressed", on ? "true" : "false");
    }
    // Mirrors differ per mode: Group shows the New-group control.
    var strip = document.querySelector("[" + STRIP_ATTR + "]");
    if (strip instanceof HTMLElement) rebuildStrip(strip);
  }

  // ----------------------------------------------------------------- styles --

  function injectStyles(): void {
    var style = document.createElement("style");
    style.setAttribute(TAG, "");
    var css: string[] = [
      // Our own wrapper: a trailing foreign child, ordered into place.
      "[" + TAG + '="strip"]{',
      "display:flex;",
      "flex-direction:column;",
      "width:100%;",
      "min-width:0;",
      "}",
      // Search button, a visual twin of the panel's "New session" row.
      "[" + TAG + '="search"]{',
      "display:flex;",
      "flex:1;",
      "align-items:center;",
      "gap:6px;",
      "box-sizing:border-box;",
      "width:100%;",
      "padding:10px 12px;",
      "border:none;",
      "background:0 0;",
      "color:var(--app-primary-foreground,var(--vscode-foreground,inherit));",
      "font-family:var(--vscode-chat-font-family,inherit);",
      "font-size:var(--vscode-chat-font-size,13px);",
      "font-weight:500;",
      "text-align:left;",
      "cursor:pointer;",
      "}",
      "[" + TAG + '="search"]:hover{',
      "background:var(--app-list-hover-background,var(--vscode-list-hoverBackground,transparent));",
      "}",
      "[" + TAG + '="search"] > svg{width:16px;height:16px;flex:0 0 auto;}',
      // Toolbar row.
      "[" + TAG + '="toolbar"]{',
      "display:flex;",
      "box-sizing:border-box;",
      "width:100%;",
      "min-width:0;",
      "align-items:center;",
      "gap:6px;",
      "padding:4px 8px 6px;",
      "}",
      "[" + TAG + '="seg"]{',
      "display:flex;",
      "flex:0 0 auto;",
      "box-sizing:border-box;",
      "background:var(--app-ghost-button-hover-background,var(--vscode-toolbar-hoverBackground,transparent));",
      "border-radius:6px;",
      "gap:2px;",
      "padding:2px;",
      "}",
      "[" + TAG + '="segbtn"]{',
      "display:flex;",
      "flex:0 0 auto;",
      "align-items:center;",
      "gap:6px;",
      "box-sizing:border-box;",
      "padding:5px 9px;",
      "border:none;",
      "border-radius:4px;",
      "background:0 0;",
      "color:var(--app-secondary-foreground,var(--vscode-descriptionForeground,inherit));",
      "font:inherit;",
      "font-size:.9em;",
      "white-space:nowrap;",
      "cursor:pointer;",
      "}",
      "[" + TAG + '="segbtn"]:hover{color:var(--app-primary-foreground,var(--vscode-foreground,inherit));}',
      "[" + TAG + '="segbtn"].is-on{',
      "background:var(--app-menu-background,var(--vscode-menu-background,#252526));",
      "color:var(--app-primary-foreground,var(--vscode-foreground,inherit));",
      "box-shadow:0 1px 2px #0003;",
      "}",
      "[" + TAG + '="segbtn"] > svg{width:14px;height:14px;flex:0 0 auto;}',
      // Mirrors of the host's own buttons; each forwards its click to the
      // host's real (never moved) button.
      "[" + TAG + '="mirrors"]{display:flex;align-items:center;gap:2px;margin-left:auto;flex:0 0 auto;}',
      "[" + TAG + '="mirror"]{',
      "display:flex;",
      "align-items:center;",
      "justify-content:center;",
      "box-sizing:border-box;",
      "width:28px;",
      "height:28px;",
      "flex:0 0 auto;",
      "border:none;",
      "border-radius:4px;",
      "background:0 0;",
      "color:var(--app-secondary-foreground,var(--vscode-descriptionForeground,inherit));",
      "cursor:pointer;",
      "}",
      "[" + TAG + '="mirror"]:hover{background:var(--app-ghost-button-hover-background,var(--vscode-toolbar-hoverBackground,transparent));}',
      "[" + TAG + '="mirror"].is-on{',
      "background:var(--app-list-active-background,var(--vscode-list-activeBackground,#094771));",
      "color:var(--app-list-active-foreground,inherit);",
      "}",
      "[" + TAG + '="mirror"] > svg{width:16px;height:16px;}',
    ];

    // Hiding a host control is what makes our control a replacement, so every
    // such rule is gated on its feature: with that feature off, the host must
    // keep its own control visible and usable.
    //
    // In the new look most of these controls are not rendered at all (see
    // isNewLook), and the ones that are sit in a different row, so every hiding
    // rule is old-look-only: hiding the host's search there takes away the only
    // search the panel has.
    //
    // The gate must be a COMPOUND on body, `body[data-stw]:not([data-look="new"])`.
    // Written as a descendant — `body[data-stw] :not([data-look="new"]) …` — it
    // still matched in the new look: the attribute lives on body, so every
    // intermediate element (#root, the view) lacks it and satisfies the :not(),
    // and the rule applied anyway. That is how the host's search row stayed
    // parked offscreen and the placeholder dots kept stacking on the new look.
    var oldBody = ':not([data-look="new"])';
    if (options.modeSwitcher) {
      css.push(
        // The host's own action row is superseded by our mirrors. It is moved
        // OFFSCREEN rather than display:none: it must keep real geometry, because
        // the host anchors the status-filter popup to the live
        // getBoundingClientRect() of its filter button (a 0×0 hidden button
        // made the popup fly to the top-left corner).
        //
        // It is hidden with `visibility`, not `opacity`: an opacity<1 ancestor
        // becomes the containing block for a fixed-position descendant in
        // Chromium, which would break the parking trick in parkOver(). A
        // visibility:hidden box still reports a real rect.
        "body[" + TAG + "]" + oldBody + " " + SEARCH_ROW_ACTIONS + "{",
        "position:fixed !important;",
        "left:0 !important;",
        "top:-320px !important;",
        "margin:0 !important;",
        "visibility:hidden !important;",
        "}",
        // The host's own "New group" text button shares searchRowTail with the
        // search toggle. Our icon-only mirror replaces it in Group mode, and it
        // must not appear at all in Timeline, so hide it specifically (targeted
        // by title: the `.newGroupButton_` class is also on the filter/active
        // buttons, which must stay rendered for the filter popup anchor). A
        // hidden button still receives our mirror's programmatic .click().
        'body[' + TAG + "]" + oldBody + ' [class*="searchRowTail_"] button[title="New group"]{',
        "display:none !important;",
        "}",
      );
    }
    if (options.searchButton) {
      css.push(
        // The host's icon-only search toggle is superseded by our Search row.
        // It has no popup, so display:none is fine (programmatic .click() still
        // fires its React handler).
        "body[" + TAG + "]" + oldBody + " " + SEARCH_TOGGLE + "{display:none !important;}",
      );
    }
    if (options.searchButton && options.modeSwitcher) {
      css.push(
        // With the toggle, the host new-group button and the actions gone, the
        // host search row is empty until the search input opens; kill its
        // residual 12px vertical padding so it does not leave a dead band above
        // the strip. Restored automatically while an input is present.
        "body[" + TAG + "]" + oldBody + ' [class*="searchRow_"]:not(:has(' + SEARCH_INPUT + ")){",
        "padding-top:0 !important;padding-bottom:0 !important;row-gap:0 !important;",
        "min-height:0 !important;",
        "}",
      );
    }
    // New look: the host's search row is not a second control row any more.
    // Its action strip (status filter, active-only, the search toggle, the
    // "New group" text) is parked offscreen exactly as in the old look, and
    // our toolbar mirrors those controls beside Group/Timeline, so the
    // filter and the search sit on the SAME line as the mode switch. Parking,
    // not display:none, is deliberate: the host anchors the status-filter
    // popup to the filter button's live rect, and parkOver() moves that
    // (offscreen) button over our mirror before clicking.
    //
    // The active-only toggle is NOT mirrored: the host itself drops that
    // button in this look (it renders "Active · N" inside the Tabs row
    // control instead), so an Active-only mirror here would put back a
    // control the new look deliberately removed.
    //
    // The row itself collapses while the search box is closed: the host only
    // marks it `data-empty` in the dropdown, so on this page its hairline
    // divider and padding would otherwise leave a dead band under the
    // toolbar. Once our Search mirror opens the input, the row carries the
    // field (and the host's divider) again.
    if (options.modeSwitcher) {
      css.push(
        "body[" + TAG + '-kind="sessions"][data-look="new"] ' + SEARCH_ROW_ACTIONS + "{",
        "position:fixed !important;",
        "left:0 !important;",
        "top:-320px !important;",
        "margin:0 !important;",
        "visibility:hidden !important;",
        "}",
        "body[" + TAG + '-kind="sessions"][data-look="new"] [class*="searchRow_"]:not(:has(' + SEARCH_INPUT + ")){",
        "box-shadow:none !important;",
        "border-bottom:none !important;",
        "padding:0 !important;",
        "min-height:0 !important;",
        "}",
      );
    }

    // Session titles in the new look sit one size BELOW the section headers
    // ("Today", "Yesterday", custom groups). Both are lifted from the host's
    // 1em so the list reads bigger, but the header stays a step above the
    // title: header 1em + 2px, title 1em + 1px. The date headers in Timeline
    // are our own labels (`::before` on data-stw-first rows); they already
    // render at 1.08em of the panel size, so they stay above the title too.
    //
    // Spacing grows with the type: the host's new-look row box is
    // `height:max(22px, 1em + 9px)` and `.groupSection_` has `gap:0`; a taller
    // row and a small gap keep the larger titles from stacking flush.
    css.push(
      'body[' + TAG + '-kind="sessions"][data-look="new"] [class*="groupHeader_"]{font-size:calc(1em + 2px);}',
      'body[' + TAG + '-kind="sessions"][data-look="new"] [class*="sessionName_"]{font-size:calc(1em + 1px);}',
      'body[' + TAG + '-kind="sessions"][data-look="new"] [class*="groupSection_"]{gap:3px;}',
      'body[' + TAG + '-kind="sessions"][data-look="new"] [class*="view_"] [class*="sessionItem_"]{' +
        'height:max(26px,1em + 12px) !important;}',
    );

    // New-look placeholder dots: the host reserves a dot column on every row
    // (`padding-left: calc(var(--mark) + 16px)`, +24px inside a group /
    // [data-folder]), but only rows with a host status dot get a circle in it.
    // Draw the same subdued dashed circle the old look gets, at the spot the
    // host would put its own dot. For a plain row the dot column starts
    // `(mark - dot)/2 - 6px` inside the row's 10px left padding; a nested row
    // sits 8px further in. Timeline equalizes that deeper padding (see
    // timelineCss), so its nested rows use the plain offset.
    if (options.inactiveIndicator) {
      var nl = 'body[' + TAG + '-kind="sessions"][data-look="new"] ';
      var nlRow = SESSION_ITEM + "[data-stw-nolight]::after";
      var dotDecls =
        'content:"";position:absolute;top:50%;margin-top:calc(var(--dot)/-2);' +
        "width:var(--dot);height:var(--dot);box-sizing:border-box;" +
        "border:1px dashed var(--app-secondary-foreground,var(--vscode-descriptionForeground,#999));" +
        "border-radius:50%;background:transparent;opacity:.35;pointer-events:none;";
      var nlTimeline =
        ':is(body[' + TAG + '-mode="timeline"][data-look="new"],' +
        'body[data-look="new"]:has([data-stw-segbtn="timeline"].is-on)) ';
      css.push(
        nl + nlRow + "{left:calc(10px + (var(--mark) - var(--dot))/2);" + dotDecls + "}",
        nl + GROUP_SECTION + ">" + nlRow + "," + nl + FOLDER + ">" + nlRow +
          "{left:calc(18px + (var(--mark) - var(--dot))/2);}",
        nlTimeline + GROUP_SECTION + ">" + nlRow + "," + nlTimeline + FOLDER + ">" + nlRow +
          "{left:calc(10px + (var(--mark) - var(--dot))/2);}",
      );
    }

    if (options.inactiveIndicator) {
      css.push(
        // --- Group mode: hollow dashed gutter dot on rows with no status light.
        // Same 8px box as a real dot so titles line up, but unmistakably not a
        // state. Hung off the row's own `span.sessionName`, which is a normal
        // inline-flex child where a ::before with padding-left is reliable.
        //
        // Old look only: the new look gives every row its own dot column
        // (`padding-left: calc(var(--mark) + 16px)` / `+ 24px` for ungrouped
        // rows), so a second 16px placeholder stacks on top of that column and
        // pushes the titles apart by row kind — the host draws the dot itself.
        "body[" + TAG + '-mode="group"]' + oldBody + " " + SESSION_ITEM +
          "[data-stw-nolight] [class*=\"sessionName_\"]{",
        "position:relative;",
        "padding-left:16px;",
        "}",
        "body[" + TAG + '-mode="group"]' + oldBody + " " + SESSION_ITEM +
          "[data-stw-nolight] [class*=\"sessionName_\"]::before{",
        'content:"";',
        "position:absolute;",
        "left:0;",
        "top:50%;",
        "width:8px;height:8px;",
        "box-sizing:border-box;",
        "margin-top:-4px;",
        "border:1px dashed var(--app-secondary-foreground,var(--vscode-descriptionForeground,#999));",
        "border-radius:50%;",
        "background:transparent;",
        "opacity:.35;",
        "pointer-events:none;",
        "}",
      );
    }
    // Separate panel backgrounds. The webview paints itself with the app's own
    // --app-primary-background, which :root defines as sideBar.background for
    // EVERY page — so a theme could not colour the conversation sidebar and
    // the session list differently (and VS Code has no secondarySideBar
    // color id the auxiliary bar could follow instead). Remap that one custom
    // property on the session-list page only. Deliberately narrow: no
    // --vscode-* variable is touched, and everything that paints with the
    // property — the root container, the list, dialogs and overlays, the
    // pinned usage bar — follows together instead of being repainted
    // piecemeal. The chat page carries data-stw-kind="chat", which this
    // selector cannot match, so nothing changes there.
    if (options.separatePanelBackgrounds) {
      css.push(
        'body[' + TAG + '-kind="sessions"]{',
        // Fall back to the old surface if a future webview stops publishing
        // panel.background, i.e. degrade to the previous behaviour.
        "--app-primary-background:var(--vscode-panel-background," +
          "var(--vscode-sideBar-background));",
        "}",
      );
    }
    css.push(panelCss());
    css.push(timelineCss());
    style.textContent = css.join("");
    (document.head || document.documentElement).appendChild(style);
  }

  /**
   * The pinned Account & usage bar and the hidden Session manager header.
   *
   * Every rule is keyed on attributes annotatePanel() sets after finding the
   * host's section rows by their label text, so a host update that renames or
   * restructures them degrades to the untouched panel instead of a broken
   * one: without the attributes nothing here matches.
   *
   * The bar is the host's own first section row, reordered to the bottom of
   * the scrolling root (`order` + `position:sticky`). The host's own
   * `flex:1 0 auto` on the sessions body keeps the bar on the floor while the
   * list is shorter than the panel; once the list overflows, sticky pins the
   * bar to the scrollport's bottom edge.
   */
  function panelCss(): string {
    var barBorder =
      "1px solid var(--app-primary-border-color,var(--vscode-panel-border,transparent))";
    var barBg =
      "var(--app-primary-background,var(--vscode-sideBar-background,#252526))";
    var r: string[] = [
      // The scroll container has no position of its own; it must become the
      // overlay's containing block.
      "[" + TAG + '-panel]{position:relative;}',
      // Sessions body first, the usage bar last: with both in flow, the bar
      // is the panel's bottom edge.
      "[" + TAG + "-panel] > [class*=\"sessionsBody_\"]{order:1;}",
      "[" + TAG + "-panel] [" + TAG + "-usage-bar]{",
      "order:3;",
      "flex-shrink:0;",
      "position:sticky;",
      "bottom:0;",
      "z-index:20;",
      "background:" + barBg + " !important;",
      // The host strips the border from :first-child — this header row is
      // still the DOM's first child even though order moves it last.
      "border-top:" + barBorder + " !important;",
      "}",
      // Bottom-anchored disclosure: collapsed points up, expanded down. The
      // expanded chevron carries both classes, so the later rule wins.
      "[" + TAG + "-panel] [" + TAG + "-usage-bar] [class*=\"sectionChevron_\"]{" +
        "transform:rotate(-90deg);}",
      "[" + TAG + "-panel] [" + TAG + "-usage-bar] [class*=\"sectionChevronExpanded_\"]{" +
        "transform:rotate(90deg);}",
      // The expanded usage body floats UP from the bar as an overlay: out of
      // flow, so opening it never pushes the session list down. Height comes
      // from the content, capped inside the panel. The background is OURS,
      // not the host's: the body's own container class paints nothing in the
      // panel (its padding is the only declaration), so an overlay without a
      // background showed the session list straight through it.
      //
      // position:FIXED, not absolute: the panel root is the list's scroll
      // container, and an absolute box anchored to it scrolls away with the
      // content — the overlay used to ride the list instead of staying put.
      // Fixed anchors to the webview viewport, which is exactly the panel
      // here (the root is the page's top component filling it), and matches
      // the coordinate space the host itself uses for its filter popup. The
      // established ancestor-opacity hazard applies to parkOver() already
      // and is accepted there.
      //
      // The bottom edge sits ON the bar (bottom = the bar's measured height,
      // no extra gap), with squared-off bottom corners and no bottom border,
      // so the card reads as growing out of the bar rather than hovering
      // above it.
      "[" + TAG + "-panel] [" + TAG + "-usage-body]{",
      "position:fixed;",
      "left:6px;",
      "right:6px;",
      "top:auto;",
      "bottom:var(--stw-usage-bar,27px);",
      "height:auto;",
      "max-height:calc(100vh - var(--stw-usage-bar,27px) - 12px);",
      "z-index:30;",
      "background:" + barBg + " !important;",
      "border-radius:8px 8px 0 0;",
      "border:" + barBorder + ";",
      "border-bottom:none;",
      "box-shadow:0 8px 24px #0003,0 2px 6px #0002;",
      "overflow-y:auto;",
      // Scrolling inside the overlay must not chain into the list beneath.
      "overscroll-behavior:contain;",
      "}",
      // While the card is open it IS the bar's top edge, so the bar's own
      // rule yields: its border stays (same 1px box, height cannot flicker
      // between open and closed) but paints transparent along the seam. The
      // card is the header row's next sibling whenever the host renders the
      // expanded body at all.
      "[" + TAG + "-panel] [" + TAG + "-usage-bar]:has(+ [" + TAG + "-usage-body]){" +
        "border-top-color:transparent;}",
      // The "Session manager" caption above the list is gone; annotatePanel
      // re-opens a collapsed list through the header's own toggle, which is
      // the list's only remaining control.
      "[" + TAG + "-panel] [" + TAG + "-sm-header]{display:none !important;}",
    ];
    return r.join("");
  }

  /**
   * Timeline mode CSS, built in code because each bucket label needs its own
   * rule.
   *
   * Why the date label is the ROW's ::before placed at bottom:100% (entirely
   * ABOVE the row's box) rather than a pseudo-element inside the name span:
   *
   *  - The row keeps its native height (28px) and align-items:center, so the
   *    real status light and the title never drift apart. The label lives in
   *    a margin-top gutter reserved on the first row of every bucket.
   *  - It is out of flow, so it cannot fuse with the title the way an
   *    in-flow pseudo-element on a flex <button> did.
   *  - The text is a FIXED literal per `data-stw-bucket` value, not
   *    `content:attr(...)`, which proved unreliable inside the host's
   *    webview in earlier builds.
   *
   * The mode is matched two ways: the body attribute we set, OR a :has()
   * check on the visibly-selected segmented button, so the layout tracks the
   * actual UI state even if the body attribute is ever missing.
   */
  function timelineCss(): string {
    var muted =
      "var(--app-secondary-foreground,var(--vscode-descriptionForeground,inherit))";
    var dotBorder =
      "1px dashed var(--app-secondary-foreground,var(--vscode-descriptionForeground,#999))";
    // Matches when Timeline is active, even without the body attribute.
    var scope =
      ':is(body[' + TAG + '-mode="timeline"],body:has([data-stw-segbtn="timeline"].is-on)) ';
    // The look gate, compounded onto the body match above (see injectStyles):
    // the attribute must be read on <body> itself, not on any descendant, or
    // the :not() passes for every intermediate element and the rule applies
    // in the new look too.
    var oldScope =
      ':is(body[' + TAG + '-mode="timeline"]:not([data-look="new"]),' +
      'body:not([data-look="new"]):has([data-stw-segbtn="timeline"].is-on)) ';
    var nameSel = '[class*="sessionName_"]';
    var r: string[] = [];

    // Gutter above the first row of every bucket. Geometry, bottom to top:
    //   8px gap between the label and its first session, then the 22px label.
    // Between two buckets we add another 14px above the label (44px total);
    // the very first bucket (data-stw-lead) has no previous group to separate
    // from, so it only reserves what the label + the gap below it need (30px),
    // keeping "Today" tight under the toolbar instead of floating in empty
    // space.
    r.push(
      scope + SESSION_ITEM + "[data-stw-first]{position:relative;margin-top:44px;}"
    );
    r.push(
      scope + SESSION_ITEM + "[data-stw-first][data-stw-lead]{margin-top:30px;}"
    );

    // The host indents a row by 28px only when a group header precedes it
    // (`.groupHeader~.sessionItem`), so its title lines up under the group's
    // name. The old look hides those headers in Timeline but leaves them in
    // the DOM, so the sibling rule keeps applying: every grouped row floats
    // 28px right of the list edge with nothing at its left, while a row inside
    // a `[data-folder]` box (no header sibling) keeps the plain 8px edge — the
    // two kinds disagree, and the whole column reads as pushed right. Cancel
    // exactly that rule here; the date label is the heading now.
    //
    // The new look does not need it: its own rules give every row its dot
    // column by wrapper kind (`calc(var(--mark) + 24px)` inside a group
    // section or `[data-folder]`), consistently with or without a header
    // sibling. Forcing 8px there would drag the title under the dot.
    r.push(
      oldScope + GROUP_HEADER + "~" + SESSION_ITEM +
        "{padding-left:8px !important;}"
    );

    // New look: the host indents rows inside a group section or a
    // `[data-folder]` box one step deeper (`calc(var(--mark) + 24px)`) than a
    // plain row (`calc(var(--mark) + 16px)`) to show the group hierarchy under
    // its header. Timeline hides those headers, so the deeper step has nothing
    // to explain and only makes grouped rows sit 8px right of the ungrouped
    // ones — the column reads crooked. Give every row the plain row indent
    // while Timeline is on; Group mode keeps the host's hierarchy untouched.
    var newScope =
      ':is(body[' + TAG + '-mode="timeline"][data-look="new"],' +
      'body[data-look="new"]:has([data-stw-segbtn="timeline"].is-on)) ';
    r.push(
      newScope + GROUP_SECTION + ">" + SESSION_ITEM +
        "," + newScope + FOLDER + ">" + SESSION_ITEM +
        '{padding-left:calc(var(--mark) + 16px) !important;}'
    );

    // Label box, lifted 8px off its first row for the requested breathing
    // room (bottom:calc(100% + 8px)). It aligns to the row's 8px content
    // edge, matching the host's own group headers — a section label is not a
    // session title, so it must not inherit the title's status-light indent.
    // content is filled per bucket below.
    r.push(
      scope + SESSION_ITEM + "[data-stw-first]::before{" +
        "position:absolute;left:8px;right:8px;bottom:calc(100% + 8px);height:22px;" +
        "display:flex;align-items:center;box-sizing:border-box;" +
        "color:" + muted + ";font-size:1.08em;font-weight:600;letter-spacing:.01em;" +
        "white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" +
        "pointer-events:none;}"
    );

    // Fixed literal text per bucket (deliberately not content:attr()).
    for (var bi = 0; bi < BUCKETS.length; bi++) {
      r.push(
        scope + SESSION_ITEM + '[data-stw-first][data-stw-bucket="' + BUCKETS[bi] + '"]::before{' +
          'content:"' + BUCKETS[bi] + '";}'
      );
    }

    // Placeholder gutter dot for rows with no real status light. padding-left
    // on the name span reserves the same 16px lead-in a real light + gap take.
    // Off with the inactiveIndicator setting, together with the row attribute
    // that selects these rules. Old look only — the new look's rows already
    // reserve their own dot column, so this second lead-in would stack on it.
    if (options.inactiveIndicator) {
      r.push(
        oldScope + SESSION_ITEM + "[data-stw-nolight] " + nameSel +
          "{position:relative;padding-left:16px;}"
      );
      r.push(
        oldScope + SESSION_ITEM + "[data-stw-nolight] " + nameSel + "::after{" +
          'content:"";position:absolute;left:0;top:50%;width:8px;height:8px;' +
          "box-sizing:border-box;margin-top:-4px;border:" + dotBorder + ";" +
          "border-radius:50%;background:transparent;opacity:.35;pointer-events:none;}"
      );
    }

    // The host's user-group headers group by something other than date.
    r.push(scope + GROUP_HEADER + "{display:none !important;}");
    return r.join("");
  }

  // ------------------------------------------------------------------ icons --

  function svg(paths: string[], filled: boolean): SVGElement {
    var el = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    el.setAttribute("viewBox", "0 0 16 16");
    el.setAttribute("aria-hidden", "true");
    if (filled) el.setAttribute("fill", "currentColor");
    else {
      el.setAttribute("fill", "none");
      el.setAttribute("stroke", "currentColor");
      el.setAttribute("stroke-width", "1.4");
      el.setAttribute("stroke-linecap", "round");
    }
    for (var i = 0; i < paths.length; i++) {
      var p = document.createElementNS("http://www.w3.org/2000/svg", "path");
      p.setAttribute("d", paths[i]);
      el.appendChild(p);
    }
    return el;
  }

  function searchIcon(): SVGElement {
    return svg(
      [
        "M9.965 11.026a5 5 0 1 1 1.06-1.06l2.755 2.754a.75.75 0 1 1-1.06 1.06l-2.755-2.754zM10.5 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0z",
      ],
      true,
    );
  }

  function folderIcon(): SVGElement {
    return svg(
      [
        "M1.75 2.5h3.3a.75.75 0 0 1 .6.3l.9 1.2h7.7a.75.75 0 0 1 .75.75v8.5a.75.75 0 0 1-.75.75H1.75a.75.75 0 0 1-.75-.75V3.25a.75.75 0 0 1 .75-.75z",
      ],
      true,
    );
  }

  function hashIcon(): SVGElement {
    return svg(
      ["M6.4 2.6 5 13.4h1.9l1.4-10.8zM2.9 6.1h11v1.8h-11zM2.2 9.9h11V11.7h-11z"],
      true,
    );
  }

  function filterIcon(): SVGElement {
    return svg(["M1.5 2.5h13l-5 6v5l-3 1v-6z"], true);
  }

  function activeIcon(): SVGElement {
    return svg(["M8.6 1.5 3.4 8.2h3.2l-.6 6.3 5.6-7.4H8.2z"], true);
  }

  function newGroupIcon(): SVGElement {
    return svg(
      [
        "M1.75 2.5h3.3a.75.75 0 0 1 .6.3l.9 1.2h7.7a.75.75 0 0 1 .75.75v8.5a.75.75 0 0 1-.75.75H1.75a.75.75 0 0 1-.75-.75V3.25a.75.75 0 0 1 .75-.75z",
        "M7 7.2h2v1.7h1.7v2H9v1.7H7v-1.7H5.3v-2H7z",
      ],
      true,
    );
  }

  // ------------------------------------------------------------ date buckets --

  /** Approximate age of a session, parsed from the host's relative label. */
  function minutesAgo(text: string): number {
    var t = (text || "").trim().toLowerCase();
    if (!t || t === "now") return 0;
    var m = t.match(/^(\d+)\s*(mo|y|[mhd])$/);
    if (!m) return 0;
    var n = parseInt(m[1], 10);
    switch (m[2]) {
      case "m":
        return n;
      case "h":
        return n * 60;
      case "d":
        return n * 1440;
      case "mo":
        return n * 43200;
      default:
        return n * 525600;
    }
  }

  function startOfDay(ts: number): number {
    var d = new Date(ts);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  /**
   * Calendar-day difference, not a 24h count. A session labelled "10h" at
   * 09:00 really belongs to YESTERDAY (23:00 the night before), while the same
   * "10h" at 20:00 belongs to Today — a plain hours→days division cannot tell
   * those apart, which is why the label used to be wrong around the day
   * boundary. Subtracting the age from the wall clock and comparing the two
   * local calendar days does.
   */
  function calendarDaysAgo(minutes: number): number {
    var now = Date.now();
    var then = now - minutes * 60000;
    return Math.round((startOfDay(now) - startOfDay(then)) / 86400000);
  }

  // Display order, newest first. Index doubles as the flex `order` used to
  // merge sessions from every host group into one global timeline.
  var BUCKETS = [
    "Today",
    "Yesterday",
    "3 days ago",
    "Last week",
    "This month",
    "Last month",
    "Older",
  ];

  function bucketFor(days: number): string {
    if (days <= 0) return "Today";
    if (days === 1) return "Yesterday";
    if (days <= 3) return "3 days ago";
    if (days <= 7) return "Last week";
    if (days <= 30) return "This month";
    if (days <= 60) return "Last month";
    return "Older";
  }

  // ------------------------------------------------------- row annotations --

  /**
   * Attribute + CSS-order only: no DOM node is ever created, removed or
   * physically moved.
   *
   * Timeline mode must present ONE global date timeline even though the host
   * renders sessions grouped by the user's own groups, so the same date label
   * would otherwise repeat once per host group. Rows are sorted with the CSS
   * `order` property: a purely visual reorder that leaves the DOM tree (and
   * thus React's insertBefore/removeChild bookkeeping) exactly where it was —
   * this is the safe alternative to physically moving rows, which crashed the
   * panel. Equal order values fall back to DOM order, preserving each
   * session's sequence within a bucket.
   *
   * `order` only sorts rows that share a parent, so the host's own group
   * wrapper must be taken out of the layout first: newer builds wrap each
   * user group (`div.groupSection_`) and the ungrouped/archived rows
   * (`div[data-folder]`), where the old build wrapped nothing (React
   * fragments) and every row was a direct child of the list. `display:contents`
   * on the wrapper removes its box while keeping its children — and the
   * wrapper itself — where they are, so the rows become flex items of the
   * list, which is what the global date merge sorts. Nothing is inserted,
   * removed or moved, so the React rule at the top of this file still holds.
   * The wrappers are restored to `display:""` when leaving Timeline.
   *
   * Within a bucket rows are ordered strictly newest-first (bucket index ×
   * 100000 + age in minutes, inverted). A shared per-bucket `order` would let
   * rows fall back to DOM order, so a NEW session — which the host appends —
   * would sit below older Today entries instead of rising to the top. The
   * 100000 stride keeps buckets far apart; ages are capped so a row can never
   * spill into the next bucket's range (100000/1440 ≈ 69 days of headroom).
   *
   * The date label is the row's own ::before in a gutter above it, so each
   * bucket label is placed on exactly one row — the newest row of that bucket,
   * which is also the first one visually. `data-stw-lead` marks the newest
   * bucket present, for the tighter top gutter under the toolbar.
   */
  var BUCKET_STRIDE = 100000;

  /**
   * Flatten the host's group wrappers (Timeline) or give them their box back
   * (Group). Wrappers found under the list but NOT annotated last time are
   * swept too, so a build that one day drops the class prefix cannot leave an
   * already-flattened element behind with no way to restore it.
   */
  var flattened: HTMLElement[] = [];

  function flattenSections(): void {
    var wrappers: HTMLElement[] = [];
    var found = document.querySelectorAll(GROUP_SECTION);
    for (var i = 0; i < found.length; i++) {
      wrappers.push(found[i] as HTMLElement);
    }
    var folders = document.querySelectorAll(FOLDER);
    for (var j = 0; j < folders.length; j++) {
      wrappers.push(folders[j] as HTMLElement);
    }
    for (var f = 0; f < flattened.length; f++) {
      if (wrappers.indexOf(flattened[f]) === -1) wrappers.push(flattened[f]);
    }
    flattened = mode === "timeline" ? wrappers : [];
    for (var w = 0; w < wrappers.length; w++) {
      if (mode === "timeline") wrappers[w].style.display = "contents";
      else wrappers[w].style.display = "";
    }
  }

  function annotateRows(): void {
    // Before the rows are read: a group wrapper that still owns a box would
    // stop the rows it holds from joining the one global order below.
    flattenSections();

    var all = document.querySelectorAll(SESSION_ITEM);
    var rows: { el: HTMLElement; bucket: string; age: number }[] = [];

    for (var i = 0; i < all.length; i++) {
      var row = all[i] as HTMLElement;
      var lit = row.querySelector(":scope > " + STATUS_DOT) !== null;
      // Without the indicator no rule matches the attribute, so leave it off
      // entirely rather than carrying a dead marker on every row.
      if (!options.inactiveIndicator || lit) row.removeAttribute("data-stw-nolight");
      else row.setAttribute("data-stw-nolight", "");

      var time = row.querySelector(SESSION_TIME);
      var age = minutesAgo(time ? time.textContent || "" : "");
      var bucket = bucketFor(calendarDaysAgo(age));
      row.setAttribute("data-stw-bucket", bucket);
      row.setAttribute("data-stw-age", String(age));

      if (mode !== "timeline") {
        // Restore the host's own group ordering; labels are host headers.
        row.style.order = "";
        row.removeAttribute("data-stw-first");
        row.removeAttribute("data-stw-lead");
      } else {
        rows.push({ el: row, bucket: bucket, age: age });
      }
    }

    if (mode !== "timeline") return;

    // Newest first: lower `order` renders earlier. Compute the rank within the
    // whole bucket set first, then let ties keep DOM order.
    var ordered = rows.slice().sort(function (a, b) {
      var d = BUCKETS.indexOf(a.bucket) - BUCKETS.indexOf(b.bucket);
      if (d !== 0) return d;
      return a.age - b.age;
    });

    var seen: Record<string, boolean> = Object.create(null);
    for (var k = 0; k < ordered.length; k++) {
      var it = ordered[k];
      var bi = BUCKETS.indexOf(it.bucket);
      // Cap the age term so it can never reach the next bucket's stride.
      it.el.style.order = String(
        bi * BUCKET_STRIDE + Math.min(it.age, BUCKET_STRIDE - 1),
      );
      if (!seen[it.bucket]) {
        seen[it.bucket] = true;
        it.el.setAttribute("data-stw-first", "");
        // The very first row overall is the lead (tight gutter under the bar).
        if (k === 0) it.el.setAttribute("data-stw-lead", "");
        else it.el.removeAttribute("data-stw-lead");
      } else {
        it.el.removeAttribute("data-stw-first");
        it.el.removeAttribute("data-stw-lead");
      }
    }
  }

  // ------------------------------------------------------------- the strip --

  /** Click the host's own unmoved button, identified by class prefix. */
  function clickHost(selector: string): boolean {
    var el = document.querySelector(selector);
    if (el instanceof HTMLElement) {
      el.click();
      return true;
    }
    return false;
  }

  function hostByTitle(re: RegExp): HTMLElement | null {
    var all = document.querySelectorAll(HOST_ACTIONS);
    for (var i = 0; i < all.length; i++) {
      var el = all[i] as HTMLElement;
      if (re.test(el.getAttribute("title") || "")) return el;
    }
    return null;
  }

  /**
   * The status-filter popup is positioned by the host from the live
   * getBoundingClientRect() of its own filter button. Move that (offscreen)
   * button exactly over our visible mirror before clicking it, so the popup
   * anchors under our icon instead of the top-left corner. Fixed coords are
   * viewport-relative, matching what getBoundingClientRect returns.
   */
  function parkOver(host: HTMLElement, anchor: HTMLElement): void {
    var r = anchor.getBoundingClientRect();
    host.style.setProperty("position", "fixed", "important");
    host.style.setProperty("left", r.left + "px", "important");
    host.style.setProperty("top", r.top + "px", "important");
    host.style.setProperty("width", r.width + "px", "important");
    host.style.setProperty("height", r.height + "px", "important");
    host.style.setProperty("margin", "0", "important");
  }

  function mirror(
    label: string,
    icon: SVGElement,
    act: (self: HTMLButtonElement) => void,
  ): HTMLButtonElement {
    var btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute(TAG, "mirror");
    btn.setAttribute(MIRROR_ATTR, label);
    btn.title = label;
    btn.setAttribute("aria-label", label);
    btn.appendChild(icon);
    btn.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      act(btn);
    });
    return btn;
  }

  /**
   * Active-only and New group have no popup, so a hidden host button still
   * receives the mirror's programmatic .click() directly. (Neither is
   * mirrored in the new look: the host itself drops both there.)
   *
   * The status filter is different: the host anchors its popup to the live
   * getBoundingClientRect() of the button. In the old look the host's action
   * row was parked offscreen and parkOver() moved the button over the mirror
   * before clicking. In the new look the row is parked the same way, and the
   * button is queried inside it — parkOver runs on whichever element the
   * class prefix finds first.
   */
  function buildMirrors(bar: HTMLElement): void {
    var wrap = document.createElement("div");
    wrap.setAttribute(TAG, "mirrors");
    // The new look's toolbar is the only control row (its host search row is
    // parked, see injectStyles), so the search toggle is mirrored here too.
    // In this look the host keeps exactly these two controls: status filter
    // and search. Active-only and New group were taken out by the new look
    // itself (see the Tabs row control and the host's own render condition
    // `!Pt`), so they are NOT mirrored — adding them would undo the redesign.
    if (isNewLook()) {
      wrap.appendChild(
        mirror("Search sessions", searchIcon(), function () {
          if (clickHost(SEARCH_TOGGLE)) return;
          var input = document.querySelector(SEARCH_INPUT) as HTMLInputElement | null;
          if (input) input.focus();
        }),
      );
    }
    wrap.appendChild(
      mirror("Filter by status", filterIcon(), function (self) {
        var host = document.querySelector(STATUS_FILTER_BUTTON);
        if (host instanceof HTMLElement) {
          parkOver(host, self);
          host.click();
        }
      }),
    );
    if (isNewLook()) {
      bar.appendChild(wrap);
      return;
    }
    wrap.appendChild(
      mirror("Active only", activeIcon(), function () {
        clickHost('[class*="activeFilterToggle_"]');
      }),
    );
    // New group is a Group-mode control. The host only renders it once session
    // groups have loaded, so the mirror is built regardless and simply
    // forwards the click; if the host has not rendered its button yet the
    // click is a no-op rather than an error.
    if (mode === "group") {
      wrap.appendChild(
        mirror("New group", newGroupIcon(), function () {
          var el = hostByTitle(/new group/i);
          if (el) el.click();
        }),
      );
    }
    bar.appendChild(wrap);
  }

  function buildSegButton(
    id: "timeline" | "group",
    label: string,
    icon: SVGElement,
  ): HTMLButtonElement {
    var btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute(TAG, "segbtn");
    btn.setAttribute("data-stw-segbtn", id);
    if (mode === id) btn.classList.add("is-on");
    btn.setAttribute("aria-pressed", mode === id ? "true" : "false");
    btn.title = label;
    btn.appendChild(icon);
    var text = document.createElement("span");
    text.textContent = label;
    btn.appendChild(text);
    btn.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      setMode(id);
    });
    return btn;
  }

  /**
   * Rebuild the strip. Safe by construction: `strip` and everything inside it
   * is ours, and it is a trailing child of React's container, so clearing it
   * touches nothing React owns.
   */
  function rebuildStrip(strip: HTMLElement): void {
    strip.textContent = "";

    // The new look keeps the host's own search row (toggle, filter, active
    // only) visible, so a Search button of ours would be a second search
    // entry point beside the host's; this look gets the mode switch only.
    if (options.searchButton && !isNewLook()) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute(TAG, "search");
      btn.title = "Search sessions";
      btn.setAttribute("aria-label", "Search sessions");
      btn.appendChild(searchIcon());
      var label = document.createElement("span");
      label.textContent = "Search";
      btn.appendChild(label);
      btn.addEventListener("click", function (e) {
        e.preventDefault();
        e.stopPropagation();
        // Delegate entirely to the host: click its own toggle and let it render
        // and focus its real input. We keep no state of our own, so there is
        // nothing to get out of sync — our button stays put and the host owns
        // the whole search interaction from here.
        if (!clickHost(SEARCH_TOGGLE)) {
          var input = document.querySelector(SEARCH_INPUT) as HTMLInputElement | null;
          if (input) input.focus();
        }
      });
      strip.appendChild(btn);
    }

    if (options.modeSwitcher) {
      var bar = document.createElement("div");
      bar.setAttribute(TAG, "toolbar");
      var seg = document.createElement("div");
      seg.setAttribute(TAG, "seg");
      seg.setAttribute("role", "group");
      seg.setAttribute("aria-label", "Session grouping");
      seg.appendChild(buildSegButton("group", "Group", hashIcon()));
      seg.appendChild(buildSegButton("timeline", "Timeline", folderIcon()));
      bar.appendChild(seg);
      buildMirrors(bar);
      strip.appendChild(bar);
    }
  }

  function positionStrip(strip: HTMLElement): void {
    strip.style.order = "1";
    var body = strip.parentElement;
    if (!body) return;
    var children = body.children;
    for (var i = 0; i < children.length; i++) {
      var el = children[i] as HTMLElement;
      if (el === strip) continue;
      // Old look: header row, strip, then the list. New look: no header row,
      // and the list must stay below the strip.
      el.style.order = el.matches(HEADER_ROW) ? "0" : "2";
    }
  }

  function syncStrip(): void {
    // The new look renders no header row at all, so the sessions body itself
    // is the container there. The old look still keys off the header row: the
    // chat page can carry a sessionsBody_ that is not the panel's own.
    var body: HTMLElement | null = null;
    if (isNewLook()) {
      var sessionsBody = document.querySelector(SESSIONS_BODY);
      if (sessionsBody instanceof HTMLElement) body = sessionsBody;
    } else {
      var header = document.querySelector(HEADER_ROW);
      var parent = header ? header.closest(SESSIONS_BODY) : null;
      if (!(parent instanceof HTMLElement)) parent = document.querySelector(SESSIONS_BODY);
      if (parent instanceof HTMLElement) body = parent;
    }
    if (!body) return;
    var strip = body.querySelector("[" + STRIP_ATTR + "]");
    if (!(strip instanceof HTMLElement)) {
      strip = document.createElement("div");
      strip.setAttribute(TAG, "strip");
      strip.setAttribute(STRIP_ATTR, "");
      // Appended after React's LAST child: React never reconciles it.
      body.appendChild(strip);
    }
    rebuildStrip(strip);
    positionStrip(strip);
  }

  // ------------------------------------------- pinned usage bar, hidden header --

  // The host's own section labels, matched lowercased and trimmed. These are
  // visible UI copy: the panel's engagement contract, like the CSS-module
  // prefixes are for the rows.
  var USAGE_LABEL = "account & usage";
  var SESSIONS_LABEL = "session manager";

  /** The section header whose visible label is exactly `label`. */
  function sectionHeaderByLabel(label: string): HTMLElement | null {
    var labels = document.querySelectorAll(SECTION_LABEL);
    for (var i = 0; i < labels.length; i++) {
      var el = labels[i] as HTMLElement;
      if ((el.textContent || "").trim().toLowerCase() !== label) continue;
      var header = el.closest(SECTION_HEADER);
      if (header instanceof HTMLElement) return header;
    }
    return null;
  }

  /**
   * The host opens the panel with three sections: "Account & usage" (a header
   * row plus, when expanded, a usage body), the "Session manager" header and
   * the sessions body. Restyled with attributes + CSS only (panelCss):
   *
   *   - the usage header row becomes a bar pinned to the panel floor;
   *   - its expanded body is taken out of flow and floats up from the bar, so
   *     opening usage never pushes the session list down;
   *   - the "Session manager" header is hidden. Its collapse toggle is the
   *     list's only on/off control, so a list the host had collapsed is
   *     expanded once through that same toggle — hiding the header must not
   *     make the list unreachable.
   *
   * The two behaviors engage INDEPENDENTLY, each on its own landmark, because
   * they do not arrive together: right after a reload the usage section
   * renders nothing at all until the auth status and usage meter resolve, so
   * a contract requiring both labels left the header visible and the bar
   * missing until the first interaction stirred the host into loading them.
   * The panel tag (and with it the header hiding and the list re-expand)
   * needs only the sessions body under a `root_` element; the bar needs its
   * own header row. All landmarks are the labels' visible text — host UI
   * copy, stable in the way the extension's other anchors are — and anything
   * else degrades to the untouched panel.
   */
  function annotatePanel(): void {
    var body = document.querySelector(SESSIONS_BODY);
    if (!(body instanceof HTMLElement)) return;
    var root = body.parentElement;
    if (!(root instanceof HTMLElement)) return;
    var cls = typeof root.className === "string" ? root.className : "";
    if (cls.indexOf("root_") === -1) return;

    // The new look already pins its Account footer with `order` on the root
    // (`footer_cdttTw`, order:1) and has no "Session manager"/"Account &
    // usage" section labels at all. Annotating here would reorder the sessions
    // body against that footer and hide a header that does not exist, so the
    // old look's pinned-bar rules stay out of it entirely.
    if (isNewLook()) return;

    root.setAttribute(TAG + "-panel", "");

    // Header hiding and the collapsed-list rescue: engage as soon as the
    // authenticated panel renders, with or without the usage section.
    var sessions = sectionHeaderByLabel(SESSIONS_LABEL);
    if (sessions) {
      sessions.setAttribute(TAG + "-sm-header", "");
      // Re-open a collapsed list through the host's own toggle, which is the
      // only control the hidden header owned.
      if (body.className.indexOf("sessionsBodyCollapsed") !== -1) {
        var toggle = sessions.querySelector(SECTION_TOGGLE);
        if (toggle instanceof HTMLElement) toggle.click();
      }
    }

    // The pinned bar needs the usage header row, which appears when the auth
    // status and usage meter resolve.
    var usage = sectionHeaderByLabel(USAGE_LABEL);
    if (!usage) return;
    usage.setAttribute(TAG + "-usage-bar", "");
    // The overlay anchors above the bar; expose the bar's measured height.
    var h = usage.offsetHeight;
    if (h > 0) root.style.setProperty("--stw-usage-bar", h + "px");

    var usageBody = document.querySelector(USAGE_BODY);
    if (usageBody instanceof HTMLElement) {
      usageBody.setAttribute(TAG + "-usage-body", "");
    }
  }

  // ------------------------------------------------------------- reconcile --

  function sync(): void {
    if (!inScope()) return;
    if (document.body && !document.body.hasAttribute(TAG)) {
      document.body.setAttribute(TAG, "");
    }
    // Expand before annotating: clicking a collapsed host section reveals its
    // rows, the host re-renders, the mutation observer brings us straight
    // back here to annotate the newly present sessions.
    expandCollapsedSections();
    annotatePanel();
    annotateRows();
    if (options.searchButton || options.modeSwitcher) {
      // Only build when absent: rebuilding every pass would drop the search
      // button's hidden state and re-create nodes on every mutation. The
      // container lookup lives in syncStrip(): header row in the old look,
      // the sessions body itself in the new look.
      var container = document.querySelector(HEADER_ROW) ?? document.querySelector(SESSIONS_BODY);
      var body = container ? (container.closest(SESSIONS_BODY) ?? container) : null;
      if (body && !body.querySelector("[" + STRIP_ATTR + "]")) syncStrip();
    }
  }


  var queued = false;
  function schedule(): void {
    if (queued) return;
    queued = true;
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(function () {
        queued = false;
        sync();
      });
    } else {
      setTimeout(function () {
        queued = false;
        sync();
      }, 16);
    }
  }

  function start(): void {
    injectStyles();
    if (document.body) {
      document.body.setAttribute(TAG, "");
      document.body.setAttribute(TAG + "-mode", mode);
      // Which Claude panel this webview hosts, set on every page. The chat
      // page's DOM can carry session-list nodes (sessionsBody_ and friends),
      // so the only reliable marker is the host's own IS_SESSION_LIST_ONLY
      // flag, set by an inline script before this module runs. Named -kind
      // because -panel is taken: annotatePanel tags the panel's root element
      // with data-stw-panel, and the panel-scoped [data-stw-panel] selectors
      // must not start matching <body> too.
      document.body.setAttribute(TAG + "-kind", inScope() ? "sessions" : "chat");
    }
    sync();
    try {
      new MutationObserver(schedule).observe(document.body, {
        childList: true,
        subtree: true,
      });
    } catch {
      /* body not ready yet; the interval below covers it */
    }
    setInterval(sync, 1500);
  }

  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start, { once: true });

})();
