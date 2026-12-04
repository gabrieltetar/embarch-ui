#!/usr/bin/env python3
"""A stand-in for embarch-core, just enough to drive embarch-ui's Live Study tab.

Serves the routes the tab touches, with fixtures for the states that are hard
to produce on a bench: an interrupted study, an unreadable one, a capped feed,
a `lagged` frame, and a study with neither a trace nor any data.
"""
import json, math, struct, sys, threading, time, zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

TOKEN = "stub-token"
SCHEMA = int(sys.argv[2]) if len(sys.argv) > 2 else 0

RUNNING = "aa" * 16
DONE = "bb" * 16
INTERRUPTED = "cc" * 16
UNREADABLE = "dd" * 16
BARE = "ee" * 16
# ui/086: two studies the listing does not carry, opened by id. CAPPED is a
# completed study whose `rail` has more placeable rows than the post-hoc strip
# cap (500,000); LIVEBIG is a running one whose dev-bench console overflows the
# live mark ring (20,000) before any browser asks for a snapshot.
CAPPED = "f1" * 16
LIVEBIG = "f2" * 16
CAPPED_ROWS = 500_000 + 3
LIVEBIG_LINES = 20_500
T0 = 1700000000000

STUDIES = {
    "keep": 50,
    "studies": [
        {"study_id": RUNNING, "study_name": "live-run", "status": "running",
         "started_utc_ms": 1700000000000,
         "steps": {"total": 1, "passed": 1, "failed": 0, "timed_out": 0, "unknown": 0},
         "taps": [{"name": "dev-bench", "encoding": "Text", "rendered": False},
                  {"name": "rail", "encoding": {"Samples": {"layout": "U16Le", "unit": "Milliamps", "channel_id": 0}}, "rendered": True},
                  {"name": "bds-status", "encoding": {"Struct": {"decoder": 0}}, "rendered": True}]},
        {"study_id": DONE, "study_name": "nightly", "status": "completed",
         "started_utc_ms": 1700000000000, "ended_utc_ms": 1700000045000,
         "steps": {"total": 2, "passed": 1, "failed": 1, "timed_out": 0, "unknown": 0},
         "taps": [{"name": "dev-bench", "encoding": "Text", "rendered": False},
                  {"name": "rail", "encoding": {"Samples": {"layout": "U16Le", "unit": "Milliamps", "channel_id": 0}}, "rendered": True},
                  {"name": "blob", "encoding": "Raw", "rendered": False}]},
        {"study_id": INTERRUPTED, "study_name": "killed-midway", "status": "interrupted",
         "started_utc_ms": 1700000000000,
         "steps": {"total": 1, "passed": 1, "failed": 0, "timed_out": 0, "unknown": 0},
         "taps": []},
        {"study_id": UNREADABLE, "status": "unknown",
         "note": "this build cannot read its events file: EOF while parsing a value"},
        {"study_id": BARE, "study_name": "no-taps-at-all", "status": "completed",
         "started_utc_ms": 1700000000000, "ended_utc_ms": 1700000001000,
         "steps": {"total": 1, "passed": 1, "failed": 0, "timed_out": 0, "unknown": 0},
         "taps": [{"name": "dev-bench", "encoding": "Text", "rendered": False}]},
    ],
}

STEPS = {
    DONE: {"study_name": "nightly", "timed": True, "steps": [
        {"index": 0, "step_name": "ble-connect", "outcome": "Pass", "reason": None,
         "delay_before_ms": 0, "started_utc_ms": 1700000000000, "ended_utc_ms": 1700000000250},
        {"index": 1, "step_name": "hrm-start", "outcome": "Fail", "reason": "ERR_PERMISSION",
         "delay_before_ms": 0, "started_utc_ms": 1700000000250, "ended_utc_ms": 1700000045000},
    ]},
    BARE: {"study_name": "no-taps-at-all", "timed": True, "steps": [
        {"index": 0, "step_name": "noop", "outcome": "Pass", "reason": None,
         "delay_before_ms": 0, "started_utc_ms": 1700000000000, "ended_utc_ms": 1700000001000},
    ]},
    INTERRUPTED: {"study_name": "killed-midway", "timed": False, "steps": [
        {"index": 0, "step_name": "ble-connect", "outcome": "Pass", "reason": None,
         "delay_before_ms": None, "started_utc_ms": None, "ended_utc_ms": None},
    ]},
}

STREAMS = {
    DONE: {"streams": [
        {"id": 0, "name": "dev-bench", "encoding": "Text", "rendered": False},
        {"id": 1, "name": "rail", "encoding": {"Samples": {"layout": "U16Le", "unit": "Milliamps", "channel_id": 0}}, "rendered": True},
        {"id": 2, "name": "blob", "encoding": "Raw", "rendered": False},
    ]},
    BARE: {"streams": [{"id": 0, "name": "dev-bench", "encoding": "Text", "rendered": False}]},
    RUNNING: {"streams": [
        {"id": 0, "name": "dev-bench", "encoding": "Text", "rendered": False},
        {"id": 1, "name": "rail", "encoding": {"Samples": {"layout": "U16Le", "unit": "Milliamps", "channel_id": 0}}, "rendered": True},
        {"id": 2, "name": "bds-status", "encoding": {"Struct": {"decoder": 0}}, "rendered": True},
    ]},
}

STEPS[CAPPED] = {"study_name": "capped-strip", "timed": True, "steps": [
    {"index": 0, "step_name": "soak", "outcome": "Pass", "reason": None,
     "delay_before_ms": 0, "started_utc_ms": T0, "ended_utc_ms": T0 + CAPPED_ROWS + 10}]}
STEPS[LIVEBIG] = {"study_name": "live-big", "timed": True, "steps": [
    {"index": 0, "step_name": "chatter", "outcome": "Pass", "reason": None,
     "delay_before_ms": 0, "started_utc_ms": T0, "ended_utc_ms": None}]}
STREAMS[CAPPED] = {"streams": [
    {"id": 0, "name": "rail", "encoding": {"Samples": {"layout": "U16Le", "unit": "Milliamps", "channel_id": 0}}, "rendered": True}]}
STREAMS[LIVEBIG] = {"streams": [{"id": 0, "name": "dev-bench", "encoding": "Text", "rendered": False}]}

ANALOG_ID = "f3" * 16
ANALOG_TAP = "mic"
ANALOG_HZ = 32_000
ANALOG_FRAMES = 256
ANALOG_BLOCKS_PER_S = ANALOG_HZ // ANALOG_FRAMES
ANALOG_BITS = 12
ANALOG_MID = 2048
ANALOG_SWING = 1500
ANALOG_TONE_HZ = 50
ANALOG_VARIANTS = 5
ANALOG_RUN = {"seconds": 300, "sent": 0, "finished": False, "raw_reads_after_finish": 0, "blocks": []}
ANALOG_LOCK = threading.Lock()
STEPS[ANALOG_ID] = {"study_name": "analog-soak", "timed": True, "steps": [
    {"index": 0, "step_name": "capture", "outcome": "Pass", "reason": None,
     "delay_before_ms": 0, "started_utc_ms": T0, "ended_utc_ms": None}]}
STREAMS[ANALOG_ID] = {"streams": [{"id": 1, "name": ANALOG_TAP, "encoding": "Raw", "rendered": False}]}


def _analog_header():
    text = lambda s, n: s.encode().ljust(n, b"\0")
    body = (b"EAH1" + struct.pack("<IBBBBBH", ANALOG_HZ, ANALOG_BITS, 1, 4, 0, 1, 3300)
            + text("A0", 16) + text("stub-board", 24) + text("v0", 16))
    return body + struct.pack("<I", zlib.crc32(body))


def _analog_codes(variant):
    first = variant * ANALOG_FRAMES
    return [ANALOG_MID + round(ANALOG_SWING * math.sin(2 * math.pi * ANALOG_TONE_HZ * (first + i) / ANALOG_HZ))
            for i in range(ANALOG_FRAMES)]


ANALOG_HEADER = _analog_header()
ANALOG_CODES = [_analog_codes(v) for v in range(ANALOG_VARIANTS)]
ANALOG_CODE_BYTES = [struct.pack("<%dh" % ANALOG_FRAMES, *c) for c in ANALOG_CODES]


def analog_block(index):
    body = b"EAB1" + struct.pack("<II", index * ANALOG_FRAMES, 0) + ANALOG_CODE_BYTES[index % ANALOG_VARIANTS]
    return body + struct.pack("<I", zlib.crc32(body))


def analog_batch(index, first_utc_ms):
    samples = ",".join(
        '{"rx_utc_ms":%d,"value":%d.0,"unit":"Raw","channel_id":0}' % (first_utc_ms + i * 1000 // ANALOG_HZ, code)
        for i, code in enumerate(ANALOG_CODES[index % ANALOG_VARIANTS]))
    return ('{"kind":"SampleBatch","study_id":"%s","stream_id":1,"stream_name":"%s","samples":[%s],'
            '"core_rx_utc_ms":%d}' % (ANALOG_ID, ANALOG_TAP, samples, first_utc_ms)).encode()


def analog_capture():
    with ANALOG_LOCK:
        if ANALOG_RUN["finished"]:
            ANALOG_RUN["raw_reads_after_finish"] += 1
        return ANALOG_HEADER + b"".join(ANALOG_RUN["blocks"])

_capped_rail = []


def capped_rail():
    if not _capped_rail:
        _capped_rail.append(("rx_utc_ms,step_name,value,unit,channel_id,core_rx_utc_ms\n" + "".join(
            "%d,soak,%.3f,Milliamps,0,%d\n" % (i, 1.5 + (i % 7) * 0.25, T0 + i)
            for i in range(CAPPED_ROWS))).encode())
    return _capped_rail[0]


CAPTURES = {
    (DONE, "dev-bench"): b"booted\nuart:~$ hrm_start\nERR_PERMISSION\na line with no newline",
    (DONE, "rail"): ("rx_utc_ms,step_name,value,unit,channel_id\n" + "".join(
        "%d,ble-connect,%.3f,Milliamps,0\n" % (1700000000000 + i * 10, 1.5 + (i % 7) * 0.25)
        for i in range(300))).encode(),
    (DONE, "blob"): bytes(range(256)),
    (BARE, "dev-bench"): b"",
}


# The running study's `rail` capture: short while the run is live, longer once
# its StatusChanged frame has been sent (ui/085). Reset when the live stream closes.
RUN_FINISHED = [False]
RUN_OPENED = threading.Event()
RUN_OPENED_TIMEOUT_S = 120
RUN_RAIL_SHORT, RUN_RAIL_FULL = 3, 40


def running_rail():
    n = RUN_RAIL_FULL if RUN_FINISHED[0] else RUN_RAIL_SHORT
    return ("rx_utc_ms,step_name,value,unit,channel_id\n" + "".join(
        "%d,ble-connect,%.3f,Milliamps,0\n" % (1700000000000 + i * 10, 1.5 + (i % 7) * 0.25)
        for i in range(n))).encode()


# ui/101: a host study that stops at a `Prompt`. It is not in the listing, nor
# does `GET /study/<id>` know it, until `POST /_stub/prompt/start` (no auth: the
# drive's own control surface). Then it is `running` with a `pending_prompt`,
# its event stream carries `PromptPending`/`PromptResolved`, and
# `POST /study/<id>/prompt` answers it (or returns 409 in `conflict` mode).
# `start` takes an optional `bench_config`, carried on the pending prompt;
# `answer_delay {ms}` holds the answer's reply that long after its resolve
# frame is queued, so the frame reaches the UI first.
PROMPTING = "a1" * 16
PROMPT = {"on": False, "pending": None, "frames": [], "answers": [], "conflict": False, "answer_delay_ms": 0}
PROMPT_LOCK = threading.Lock()


def _prompt_frame(obj):
    PROMPT["frames"].append(b"data: " + json.dumps(obj).encode() + b"\n\n")


def prompt_open(prompt_id, text, deadline_in_ms, bench_config=None, session=None):
    now = int(time.time() * 1000)
    with PROMPT_LOCK:
        PROMPT["on"] = True
        PROMPT["pending"] = {"prompt_id": prompt_id, "list": "Steps", "step_index": 2,
                             "step_name": "swap the cable", "text": text,
                             "opened_utc_ms": now, "deadline_utc_ms": now + deadline_in_ms}
        # The bench configuration a step names (`embarch-core` decision 107):
        # present only when the drive asks, as Core leaves it out for None.
        if bench_config is not None:
            PROMPT["pending"]["bench_config"] = bench_config
        # A device study's session prompt (`embarch-core` decision 127): present
        # only when the drive asks, as Core leaves it out for a host study.
        if session is not None:
            PROMPT["pending"]["session"] = session
        _prompt_frame(dict(PROMPT["pending"], kind="PromptPending", study_id=PROMPTING))


def prompt_resolve(prompt_id, answer, answered_by):
    with PROMPT_LOCK:
        PROMPT["pending"] = None
        _prompt_frame({"kind": "PromptResolved", "study_id": PROMPTING, "prompt_id": prompt_id,
                       "answer": answer, "answered_by": answered_by,
                       "resolved_utc_ms": int(time.time() * 1000)})


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def _json(self, obj, code=200):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _bytes(self, body, ctype="application/octet-stream", code=200):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _text(self, msg, code=404):
        self._bytes(msg.encode(), "text/plain", code)

    def do_GET(self):
        if self.headers.get("authorization") != "Bearer " + TOKEN:
            return self._text("unauthorized", 401)
        path = urlparse(self.path).path
        parts = [p for p in path.split("/") if p]

        if path == "/status":
            return self._json({"status": "ok", "probes": [],
                               "study_designer_schema_version": SCHEMA})
        if path == "/studies":
            if PROMPT["on"]:
                extra = {"study_id": PROMPTING, "study_name": "prompting", "status": "running",
                         "started_utc_ms": T0, "steps": {"total": 3, "passed": 0, "failed": 0,
                                                         "timed_out": 0, "unknown": 0}, "taps": []}
                return self._json(dict(STUDIES, studies=STUDIES["studies"] + [extra]))
            return self._json(STUDIES)
        if path == "/alerts" or path == "/probes/enrolled" or path == "/signals":
            return self._json([])
        if path == "/logs/recent":
            return self._json({"lines": []})
        if path == "/dev-bench/port":
            return self._text("no dev-bench", 404)

        if len(parts) >= 2 and parts[0] == "study":
            sid = parts[1]
            if len(parts) == 2:
                if sid == PROMPTING and PROMPT["on"]:
                    return self._json({"status": "running", "current_step": 2, "total_steps": 3,
                                       "result": None, "reason": None,
                                       "pending_prompt": PROMPT["pending"]})
                if sid in (RUNNING, LIVEBIG):
                    return self._json({"status": "running", "current_step": 0,
                                       "total_steps": 3, "result": None, "reason": None})
                if sid == ANALOG_ID:
                    done = ANALOG_RUN["finished"]
                    return self._json({"status": "completed" if done else "running", "current_step": 0,
                                       "total_steps": 1, "result": None, "reason": None})
                return self._text("no study job found (Core has restarted since)", 404)
            if parts[2] == "log" and sid == RUNNING:
                RUN_OPENED.set()
            if parts[2] == "steps":
                if sid in STEPS:
                    return self._json(STEPS[sid])
                if sid == UNREADABLE:
                    return self._text("has an events.json this build cannot read", 422)
                return self._text("no events.json", 404)
            if parts[2] == "streams":
                if sid in STREAMS:
                    return self._json(STREAMS[sid])
                return self._text("no captured streams", 404)
            if parts[2] == "stream" and len(parts) >= 4:
                body = CAPTURES.get((sid, parts[3]))
                if sid == RUNNING and parts[3] == "rail":
                    body = running_rail()
                if sid == CAPPED and parts[3] == "rail":
                    body = capped_rail()
                if sid == ANALOG_ID and parts[3] == ANALOG_TAP:
                    body = analog_capture()
                if body is None:
                    return self._text("no such tap", 404)
                return self._bytes(body)
            if parts[2] == "events":
                if sid == PROMPTING:
                    return self._sse_prompt()
                return self._sse(sid)
        return self._text("not found in the stub", 404)

    def _sse_prompt(self):
        """Holds open, sending each frame queued after it connected (no replay,
        like Core's stream). Ends on `reset`."""
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        sent = len(PROMPT["frames"])
        try:
            while PROMPT["on"]:
                while sent < len(PROMPT["frames"]):
                    self.wfile.write(PROMPT["frames"][sent])
                    sent += 1
                self.wfile.flush()
                time.sleep(0.1)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_POST(self):
        length = int(self.headers.get("content-length") or 0)
        raw = self.rfile.read(length) if length else b""
        body = json.loads(raw) if raw else {}
        path = urlparse(self.path).path
        if path.startswith("/_stub/prompt/"):
            op = path.rsplit("/", 1)[1]
            if op == "start":
                prompt_open(body.get("prompt_id", 1), body.get("text", "Move the probe to J4, then confirm"),
                            body.get("deadline_in_ms", 120000), body.get("bench_config"), body.get("session"))
            elif op == "resolve":
                prompt_resolve(body["prompt_id"], body["answer"], body.get("answered_by"))
            elif op == "conflict":
                PROMPT["conflict"] = bool(body.get("on", True))
            elif op == "answer_delay":
                PROMPT["answer_delay_ms"] = int(body.get("ms", 0))
            elif op == "answers":
                return self._json({"answers": PROMPT["answers"]})
            elif op == "reset":
                PROMPT.update(on=False, pending=None, frames=[], answers=[], conflict=False, answer_delay_ms=0)
            return self._json({"ok": True})
        if path.startswith("/_stub/analog/"):
            op = path.rsplit("/", 1)[1]
            with ANALOG_LOCK:
                if op == "start":
                    ANALOG_RUN.update(seconds=float(body.get("seconds", 300)), sent=0, finished=False,
                                      raw_reads_after_finish=0, blocks=[])
                return self._json({k: v for k, v in ANALOG_RUN.items() if k != "blocks"})
        if self.headers.get("authorization") != "Bearer " + TOKEN:
            return self._text("unauthorized", 401)
        parts = [p for p in path.split("/") if p]
        if len(parts) == 3 and parts[0] == "study" and parts[1] == PROMPTING and parts[2] == "prompt":
            PROMPT["answers"].append(body)
            if PROMPT["conflict"] or PROMPT["pending"] is None \
                    or PROMPT["pending"]["prompt_id"] != body.get("prompt_id"):
                return self._text("prompt %s is not the one waiting" % body.get("prompt_id"), 409)
            # Core's checks on a session answer (decision 127), the refusals
            # leaving the prompt pending: `400` with the reason.
            session = PROMPT["pending"].get("session")
            if session and session["phase"] == "done" and body.get("answer") != "confirmed":
                return self._text("a session's Done can only be confirmed", 400)
            if session and session["phase"] == "start" and body.get("answer") == "confirmed":
                given = {f.get("name"): f.get("value", "") for f in body.get("run_fields", [])}
                for f in session["run_fields"]:
                    if f["required"] and not given.get(f["name"], "").strip():
                        return self._text("run field '%s' is required" % f["name"], 400)
            elif body.get("run_fields"):
                return self._text("run fields are only taken on a session Start", 400)
            prompt_resolve(body["prompt_id"], body["answer"], body.get("answered_by"))
            if PROMPT["answer_delay_ms"]:
                time.sleep(PROMPT["answer_delay_ms"] / 1000.0)
            return self._json({"study_id": PROMPTING, "prompt_id": body["prompt_id"],
                               "answer": body["answer"], "answered_by": body.get("answered_by"),
                               "status": "running"})
        return self._text("not found in the stub", 404)

    def _sse_big(self, sid):
        """Overflows the live mark ring, then holds the stream open for a minute."""
        try:
            per = 500
            for c in range(LIVEBIG_LINES // per):
                text = "".join("line %d\n" % (c * per + j) for j in range(per))
                body = ("data: " + json.dumps({
                    "kind": "StreamText", "study_id": sid, "stream_id": 0,
                    "stream_name": "dev-bench", "step_index": 0,
                    "rx_utc_ms": 1000 + c, "core_rx_utc_ms": T0 + c * 10,
                    "text": text}) + "\n\n").encode()
                self.wfile.write(body)
            self.wfile.flush()
            time.sleep(60)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _sse_analog(self):
        try:
            blocks = int(ANALOG_RUN["seconds"] * ANALOG_BLOCKS_PER_S)
            start = time.monotonic()
            first_utc_ms = int(time.time() * 1000)
            for index in range(blocks):
                delay = start + index / ANALOG_BLOCKS_PER_S - time.monotonic()
                if delay > 0:
                    time.sleep(delay)
                self.wfile.write(b"data: " + analog_batch(index, first_utc_ms + index * ANALOG_FRAMES * 1000 // ANALOG_HZ)
                                 + b"\n\n")
                self.wfile.flush()
                with ANALOG_LOCK:
                    ANALOG_RUN["blocks"].append(analog_block(index))
                    ANALOG_RUN["sent"] = index + 1
            with ANALOG_LOCK:
                ANALOG_RUN["finished"] = True
            self.wfile.write(b"data: " + json.dumps({"kind": "StatusChanged", "study_id": ANALOG_ID,
                                                      "status": "completed", "reason": None}).encode() + b"\n\n")
            self.wfile.flush()
            time.sleep(5)
        except (BrokenPipeError, ConnectionResetError):
            pass

    # ---- the live stream ---------------------------------------------------
    def _sse(self, sid):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        if sid == LIVEBIG:
            return self._sse_big(sid)
        if sid == ANALOG_ID:
            return self._sse_analog()

        def frame(obj, name=None):
            out = b""
            if name:
                out += b"event: " + name.encode() + b"\n"
            out += b"data: " + json.dumps(obj).encode() + b"\n\n"
            return out

        try:
            # A console chunk that ends mid-line, then one that finishes it.
            self.wfile.write(frame({"kind": "StreamText", "study_id": sid, "stream_id": 0,
                                    "stream_name": "dev-bench", "step_index": 0,
                                    "rx_utc_ms": 1700000000000, "text": "booted\nuart:~$ hal"}))
            self.wfile.flush()
            time.sleep(0.2)
            self.wfile.write(frame({"kind": "StreamText", "study_id": sid, "stream_id": 0,
                                    "stream_name": "dev-bench", "step_index": 0,
                                    "rx_utc_ms": 1700000000100, "text": "f a line\nstill arriving"}))
            self.wfile.write(frame({"kind": "SampleBatch", "study_id": sid, "stream_id": 1,
                                    "stream_name": "rail",
                                    "samples": [{"rx_utc_ms": 1700000000000 + i * 10,
                                                 "step_name": "ble-connect",
                                                 "value": 1.5 + (i % 5) * 0.2,
                                                 "unit": "Milliamps", "channel_id": 0}
                                                for i in range(20)]}))
            # A `chart_field` value (`embarch-study-designer` decision 52's
            # live half) — one per declared field, exercising the same "samples"
            # frame shape `SampleBatch` above already drives, labelled with its
            # own field name.
            self.wfile.write(frame({"kind": "StructChartValue", "study_id": sid,
                                    "stream_id": 2, "stream_name": "bds-status",
                                    "field_name": "offset", "value": 42.5,
                                    "core_rx_utc_ms": 1700000000050}))
            self.wfile.write(frame({"kind": "StepCompleted", "study_id": sid, "step_index": 0,
                                    "result": {"step_name": "ble-connect", "outcome": "Pass",
                                               "captured_data": None}}))
            # The one frame a client must surface rather than swallow.
            self.wfile.write(frame({}, None).replace(b"data: {}", b"data: 7").replace(
                b"\n\n", b"\n\n") if False else b"event: lagged\ndata: 7\n\n")
            self.wfile.flush()
            if sid == RUNNING:
                RUN_OPENED.wait(RUN_OPENED_TIMEOUT_S)
            time.sleep(0.3)
            self.wfile.write(frame({"kind": "StepCompleted", "study_id": sid, "step_index": 1,
                                    "result": {"step_name": "hrm-start",
                                               "outcome": {"Fail": {"reason": "ERR_PERMISSION"}},
                                               "captured_data": None}}))
            self.wfile.flush()
            time.sleep(1.5)
            RUN_FINISHED[0] = True
            self.wfile.write(frame({"kind": "StatusChanged", "study_id": sid,
                                    "status": "failed", "reason": "step 2 ('hrm-start') failed (ERR_PERMISSION)"}))
            self.wfile.flush()
            time.sleep(5)
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            if sid == RUNNING:
                RUN_FINISHED[0] = False
                RUN_OPENED.clear()


if __name__ == "__main__":
    port = int(sys.argv[1])
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
