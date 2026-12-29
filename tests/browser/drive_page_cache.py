"""No event stream outlives the page on screen (`window.embarchStream` in assets/app.js), in a real browser.

Starts its own embarch-ui with a stand-in embarch-core that serves a growing log, and no desk. A browser that keeps a page
for Back keeps its open streams too, and six connections to one server are all there are: after two such pages every request
waited. Checks that a call still answers after ten full page loads, and that a page shown again by Back opens the streams it
had and hears from each: the snapshot, the prompts, the desk, and a log line written after the return.

    cargo build --release
    geckodriver --port 4444 &
    python3 tests/browser/drive_page_cache.py
"""
import http.server
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

import addr

REPO = Path(__file__).resolve().parents[2]
BIN = os.environ.get("EMBARCH_UI_BIN", str(REPO / "target" / "release" / "embarch-ui"))
PORT = addr.ui_port(4895)
UI = "http://127.0.0.1:" + PORT
BASE = addr.gecko_url()
LOG = ["2031-01-01T00:00:00Z  INFO stand-in: first line"]
STREAMS = ["/api/desk-events", "/api/logs/events", "/api/prompts/events", "/events"]
fails = []


def check(name, cond, extra=""):
    print(("PASS  " if cond else "FAIL  ") + name + ("" if cond or extra == "" else "  — " + str(extra)[:600]))
    if not cond:
        fails.append(name)


def wd(method, url, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=90) as r:
        return json.loads(r.read().decode())["value"]


class Core(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        found = self.path.startswith("/logs/recent")
        data = json.dumps({"lines": LOG} if found else {}).encode()
        self.send_response(200 if found else 404)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *_):
        pass


def main():
    tmp = Path(tempfile.mkdtemp(prefix="page-cache-drive-"))
    core = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Core)
    threading.Thread(target=core.serve_forever, daemon=True).start()
    (tmp / "ui.toml").write_text(f'[core]\nbase_url = "http://127.0.0.1:{core.server_address[1]}"\ntoken = "x"\nperson_token = "x"\n')
    env = {**os.environ, "HOME": str(tmp), "XDG_CONFIG_HOME": str(tmp / "c"), "XDG_STATE_HOME": str(tmp / "s"), "XDG_DATA_HOME": str(tmp / "d"),
           "EMBARCH_UI_CONFIG": str(tmp / "ui.toml"), "EMBARCH_UI_HOST": "127.0.0.1", "EMBARCH_UI_PORT": PORT, "EMBARCH_UI_STATE": str(tmp / "recent.json"),
           "EMBARCH_DESK_PORT": str(int(PORT) + 3), "EMBARCH_DESK_CONFIG_DIR": str(tmp / "desk")}
    ui = subprocess.Popen([BIN], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    sid = None
    try:
        for _ in range(100):
            try:
                urllib.request.urlopen(UI + "/", timeout=1)
                break
            except OSError:
                time.sleep(0.1)
        sid = wd("POST", BASE + "/session", {"capabilities": {"alwaysMatch": {"moz:firefoxOptions": {"args": ["-headless"]}}}})["sessionId"]
        s = BASE + "/session/" + sid

        def js(script):
            return wd("POST", s + "/execute/sync", {"script": script, "args": []})

        def until(script, secs=10):
            end = time.time() + secs
            while not (got := js(script)) and time.time() < end:
                time.sleep(0.1)
            return got

        def load(n):
            wd("POST", s + "/url", {"url": f"{UI}/?n={n}#debug"})

        for n in range(10):
            load(n)
        js("window.answered = 0; fetch('/api/project').then(function () { window.answered = 1; })")
        check("a call answers after ten page loads", until("return window.answered", 5))

        # From here each stream the page opens is noted, with what it hears.
        js("""window.shown = null; window.opened = [];
            addEventListener('pageshow', function (e) { window.shown = e.persisted; });
            var Real = window.EventSource;
            window.EventSource = function (url) {
              var source = new Real(url), seen = {url: url, heard: 0, source: source};
              ['snapshot', 'prompt', 'view', 'view-error', 'lines'].forEach(function (name) { source.addEventListener(name, function () { seen.heard++; }); });
              window.opened.push(seen);
              return source;
            };""")
        load("away")
        wd("POST", s + "/back", {})
        kept = js("return window.shown === undefined ? null : window.shown")
        if not kept:
            print("SKIP  this browser did not keep the page: Back loaded it again, streams and all")
        else:
            check("the page shown again opens each stream it had, once", js("return window.opened.map(function (x) { return x.url; }).sort()") == STREAMS, js("return window.opened.map(function (x) { return x.url; })"))
            check("the snapshot, the prompts and the desk are heard again", until("return window.opened.filter(function (x) { return x.heard > 0 && x.url !== '/api/logs/events'; }).length === 3"),
                  js("return window.opened.map(function (x) { return [x.url, x.heard, x.source.readyState]; })"))
            until("return document.getElementById('log-console').textContent.includes('first line')")
            LOG.append("2031-01-01T00:00:01Z  INFO stand-in: written after the return")
            check("a log line written after the return appears", until("return document.getElementById('log-console').textContent.includes('written after the return')"))
            check("the log holds each line once", js("return document.getElementById('log-console').textContent.split('first line').length") == 2)
    finally:
        if sid:
            wd("DELETE", BASE + "/session/" + sid)
        ui.terminate()
        ui.wait(10)
        core.shutdown()
        shutil.rmtree(tmp, ignore_errors=True)
    print("ALL PASS" if not fails else f"{len(fails)} FAILED: " + "; ".join(fails))
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
