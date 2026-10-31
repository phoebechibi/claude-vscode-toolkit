/* Renders one workflow agent's transcript in an editor tab.
   The host sends a `transcript` message with the parsed blocks. */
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
  // Tell the host we are ready: it posts the transcript on load AND on this,
  // because the script and its data load on separate timelines.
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

  function render(msg) {
    app.textContent = "";
    var t = msg.transcript;
    if (!t) {
      app.appendChild(el("div", "empty", msg.error ? "Could not read transcript: " + msg.error : "Transcript not found."));
      return;
    }

    var head = el("div", "head");
    head.appendChild(el("h1", null, t.label || "agent " + String(msg.agentId || "").slice(0, 8)));
    var sub = el("div", "head-sub");
    if (msg.run && msg.run.name) {
      sub.appendChild(el("span", null, "workflow " + msg.run.name));
    } else if (msg.session && msg.session.cwd) {
      // A session fallback panel: name the project the conversation ran in.
      var segs = String(msg.session.cwd).split("/");
      sub.appendChild(el("span", null, "session · " + segs[segs.length - 1]));
    }
    if (t.phase) {
      sub.appendChild(el("span", null, "phase " + t.phase));
    }
    var dur = fmtDuration(t.startedAt, t.endedAt);
    if (dur) {
      sub.appendChild(el("span", null, dur));
    }
    sub.appendChild(el("span", null, msg.agentId));
    head.appendChild(sub);
    if (t.toolCounts && t.toolCounts.length) {
      var chips = el("div", "chips");
      t.toolCounts.forEach(function (c) {
        chips.appendChild(el("span", "chip", c.name + " " + c.count));
      });
      head.appendChild(chips);
    }
    app.appendChild(head);

    if (!t.blocks || !t.blocks.length) {
      app.appendChild(el("div", "empty", "Transcript is empty."));
      return;
    }

    t.blocks.forEach(function (b) {
      if (b.kind === "text") {
        var box = el("div", "block " + (b.role === "user" ? "user" : "assistant"));
        box.appendChild(el("div", "role", b.role));
        box.appendChild(el("div", "text", b.text));
        app.appendChild(box);
      } else if (b.kind === "thinking") {
        var th = el("div", "block thinking");
        th.appendChild(el("div", "role", "thinking"));
        th.appendChild(el("div", "text", b.text));
        app.appendChild(th);
      } else if (b.kind === "tool") {
        var isResult = b.name === "Result";
        var tb = el("div", "block " + (isResult ? "user" : "assistant"));
        var tn = el("div", "tool-name" + (isResult ? " is-result" : ""), isResult ? "result" : b.name);
        tb.appendChild(tn);
        if (b.detail) {
          tb.appendChild(el("div", "tool-detail", b.detail));
        } else if (b.summary) {
          tb.appendChild(el("div", "tool-detail", b.summary));
        }
        app.appendChild(tb);
      } else if (b.kind === "note") {
        // A truncation notice, not conversation: quieter than any block.
        var nt = el("div", "block note");
        nt.appendChild(el("div", "text", b.text));
        app.appendChild(nt);
      }
    });
  }

  window.addEventListener("message", function (event) {
    var msg = event.data;
    if (msg && msg.type === "transcript") {
      render(msg);
    }
  });
})();
