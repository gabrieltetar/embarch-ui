#!/usr/bin/env python3
import json, os, re, sys, time, urllib.request
import addr

GECKO = addr.gecko_url()
UI = addr.ui_url()
STUB = "http://127.0.0.1:" + os.environ.get("EMBARCH_STUB_PORT", "4901")
SECONDS = float(os.environ.get("EMBARCH_ANALOG_SECONDS", "300"))
ANALOG_ID = "f3" * 16
SAMPLES_PER_BLOCK = 256
BLOCKS_PER_SECOND = 125
CLICK_BUDGET_MS = 200
KEEP_UP_SECONDS = 2
FEED_ROW_CAP = 1000
CLICK_GIVE_UP_S = 20
MIN_CLICK_SHARE = 0.8
STALL_MS = 100
OPEN_SECTIONS = ["details", "steps", "feed", "console", "time"]
FEED_HEAD = 'details[data-ls-section="feed"] > summary'


def rq(method, path, body=None, timeout=60):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(GECKO + path, data=data, method=method,
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read() or b"{}")


def stub(op, body=None):
    req = urllib.request.Request(STUB + "/_stub/analog/" + op, data=json.dumps(body or {}).encode(),
                                 method="POST", headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.loads(r.read())


def main():
    for _ in range(50):
        try:
            urllib.request.urlopen(GECKO + "/status", timeout=1)
            break
        except Exception:
            time.sleep(0.2)
    stub("start", {"seconds": SECONDS})
    sid = rq("POST", "/session", {"capabilities": {"alwaysMatch": {
        "browserName": "firefox", "moz:firefoxOptions": {"args": ["-headless"]}}}})["value"]["sessionId"]
    base = "/session/" + sid

    def script(js):
        return rq("POST", base + "/execute/sync", {"script": js, "args": []})["value"]

    fails = []

    def check(name, ok, detail=""):
        print(("PASS  " if ok else "FAIL  ") + name + (("  - " + str(detail)) if detail else ""), flush=True)
        if not ok:
            fails.append(name)

    def plot():
        return script("var n=document.querySelector('#ls-data [id$=\"-plot\"] .placeholder-note');"
                      "var d=document.getElementById('ls-data');"
                      "var feed=document.getElementById('ls-feed');"
                      "return {note:n?n.textContent:'',preview:d.textContent.indexOf('live preview')>=0,"
                      "svg:!!d.querySelector('.ls-plot'),rows:feed.children.length,"
                      "samplesRows:feed.querySelectorAll('[data-feed-kind=\"samples\"]').length,"
                      "feedNote:document.getElementById('ls-feed-note').textContent}")

    def drawn(p):
        m = re.match(r"(\d+) sample", p["note"])
        return int(m.group(1)) if m else 0

    try:
        rq("POST", base + "/url", {"url": UI})
        time.sleep(1.0)
        script("window.__errs=[];window.addEventListener('error',function(e){window.__errs.push(String(e.message))});"
               "localStorage.clear();" + "".join(
                   "localStorage.setItem('embarch-ui.ls-section.%s','1');" % k for k in OPEN_SECTIONS))
        rq("POST", base + "/url", {"url": UI + "/?sections=open#live-study?study=" + ANALOG_ID})
        script("window.__errs=[];window.addEventListener('error',function(e){window.__errs.push(String(e.message))})")
        opened = script("return Array.prototype.filter.call(document.querySelectorAll('details.ls-section'),"
                        "function(d){return d.open}).map(function(d){return d.getAttribute('data-ls-section')})")
        check("every section the run fills starts open", all(k in opened for k in OPEN_SECTIONS), opened)
        script("window.__stalls=[];(function(){var due=0,last=0;function tick(){var t=performance.now();"
               "if(due&&t-due>%d)window.__stalls.push(['timer',Date.now(),Math.round(t-due)]);due=t+10;setTimeout(tick,10);}"
               "function frame(ts){if(last&&ts-last>%d)window.__stalls.push(['frame',Date.now(),Math.round(ts-last)]);"
               "last=ts;requestAnimationFrame(frame);}tick();requestAnimationFrame(frame);})()" % (STALL_MS, STALL_MS))

        head = None
        end = time.time() + 15
        while head is None and time.time() < end:
            try:
                head = list(rq("POST", base + "/element", {"using": "css selector", "value": FEED_HEAD})["value"].values())[0]
                if not script("return !document.querySelector('%s').parentNode.hidden" % FEED_HEAD.replace("'", "\\'")):
                    head = None
                    time.sleep(0.25)
            except Exception:
                time.sleep(0.25)
        check("the Event feed section shows once the run starts", head is not None)
        if head is None:
            return

        p = plot()
        end = time.time() + 10
        while time.time() < end and not (p["svg"] and drawn(p)):
            time.sleep(0.25)
            p = plot()
        check("the live trace draws, labelled a live preview", p["svg"] and p["preview"], p)

        clicks = []
        worst_lag = 0
        most_rows = 0
        while True:
            state = stub("state")
            if state["finished"]:
                break
            t0 = time.time()
            try:
                was = script("return document.querySelector('%s').parentNode.open" % FEED_HEAD.replace("'", "\\'"))
                t0 = time.time()
                rq("POST", base + "/element/%s/click" % head, {}, timeout=CLICK_GIVE_UP_S)
                now = script("return document.querySelector('%s').parentNode.open" % FEED_HEAD.replace("'", "\\'"))
                clicks.append((state["sent"], (time.time() - t0) * 1000, was != now, t0 * 1000))
                p = plot()
            except Exception as e:
                clicks.append((state["sent"], (time.time() - t0) * 1000, False, t0 * 1000))
                print("  click at block %d not answered after %.0f s: %s" % (state["sent"], time.time() - t0, e), flush=True)
                continue
            ms = clicks[-1][1]
            lag = state["sent"] * SAMPLES_PER_BLOCK - drawn(p)
            worst_lag = max(worst_lag, lag)
            most_rows = max(most_rows, p["rows"])
            if len(clicks) % 30 == 0:
                print("  %4.0f s  sent %6d blocks  click %3.0f ms  plot behind by %6d sample(s)  feed rows %d"
                      % (state["sent"] / BLOCKS_PER_SECOND, state["sent"], ms, lag, p["rows"]), flush=True)
            time.sleep(max(0, 1.0 - (time.time() - t0)))

        slow = [c for c in clicks if c[1] > CLICK_BUDGET_MS]
        stalls = script("return window.__stalls || []")
        on_page = []
        for c in slow:
            near = [s for s in stalls if c[3] - STALL_MS <= s[1] <= c[3] + c[1] + STALL_MS]
            print("  slow click at block %d took %.0f ms; page stalls over %d ms around it: %s"
                  % (c[0], c[1], STALL_MS, near or "none"), flush=True)
            if near:
                on_page.append(c)
        check("the page's own timers and frames never stalled more than %d ms" % CLICK_BUDGET_MS,
              not [s for s in stalls if s[2] > CLICK_BUDGET_MS], stalls[:10])
        ordered = sorted(c[1] for c in clicks)
        check("no click during the run waited on the page for more than %d ms "
              "(%d clicks, median %.0f ms, slowest %.0f ms, %d slow with the page itself idle)"
              % (CLICK_BUDGET_MS, len(clicks), ordered[len(ordered) // 2], ordered[-1], len(slow) - len(on_page)),
              len(clicks) >= SECONDS * MIN_CLICK_SHARE and not on_page, on_page[:5])
        check("every click took effect", all(c[2] for c in clicks), [c for c in clicks if not c[2]][:5])
        check("the plot never fell more than %d s of samples behind the stream" % KEEP_UP_SECONDS,
              worst_lag <= KEEP_UP_SECONDS * BLOCKS_PER_SECOND * SAMPLES_PER_BLOCK, worst_lag)
        check("the feed stays under its row cap, about one samples row a second",
              most_rows <= FEED_ROW_CAP and p["samplesRows"] <= SECONDS + 2, (most_rows, p["samplesRows"]))

        total = state["sent"] * SAMPLES_PER_BLOCK
        end = time.time() + 30
        p = plot()
        while time.time() < end and (p["preview"] or drawn(p) != total):
            time.sleep(0.5)
            p = plot()
        check("after the run, the trace is redrawn from the recording and is no longer a live preview",
              not p["preview"] and drawn(p) == total and stub("state")["raw_reads_after_finish"] >= 1,
              (p["note"], p["preview"], stub("state")))
        errs = script("return window.__errs || []")
        check("no uncaught JavaScript error", not errs, errs)
    finally:
        try:
            rq("DELETE", base)
        except Exception:
            pass
    if fails:
        print(str(len(fails)) + " check(s) FAILED: " + ", ".join(fails))
        sys.exit(1)
    print("every check passed")


main()
