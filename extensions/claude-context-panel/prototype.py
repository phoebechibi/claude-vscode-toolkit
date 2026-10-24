#!/usr/bin/env python3
"""Prototype: parse a Claude Code transcript and compute the panel metrics.

Used to validate the metric formulas before porting them into the VS Code extension.
Not part of the shipped extension.
"""
import json
import os
import sys

HOME = os.path.expanduser("~")
SESS_DIR = os.path.join(HOME, ".claude", "sessions")
PROJ_DIR = os.path.join(HOME, ".claude", "projects")


def esc(p):
    return p.replace("/", "-").replace("_", "-")


def find_sessions(cwd):
    out = []
    if not os.path.isdir(SESS_DIR):
        return out
    for fn in os.listdir(SESS_DIR):
        if not fn.endswith(".json"):
            continue
        try:
            d = json.load(open(os.path.join(SESS_DIR, fn)))
        except Exception:
            continue
        if d.get("cwd") == cwd:
            out.append(d)
    return out


def transcript_path(session_id, cwd):
    p = os.path.join(PROJ_DIR, esc(cwd), session_id + ".jsonl")
    return p if os.path.exists(p) else None


def parse(path):
    """Stream a transcript, aggregating usage. Returns metrics dict."""
    agg = {
        "input": 0,
        "output": 0,
        "cache_read": 0,
        "cache_creation": 0,
        "thinking": 0,
        "requests": 0,
        "hit_sum": 0.0,
        "hit_n": 0,
    }
    seen = {}  # message id -> record (dedupe stream redraws)
    last = None
    first_ts = None
    last_ts = None
    events = []  # (ts, kind, duration, output_tokens)
    bad_lines = 0

    with open(path, "r", errors="replace") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                d = json.loads(line)
            except Exception:
                bad_lines += 1
                continue
            t = d.get("type")
            ts = d.get("timestamp")
            if ts:
                if first_ts is None:
                    first_ts = ts
                last_ts = ts

            if t == "assistant":
                m = d.get("message") or {}
                u = m.get("usage") or {}
                mid = m.get("id")
                if not u or not mid or mid in seen:
                    # stream redraw of a message already counted, or no usage
                    continue
                seen[mid] = True
                agg["requests"] += 1
                cr = u.get("cache_read_input_tokens", 0) or 0
                cc = u.get("cache_creation_input_tokens", 0) or 0
                it = u.get("input_tokens", 0) or 0
                agg["input"] += it
                agg["output"] += u.get("output_tokens", 0) or 0
                agg["cache_read"] += cr
                agg["cache_creation"] += cc
                # per-request hit rate: cache_read out of total input on the wire
                denom = cr + it + cc
                if denom:
                    agg["hit_sum"] += cr / denom
                    agg["hit_n"] += 1
                agg["thinking"] += (u.get("output_tokens_details") or {}).get(
                    "thinking_tokens", 0
                ) or 0
                events.append(
                    {
                        "ts": ts,
                        "kind": "assistant",
                        "dur": d.get("thinkingDurationMs") or 0,
                        "out": u.get("output_tokens", 0) or 0,
                    }
                )
                last = {
                    "input_tokens": it,
                    "cache_read": cr,
                    "cache_creation": cc,
                    "output_tokens": u.get("output_tokens", 0),
                    "model": d.get("requestedModel") or m.get("model"),
                }
            elif t == "user":
                events.append({"ts": ts, "kind": "user", "dur": 0, "out": 0})

    return {
        "agg": agg,
        "last": last,
        "first_ts": first_ts,
        "last_ts": last_ts,
        "events": events,
        "bad_lines": bad_lines,
    }


def iso(ts):
    import datetime

    return datetime.datetime.fromisoformat(ts.replace("Z", "+00:00")).timestamp()


def fmt(n):
    if n >= 1_000_000:
        return f"{n/1_000_000:.1f}M"
    if n >= 1000:
        return f"{n/1000:.1f}K"
    return str(n)


def main():
    cwd = sys.argv[1] if len(sys.argv) > 1 else os.getcwd()
    sessions = find_sessions(cwd)
    if not sessions:
        print("no sessions for", cwd)
        return
    sessions.sort(key=lambda d: d.get("updatedAt", 0), reverse=True)
    print(f"sessions for {cwd}: {len(sessions)}")
    for s in sessions[:6]:
        print(
            f"  {s['sessionId'][:8]}  status={str(s.get('status')):7}"
            f" name={str(s.get('name')):14} upd={s.get('updatedAt')}"
        )

    s = sessions[0]
    tp = transcript_path(s["sessionId"], cwd)
    print(f"\nusing session {s['sessionId']}")
    print(f"transcript: {tp}")
    if not tp:
        return

    r = parse(tp)
    a = r["agg"]
    last = r["last"] or {}
    ctx = (
        (last.get("input_tokens") or 0)
        + (last.get("cache_read") or 0)
        + (last.get("cache_creation") or 0)
    )
    model = last.get("model") or "?"
    window = 1_000_000 if "[1m]" in str(model) else 200_000

    print(f"\nmodel            : {model}")
    print(f"window (assumed) : {fmt(window)}")
    print(f"context total    : {fmt(ctx)}  ({ctx/window*100:.1f}%)")
    print(f"  input_tokens   : {fmt(last.get('input_tokens') or 0)}")
    print(f"  cache_read     : {fmt(last.get('cache_read') or 0)}")
    print(f"  cache_creation : {fmt(last.get('cache_creation') or 0)}")
    print(f"\nrequests         : {a['requests']}  (deduped)")
    print(f"tokens in/out    : {fmt(a['input'])}↑ · {fmt(a['output'])}↓")
    print(f"thinking tokens  : {fmt(a['thinking'])}")
    if a["hit_n"]:
        print(f"cache hit rate   : {a['hit_sum']/a['hit_n']*100:.1f}%  (per-request avg, n={a['hit_n']})")

    # timing
    if r["first_ts"] and r["last_ts"]:
        elapsed = iso(r["last_ts"]) - iso(r["first_ts"])
        print(f"\nelapsed          : {elapsed:.1f}s")

    model_time = sum(e["dur"] for e in r["events"]) / 1000.0
    print(f"model time       : {model_time:.1f}s  (sum thinkingDurationMs)")

    # tool time: user(tool_result) -> next assistant
    tool_time = 0.0
    prev_user_ts = None
    for e in r["events"]:
        if e["kind"] == "user" and e["ts"]:
            prev_user_ts = e["ts"]
        elif e["kind"] == "assistant" and prev_user_ts:
            try:
                dt = iso(e["ts"]) - iso(prev_user_ts)
                if 0 < dt < 600:
                    tool_time += dt
            except Exception:
                pass
            prev_user_ts = None
    print(f"tool time        : {tool_time:.1f}s  (user->assistant gaps)")

    # TTFT: user -> first assistant after it
    ttfts = []
    prev = None
    for e in r["events"]:
        if e["kind"] == "user" and e["ts"]:
            prev = e["ts"]
        elif e["kind"] == "assistant" and prev and e["ts"]:
            try:
                dt = iso(e["ts"]) - iso(prev)
                if 0 < dt < 600:
                    ttfts.append(dt)
            except Exception:
                pass
            prev = None
    if ttfts:
        ttfts.sort()
        med = ttfts[len(ttfts) // 2]
        print(f"avg TTFT (median): {med:.1f}s  (n={len(ttfts)})")

    print(f"\nbad lines        : {r['bad_lines']}")


if __name__ == "__main__":
    main()
