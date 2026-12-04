#!/usr/bin/env python3
"""A snapshot that arrives already finished, after a record read made mid-run,
must trigger the post-run re-read once (ui/148). Needs stub_core.py, a freshly
started UI pointed at it (the running study is live in the UI's session once),
and geckodriver.

The browser delays its own EventSource connect past the stub's end of the run,
so the first frame is a snapshot carrying `finished: true`, not a status frame.
The check counts the browser's reads of the running study's record: one at
open, one for the re-read, and no third."""
import json, sys, time, urllib.request
import addr

GECKO = addr.gecko_url()
UI = addr.ui_url()
RECORD_PATH = "/api/studies/" + "aa" * 16
ATTACH_DELAY_MS = 6000


def rq(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(GECKO + path, data=data, method=method,
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read() or b"{}")


def main():
    for _ in range(50):
        try:
            urllib.request.urlopen(GECKO + "/status", timeout=1); break
        except Exception:
            time.sleep(0.2)
    sid = rq("POST", "/session", {"capabilities": {"alwaysMatch": {
        "browserName": "firefox", "moz:firefoxOptions": {"args": ["-headless"]}}}})["value"]["sessionId"]
    base = "/session/" + sid

    def script(js):
        return rq("POST", base + "/execute/sync", {"script": js, "args": []})["value"]

    fails = []
    def check(name, ok, detail=""):
        print(("PASS  " if ok else "FAIL  ") + name + (("  — " + str(detail)) if detail else ""))
        if not ok: fails.append(name)

    try:
        rq("POST", base + "/url", {"url": UI})
        time.sleep(1.5)
        script("document.querySelector('.nav-item[data-tab=\"live-study\"]').click()")
        time.sleep(1.5)
        script("""window.__reads=0; window.__frames=[]; var f=window.fetch;
window.fetch=function(u,o){ if(String(u)==='%s'){window.__reads++;} return f.apply(window,arguments); };
var E=window.EventSource;
window.EventSource=function(u){
  if(String(u).indexOf('/api/live/events')<0){ return new E(u); }
  var self=this, real=null, ls={};
  this.addEventListener=function(n,cb){ (ls[n]=ls[n]||[]).push(cb); };
  this.close=function(){ self.closed=true; if(real) real.close(); };
  setTimeout(function(){
    if(self.closed) return;
    real=new E(u);
    Object.keys(ls).forEach(function(n){ ls[n].forEach(function(cb){
      real.addEventListener(n,function(e){ window.__frames.push(JSON.parse(e.data).kind); cb(e); }); }); });
  }, %d);
};""" % (RECORD_PATH, ATTACH_DELAY_MS))
        script("var rows=document.querySelectorAll('#ls-studies-rows tr');"
               "for (var i=0;i<rows.length;i++){ if (rows[i].getAttribute('data-study').indexOf('aaaa')===0) { rows[i].click(); return; } }")
        time.sleep(1.0)
        before = script('return window.__reads')
        time.sleep(ATTACH_DELAY_MS / 1000.0 + 4)
        print("info  frames:", script("return window.__frames"), "reads before attach:", before)
        reads = script("return window.__reads")
        check("a finished snapshot re-reads the record once", reads == before + 1, reads)
        rows = script("var t=document.querySelector('#ls-data').innerText; return t")
        print("info  data card:", str(rows)[:120].replace("\n", " "))
        time.sleep(3)
        check("and not again", script("return window.__reads") == reads, script("return window.__reads"))
    finally:
        try: rq("DELETE", base)
        except Exception: pass
    print("\n%s" % ("ALL PASSED" if not fails else "FAILED: " + ", ".join(fails)))
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
