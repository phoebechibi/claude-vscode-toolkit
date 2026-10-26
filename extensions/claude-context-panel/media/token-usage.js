/* Claude Context Panel — Token Usage page.
 *
 * The extension host posts `{type:"snapshot", payload}`; this script renders
 * it with DOM APIs and textContent only. No framework, no network.
 *
 * Interaction mirrors the reference page: the daily chart previews a day on
 * hover and pins a detail card on click, and the heatmap explains a cell on
 * hover. Both are reachable from the keyboard.
 */
(function () {
  "use strict";

  var app = document.getElementById("app");
  var api = (function () {
    try {
      if (typeof acquireVsCodeApi === "function") {
        return acquireVsCodeApi();
      }
    } catch (e) {
      /* opened outside a webview */
    }
    return { postMessage: function () {} };
  })();

  api.postMessage({ type: "ready" });

  var state = {
    snapshot: null,
    mode: "total",
    heatMode: "daily",
    selectedDate: null,
    hoverDate: null,
    focusDate: null,
  };

  var SERIES_COUNT = 5;
  var COLORED_MODELS = 4;
  var CHART_W = 1000;
  var CHART_H = 280;
  var CHART_TOP_PAD = 42;
  var SEGMENT_GAP = 1.5;
  var STREAM_DAYS = 90;
  var HEAT_WEEKS = 52;
  var MONTH_LABEL_MIN_WEEKS = 3;

  var ORB_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 17l4-5 4 3 6-8"/><path d="M4 21h16"/></svg>';

  var TOOL_ICONS = {
    skill:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 4 7v10l8 4 8-4V7z"/><path d="M4 7l8 4 8-4"/><path d="M12 11v10"/></svg>',
    plugin:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 4h8v3a2 2 0 1 0 0 4v3H8v-3a2 2 0 1 0 0-4z"/><path d="M8 14H4v6h16v-6h-4"/></svg>',
    tool:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16v12H4z"/><path d="m7 10 2 2-2 2"/><path d="M12 14h4"/></svg>',
  };

  // ---------- formatting ----------

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) {
      node.className = cls;
    }
    if (text !== undefined) {
      node.textContent = text;
    }
    return node;
  }

  function svgEl(tag, attrs) {
    var node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (var key in attrs) {
      if (Object.prototype.hasOwnProperty.call(attrs, key)) {
        node.setAttribute(key, attrs[key]);
      }
    }
    return node;
  }

  function tokenAmount(amount) {
    if (!isFinite(amount) || amount < 0) {
      return { value: "--", unit: "", text: "--" };
    }
    var steps = [
      { factor: 1e3, unit: "k" },
      { factor: 1e6, unit: "M" },
      { factor: 1e9, unit: "B" },
      { factor: 1e12, unit: "T" },
    ];
    if (amount < steps[0].factor) {
      var whole = String(Math.round(amount));
      return { value: whole, unit: "", text: whole };
    }
    var index = steps.length - 1;
    while (index > 0 && amount < steps[index].factor) {
      index--;
    }
    function round(value) {
      return value >= 100 ? Math.round(value) : Math.round(value * 10) / 10;
    }
    var rounded = round(amount / steps[index].factor);
    var next = steps[index + 1];
    if (next && rounded >= 1000) {
      rounded = round(amount / next.factor);
      index++;
    }
    var value = String(rounded);
    var unit = steps[index].unit;
    return { value: value, unit: unit, text: value + unit };
  }

  function fmtExact(amount) {
    return Math.round(amount || 0).toLocaleString("en-US");
  }

  function fmtCost(cost) {
    if (cost === null || cost === undefined || !isFinite(cost)) {
      return "—";
    }
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: cost >= 100 ? 0 : 2,
      maximumFractionDigits: cost >= 100 ? 0 : 2,
    }).format(cost);
  }

  function fmtPercent(ratio) {
    if (!isFinite(ratio)) {
      return "0%";
    }
    return String(Math.round(Math.max(0, Math.min(1, ratio)) * 100)) + "%";
  }

  function fmtShare(part, whole) {
    if (!whole) {
      return "0%";
    }
    var ratio = part / whole;
    return new Intl.NumberFormat("en-US", {
      style: "percent",
      maximumFractionDigits: ratio < 0.1 ? 1 : 0,
    }).format(ratio);
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function parseDateKey(key) {
    var parts = String(key).split("-").map(Number);
    return new Date(parts[0] || 1970, (parts[1] || 1) - 1, parts[2] || 1);
  }

  function dateKeyOf(date) {
    return (
      date.getFullYear() +
      "-" +
      pad2(date.getMonth() + 1) +
      "-" +
      pad2(date.getDate())
    );
  }

  function shortDate(key) {
    return parseDateKey(key).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
    });
  }

  function monthShort(key) {
    return parseDateKey(key).toLocaleDateString("en-US", { month: "short" });
  }

  function dayTitle(key) {
    return parseDateKey(key).toLocaleDateString("en-US", {
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric",
    });
  }

  function addDays(date, days) {
    return new Date(
      date.getFullYear(),
      date.getMonth(),
      date.getDate() + days
    );
  }

  function startOfWeek(date) {
    var day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    day.setDate(day.getDate() - day.getDay());
    return day;
  }

  function weekRange(startKey, endKey) {
    return shortDate(startKey) + " – " + shortDate(endKey);
  }

  function timeLabel(ts) {
    return new Date(ts).toLocaleTimeString("en-US", {
      hour: "numeric",
      minute: "2-digit",
    });
  }

  function amountSpan(amount, cls) {
    var found = tokenAmount(amount);
    var wrap = el("span", cls);
    wrap.appendChild(document.createTextNode(found.value));
    if (found.unit) {
      wrap.appendChild(el("span", "unit", found.unit));
    }
    wrap.title = fmtExact(amount) + " tokens";
    return wrap;
  }

  // ---------- model ranking and daily series ----------

  function seriesColor(series) {
    var slot = Math.max(1, Math.min(SERIES_COUNT, series || SERIES_COUNT));
    return "var(--series-" + slot + ")";
  }

  /**
   * Models by total tokens, with a stable color per model. The four biggest
   * take the four hues in the order they were first seen; everything smaller
   * folds into one gray row so two models never share a hue.
   */
  function buildRanks(models) {
    var active = (models || []).filter(function (model) {
      return model.tokens && model.tokens.total > 0;
    });
    var colored = active.slice(0, COLORED_MODELS);
    var order = colored.slice().sort(function (a, b) {
      return (
        String(a.firstSeen || "9999").localeCompare(String(b.firstSeen || "9999")) ||
        a.id.localeCompare(b.id)
      );
    });
    var slot = {};
    order.forEach(function (model, index) {
      slot[model.id] = index + 1;
    });
    var rows = colored.map(function (model) {
      return {
        id: model.id,
        label: model.label,
        series: slot[model.id],
        tokens: model.tokens.total,
        fresh: model.tokens.fresh,
        costUsd: model.costUsd,
        unpriced: model.unpriced,
        requests: model.requests,
        firstSeen: model.firstSeen,
        folded: 0,
      };
    });

    var tail = active.slice(COLORED_MODELS);
    if (tail.length) {
      var tokens = 0;
      var fresh = 0;
      var requests = 0;
      var cost = 0;
      var priced = false;
      var unpriced = false;
      tail.forEach(function (model) {
        tokens += model.tokens.total;
        fresh += model.tokens.fresh;
        requests += model.requests;
        if (model.unpriced) {
          unpriced = true;
        } else {
          priced = true;
          cost += model.costUsd || 0;
        }
      });
      rows.push({
        id: "__other__",
        label: "Other (" + tail.length + " model" + (tail.length === 1 ? "" : "s") + ")",
        series: SERIES_COUNT,
        tokens: tokens,
        fresh: fresh,
        costUsd: priced ? cost : null,
        unpriced: unpriced,
        requests: requests,
        firstSeen: "",
        folded: tail.length,
      });
    }
    return rows;
  }

  function buildDailySeries(snapshot, ranks, mode, count, todayKey) {
    var byDate = {};
    (snapshot.days || []).forEach(function (day) {
      byDate[day.date] = day;
    });
    var indexById = {};
    ranks.forEach(function (rank, index) {
      indexById[rank.id] = index;
    });
    var otherIndex = -1;
    ranks.forEach(function (rank, index) {
      if (rank.id === "__other__") {
        otherIndex = index;
      }
    });

    var end = parseDateKey(todayKey);
    var out = [];
    for (var offset = 0; offset < count; offset++) {
      var date = new Date(
        end.getFullYear(),
        end.getMonth(),
        end.getDate() - (count - 1 - offset)
      );
      var key = dateKeyOf(date);
      var day = byDate[key];
      var values = ranks.map(function () {
        return 0;
      });
      var otherModels = [];
      if (day) {
        Object.keys(day.byModel || {}).forEach(function (id) {
          var usage = day.byModel[id];
          var value = mode === "fresh" ? usage.tokens.fresh : usage.tokens.total;
          if (!value) {
            return;
          }
          var index = indexById[id];
          if (index === undefined) {
            index = otherIndex;
            if (index < 0) {
              return;
            }
            otherModels.push({ id: id, tokens: value });
          }
          values[index] += value;
        });
      }
      var total = values.reduce(function (sum, value) {
        return sum + value;
      }, 0);
      out.push({
        date: key,
        total: total,
        byModel: values,
        otherModels: otherModels,
        day: day,
      });
    }
    return out;
  }

  function dayModelRows(day, ranks, mode) {
    if (!day) {
      return [];
    }
    var rankById = {};
    ranks.forEach(function (rank) {
      rankById[rank.id] = rank;
    });
    var rows = [];
    Object.keys(day.byModel || {}).forEach(function (id) {
      var usage = day.byModel[id];
      var value = mode === "fresh" ? usage.tokens.fresh : usage.tokens.total;
      if (!value) {
        return;
      }
      var rank = rankById[id];
      rows.push({
        id: id,
        label: rank ? rank.label : id,
        series: rank ? rank.series : SERIES_COUNT,
        value: value,
      });
    });
    rows.sort(function (a, b) {
      return b.value - a.value;
    });
    var total = rows.reduce(function (sum, row) {
      return sum + row.value;
    }, 0);
    rows.forEach(function (row) {
      row.share = total ? row.value / total : 0;
    });
    return rows;
  }

  function niceStep(max) {
    if (max <= 0) {
      return 1;
    }
    var base = Math.pow(10, Math.floor(Math.log10(max / 4)));
    var multiples = [1, 2, 5, 10];
    for (var i = 0; i < multiples.length; i++) {
      if (max / (base * multiples[i]) <= 4) {
        return base * multiples[i];
      }
    }
    return base * 10;
  }

  // ---------- render ----------

  function render(snapshot) {
    if (!snapshot) {
      return;
    }
    var scrollTop =
      window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0;
    app.textContent = "";
    app.appendChild(header(snapshot));

    if (!snapshot.totals || !snapshot.totals.tokens.total) {
      app.appendChild(emptyState(snapshot));
      app.appendChild(footer(snapshot));
      window.scrollTo(0, scrollTop);
      return;
    }

    var ranks = buildRanks(snapshot.models || []);
    app.appendChild(hero(snapshot));
    app.appendChild(todayCard(snapshot));
    app.appendChild(chartSection(snapshot, ranks));
    layoutChartCard();
    app.appendChild(statsSection(snapshot));
    app.appendChild(heatmapSection(snapshot));
    app.appendChild(modelsSection(snapshot, ranks));
    var tools = toolsSection(snapshot);
    if (tools) {
      app.appendChild(tools);
    }
    app.appendChild(footer(snapshot));
    window.scrollTo(0, scrollTop);

    if (state.focusDate) {
      var button = app.querySelector(
        '.chart-day[data-date="' + state.focusDate + '"]'
      );
      if (button) {
        button.focus({ preventScroll: true });
      }
      state.focusDate = null;
    }
  }

  function header(snapshot) {
    var head = el("header", "page-head");
    var text = el("div");
    text.appendChild(el("h1", null, "Token usage"));
    var projects = snapshot.scan.projects;
    var files = snapshot.scan.files;
    text.appendChild(
      el(
        "p",
        "subtitle",
        "All Claude Code projects on this machine · " +
          projects +
          " project" +
          (projects === 1 ? "" : "s") +
          " · " +
          files +
          " transcript" +
          (files === 1 ? "" : "s") +
          " · updated " +
          timeLabel(snapshot.generatedAt)
      )
    );
    head.appendChild(text);
    var refresh = el("button", "btn", "Refresh");
    refresh.type = "button";
    refresh.addEventListener("click", function () {
      api.postMessage({ type: "refresh" });
    });
    head.appendChild(refresh);
    return head;
  }

  function hero(snapshot) {
    var wrap = el("div", "hero");

    var identity = el("div", "hero-id");
    var orb = el("div", "hero-orb");
    orb.innerHTML = ORB_ICON;
    identity.appendChild(orb);

    var text = el("div");
    text.appendChild(el("div", "hero-name", "All projects"));
    text.appendChild(
      el(
        "div",
        "hero-sub",
        snapshot.totals.sessions +
          " sessions · " +
          snapshot.totals.activeDays +
          " active days · " +
          snapshot.totals.requests.toLocaleString("en-US") +
          " requests"
      )
    );
    identity.appendChild(text);
    wrap.appendChild(identity);

    var total = el("div", "hero-total");
    total.appendChild(
      el(
        "div",
        "hero-label",
        "Total tokens · " + snapshot.totals.activeDays + " active days"
      )
    );
    var valueLine = el("div");
    var amount = tokenAmount(snapshot.totals.tokens.total);
    valueLine.appendChild(el("span", "hero-number", amount.value));
    if (amount.unit) {
      valueLine.appendChild(el("span", "hero-unit", amount.unit));
    }
    valueLine.title = fmtExact(snapshot.totals.tokens.total) + " tokens";
    total.appendChild(valueLine);
    wrap.appendChild(total);
    return wrap;
  }

  function todayCard(snapshot) {
    var today = snapshot.today;
    var card = el("section", "today");

    var head = el("div", "today-head");
    head.appendChild(el("div", "today-title", "Today"));
    head.appendChild(el("div", "today-date", dayTitle(today.date)));
    card.appendChild(head);

    var main = el("div", "today-main");
    var total = el("div", "today-total");
    var amount = tokenAmount(today.tokens.total);
    total.appendChild(document.createTextNode(amount.value));
    if (amount.unit) {
      total.appendChild(el("span", "unit", amount.unit));
    }
    total.title = fmtExact(today.tokens.total) + " tokens";
    main.appendChild(total);

    var cost = el("div", "today-cost");
    if (today.costUsd === null) {
      cost.appendChild(document.createTextNode("No priced usage"));
    } else {
      cost.appendChild(document.createTextNode("Estimated cost "));
      cost.appendChild(el("b", null, fmtCost(today.costUsd)));
    }
    if (today.unpricedModels.length) {
      cost.appendChild(
        document.createTextNode(
          " · " +
            today.unpricedModels.length +
            " unpriced model" +
            (today.unpricedModels.length === 1 ? "" : "s")
        )
      );
    }
    main.appendChild(cost);
    card.appendChild(main);

    var totalTokens = Math.max(1, today.tokens.total);
    var mix = el("div", "mix");
    var parts = [
      ["mix-input", today.tokens.input],
      ["mix-output", today.tokens.output],
      ["mix-write", today.tokens.cacheCreation],
      ["mix-read", today.tokens.cacheRead],
    ];
    parts.forEach(function (part) {
      var segment = el("span", part[0]);
      var share = part[1] / totalTokens;
      segment.style.width = share * 100 + "%";
      if (part[1] > 0 && share < 0.002) {
        segment.style.minWidth = "2px";
      }
      mix.appendChild(segment);
    });
    card.appendChild(mix);

    var legend = el("div", "today-legend");
    parts.forEach(function (part, index) {
      var item = el("span");
      var dot = el("i");
      dot.style.background = "var(" + "--" + part[0] + ")";
      item.appendChild(dot);
      var labels = ["Input", "Output", "Cache write", "Cache read"];
      item.appendChild(document.createTextNode(labels[index] + " "));
      item.appendChild(el("b", null, tokenAmount(part[1]).text));
      item.appendChild(
        document.createTextNode(" · " + fmtShare(part[1], totalTokens))
      );
      legend.appendChild(item);
    });
    card.appendChild(legend);

    var facts = el("div", "today-facts");
    addFact(facts, "Requests", today.requests.toLocaleString("en-US"));
    addFact(facts, "Sessions", String(today.sessions));
    addFact(facts, "Models", String(today.models));
    addFact(facts, "Cache hit", fmtPercent(today.cacheHitRate));
    addFact(facts, "Tool calls", today.toolCalls.toLocaleString("en-US"));
    card.appendChild(facts);
    return card;
  }

  function addFact(parent, label, value) {
    var wrap = document.createElement("span");
    wrap.appendChild(document.createTextNode(label + " "));
    wrap.appendChild(el("b", null, value));
    parent.appendChild(wrap);
  }

  function chartSection(snapshot, ranks) {
    var section = el("section", "section");
    section.dataset.chart = "daily";
    var head = el("div", "section-head");
    var text = el("div");
    text.appendChild(el("h2", null, "Daily tokens"));
    text.appendChild(
      el(
        "p",
        "section-note",
        state.mode === "fresh"
          ? "Last 90 days · fresh = input + output + cache write (cache reads excluded) · hover or click a day"
          : "Last 90 days · total = input + output + cache read + cache write · hover or click a day"
      )
    );
    head.appendChild(text);

    var toggle = el("div", "seg");
    [
      {
        mode: "total",
        label: "Total",
        title: "All tokens: input + output + cache read + cache write",
      },
      {
        mode: "fresh",
        label: "Fresh",
        title: "Input + output + cache write; cache reads excluded",
      },
    ].forEach(function (option) {
      var button = el("button", state.mode === option.mode ? "active" : null, option.label);
      button.type = "button";
      button.title = option.title;
      button.setAttribute("aria-pressed", state.mode === option.mode ? "true" : "false");
      button.addEventListener("click", function () {
        if (state.mode === option.mode) {
          return;
        }
        state.mode = option.mode;
        refreshChart(true);
      });
      toggle.appendChild(button);
    });
    head.appendChild(toggle);
    section.appendChild(head);

    var days = buildDailySeries(
      snapshot,
      ranks,
      state.mode,
      STREAM_DAYS,
      snapshot.today.date
    );
    var hasUsage = days.some(function (day) {
      return day.total > 0;
    });
    if (!hasUsage) {
      section.appendChild(
        el(
          "p",
          "section-note",
          "No usage in the last 90 days for this measure."
        )
      );
      return section;
    }

    var peak = 0;
    days.forEach(function (day) {
      if (day.total > peak) {
        peak = day.total;
      }
    });
    var step = niceStep(peak);
    var max = Math.max(peak * 1.1, step);
    var slot = CHART_W / days.length;
    var barWidth = Math.max(slot * 0.72, 1.5);
    var yFor = function (value) {
      return CHART_H - (value / max) * (CHART_H - CHART_TOP_PAD);
    };

    var order = ranks
      .map(function (rank, index) {
        return index;
      })
      .sort(function (a, b) {
        return ranks[a].series - ranks[b].series || a - b;
      });

    var frame = el("div", "chart-frame");
    var svg = svgEl("svg", {
      viewBox: "0 0 " + CHART_W + " " + CHART_H,
      class: "chart-svg",
      role: "img",
      "aria-label": "Daily token usage for the last 90 days",
    });

    var hoverBand = svgEl("rect", {
      x: 0,
      y: 0,
      width: 0,
      height: CHART_H,
      fill: "var(--fg)",
      "fill-opacity": 0.06,
      visibility: "hidden",
      "pointer-events": "none",
    });
    svg.appendChild(hoverBand);

    for (var value = step; value <= max; value += step) {
      svg.appendChild(
        svgEl("line", {
          x1: 0,
          x2: CHART_W,
          y1: yFor(value),
          y2: yFor(value),
          stroke: "var(--border)",
          "stroke-width": 1,
        })
      );
    }

    days.forEach(function (day, index) {
      var x = index * slot + (slot - barWidth) / 2;
      var stacked = 0;
      order.forEach(function (modelIndex) {
        var amount = day.byModel[modelIndex] || 0;
        if (amount <= 0) {
          return;
        }
        var top = yFor(stacked + amount);
        var bottom = yFor(stacked);
        stacked += amount;
        var height = bottom - top;
        if (height < 0.3) {
          return;
        }
        var gap = height > 2.5 ? SEGMENT_GAP / 2 : 0;
        svg.appendChild(
          svgEl("rect", {
            x: x.toFixed(2),
            y: (top + gap).toFixed(2),
            width: barWidth.toFixed(2),
            height: Math.max(0.5, height - gap * 2).toFixed(2),
            fill: seriesColor(ranks[modelIndex].series),
            rx: 0.5,
          })
        );
      });
    });

    svg.appendChild(
      svgEl("line", {
        x1: 0,
        x2: CHART_W,
        y1: CHART_H - 0.5,
        y2: CHART_H - 0.5,
        stroke: "var(--outline)",
        "stroke-width": 1,
      })
    );

    var selectedIndex = -1;
    days.forEach(function (day, index) {
      if (day.date === state.selectedDate) {
        selectedIndex = index;
      }
    });
    if (selectedIndex < 0 && state.selectedDate) {
      // The pinned day has slid out of the 90-day window.
      state.selectedDate = null;
    }
    if (selectedIndex >= 0) {
      svg.appendChild(
        svgEl("rect", {
          x: 0,
          y: 0,
          width: selectedIndex * slot,
          height: CHART_H,
          fill: "var(--bg)",
          "fill-opacity": 0.55,
          "pointer-events": "none",
        })
      );
      svg.appendChild(
        svgEl("rect", {
          x: (selectedIndex + 1) * slot,
          y: 0,
          width: CHART_W - (selectedIndex + 1) * slot,
          height: CHART_H,
          fill: "var(--bg)",
          "fill-opacity": 0.55,
          "pointer-events": "none",
        })
      );
    }

    var peakIndex = -1;
    days.forEach(function (day, index) {
      if (peak > 0 && day.total === peak) {
        peakIndex = index;
      }
    });
    if (peakIndex >= 0) {
      var peakX = (peakIndex + 0.5) * slot;
      var peakY = yFor(peak);
      svg.appendChild(
        svgEl("circle", {
          cx: peakX,
          cy: peakY - 6,
          r: 3,
          fill: "var(--fg)",
        })
      );
      svg.appendChild(
        svgEl("line", {
          x1: peakX,
          x2: peakX,
          y1: peakY - 6,
          y2: Math.max(peakY - 18, 0),
          stroke: "var(--fg)",
          "stroke-width": 1,
        })
      );
    }

    frame.appendChild(svg);

    for (var tick = step; tick <= max; tick += step) {
      var label = el("span", "chart-grid-label", tokenAmount(tick).text);
      label.style.top = (yFor(tick) / CHART_H) * 100 + "%";
      frame.appendChild(label);
    }
    var peakLabel = null;
    if (peakIndex >= 0) {
      peakLabel = el(
        "span",
        "chart-peak",
        "Peak " + tokenAmount(peak).text + " · " + shortDate(days[peakIndex].date)
      );
      peakLabel.style.left = ((peakIndex + 0.5) / days.length) * 100 + "%";
      peakLabel.style.top = (Math.max(yFor(peak) - 22, 0) / CHART_H) * 100 + "%";
      if (peakIndex > days.length * 0.7) {
        peakLabel.style.transform = "translate(-100%, -100%)";
      }
      frame.appendChild(peakLabel);
    }

    var preview = el("div", "chart-preview");
    preview.style.display = "none";
    preview.setAttribute("aria-hidden", "true");
    frame.appendChild(preview);

    var overlay = el("div", "chart-days");
    days.forEach(function (day, index) {
      var button = el("button", "chart-day");
      button.type = "button";
      button.dataset.date = day.date;
      button.dataset.index = String(index);
      button.setAttribute(
        "aria-label",
        dayTitle(day.date) + " · " + tokenAmount(day.total).text + " tokens"
      );
      button.setAttribute(
        "aria-pressed",
        state.selectedDate === day.date ? "true" : "false"
      );
      if (day.total <= 0) {
        button.disabled = true;
        button.tabIndex = -1;
      } else {
        button.tabIndex = 0;
        button.classList.add("active");
      }
      button.addEventListener("mouseenter", function () {
        showPreview(index);
      });
      button.addEventListener("focus", function () {
        showPreview(index);
      });
      button.addEventListener("mouseleave", hidePreview);
      button.addEventListener("blur", hidePreview);
      button.addEventListener("click", function () {
        if (day.total <= 0) {
          return;
        }
        state.focusDate = day.date;
        state.selectedDate =
          state.selectedDate === day.date ? null : day.date;
        refreshChart();
      });
      overlay.appendChild(button);
    });
    overlay.addEventListener("mouseleave", hidePreview);
    frame.appendChild(overlay);

    function hidePreview() {
      if (!preview) {
        return;
      }
      preview.style.display = "none";
      hoverBand.setAttribute("visibility", "hidden");
      state.hoverDate = null;
      // A pinned day card occupies the same corner as the peak label; only
      // bring the label back when nothing else is showing there.
      if (!state.selectedDate && peakLabel) {
        peakLabel.style.visibility = "visible";
      }
    }

    function showPreview(index) {
      var day = days[index];
      if (!day || day.total <= 0 || day.date === state.selectedDate) {
        hidePreview();
        return;
      }
      state.hoverDate = day.date;
      if (peakLabel) {
        peakLabel.style.visibility = "hidden";
      }
      hoverBand.setAttribute("x", String(index * slot));
      hoverBand.setAttribute("width", String(slot));
      hoverBand.setAttribute("visibility", "visible");

      preview.textContent = "";
      var headRow = el("div", "preview-head");
      headRow.appendChild(el("span", null, shortDate(day.date)));
      headRow.appendChild(el("b", null, tokenAmount(day.total).text));
      preview.appendChild(headRow);

      var list = el("ul", "preview-models");
      var modelRows = dayModelRows(day.day, ranks, state.mode).slice(0, 5);
      modelRows.forEach(function (model) {
        var item = el("li");
        var dot = el("i");
        dot.style.background = seriesColor(model.series);
        item.appendChild(dot);
        item.appendChild(el("span", "name", model.label));
        item.appendChild(
          el("span", "value", tokenAmount(model.value).text)
        );
        list.appendChild(item);
      });
      preview.appendChild(list);

      preview.style.display = "block";
      preview.style.left = ((index + 0.5) / days.length) * 100 + "%";
      preview.style.top = "6px";
      preview.style.transform = "translate(-50%, 0)";
      // Measure and clamp in the same frame: deferring to rAF lets the preview
      // paint at its unclamped position first, which reads as a jump.
      var host = frame.getBoundingClientRect();
      var box = preview.getBoundingClientRect();
      if (box.left < host.left + 4) {
        preview.style.transform = "translate(0, 0)";
      } else if (box.right > host.right - 4) {
        preview.style.transform = "translate(-100%, 0)";
      }
    }

    var months = el("div", "chart-months");
    var firstOfMonth = -1;
    days.forEach(function (day, index) {
      if (firstOfMonth < 0 && day.date.slice(8) === "01") {
        firstOfMonth = index;
      }
    });
    // Label the window's first day only when the first month tick is far
    // enough away; otherwise "Jul" and "Aug" sit on top of each other.
    var labelFirstDay = firstOfMonth < 0 || firstOfMonth > 14;
    days.forEach(function (day, index) {
      if ((index === 0 && labelFirstDay) || day.date.slice(8) === "01") {
        var label = el("span", null, monthShort(day.date));
        label.style.left = ((index + 0.5) / days.length) * 100 + "%";
        months.appendChild(label);
      }
    });
    var last = el("span", null, shortDate(days[days.length - 1].date));
    last.style.left = "auto";
    last.style.right = "0";
    last.style.transform = "none";
    months.appendChild(last);
    section.appendChild(frame);
    section.appendChild(months);

    var legend = el("div", "chart-legend");
    ranks.forEach(function (rank) {
      var item = el("span");
      var dot = el("i");
      dot.style.background = seriesColor(rank.series);
      item.appendChild(dot);
      item.appendChild(el("b", null, rank.label));
      legend.appendChild(item);
    });
    section.appendChild(legend);

    if (selectedIndex >= 0 && days[selectedIndex].total > 0) {
      if (peakLabel) {
        peakLabel.style.visibility = "hidden";
      }
      var card = dayCard(days, selectedIndex, ranks);
      card.dataset.index = String(selectedIndex);
      frame.appendChild(card);
    }

    return section;
  }

  /**
   * Replace only the daily chart after a day click or mode change. Rebuilding
   * the whole page reset the scroll position and made the pinned card jump;
   * the chart's own height is stable because the card floats over it.
   */
  function refreshChart(keepModeFocus) {
    if (!state.snapshot) {
      return;
    }
    var current = app.querySelector('[data-chart="daily"]');
    if (!current) {
      render(state.snapshot);
      return;
    }
    var ranks = buildRanks(state.snapshot.models || []);
    current.replaceWith(chartSection(state.snapshot, ranks));
    layoutChartCard();
    if (keepModeFocus) {
      var active = app.querySelector('[data-chart="daily"] .seg button.active');
      if (active) {
        active.focus({ preventScroll: true });
      }
    } else if (state.focusDate) {
      var button = app.querySelector(
        '.chart-day[data-date="' + state.focusDate + '"]'
      );
      if (button) {
        button.focus({ preventScroll: true });
      }
      state.focusDate = null;
    }
  }

  /**
   * The card is absolutely positioned, so clamp it once it is attached and
   * before the browser paints. Measuring here avoids the old rAF second frame
   * that moved the card and grew the chart after it had already been drawn.
   */
  function layoutChartCard() {
    var section = app.querySelector('[data-chart="daily"]');
    if (!section) {
      return;
    }
    var frame = section.querySelector(".chart-frame");
    var card = frame && frame.querySelector(".day-card");
    if (!frame || !card) {
      return;
    }
    var count = frame.querySelectorAll(".chart-day").length;
    var index = Number(card.dataset.index);
    if (!count || !isFinite(index) || index < 0) {
      return;
    }
    var width = frame.clientWidth;
    var cardWidth = Math.min(300, Math.max(0, width - 8));
    var anchor = ((index + 0.5) / count) * width;
    var left = Math.max(0, Math.min(width - cardWidth, anchor - cardWidth / 2));
    card.style.left = left + "px";
    card.style.transform = "none";
  }

  function dayCard(days, index, ranks) {
    var day = days[index];
    var data = day.day;
    var card = el("div", "day-card");
    card.setAttribute("role", "group");
    card.setAttribute("aria-label", dayTitle(day.date));

    var head = el("div", "day-card-head");
    head.appendChild(el("div", "day-card-title", dayTitle(day.date)));
    var close = el("button", "icon-btn", "×");
    close.type = "button";
    close.setAttribute("aria-label", "Close day detail");
    close.addEventListener("click", function () {
      state.focusDate = day.date;
      state.selectedDate = null;
      refreshChart();
    });
    head.appendChild(close);
    card.appendChild(head);

    var total = el("div", "day-total");
    var amount = tokenAmount(day.total);
    total.appendChild(document.createTextNode(amount.value));
    if (amount.unit) {
      total.appendChild(el("span", "unit", amount.unit));
    }
    total.title = fmtExact(day.total) + " tokens";
    card.appendChild(total);

    var activeDays = days.filter(function (entry) {
      return entry.total > 0;
    });
    var peak = activeDays.reduce(function (best, entry) {
      return Math.max(best, entry.total);
    }, 0);
    var average =
      activeDays.reduce(function (sum, entry) {
        return sum + entry.total;
      }, 0) / activeDays.length;
    var rank =
      1 +
      activeDays.filter(function (entry) {
        return entry.total > day.total;
      }).length;

    var bar = el("div", "day-bar");
    var fill = el("div", "day-bar-fill");
    fill.style.width = Math.min(100, (day.total / peak) * 100) + "%";
    bar.appendChild(fill);
    var notch = el("div", "day-bar-avg");
    notch.style.left = Math.min(100, (average / peak) * 100) + "%";
    bar.appendChild(notch);
    card.appendChild(bar);

    var caption = el("div", "day-caption");
    caption.appendChild(
      el(
        "span",
        null,
        "Rank " +
          rank +
          " of " +
          activeDays.length +
          " · " +
          fmtShare(day.total, peak) +
          " of peak"
      )
    );
    caption.appendChild(
      el("span", "avg", "avg " + tokenAmount(average).text)
    );
    card.appendChild(caption);

    var modelRows = dayModelRows(data, ranks, state.mode);
    if (modelRows.length) {
      var mix = el("div", "day-mix");
      modelRows.forEach(function (model) {
        var segment = el("span");
        segment.style.width = model.share * 100 + "%";
        segment.style.background = seriesColor(model.series);
        mix.appendChild(segment);
      });
      card.appendChild(mix);

      var list = el("ul", "day-models");
      modelRows.slice(0, 6).forEach(function (model) {
        var item = el("li");
        var dot = el("i");
        dot.style.background = seriesColor(model.series);
        item.appendChild(dot);
        item.appendChild(el("span", "name", model.label));
        item.appendChild(el("span", "value", tokenAmount(model.value).text));
        item.appendChild(
          el("span", "share", fmtShare(model.value, day.total))
        );
        list.appendChild(item);
      });
      card.appendChild(list);
    }

    var facts = el("div", "day-facts");
    [
      ["Sessions", String(data ? data.sessions : 0)],
      ["Requests", String(data ? data.requests : 0)],
      ["Tool calls", String(data ? data.toolCalls : 0)],
    ].forEach(function (entry) {
      var box = el("div");
      box.appendChild(el("span", null, entry[0]));
      box.appendChild(el("b", null, entry[1]));
      facts.appendChild(box);
    });
    card.appendChild(facts);
    return card;
  }

  function statsSection(snapshot) {
    var section = el("section", "section");
    var grid = el("div", "stats");
    var today = snapshot.today;
    var totals = snapshot.totals;
    var cacheDenom =
      totals.tokens.cacheRead + totals.tokens.input + totals.tokens.cacheCreation;
    var cacheRate = cacheDenom ? totals.tokens.cacheRead / cacheDenom : 0;

    addStat(grid, "Today", tokenAmount(today.tokens.total).text, today.requests.toLocaleString("en-US") + " requests");
    addStat(
      grid,
      "Today's cost",
      fmtCost(today.costUsd),
      today.costUsd === null ? "no priced model" : "estimated"
    );
    addStat(
      grid,
      "Current streak",
      streakText(snapshot.streaks.current),
      "longest " + streakText(snapshot.streaks.longest)
    );
    addStat(
      grid,
      "Cache hit rate",
      fmtPercent(cacheRate),
      "fresh " + tokenAmount(totals.tokens.fresh).text
    );
    section.appendChild(grid);
    return section;
  }

  function streakText(days) {
    return days + " day" + (days === 1 ? "" : "s");
  }

  function addStat(grid, label, value, detail) {
    var box = el("div");
    box.appendChild(el("div", "stat-label", label));
    box.appendChild(el("div", "stat-value", value));
    if (detail) {
      box.appendChild(el("div", "stat-detail", detail));
    }
    grid.appendChild(box);
  }

  function heatmapSection(snapshot) {
    var mode = state.heatMode;
    var section = el("section", "section");
    section.dataset.heat = "activity";
    var head = el("div", "section-head");
    var text = el("div");
    text.appendChild(el("h2", null, "Token activity"));
    var notes = {
      daily: "Last 12 months · each cell is that day's total tokens",
      weekly: "Last 12 months · each column is one week's total tokens",
      cumulative:
        "Last 12 months · each column is the running total through that week",
    };
    text.appendChild(el("p", "section-note", notes[mode]));
    head.appendChild(text);

    var toggle = el("div", "seg");
    [
      {
        mode: "daily",
        label: "Daily",
        title: "Daily: each square is that day's token usage.",
      },
      {
        mode: "weekly",
        label: "Weekly",
        title: "Weekly: each column is one week's total token usage.",
      },
      {
        mode: "cumulative",
        label: "Cumulative",
        title: "Cumulative: each column is total tokens up to that week.",
      },
    ].forEach(function (option) {
      var button = el(
        "button",
        mode === option.mode ? "active" : null,
        option.label
      );
      button.type = "button";
      button.title = option.title;
      button.setAttribute(
        "aria-pressed",
        mode === option.mode ? "true" : "false"
      );
      button.addEventListener("click", function () {
        if (state.heatMode === option.mode) {
          return;
        }
        state.heatMode = option.mode;
        refreshHeat(true);
      });
      toggle.appendChild(button);
    });
    head.appendChild(toggle);
    section.appendChild(head);

    var byDate = {};
    (snapshot.days || []).forEach(function (day) {
      byDate[day.date] = day;
    });
    var today = parseDateKey(snapshot.today.date);
    var start = addDays(startOfWeek(today), -(HEAT_WEEKS - 1) * 7);

    var cells = [];
    for (var cursor = new Date(start); cursor <= today; cursor = addDays(cursor, 1)) {
      var key = dateKeyOf(cursor);
      var day = byDate[key] || null;
      cells.push({ date: key, day: day, tokens: day ? day.tokens.total : 0 });
    }

    // One bucket per week column, clipped at today in the current week.
    var weeks = [];
    for (var w = 0; w * 7 < cells.length; w++) {
      var chunk = cells.slice(w * 7, w * 7 + 7);
      var weekTokens = 0;
      var weekSessions = 0;
      var weekRequests = 0;
      var weekToolCalls = 0;
      chunk.forEach(function (cell) {
        weekTokens += cell.tokens;
        if (cell.day) {
          weekSessions += cell.day.sessions;
          weekRequests += cell.day.requests;
          weekToolCalls += cell.day.toolCalls;
        }
      });
      weeks.push({
        start: chunk[0].date,
        end: chunk[chunk.length - 1].date,
        tokens: weekTokens,
        sessions: weekSessions,
        requests: weekRequests,
        toolCalls: weekToolCalls,
        cumulative: 0,
      });
    }
    var running = 0;
    weeks.forEach(function (week) {
      running += week.tokens;
      week.cumulative = running;
    });
    var maxWeek = weeks.reduce(function (best, week) {
      var value = mode === "weekly" ? week.tokens : week.cumulative;
      return Math.max(best, value);
    }, 0);

    var values = cells
      .map(function (cell) {
        return cell.tokens;
      })
      .filter(function (value) {
        return value > 0;
      })
      .sort(function (a, b) {
        return a - b;
      });
    function threshold(q) {
      if (!values.length) {
        return 0;
      }
      return values[
        Math.min(values.length - 1, Math.floor((values.length - 1) * q))
      ];
    }
    var t1 = threshold(0.25);
    var t2 = threshold(0.5);
    var t3 = threshold(0.75);
    function dailyLevel(tokens) {
      if (tokens <= 0) {
        return 0;
      }
      if (tokens <= t1) {
        return 1;
      }
      if (tokens <= t2) {
        return 2;
      }
      if (tokens <= t3) {
        return 3;
      }
      return 4;
    }

    function barHeight(value) {
      if (value <= 0 || maxWeek <= 0) {
        return 0;
      }
      return Math.max(1, Math.min(7, Math.ceil((value / maxWeek) * 7)));
    }

    function barLevel(value) {
      if (value <= 0) {
        return 0;
      }
      if (maxWeek <= 0) {
        return 1;
      }
      var ratio = value / maxWeek;
      if (ratio >= 0.78) {
        return 4;
      }
      if (ratio >= 0.5) {
        return 3;
      }
      if (ratio >= 0.24) {
        return 2;
      }
      return 1;
    }

    function viewForCell(cell, index) {
      if (mode === "daily") {
        var daily = dailyLevel(cell.tokens);
        return {
          value: cell.tokens,
          level: daily,
          filled: daily > 0,
          week: null,
          row: index % 7,
          focusable: cell.tokens > 0,
        };
      }
      var week = weeks[Math.floor(index / 7)] || null;
      var row = index % 7;
      var value = week
        ? mode === "weekly"
          ? week.tokens
          : week.cumulative
        : 0;
      var height = barHeight(value);
      var filled = height > 0 && row >= 7 - height;
      return {
        value: value,
        level: filled ? barLevel(value) : 0,
        filled: filled,
        week: week,
        row: row,
        height: height,
        // One tab stop per column: the top of the bar, or the first existing
        // row of a partial current week.
        focusable: filled && row === Math.max(7 - height, 0),
      };
    }

    var outer = el("div", "heat-wrap");
    var inner = el("div", "heat-inner");

    var months = el("div", "heat-months");
    var labels = [];
    var lastMonth = -1;
    for (var weekIndex = 0; weekIndex < weeks.length; weekIndex++) {
      var weekDate = parseDateKey(weeks[weekIndex].start);
      var month = weekDate.getMonth();
      if (month === lastMonth) {
        continue;
      }
      // A label needs room for its name; drop the previous one when the next
      // month starts within two columns of it.
      if (
        labels.length &&
        weekIndex - labels[labels.length - 1].week < MONTH_LABEL_MIN_WEEKS
      ) {
        labels.pop();
      }
      labels.push({
        week: weekIndex,
        label: monthShort(weeks[weekIndex].start),
      });
      lastMonth = month;
    }
    labels = labels.filter(function (label) {
      return label.week < weeks.length - (MONTH_LABEL_MIN_WEEKS - 1);
    });
    labels.forEach(function (label) {
      var node = el("span", null, label.label);
      node.style.left = (label.week / weeks.length) * 100 + "%";
      months.appendChild(node);
    });
    inner.appendChild(months);

    var body = el("div", "heat-body");
    var weekdays = el("div", "heat-weekdays");
    [
      [2, "Mon"],
      [4, "Wed"],
      [6, "Fri"],
    ].forEach(function (entry) {
      var label = el("span", null, entry[1]);
      label.style.gridRow = String(entry[0]);
      weekdays.appendChild(label);
    });
    body.appendChild(weekdays);

    var grid = el("div", "heat-grid");
    grid.setAttribute("role", "grid");
    grid.setAttribute(
      "aria-label",
      mode === "daily"
        ? "Daily token usage for the last year"
        : mode === "weekly"
          ? "Weekly token usage for the last year"
          : "Cumulative token usage for the last year"
    );
    var tooltip = el("div", "heat-tooltip");
    tooltip.style.display = "none";

    function hideHeat() {
      tooltip.style.display = "none";
    }

    function showHeat(cell, view, button) {
      tooltip.textContent = "";
      var heading;
      if (mode === "daily" || !view.week) {
        heading = dayTitle(cell.date);
      } else if (mode === "weekly") {
        heading = weekRange(view.week.start, view.week.end);
      } else {
        heading = "Cumulative through " + shortDate(view.week.end);
      }
      tooltip.appendChild(el("div", "tt-date", heading));
      tooltip.appendChild(
        el(
          "div",
          "tt-line",
          tokenAmount(view.value).text +
            " tokens" +
            (mode === "daily" && cell.day && cell.day.costUsd !== null
              ? " · " + fmtCost(cell.day.costUsd)
              : "")
        )
      );
      if (mode === "daily" && cell.day) {
        tooltip.appendChild(
          el(
            "div",
            "tt-line",
            cell.day.requests.toLocaleString("en-US") +
              " requests · " +
              cell.day.sessions +
              " session" +
              (cell.day.sessions === 1 ? "" : "s")
          )
        );
      } else if (mode === "weekly" && view.week) {
        tooltip.appendChild(
          el(
            "div",
            "tt-line",
            view.week.requests.toLocaleString("en-US") +
              " requests · " +
              view.week.sessions +
              " sessions · " +
              view.week.toolCalls.toLocaleString("en-US") +
              " tool calls"
          )
        );
      }
      tooltip.style.display = "block";
      // Fixed positioning keeps the tooltip out of .heat-wrap's overflow clip
      // and above every later section. Measure in viewport coordinates and
      // flip/clamp in this frame, before the first paint.
      var box = button.getBoundingClientRect();
      tooltip.style.left = box.left + box.width / 2 + "px";
      tooltip.style.top = box.top - 6 + "px";
      tooltip.style.transform = "translate(-50%, -100%)";
      var tip = tooltip.getBoundingClientRect();
      if (tip.top < 4) {
        tooltip.style.top = box.bottom + 6 + "px";
        tooltip.style.transform = "translate(-50%, 0)";
        tip = tooltip.getBoundingClientRect();
      }
      var viewportWidth =
        document.documentElement.clientWidth || window.innerWidth;
      if (tip.left < 4) {
        tooltip.style.left = tip.width / 2 + 4 + "px";
      } else if (tip.right > viewportWidth - 4) {
        tooltip.style.left = viewportWidth - tip.width / 2 - 4 + "px";
      }
    }

    cells.forEach(function (cell, index) {
      var view = viewForCell(cell, index);
      var button = el("button", "heat-cell");
      button.type = "button";
      button.dataset.level = String(view.level);
      button.dataset.date = cell.date;
      button.setAttribute("role", "gridcell");
      var aria;
      if (mode === "daily" || !view.week) {
        aria = dayTitle(cell.date);
      } else if (mode === "weekly") {
        aria = "Week of " + weekRange(view.week.start, view.week.end);
      } else {
        aria = "Cumulative through " + shortDate(view.week.end);
      }
      button.setAttribute(
        "aria-label",
        aria + ": " + tokenAmount(view.value).text + " tokens"
      );
      if (view.focusable) {
        button.classList.add("active");
        button.tabIndex = 0;
      } else {
        button.tabIndex = -1;
      }
      button.addEventListener("mouseenter", function () {
        showHeat(cell, view, button);
      });
      button.addEventListener("focus", function () {
        showHeat(cell, view, button);
      });
      button.addEventListener("mouseleave", hideHeat);
      button.addEventListener("blur", hideHeat);
      grid.appendChild(button);
    });
    body.appendChild(grid);
    inner.appendChild(body);
    outer.appendChild(inner);
    section.appendChild(outer);

    var legend = el("div", "heat-legend");
    legend.appendChild(el("span", null, "Less"));
    [0, 1, 2, 3, 4].forEach(function (value) {
      var dot = el("i");
      dot.style.background = "var(--heat-" + value + ")";
      legend.appendChild(dot);
    });
    legend.appendChild(el("span", null, "More"));
    section.appendChild(legend);
    // Outside .heat-wrap so the scroll container cannot clip it.
    section.appendChild(tooltip);
    return section;
  }

  function refreshHeat(keepModeFocus) {
    if (!state.snapshot) {
      return;
    }
    var current = app.querySelector('[data-heat="activity"]');
    if (!current) {
      render(state.snapshot);
      return;
    }
    current.replaceWith(heatmapSection(state.snapshot));
    if (keepModeFocus) {
      var active = app.querySelector(
        '[data-heat="activity"] .seg button.active'
      );
      if (active) {
        active.focus({ preventScroll: true });
      }
    }
  }

  function modelsSection(snapshot, ranks) {
    var section = el("section", "section");
    var head = el("div", "section-head");
    var text = el("div");
    text.appendChild(el("h2", null, "Models"));
    text.appendChild(el("p", "section-note", "All time · ranked by total tokens"));
    head.appendChild(text);
    section.appendChild(head);

    var grandTotal = ranks.reduce(function (sum, rank) {
      return sum + rank.tokens;
    }, 0);
    var largest = ranks.reduce(function (best, rank) {
      return Math.max(best, rank.tokens);
    }, 0);

    var table = el("div");
    table.setAttribute("role", "table");
    table.setAttribute("aria-label", "Token usage by model");
    var header = el("div", "table-head");
    ["Model", "", "Tokens", "Est. cost"].forEach(function (label) {
      header.appendChild(el("span", null, label));
    });
    table.appendChild(header);

    ranks.forEach(function (rank) {
      var row = el("div", "model-row");
      var name = el("div", "model-name");
      var dot = el("i");
      dot.style.background = seriesColor(rank.series);
      name.appendChild(dot);
      name.appendChild(el("span", null, rank.label));
      row.appendChild(name);

      var share = el("div", "model-share");
      var track = el("span", "share-track");
      var fill = el("span", "share-fill");
      fill.style.width =
        (largest > 0 ? (rank.tokens / largest) * 100 : 0) + "%";
      fill.style.background = seriesColor(rank.series);
      track.appendChild(fill);
      share.appendChild(track);
      share.appendChild(el("span", "share-pct", fmtShare(rank.tokens, grandTotal)));
      row.appendChild(share);

      row.appendChild(amountSpan(rank.tokens, "model-tokens"));
      row.appendChild(
        el(
          "div",
          "model-cost",
          rank.unpriced && rank.costUsd === null ? "—" : fmtCost(rank.costUsd)
        )
      );
      table.appendChild(row);
    });
    section.appendChild(table);

    var unpriced = ranks.filter(function (rank) {
      return rank.unpriced;
    }).length;
    if (unpriced > 0) {
      section.appendChild(
        el(
          "p",
          "table-note",
          "Costs exclude " +
            unpriced +
            " model" +
            (unpriced === 1 ? "" : "s") +
            " without a price in the extension's table."
        )
      );
    }
    return section;
  }

  function toolsSection(snapshot) {
    // The reference section is about adoption of the things a user installs:
    // skills and MCP servers. Built-in tools (Bash, Read, Edit) are always
    // present and would outrank them, turning the list into a tool histogram
    // rather than a view of which extensions are earning their place.
    var tools = (snapshot.tools || []).filter(function (tool) {
      return tool.kind === "skill" || tool.kind === "plugin";
    });
    if (!tools.length) {
      return null;
    }
    var section = el("section", "section");
    var head = el("div", "section-head");
    var text = el("div");
    text.appendChild(el("h2", null, "Most used plugins & skills"));
    text.appendChild(
      el("p", "section-note", "All time · counted by invocation")
    );
    head.appendChild(text);
    section.appendChild(head);

    tools.slice(0, 6).forEach(function (tool) {
      var row = el("div", "tool-row");
      var icon = el("div", "tool-icon");
      icon.innerHTML = TOOL_ICONS[tool.kind] || TOOL_ICONS.tool;
      row.appendChild(icon);

      var name =
        tool.kind === "skill"
          ? "$" + tool.name
          : "@" + tool.name.replace(/_/g, "-");
      row.appendChild(el("div", "tool-name", name));
      row.appendChild(
        el(
          "div",
          "tool-count",
          tool.count.toLocaleString("en-US") +
            (tool.count === 1 ? " run" : " runs")
        )
      );
      section.appendChild(row);
    });
    return section;
  }

  function emptyState(snapshot) {
    var box = el("div", "empty");
    box.appendChild(el("h2", null, "No token usage yet"));
    box.appendChild(
      el(
        "p",
        null,
        "This page reads every transcript under ~/.claude/projects. Once a Claude Code conversation records an assistant response, its usage appears here."
      )
    );
    if (snapshot.scan.files > 0) {
      box.appendChild(
        el(
          "p",
          null,
          snapshot.scan.files +
            " transcript" +
            (snapshot.scan.files === 1 ? "" : "s") +
            " found, but none carried usage."
        )
      );
    }
    return box;
  }

  function footer(snapshot) {
    var foot = el("footer", "footnote");
    foot.appendChild(
      el(
        "div",
        null,
        "Read locally from ~/.claude/projects · " +
          snapshot.scan.files +
          " transcript" +
          (snapshot.scan.files === 1 ? "" : "s") +
          " across " +
          snapshot.scan.projects +
          " project" +
          (snapshot.scan.projects === 1 ? "" : "s") +
          " · nothing leaves this machine."
      )
    );
    foot.appendChild(
      el(
        "div",
        null,
        "Costs are estimates from the extension's price table; a model without a price is shown as —."
      )
    );
    if (snapshot.scan.badLines > 0) {
      foot.appendChild(
        el(
          "div",
          "warn-line",
          snapshot.scan.badLines +
            " unreadable transcript line" +
            (snapshot.scan.badLines === 1 ? "" : "s") +
            " skipped."
        )
      );
    }
    return foot;
  }

  // ---------- messages ----------

  window.addEventListener("message", function (event) {
    var msg = event.data;
    if (!msg || typeof msg !== "object") {
      return;
    }
    if (msg.type === "snapshot") {
      var snapshot = msg.payload;
      if (!snapshot) {
        return;
      }
      if (
        state.snapshot &&
        state.snapshot.generatedAt === snapshot.generatedAt
      ) {
        return;
      }
      state.snapshot = snapshot;
      var selectionStillExists = false;
      (snapshot.days || []).forEach(function (day) {
        if (day.date === state.selectedDate) {
          selectionStillExists = true;
        }
      });
      if (!selectionStillExists) {
        state.selectedDate = null;
      }
      render(snapshot);
    } else if (msg.type === "loading" && !state.snapshot) {
      app.textContent = "";
      app.appendChild(el("div", "loading", "Reading Claude Code transcripts…"));
    }
  });

  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape" && state.selectedDate) {
      state.focusDate = state.selectedDate;
      state.selectedDate = null;
      refreshChart();
    }
  });

  // The editor pane can be dragged narrow while a day card is pinned. The
  // chart reflows, so re-render to re-clamp the card to the new frame width
  // (height-only resizes need no work).
  var resizeTimer = null;
  var lastWidth = window.innerWidth;
  window.addEventListener("resize", function () {
    if (Math.abs(window.innerWidth - lastWidth) < 2) {
      return;
    }
    lastWidth = window.innerWidth;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      if (state.snapshot) {
        render(state.snapshot);
      }
    }, 120);
  });
})();
