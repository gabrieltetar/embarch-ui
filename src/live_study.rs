//! The Live Study tab's server side: one session per study, subscribed once
//! to embarch-core's live event stream, holding everything that arrived so
//! far in bounded rings.
//!
//! # Why the rings are here and not in the browser
//!
//! A browser that opens the tab mid-run, or reloads it, has missed
//! everything Core pushed before it connected — Core keeps no replay
//! (`embarch-core` decision 41) and a second subscription would start at
//! "now" with a hole of unknown size. So embarch-ui subscribes **once**, per
//! study, and keeps the run so far; a browser connecting to
//! `GET /api/live/events` gets a **snapshot frame first** and incremental
//! frames after it. That is the whole mechanism that makes opening mid-run,
//! and reloading mid-run, work at all.
//!
//! It also means a second tab costs Core nothing, the same way the
//! Dashboard's single `poll_loop` does.
//!
//! # What is bounded, and what says so
//!
//! Every ring here has a cap and **counts what it dropped**. A capped ring
//! that silently discarded its oldest would make a short feed and a complete
//! one indistinguishable, which is the one thing a person reading a run
//! cannot afford. The counts ride in the snapshot and in the incremental
//! frames, and `assets/app.js` renders them ("showing the last 5,000 of
//! 8,412").
//!
//! # What this module refuses to do
//!
//! **It does not reframe a console.** A `StreamText` chunk arrives exactly
//! as Core read it off the wire and can end mid-line and mid-UTF-8
//! (`embarch-core` decision 70). Lines are assembled *here*, carrying the
//! partial remainder between chunks, and the remainder is published as a
//! partial line rather than padded into a whole one.
//!
//! **It does not decide a study's status.** Status comes from Core — live
//! over the stream, polled when the stream will not open or drops — and
//! `lagged` is surfaced, never swallowed.

use std::collections::{BTreeMap, VecDeque};
use std::sync::{Arc, Mutex as StdMutex};

use embarch_core_client::{
    CoreClient, FollowItem, FollowMode, FollowOptions, PendingPrompt, PromptAnswerRequest, RunFieldAnswer,
    StudyEvent,
};
use crate::trace::{self, ClockAnchor, Projection};
use axum::extract::State;
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::IntoResponse;
use serde::Serialize;
use std::convert::Infallible;
use serde_json::{json, Value};
use tokio::sync::broadcast;

/// The chronological feed. 5,000 rows is several minutes of a chatty study
/// and about a megabyte of JSON in the snapshot frame — past that a browser
/// is rendering a log it cannot read, and the disk record is the right tool.
const MAX_FEED_EVENTS: usize = 5_000;
/// Per `Text` tap. Two caps, because either one alone is escapable: 2,000
/// lines of 4 KB each, or 256 KB in one line.
const MAX_CONSOLE_LINES: usize = 2_000;
const MAX_CONSOLE_BYTES: usize = 256 * 1024;
/// A single line longer than this is cut, and the cut is stated on the line.
/// A console that streams a megabyte with no newline in it is a binary tap
/// declared as `Text`, and the honest answer is to say so rather than to
/// grow without bound.
const MAX_CONSOLE_LINE_BYTES: usize = 8 * 1024;
/// Per sample tap, drawn one point per sample up to this many. Past it the
/// series folds into min/max columns (see [`Series`]) rather than dropping
/// samples, so a burst a few milliseconds long keeps its peak in a run of
/// 9.6 M samples (5 minutes at 32 ksps). Dropping the oldest instead would
/// silently change what "the whole run" means mid-run.
const MAX_SERIES_POINTS: usize = 50_000;
/// Columns a binned series holds at most. Each is one drawn stroke from its
/// minimum to its maximum, so this is a bound on what the browser draws and
/// on a snapshot's size, set above the width of a 4K screen: a column is never
/// wider than a pixel it could not have drawn anyway.
pub(crate) const MAX_SERIES_COLUMNS: usize = 4_000;
/// Resolution assumed for the ADC rails of a `Unit::Raw` series. **Assumed,
/// not read:** the resolution is in the start header of an analog tap's
/// record, which Core does not forward to the live view, and a tap's source
/// declaration carries a rate and a channel but no resolution. Decision 11 of
/// the analog-capture work says the live view has raw 12-bit codes, and the
/// only converter this feeds is a 12-bit one.
const ADC_RESOLUTION_BITS_ASSUMED: u32 = 12;
const SAMPLE_FEED_ROW_INTERVAL_MS: u64 = 1_000;
/// `embarch-study-designer`'s own `MAX_STEPS_PER_STUDY`. Stated rather than
/// imported because it bounds a `Vec` here, not a `heapless` buffer.
const MAX_STEPS: usize = 64;
/// How many sessions are kept. A finished session is worth keeping so the
/// tab can be reopened on it without a disk read; a dozen of them is not.
const MAX_SESSIONS: usize = 8;
/// How often the UI asks Core which studies are running, so a prompt in one
/// it did not start still reaches the modal. Measured: no; chosen so a prompt
/// that waits minutes is seen within seconds.
const WATCH_INTERVAL_SECS: u64 = 3;

/// Frames a browser can receive. One JSON object per SSE frame, `kind`-
/// tagged the way Core's own events are.
///
/// Serialized once on the session's own thread and broadcast as a `String`:
/// a study with a power tap and two consoles can have several subscribers,
/// and serializing per subscriber would do the same work three times.
fn frame(kind: &str, mut value: Value) -> String {
    if let Value::Object(map) = &mut value {
        map.insert("kind".to_string(), Value::String(kind.to_string()));
    }
    value.to_string()
}

/// One line of a console, or the partial remainder at its end.
#[derive(Debug, Clone, Serialize)]
pub struct ConsoleLine {
    /// Monotonic within a session, so a browser can tell a re-sent line from
    /// a new one after a reconnect.
    seq: u64,
    step_index: u32,
    rx_utc_ms: u64,
    text: String,
    /// Set on a line this module cut at [`MAX_CONSOLE_LINE_BYTES`]. The UI
    /// marks it; a cut line that read as a whole one would be this module
    /// inventing a line ending, which is the thing it exists not to do.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    truncated: bool,
}

#[derive(Debug, Default)]
struct Console {
    lines: VecDeque<ConsoleLine>,
    bytes: usize,
    /// Bytes arrived since the last newline — **not** a line yet, and shown
    /// as a partial one.
    partial: String,
    partial_step: u32,
    partial_rx_utc_ms: u64,
    /// Lines dropped off the front because a cap was hit.
    dropped: u64,
    /// Every line this tap has ever produced, dropped ones included.
    total: u64,
}

impl Console {
    /// Feeds one verbatim chunk in, returning the lines it completed.
    ///
    /// Splitting on `\n` only, and trimming a trailing `\r` — a DUT shell
    /// speaking CRLF would otherwise put a stray carriage return at the end
    /// of every line. Nothing else about the text is touched: no ANSI
    /// stripping, no whitespace trimming, no prompt detection.
    fn push_chunk(
        &mut self,
        seq: &mut u64,
        step_index: u32,
        rx_utc_ms: u64,
        text: &str,
    ) -> Vec<ConsoleLine> {
        if self.partial.is_empty() {
            self.partial_step = step_index;
            self.partial_rx_utc_ms = rx_utc_ms;
        }
        self.partial.push_str(text);

        let mut completed = Vec::new();
        while let Some(at) = self.partial.find('\n') {
            let mut line: String = self.partial.drain(..=at).collect();
            line.pop(); // the '\n'
            if line.ends_with('\r') {
                line.pop();
            }
            let truncated = line.len() > MAX_CONSOLE_LINE_BYTES;
            if truncated {
                // On a char boundary: `text` is already a `String`, and
                // cutting mid-character would produce a panic rather than a
                // short line.
                let mut cut = MAX_CONSOLE_LINE_BYTES;
                while cut > 0 && !line.is_char_boundary(cut) {
                    cut -= 1;
                }
                line.truncate(cut);
            }
            *seq += 1;
            self.total += 1;
            let entry = ConsoleLine {
                seq: *seq,
                step_index: self.partial_step,
                rx_utc_ms: self.partial_rx_utc_ms,
                text: line,
                truncated,
            };
            self.bytes += entry.text.len();
            self.lines.push_back(entry.clone());
            completed.push(entry);
            self.partial_step = step_index;
            self.partial_rx_utc_ms = rx_utc_ms;
        }

        // No newline left. A partial that has outgrown the line cap is a
        // tap that never sends one: publish the cap's worth as a finished
        // line marked cut, instead of growing (and re-sending) it forever.
        while self.partial.len() > MAX_CONSOLE_LINE_BYTES {
            let mut cut = MAX_CONSOLE_LINE_BYTES;
            while cut > 0 && !self.partial.is_char_boundary(cut) {
                cut -= 1;
            }
            if cut == 0 {
                break;
            }
            let line: String = self.partial.drain(..cut).collect();
            *seq += 1;
            self.total += 1;
            let entry = ConsoleLine {
                seq: *seq,
                step_index: self.partial_step,
                rx_utc_ms: self.partial_rx_utc_ms,
                text: line,
                truncated: true,
            };
            self.bytes += entry.text.len();
            self.lines.push_back(entry.clone());
            completed.push(entry);
            self.partial_step = step_index;
            self.partial_rx_utc_ms = rx_utc_ms;
        }

        while self.lines.len() > MAX_CONSOLE_LINES || self.bytes > MAX_CONSOLE_BYTES {
            match self.lines.pop_front() {
                Some(gone) => {
                    self.bytes = self.bytes.saturating_sub(gone.text.len());
                    self.dropped += 1;
                }
                None => break,
            }
        }
        completed
    }

    fn to_json(&self, tap: &str) -> Value {
        json!({
            "tap": tap,
            "lines": self.lines.iter().collect::<Vec<_>>(),
            "partial": self.partial,
            "dropped": self.dropped,
            "total": self.total,
        })
    }
}

/// The ADC rails of a `bits`-bit unsigned converter: code 0 and the top code.
pub(crate) fn adc_rails(bits: u32) -> [f64; 2] {
    [0.0, f64::from((1u32 << bits) - 1)]
}

/// One drawn column of a binned series: the arrival stamp of its first
/// sample, the extremes of every sample folded into it, and how many that is.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Column {
    x: f64,
    min: f64,
    max: f64,
    n: u32,
}

impl Column {
    fn json(&self) -> Value {
        json!([self.x, self.min, self.max])
    }
}

/// One tap's live sample series.
///
/// **Never truncated, and a peak is never dropped.** Up to
/// [`MAX_SERIES_POINTS`] every sample is a point. Past it the series is folded
/// into at most [`MAX_SERIES_COLUMNS`] columns of `per_column` consecutive
/// samples, each keeping its **minimum and maximum**; when the columns run
/// out, neighbours merge pairwise and `per_column` doubles. Merging min/max is
/// exact, so a column's extremes are the extremes of the samples it stands
/// for, however many times the series has been folded. (The earlier one-in-N
/// decimation kept about one sample in 200 of a 5-minute 32 ksps series and
/// lost every burst a few milliseconds long.)
#[derive(Debug, Default)]
pub(crate) struct Series {
    /// Raw points, `[arrival ms, value]`. Empty once the series is binned.
    points: Vec<[f64; 2]>,
    /// Min/max columns. Empty until `points` passes the cap.
    columns: Vec<Column>,
    pub(crate) unit: Option<String>,
    /// Samples folded into each column. 1 while the series is still points.
    per_column: u32,
    /// Every sample this tap has produced.
    total: u64,
    /// Set only for a series fed by `StudyEvent::StructChartValue` — the
    /// layout's declared `chart_field`, so the browser can label the plot
    /// "stream · field" instead of a bare tap name. `None` for an ordinary
    /// `SampleBatch` series, which has no field to name.
    field_name: Option<String>,
    /// First column a browser has not seen yet. A frame carries only the
    /// columns from here on.
    dirty_from: usize,
    /// The browser's copy is out of step in more than its tail — the series
    /// just turned into columns, or two columns were merged — so the next
    /// frame carries all of them.
    replace: bool,
    /// ADC rails `[low, high]`, for a series of raw codes only.
    pub(crate) rails: Option<[f64; 2]>,
    /// Blocks (one `SampleBatch` each) with at least one sample at a rail.
    clipped_blocks: u64,
    /// Samples at a rail, over the whole run.
    clipped_samples: u64,
    feed_blocks: u64,
    feed_samples: u64,
    feed_row_at_ms: Option<u64>,
}

impl Series {
    fn per_column(&self) -> u32 {
        self.per_column.max(1)
    }

    fn take_feed_counts(&mut self, samples: u64, at_ms: Option<u64>) -> Option<(u64, u64)> {
        self.feed_blocks += 1;
        self.feed_samples += samples;
        let at_ms = at_ms?;
        if self
            .feed_row_at_ms
            .is_some_and(|last| last.abs_diff(at_ms) < SAMPLE_FEED_ROW_INTERVAL_MS)
        {
            return None;
        }
        self.feed_row_at_ms = Some(at_ms);
        let counts = (self.feed_blocks, self.feed_samples);
        self.feed_blocks = 0;
        self.feed_samples = 0;
        Some(counts)
    }

    fn is_binned(&self) -> bool {
        !self.columns.is_empty()
    }

    /// Takes one sample. Returns the point to append to a browser's copy while
    /// the series is still points; `None` once it is columns.
    fn push(&mut self, rx_utc_ms: u64, value: f64) -> Option<[f64; 2]> {
        self.push_at(rx_utc_ms as f64, value)
    }

    pub(crate) fn push_at(&mut self, x: f64, value: f64) -> Option<[f64; 2]> {
        self.total += 1;
        if self.is_binned() {
            self.push_column(x, value);
            return None;
        }
        self.points.push([x, value]);
        if self.points.len() > MAX_SERIES_POINTS {
            self.bin();
            return None;
        }
        Some([x, value])
    }

    fn push_column(&mut self, x: f64, value: f64) {
        let per_column = self.per_column();
        if let Some(last) = self.columns.last_mut() {
            if last.n < per_column {
                last.min = last.min.min(value);
                last.max = last.max.max(value);
                last.n += 1;
                self.dirty_from = self.dirty_from.min(self.columns.len() - 1);
                return;
            }
        }
        self.columns.push(Column { x, min: value, max: value, n: 1 });
        if self.columns.len() > MAX_SERIES_COLUMNS {
            self.merge_pairs();
        }
    }

    /// Turns the points into columns, the smallest power-of-two width that
    /// fits [`MAX_SERIES_COLUMNS`].
    fn bin(&mut self) {
        let mut per_column = 1u32;
        while self.points.len().div_ceil(per_column as usize) > MAX_SERIES_COLUMNS {
            per_column *= 2;
        }
        self.per_column = per_column;
        self.columns = self
            .points
            .chunks(per_column as usize)
            .map(|chunk| Column {
                x: chunk[0][0],
                min: chunk.iter().map(|p| p[1]).fold(f64::INFINITY, f64::min),
                max: chunk.iter().map(|p| p[1]).fold(f64::NEG_INFINITY, f64::max),
                n: chunk.len() as u32,
            })
            .collect();
        self.points = Vec::new();
        self.replace = true;
    }

    fn merge_pairs(&mut self) {
        self.columns = self
            .columns
            .chunks(2)
            .map(|pair| match pair {
                [a, b] => Column { x: a.x, min: a.min.min(b.min), max: a.max.max(b.max), n: a.n + b.n },
                [a] => *a,
                _ => unreachable!("chunks(2) yields one or two"),
            })
            .collect();
        self.per_column = self.per_column().saturating_mul(2);
        self.replace = true;
    }

    /// Counts a block's samples at the rails. Only a series of raw codes has
    /// rails; the unit is what says so.
    pub(crate) fn note_block(&mut self, values: &[f64]) -> bool {
        let Some([lo, hi]) = self.rails else { return false };
        let at_rail = values.iter().filter(|v| **v <= lo || **v >= hi).count() as u64;
        self.clipped_samples += at_rail;
        if at_rail > 0 {
            self.clipped_blocks += 1;
        }
        at_rail > 0
    }

    /// The columns a browser has not seen, and whether they replace its copy.
    fn take_columns(&mut self) -> (usize, bool, Vec<Value>) {
        let from = if self.replace { 0 } else { self.dirty_from.min(self.columns.len()) };
        let out = self.columns[from..].iter().map(Column::json).collect();
        let replace = self.replace;
        self.replace = false;
        // The last column is still filling, so it is sent again next time.
        self.dirty_from = self.columns.len().saturating_sub(1);
        (from, replace, out)
    }

    pub(crate) fn to_json(&self, tap: &str) -> Value {
        json!({
            "tap": tap,
            "points": self.points,
            "columns": self.columns.iter().map(Column::json).collect::<Vec<_>>(),
            "unit": self.unit,
            "stride": self.per_column(),
            "total": self.total,
            "field_name": self.field_name,
            "rails": self.rails,
            "clipped_blocks": self.clipped_blocks,
            "clipped_samples": self.clipped_samples,
        })
    }
}

// ---- the live Time chart ----------------------------------------------------
//
// **The same chart the Live Study tab draws off disk, fed as the run happens.**
// `src/time_chart.rs` builds it post-hoc from rendered files; this builds it
// from the events Core pushes, through the same [`crate::trace::Projection`]
// and the same row decoder, so a run watched live and the same run reloaded
// afterwards are one picture rather than two.
//
// Three rules, and every one of them is about not moving something a reader has
// already looked at:
//
// 1. **A mark is never placed eagerly.** A lane stores each mark's
//    `core_rx_utc_ms` only; placement happens when a frame is serialized. This
//    is sound because anchors append monotonically in the host clock — a new
//    anchor can never land *between* two existing ones — so a mark already
//    bracketed never moves, and only marks past the last anchor are affected,
//    which the projection already refuses to place.
// 2. **A tier is never silently promoted.** The axis exists once the trace has
//    given two frames carrying both clocks, and not before; until then the tab
//    says it is waiting. Where a placement genuinely must change, the epoch
//    bumps and the browser re-snapshots.
// 3. **A non-monotone anchor is rejected and counted, never inserted.**
//    `current_utc_ms()` is not monotonic — an NTP correction mid-capture makes
//    an arrival go backwards — and the post-hoc path sorts and dedups its
//    anchors, which an append-only live push cannot do. A backwards anchor
//    would break `project_ms`'s binary-search precondition and land a mark
//    anywhere.

/// Marks kept per lane, live. A ring like every other here, and it counts what
/// it dropped for the same reason: a short chart and a complete one must not
/// look alike.
const MAX_LIVE_MARKS: usize = 20_000;
/// Anchors kept. One per record-carrying frame — a few thousand across a long
/// capture at the outpost's own frame rate, and the projection binary-searches
/// them, so this is a bound on memory rather than on fidelity.
const MAX_LIVE_ANCHORS: usize = 200_000;
/// How often a `time_chart` frame goes out at most. A traced study pushes a
/// frame every few milliseconds; redrawing per frame would send the browser
/// pictures the compositor never shows.
const TIME_CHART_MIN_INTERVAL: std::time::Duration = std::time::Duration::from_millis(400);

/// One event on a lane, **unplaced**.
#[derive(Debug, Clone)]
struct LiveMark {
    core_rx_utc_ms: u64,
    sub: String,
    label: String,
}

/// One lane of live marks.
#[derive(Debug, Default)]
struct LiveLane {
    label: String,
    kind: &'static str,
    marks: VecDeque<LiveMark>,
    /// Marks dropped off the front because the cap was hit.
    dropped: u64,
    /// Every mark this lane has ever held, dropped ones included.
    total: u64,
    /// How many of `marks` have already gone out **placed**. Everything from
    /// here on is either placeable now or still past the last anchor.
    ///
    /// Counted from the front of the ring, so a drop moves it too — see
    /// [`LiveLane::push`].
    emitted: usize,
}

impl LiveLane {
    fn push(&mut self, mark: LiveMark) {
        self.total += 1;
        self.marks.push_back(mark);
        while self.marks.len() > MAX_LIVE_MARKS {
            self.marks.pop_front();
            self.dropped += 1;
            // The cursor is an index into the ring, so dropping the front
            // moves it. Saturating rather than wrapping: a lane whose whole
            // emitted prefix has aged out has nothing left to re-emit.
            self.emitted = self.emitted.saturating_sub(1);
        }
    }

    /// The marks this lane can place now and has not sent yet.
    ///
    /// **Walks forward and stops at the first one that will not place.**
    /// Anchors are monotone and marks are in arrival order, so the first
    /// unplaceable mark is past the last anchor and so is everything after it —
    /// there is nothing further on to find. Those are the *pending* count, and
    /// they are drawn at the leading edge as a number, never at a guessed
    /// position.
    fn take_placeable(&mut self, proj: &Projection, uncertain: bool) -> (Vec<Value>, usize) {
        let mut out = Vec::new();
        while self.emitted < self.marks.len() {
            let mark = &self.marks[self.emitted];
            let Some(t) = proj.place(mark.core_rx_utc_ms) else { break };
            out.push(json!({
                "t": t,
                "core_rx_utc_ms": mark.core_rx_utc_ms,
                "kind": self.kind,
                "sub": mark.sub,
                "label": mark.label,
                "uncertain": uncertain,
            }));
            self.emitted += 1;
        }
        (out, self.marks.len() - self.emitted)
    }

    /// Every mark this lane currently holds that places, for a snapshot — and
    /// it resets the cursor, because a snapshot *is* everything sent so far.
    fn place_all(&mut self, proj: &Projection, uncertain: bool) -> (Vec<Value>, usize) {
        self.emitted = 0;
        self.take_placeable(proj, uncertain)
    }
}

/// The axis a live session is building, and the honest accounting of what it
/// refused on the way.
#[derive(Debug, Default)]
struct LiveAxis {
    /// One per record-carrying frame, appended in arrival order and **never
    /// sorted**: an append-only feed has no later frames to sort against, so
    /// monotonicity is enforced at the door instead.
    anchors: Vec<ClockAnchor>,
    /// Which axis the marks already sent were placed on. Bumped only where a
    /// placement genuinely must change — the header frame arriving and
    /// promoting the tier, or a stale prefix being dropped mid-run — and the
    /// browser re-snapshots rather than patching across it.
    epoch: u64,
    /// Anchors refused because their arrival went backwards against the one
    /// before them. **An NTP correction mid-capture is the realistic cause**,
    /// and inserting one would break the projection's binary-search
    /// precondition and land a mark anywhere. Counted so a chart that quietly
    /// stopped gaining resolution says why.
    non_monotone: u64,
    /// Whether the capture's header frame has arrived. Until it has, rows carry
    /// no `us` and contribute no anchor, so the axis does not exist yet.
    header_seen: bool,
    frames: u64,
    rows: u64,
    /// Rows the live decoder pushed that this build could not read as rows.
    rows_unparsed: u64,
    /// How many leading anchors were dropped as a stale pre-reset prefix.
    stale_prefix_dropped: usize,
    /// The tap that is drawing the axis.
    tap: Option<String>,
    /// Whether this study **declared** an outpost trace, read once off its
    /// stream index before the first event.
    ///
    /// **This is the difference between waiting and drawing.** A study that
    /// declared a trace draws no axis until that trace's first
    /// stamped-and-dated frame, because the alternative is opening on Core's
    /// clock and flipping to the DUT's counter a second later — a new unit
    /// *and* a new origin under a reader who has already looked. A study that
    /// declared none has no second clock coming, so embarch-core's own receipt
    /// clock **is** the axis from the first mark and stays exact.
    declares_trace: bool,
    /// The extent of everything stamped on Core's clock so far, for the
    /// no-trace axis. It only ever grows, and growing an axis moves nothing on
    /// it: a placement there is the identity.
    core_from_ms: u64,
    core_to_ms: u64,
}

impl LiveAxis {
    /// Widens the no-trace axis to take one instant on embarch-core's clock.
    /// A no-op once a trace is drawing the axis.
    fn note_core_instant(&mut self, ms: u64) {
        if self.core_from_ms == 0 || ms < self.core_from_ms {
            self.core_from_ms = ms;
        }
        if ms > self.core_to_ms {
            self.core_to_ms = ms;
        }
    }

    /// Folds one pushed frame in. Returns true when the axis changed in a way
    /// that invalidates every placement already sent.
    fn ingest(&mut self, tap: &str, header_seen: bool, rows: &[String]) -> bool {
        self.frames += 1;
        self.rows += rows.len() as u64;
        if self.tap.is_none() {
            self.tap = Some(tap.to_string());
        }
        // A second traced tap cannot also draw the axis. Its frames are
        // recorded in the counts and contribute no anchors.
        if self.tap.as_deref() != Some(tap) {
            return false;
        }

        let mut epoch_bump = false;
        if header_seen && !self.header_seen {
            self.header_seen = true;
            // **The tier just improved.** Every row before this one carried an
            // empty `us` and contributed no anchor, so nothing placed so far is
            // wrong — but the axis is about to exist for the first time, and a
            // browser holding "no axis yet" must re-snapshot rather than
            // receive marks on an axis it has never seen.
            epoch_bump = true;
        }

        // Decoded through `trace::parse_rows`, which is the same function the
        // post-hoc path uses on the rendered file — the whole reason Core
        // pushes CSV rows rather than a struct.
        let parsed = trace::parse_rows(rows.iter().map(String::as_str), rows.len());
        self.rows_unparsed += parsed.unparsed as u64;
        let Some(anchor) = trace::anchor_for_frame(&parsed.rows) else {
            return epoch_bump;
        };

        if let Some(last) = self.anchors.last() {
            if anchor.rx_utc_ms < last.rx_utc_ms {
                // **Rejected, not inserted.** See `LiveAxis::non_monotone`.
                self.non_monotone += 1;
                return epoch_bump;
            }
        }
        if self.anchors.len() < MAX_LIVE_ANCHORS {
            self.anchors.push(anchor);
        }

        // A stale pre-reset prefix can only be recognised once there is enough
        // after it to recognise it against, so this fires mid-run or not at
        // all — and when it does, every placement already sent was made off a
        // dead epoch's anchors. That is exactly the case the epoch exists for.
        let before = self.anchors.len();
        trace::drop_stale_prefix(&mut self.anchors);
        if self.anchors.len() < before {
            self.stale_prefix_dropped += before - self.anchors.len();
            epoch_bump = true;
        }
        if epoch_bump {
            self.epoch += 1;
        }
        epoch_bump
    }

    /// Median milliseconds between consecutive anchors — how finely this
    /// capture can place anything, which is what a projected mark's accuracy
    /// is. `None` until there are two.
    fn resolution_ms(&self) -> Option<f64> {
        if self.anchors.len() < 2 {
            return None;
        }
        let mut deltas: Vec<u64> = self
            .anchors
            .windows(2)
            .map(|w| w[1].rx_utc_ms.saturating_sub(w[0].rx_utc_ms))
            .collect();
        deltas.sort_unstable();
        let mid = deltas.len() / 2;
        Some(if deltas.len().is_multiple_of(2) {
            (deltas[mid - 1] + deltas[mid]) as f64 / 2.0
        } else {
            deltas[mid] as f64
        })
    }

    fn projection(&self) -> Projection {
        if !self.declares_trace {
            // No second clock is coming, so there is nothing to project and
            // nothing to wait for. One mark is not yet an axis.
            if self.core_to_ms > self.core_from_ms {
                return Projection::core_clock(self.core_from_ms, self.core_to_ms);
            }
            return Projection::default();
        }
        Projection::from_live_anchors(&self.anchors, self.resolution_ms())
    }

    fn describe(&self, proj: &Projection) -> Value {
        if !proj.placeable() {
            if !self.declares_trace {
                return json!({
                    "placeable": false,
                    "unit": "ms",
                    "axis_clock": "core-clock",
                    "epoch": self.epoch,
                    "source": "embarch-core",
                    "note": "Nothing stamped on embarch-core's clock has arrived yet, so there is \
                             no extent to draw an axis over. This study declared no outpost trace, \
                             so the axis is Core's own receipt clock and appears with the first \
                             two things it receives.",
                });
            }
            return json!({
                "placeable": false,
                "unit": "us",
                "axis_clock": "dut-cycles",
                "epoch": self.epoch,
                "source": self.tap,
                "note": if self.tap.is_none() {
                    "This study declares an outpost trace and none of its frames has arrived yet, \
                     so there is no axis to draw on. Nothing is placed against a guess in the \
                     meantime — the chart appears when the trace's first stamped-and-dated frame \
                     does.".to_string()
                } else if !self.header_seen {
                    format!(
                        "The trace '{}' is arriving and its header frame has not, so its records \
                         carry a raw cycle count and no rate to divide it by. The axis appears \
                         when the header does; embarch-core repeats it, so this is a wait rather \
                         than a refusal.",
                        self.tap.as_deref().unwrap_or("?")
                    )
                } else {
                    "Fewer than two frames of this capture carry both clocks, so there is nothing \
                     to tie the DUT's counter to embarch-core's own. One more stamped frame is \
                     all it takes.".to_string()
                },
                "frames": self.frames,
                "rows": self.rows,
                "non_monotone": self.non_monotone,
            });
        }
        if !proj.projected() {
            // embarch-core's own receipt clock, directly. Every mark is exactly
            // where Core received it, to the millisecond, and nothing is
            // projected — the same axis the post-hoc chart draws for a study
            // with no trace, and the same code path.
            return json!({
                "placeable": true,
                "unit": "ms",
                "axis_clock": "core-clock",
                "epoch": self.epoch,
                "source": "embarch-core",
                "t_from": proj.t_from(),
                "t_to": proj.t_to(),
                "projected": false,
                "accuracy_ms": Value::Null,
                "window_from_ms": proj.window_from_ms(),
                "window_to_ms": proj.window_to_ms(),
                "note": "The axis is embarch-core's own receipt clock, directly — this study \
                         declared no outpost trace, so there is no second clock and nothing to \
                         project. Every mark is exactly where Core received it, to the \
                         millisecond. The axis grows as the run does, which moves nothing already \
                         on it.",
            });
        }
        json!({
            "placeable": true,
            "unit": "us",
            "axis_clock": "dut-cycles",
            "epoch": self.epoch,
            "source": self.tap,
            "t_from": proj.t_from(),
            "t_to": proj.t_to(),
            "projected": true,
            "accuracy_ms": proj.accuracy_ms,
            "window_from_ms": proj.window_from_ms(),
            "window_to_ms": proj.window_to_ms(),
            "frames": self.frames,
            "rows": self.rows,
            "rows_unparsed": self.rows_unparsed,
            "non_monotone": self.non_monotone,
            "stale_prefix_dropped": self.stale_prefix_dropped,
            "note": format!(
                "The axis is the DUT's own microsecond counter, from the trace '{}' as it \
                 arrives. Everything else in this study is stamped on embarch-core's receipt \
                 clock and is projected onto it through the frames that carry both — good to \
                 about {} ms so far. This axis grows as the run does: a mark past its leading \
                 edge is counted, never drawn at a guessed position.",
                self.tap.as_deref().unwrap_or("?"),
                proj.accuracy_ms.map(|v| format!("{v}")).unwrap_or_else(|| "?".to_string()),
            ),
        })
    }
}

/// One row of the chronological feed.
#[derive(Debug, Clone, Serialize)]
struct FeedRow {
    seq: u64,
    /// What the UI filters on: `step`, `samples`, `gatt`, `text`, `status`,
    /// `lagged`, `transport`, `polled`, `unrecognized`.
    kind: &'static str,
    text: String,
}

/// Everything one session holds. Guarded by a std mutex and never held
/// across an await — the follow task takes it, mutates, serializes a frame
/// and drops it.
#[derive(Debug, Default)]
struct SessionState {
    status: String,
    reason: Option<String>,
    current_step: Option<u32>,
    total_steps: Option<u32>,
    study_name: Option<String>,
    /// `live` or `polling`, as Core's own follow reports it — the tab says
    /// which is in force rather than presenting both as the same thing.
    mode: &'static str,
    mode_detail: Option<String>,
    /// Events Core told us **it** dropped for this subscriber. Displayed,
    /// never swallowed: the live feed has holes and the disk record does
    /// not, which is exactly what the tab's "reload from disk" offers.
    lagged: u64,
    seq: u64,
    feed: VecDeque<FeedRow>,
    feed_dropped: u64,
    feed_total: u64,
    steps: Vec<Value>,
    consoles: BTreeMap<String, Console>,
    series: BTreeMap<String, Series>,
    /// Filled in on a terminal status by re-reading `GET /study/{id}` —
    /// the SSE frame carries no `StudyResult`, so provenance and the stream
    /// list only exist in the authoritative record.
    provenance: Option<Value>,
    streams: Option<Value>,
    /// Set when that re-read failed. The tab says the run finished and the
    /// record could not be read, which is two facts, not one.
    record_note: Option<String>,
    /// True once the follow task has exited.
    finished: bool,
    /// The axis the Time chart is drawing on, built from the trace as it
    /// arrives.
    axis: LiveAxis,
    /// Every step this run has finished, in the shape the projection takes.
    ///
    /// **This is what `StepCompleted` carrying its own stamps bought.** The
    /// three values are Core's own, from the same `events.json` row, so a live
    /// step band and the one a reload draws are the same band through the same
    /// `project_steps_on` — not a live approximation of it.
    step_stamps: Vec<trace::StepStamp>,
    /// One lane of unplaced marks per stream, keyed the way the post-hoc
    /// chart keys them so a live lane and a reloaded one are the same lane.
    lanes: BTreeMap<String, LiveLane>,
    /// When a `time_chart` frame last went out, so a traced study pushing a
    /// frame every few milliseconds does not redraw per frame.
    last_time_chart: Option<std::time::Instant>,
    /// A host study's `Prompt` that no one has answered yet (`embarch-core`
    /// decision 105). Set by `PromptPending`, cleared by `PromptResolved` or
    /// by the follow ending. **The snapshot carries it**, so a browser that
    /// opens the page mid-prompt sees the modal (`embarch-ui` decision 69).
    pending_prompt: Option<PendingPrompt>,
}

/// Milliseconds since the Unix epoch, on this process's clock.
fn now_utc_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// A pending prompt as the browser takes it. `remaining_ms` is worked out
/// **here**, against this process's clock, because a browser (a phone at the
/// bench) has a clock of its own and would count down to a different instant.
/// That this process and Core agree on the time is **assumed** — they share a
/// machine in the usual setup — and not measured.
fn prompt_json(study_id: &str, p: &PendingPrompt) -> Value {
    let mut v = json!({
        "study_id": study_id,
        "prompt_id": p.prompt_id,
        "step_name": p.step_name,
        "step_index": p.step_index,
        "text": p.text,
        // The bench configuration the step names, unresolved (`embarch-core` decision 107); the
        // modal shows it as text until the bench editor's phase 5 draws the change.
        "bench_config": p.bench_config,
        "opened_utc_ms": p.opened_utc_ms,
        "deadline_utc_ms": p.deadline_utc_ms,
        "remaining_ms": p.deadline_utc_ms.saturating_sub(now_utc_ms()),
        // A Test run's prompt (`embarch-core` decision 138): its kind (from the event's
        // `prompt_kind`; null when it carries none), the observation's declared
        // answer and the outputs Core last switched on. All null or empty
        // outside a Test run, which the modal draws as before.
        "kind": p.kind,
        "observation": p.observation,
        "switched_on": p.switched_on,
    });
    // A device study's session prompt (`embarch-core` decision 127) only: a host
    // study's prompt carries no `session` key at all, so it reaches the browser
    // byte for byte as before.
    if let Some(session) = &p.session {
        v["session"] = json!(session);
    }
    v
}

impl SessionState {
    fn push_feed(&mut self, kind: &'static str, text: String) -> FeedRow {
        self.seq += 1;
        self.feed_total += 1;
        let row = FeedRow { seq: self.seq, kind, text };
        self.feed.push_back(row.clone());
        while self.feed.len() > MAX_FEED_EVENTS {
            self.feed.pop_front();
            self.feed_dropped += 1;
        }
        row
    }

    /// Records one mark on a lane, **unplaced** — see the module rules above.
    fn push_mark(&mut self, key: &str, label: &str, kind: &'static str, mark: LiveMark) {
        self.axis.note_core_instant(mark.core_rx_utc_ms);
        let lane = self.lanes.entry(key.to_string()).or_default();
        if lane.label.is_empty() {
            lane.label = label.to_string();
            lane.kind = kind;
        }
        lane.push(mark);
    }

    /// The whole chart as it stands: every lane's placeable marks, on the axis
    /// as it stands. What a snapshot carries, and what an epoch bump forces.
    fn time_chart_snapshot(&mut self) -> Value {
        let proj = self.axis.projection();
        let axis = self.axis.describe(&proj);
        let lanes: Vec<Value> = self
            .lanes
            .iter_mut()
            .map(|(key, lane)| {
                let (marks, pending) = lane.place_all(&proj, proj.projected());
                json!({
                    "key": key,
                    "label": lane.label,
                    "kind": lane.kind,
                    "total": lane.total,
                    "dropped": lane.dropped,
                    "pending": pending,
                    "marks": marks,
                })
            })
            .collect();
        let step_row = trace::project_steps_on(&self.step_stamps, &proj);
        json!({
            "axis": axis,
            "epoch": self.axis.epoch,
            "replace": true,
            "lanes": lanes,
            // The same bands the Trace card and the post-hoc chart draw,
            // through the same projection — not a live rendering of them.
            "bands": step_row.as_ref().map(|r| &r.bands),
            "steps_placeable": step_row.as_ref().is_some_and(|r| r.placeable),
            "steps_note": step_row.as_ref().map(|r| r.note.clone()),
        })
    }

    /// The marks that became placeable since the last frame, and nothing else.
    fn time_chart_delta(&mut self) -> Value {
        let proj = self.axis.projection();
        let axis = self.axis.describe(&proj);
        let lanes: Vec<Value> = self
            .lanes
            .iter_mut()
            .map(|(key, lane)| {
                let (marks, pending) = lane.take_placeable(&proj, proj.projected());
                json!({
                    "key": key,
                    "label": lane.label,
                    "kind": lane.kind,
                    "total": lane.total,
                    "dropped": lane.dropped,
                    "pending": pending,
                    "marks": marks,
                })
            })
            .collect();
        let step_row = trace::project_steps_on(&self.step_stamps, &proj);
        json!({
            "axis": axis,
            "epoch": self.axis.epoch,
            "replace": false,
            "lanes": lanes,
            // The same bands the Trace card and the post-hoc chart draw,
            // through the same projection — not a live rendering of them.
            "bands": step_row.as_ref().map(|r| &r.bands),
            "steps_placeable": step_row.as_ref().is_some_and(|r| r.placeable),
            "steps_note": step_row.as_ref().map(|r| r.note.clone()),
        })
    }

    /// A `time_chart` frame.
    ///
    /// **Two independent things, and collapsing them into one was a real
    /// defect** — found on the bench, on the first live run. `axis_changed`
    /// means everything already drawn is on an axis that no longer exists, so
    /// the whole chart is re-sent; `force` means only "do not wait out the
    /// throttle", which is what a step completion wants so its band appears the
    /// instant the step lands. Passing `true` for both made every one of a
    /// twelve-step study's completions re-send all ~100 marks — harmless to
    /// draw, since the browser resets on a replace, and a direct contradiction
    /// of the property this design rests on: **a mark is placed once and never
    /// re-sent.**
    fn time_chart_frame(&mut self, axis_changed: bool, force: bool) -> Option<String> {
        let now = std::time::Instant::now();
        if !axis_changed && !force {
            if let Some(last) = self.last_time_chart {
                if now.duration_since(last) < TIME_CHART_MIN_INTERVAL {
                    return None;
                }
            }
        }
        self.last_time_chart = Some(now);
        Some(frame(
            "time_chart",
            if axis_changed { self.time_chart_snapshot() } else { self.time_chart_delta() },
        ))
    }

    fn status_json(&self) -> Value {
        json!({
            "status": self.status,
            "reason": self.reason,
            "current_step": self.current_step,
            "total_steps": self.total_steps,
            "study_name": self.study_name,
            "mode": self.mode,
            "mode_detail": self.mode_detail,
            "lagged": self.lagged,
            "finished": self.finished,
            "record_note": self.record_note,
        })
    }
}

/// One study being watched.
pub struct LiveSession {
    pub study_id: String,
    state: StdMutex<SessionState>,
    tx: broadcast::Sender<String>,
}

impl LiveSession {
    fn new(study_id: String) -> LiveSession {
        let (tx, _) = broadcast::channel(512);
        LiveSession {
            study_id,
            state: StdMutex::new(SessionState {
                status: "pending".to_string(),
                mode: "live",
                ..SessionState::default()
            }),
            tx,
        }
    }

    /// The whole run so far, as one frame. **This is what makes opening the
    /// tab mid-run work**, and it is sent to every subscriber on connect
    /// before any incremental frame.
    pub fn snapshot(&self) -> String {
        let mut state = self.state.lock().unwrap();
        // Placed here rather than held placed: a browser connecting mid-run
        // gets the chart as the axis stands *now*, which is the only version
        // of it that is true.
        let time_chart = state.time_chart_snapshot();
        frame(
            "snapshot",
            json!({
                "study_id": self.study_id,
                "status": state.status_json(),
                "steps": state.steps,
                "feed": state.feed.iter().collect::<Vec<_>>(),
                "feed_dropped": state.feed_dropped,
                "feed_total": state.feed_total,
                "feed_cap": MAX_FEED_EVENTS,
                "consoles": state
                    .consoles
                    .iter()
                    .map(|(name, c)| c.to_json(name))
                    .collect::<Vec<_>>(),
                "series": state
                    .series
                    .iter()
                    .map(|(name, s)| s.to_json(name))
                    .collect::<Vec<_>>(),
                "provenance": state.provenance,
                "streams": state.streams,
                "time_chart": time_chart,
                "pending_prompt": state.pending_prompt.as_ref().map(|p| prompt_json(&self.study_id, p)),
            }),
        )
    }

    pub fn subscribe(&self) -> broadcast::Receiver<String> {
        self.tx.subscribe()
    }

    pub fn is_finished(&self) -> bool {
        self.state.lock().unwrap().finished
    }

    fn send(&self, payload: String) {
        // No subscribers is the ordinary case — nobody has the tab open.
        // Exactly the posture Core takes toward its own broadcast.
        let _ = self.tx.send(payload);
    }
}

/// Every live session, and the one place a new one is started.
pub struct LiveStudies {
    core: Arc<CoreClient>,
    sessions: StdMutex<Vec<Arc<LiveSession>>>,
    /// Every session's prompt frames, so the page's one prompt stream
    /// (`/api/prompts/events`) hears of a prompt in any study without
    /// subscribing to each.
    prompts: broadcast::Sender<String>,
}

impl LiveStudies {
    pub fn new(core: Arc<CoreClient>) -> Arc<LiveStudies> {
        let (prompts, _) = broadcast::channel(64);
        Arc::new(LiveStudies {
            core,
            sessions: StdMutex::new(Vec::new()),
            prompts,
        })
    }

    /// Every prompt waiting right now, across all sessions.
    pub fn pending_prompts(&self) -> Vec<Value> {
        let sessions = self.sessions.lock().unwrap().clone();
        sessions
            .iter()
            .filter_map(|s| {
                let state = s.state.lock().unwrap();
                state.pending_prompt.as_ref().map(|p| prompt_json(&s.study_id, p))
            })
            .collect()
    }

    /// **How the UI comes to follow a study it did not start** (`embarch-ui`
    /// decision 69). A host study started from `embarch-api` is a study this
    /// process never registered, and its prompt is the one thing that cannot
    /// wait for someone to open it from the studies list. So this asks Core
    /// for its studies every few seconds and `ensure`s a follow for any that
    /// is `pending` or `running` — idempotent, so a study this UI started is
    /// not followed twice. A failed read is skipped: Core being down is the
    /// ordinary case and the next tick tries again.
    pub async fn watch_running(self: Arc<Self>) {
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(WATCH_INTERVAL_SECS));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tick.tick().await;
            if let Ok(listing) = self.core.list_studies().await {
                for s in listing.studies.iter().filter(|s| matches!(s.status.as_str(), "pending" | "running")) {
                    self.ensure(&s.study_id);
                }
            }
        }
    }

    /// The session most recently started. What `GET /api/live/events` with
    /// no `study` falls back to, so the tab can be opened straight onto a
    /// run that is already going.
    pub fn latest(&self) -> Option<Arc<LiveSession>> {
        self.sessions.lock().unwrap().last().cloned()
    }

    /// The session for `study_id`, starting a follow if there is not one.
    ///
    /// Idempotent on purpose: a run registers one, and opening a running
    /// study from the studies list registers the same one. **One
    /// subscription per study, never one per browser.**
    pub fn ensure(self: &Arc<Self>, study_id: &str) -> Arc<LiveSession> {
        {
            let mut sessions = self.sessions.lock().unwrap();
            if let Some(existing) = sessions.iter().find(|s| s.study_id == study_id) {
                return existing.clone();
            }
            let session = Arc::new(LiveSession::new(study_id.to_string()));
            sessions.push(session.clone());
            // Evict finished sessions oldest-first. A running one is never
            // evicted: its follow task is still writing to it.
            while sessions.len() > MAX_SESSIONS {
                match sessions.iter().position(|s| s.is_finished()) {
                    Some(i) => {
                        sessions.remove(i);
                    }
                    None => break,
                }
            }
            drop(sessions);
            tokio::spawn(follow(self.core.clone(), session.clone(), self.prompts.clone()));
            session
        }
    }
}

/// Follows one study to its end, writing everything that arrives into the
/// session and broadcasting an incremental frame per item.
///
/// Uses the shared client's own `follow_study`, which already subscribes,
/// polls once for a study that was over before we arrived, falls back to
/// polling on a drop, and reports `lagged` — the same mechanism
/// `embarch-api`'s `study_watch` runs on. Re-implementing it here would mean
/// two copies of the one piece of logic that has to be right about missing
/// data.
async fn follow(core: Arc<CoreClient>, session: Arc<LiveSession>, prompts: broadcast::Sender<String>) {
    // **Whether this study declared an outpost trace, read once before the
    // first event**, because it decides which of two axes the Time chart is
    // waiting for — and getting that wrong means either drawing on Core's
    // clock and flipping to the DUT's counter a second later, or waiting
    // forever for a trace that is not coming. embarch-core writes
    // `streams/index.json` before any byte arrives, so this is answerable now.
    //
    // A read that fails reads as "no trace": the chart then draws on Core's
    // clock, which is exact and is never wrong about the marks it places — it
    // would simply be replaced by a better axis at the first trace frame, and
    // that replacement is an epoch bump the browser already handles.
    let declares_trace = matches!(
        core.study_streams(&session.study_id).await,
        Ok(Some(index)) if index.streams.iter().any(|e| matches!(
            e.encoding,
            embarch_study_designer::StreamEncoding::OutpostTrace
        ))
    );
    session.state.lock().unwrap().axis.declares_trace = declares_trace;

    // **A real status read before the follow starts.** Core sends
    // `StatusChanged` only on failure or completion, so without this the
    // session says `pending`, with no `total_steps`, for the whole run. A
    // failed read leaves the default, and a step arriving still promotes it.
    if let Ok(snapshot) = core.get_study_status(&session.study_id).await {
        // Broadcast it: a browser that connected before this read returned
        // holds a snapshot that says `pending`, and no other frame is due.
        let payload = {
            let mut state = session.state.lock().unwrap();
            seed_status(&mut state, &snapshot.status, snapshot.current_step, snapshot.total_steps);
            frame("status", json!({ "status": state.status_json() }))
        };
        session.send(payload);
    }

    let options = FollowOptions {
        // No deadline: a study runs as long as it runs, and Core's own
        // watchdog is what bounds a hung one. The 30-minute backstop the
        // polled watcher used is gone with it — it ended a *watch*, not a
        // study, and a person watching a long soak would have lost the feed.
        deadline: None,
        ..FollowOptions::default()
    };

    let outcome = core
        .follow_study(&session.study_id, &options, |item| {
            let is_prompt = matches!(
                &item,
                FollowItem::Event(StudyEvent::PromptPending { .. } | StudyEvent::PromptResolved { .. })
            );
            let payload = ingest(&session, item);
            if let Some(payload) = payload {
                if is_prompt {
                    let _ = prompts.send(payload.clone());
                }
                session.send(payload);
            }
        })
        .await;

    // A terminal status means the authoritative record exists. The SSE frame
    // carries no `StudyResult`, so provenance and the stream list can only
    // come from here (`embarch-core` decision 24 — Core reads it off disk on
    // demand rather than holding one).
    let terminal = match &outcome {
        Ok(o) => o.terminal_status.clone(),
        Err(_) => None,
    };
    if terminal.is_some() {
        match core.get_study_status(&session.study_id).await {
            Ok(status) => {
                let mut state = session.state.lock().unwrap();
                if let Some(result) = status.result {
                    state.provenance = Some(
                        serde_json::to_value(crate::study_designer::provenance_view(
                            &result.provenance,
                        ))
                        .unwrap_or(Value::Null),
                    );
                    state.streams = serde_json::to_value(&result.streams).ok();
                }
            }
            Err(e) => {
                let mut state = session.state.lock().unwrap();
                state.record_note = Some(format!(
                    "the study finished, but its record could not be read back: {e:#}"
                ));
            }
        }
    }

    // A follow that ends with a prompt still pending (the study was
    // cancelled, Core went away) must not leave its modal open for ever.
    let ended_prompt = {
        let mut state = session.state.lock().unwrap();
        state.pending_prompt.take().map(|p| p.prompt_id)
    };
    if let Some(prompt_id) = ended_prompt {
        let payload = frame(
            "prompt",
            json!({
                "study_id": session.study_id,
                "pending": null,
                "resolved": { "prompt_id": prompt_id, "answer": "study_ended", "answered_by": null },
            }),
        );
        let _ = prompts.send(payload.clone());
        session.send(payload);
    }

    let payload = {
        let mut state = session.state.lock().unwrap();
        state.finished = true;
        match &outcome {
            Ok(o) => {
                if let Some(status) = &o.terminal_status {
                    state.status = status.clone();
                }
                if o.reason.is_some() {
                    state.reason = o.reason.clone();
                }
            }
            Err(e) => {
                // The follow itself failed — which is a fact about this
                // watch, not about the study. Said as one: the status stays
                // whatever Core last reported.
                state.record_note = Some(format!("watching this study stopped: {e:#}"));
            }
        }
        frame(
            "status",
            json!({
                "status": state.status_json(),
                "provenance": state.provenance,
                "streams": state.streams,
            }),
        )
    };
    session.send(payload);
}

/// Takes a status read made before the follow starts. A terminal status is
/// never replaced by a later non-terminal one (decision 33), and `pending`
/// is never taken over a status already known.
fn seed_status(
    state: &mut SessionState,
    status: &str,
    current_step: Option<u32>,
    total_steps: Option<u32>,
) {
    if matches!(state.status.as_str(), "completed" | "failed" | "interrupted") {
        return;
    }
    state.status = status.to_string();
    if current_step.is_some() {
        state.current_step = current_step;
    }
    if total_steps.is_some() {
        state.total_steps = total_steps;
    }
}

/// A step completing proves the run is running; `pending` never outlives it.
fn promote_pending(state: &mut SessionState) {
    if state.status == "pending" {
        state.status = "running".to_string();
    }
}

/// One item off the follow, folded into the session. Returns the frame to
/// broadcast, if the item produces one.
fn ingest(session: &LiveSession, item: FollowItem) -> Option<String> {
    let mut state = session.state.lock().unwrap();
    match item {
        FollowItem::Transport { mode, detail } => {
            state.mode = match mode {
                FollowMode::Live => "live",
                FollowMode::Polling => "polling",
            };
            state.mode_detail = Some(detail.clone());
            let row = state.push_feed("transport", detail);
            Some(frame("status", json!({ "status": state.status_json(), "row": row })))
        }
        FollowItem::Lagged { missed } => {
            state.lagged += missed;
            let row = state.push_feed(
                "lagged",
                format!(
                    "embarch-core dropped {missed} event(s) from this feed — the study is \
                     unaffected and its record on disk is complete"
                ),
            );
            Some(frame("status", json!({ "status": state.status_json(), "row": row })))
        }
        FollowItem::Unrecognized { event, reason, .. } => {
            let row = state.push_feed("unrecognized", format!("frame '{event}': {reason}"));
            Some(frame("event", json!({ "row": row })))
        }
        FollowItem::Polled { status, current_step, total_steps, reason } => {
            state.status = status.clone();
            state.current_step = current_step;
            state.total_steps = total_steps;
            state.reason = reason;
            let row = state.push_feed("polled", format!("polled: {status}"));
            Some(frame("status", json!({ "status": state.status_json(), "row": row })))
        }
        // A host study's step reaches the feed as a row; its operator
        // prompts (`embarch-core` decisions 95, 105) are a row plus the
        // pending state the modal is drawn from (`embarch-ui` decision 69).
        FollowItem::Event(StudyEvent::HostStepCompleted { list, step_index, result, detail, .. }) => {
            let row = state.push_feed(
                "host_step",
                format!("{list:?}[{step_index}] '{}': {:?} ({detail})", result.step_name, result.outcome),
            );
            Some(frame("event", json!({ "row": row })))
        }
        FollowItem::Event(event @ StudyEvent::PromptPending { .. }) => {
            let prompt = event.as_pending_prompt()?;
            let row = state.push_feed(
                "prompt",
                format!("prompt {} waiting for a person — '{}': {}", prompt.prompt_id, prompt.step_name, prompt.text),
            );
            let pending = prompt_json(&session.study_id, &prompt);
            state.pending_prompt = Some(prompt);
            Some(frame(
                "prompt",
                json!({ "study_id": session.study_id, "pending": pending, "resolved": null, "row": row }),
            ))
        }
        FollowItem::Event(StudyEvent::PromptResolved { prompt_id, answer, answered_by, .. }) => {
            let by = answered_by.as_ref().map(|b| format!(" (from {b})")).unwrap_or_default();
            let row = state.push_feed("prompt", format!("prompt {prompt_id}: {answer}{by}"));
            // Only the prompt this names: a late resolve of an old prompt must
            // not close the modal of a newer one.
            if state.pending_prompt.as_ref().is_some_and(|p| p.prompt_id == prompt_id) {
                state.pending_prompt = None;
            }
            Some(frame(
                "prompt",
                json!({
                    "study_id": session.study_id,
                    "pending": null,
                    "resolved": { "prompt_id": prompt_id, "answer": answer, "answered_by": answered_by },
                    "row": row,
                }),
            ))
        }
        FollowItem::Event(StudyEvent::StatusChanged { status, reason, .. }) => {
            state.status = status.clone();
            if reason.is_some() {
                state.reason = reason.clone();
            }
            let row = state.push_feed(
                "status",
                match &reason {
                    Some(r) => format!("status: {status} — {r}"),
                    None => format!("status: {status}"),
                },
            );
            Some(frame("status", json!({ "status": state.status_json(), "row": row })))
        }
        FollowItem::Event(StudyEvent::StepCompleted {
            step_index,
            result,
            started_utc_ms,
            ended_utc_ms,
            delay_before_ms,
            ..
        }) => {
            // The step's own record, verbatim, so `assets/app.js` renders it
            // with the same `outcomeBadge`/`stepDetail` it uses for a study
            // read back from disk (`embarch-ui` decisions 20 and 23). A
            // second rendering here is the defect those decisions exist to
            // stop.
            let mut row_json = serde_json::to_value(&*result).unwrap_or(Value::Null);
            if let Value::Object(map) = &mut row_json {
                map.insert("index".to_string(), json!(step_index));
            }
            let label = format!(
                "step {}: {}",
                step_index + 1,
                result.step_name.as_str()
            );
            if state.steps.len() < MAX_STEPS {
                state.steps.push(row_json.clone());
            }
            // Both stamps or neither: a band with one end is not a band, and an
            // older Core sends neither. `None` is the study predating them,
            // which the chart renders as "no step row" rather than as a gap.
            if let (Some(from), Some(to)) = (started_utc_ms, ended_utc_ms) {
                // A step's own window widens the no-trace axis too, so a study
                // whose first step produced no marks still has an axis.
                state.axis.note_core_instant(from);
                state.axis.note_core_instant(to);
                if state.step_stamps.len() < MAX_STEPS {
                    state.step_stamps.push(trace::StepStamp {
                        index: step_index as usize,
                        name: result.step_name.as_str().to_string(),
                        outcome: match &result.outcome {
                            embarch_study_designer::Outcome::Pass => "Pass".to_string(),
                            embarch_study_designer::Outcome::TimedOut => "TimedOut".to_string(),
                            embarch_study_designer::Outcome::Fail { .. } => "Fail".to_string(),
                        },
                        reason: match &result.outcome {
                            embarch_study_designer::Outcome::Fail { reason } => {
                                Some(reason.as_str().to_string())
                            }
                            _ => None,
                        },
                        delay_before_ms: delay_before_ms.unwrap_or(0),
                        started_utc_ms: from,
                        ended_utc_ms: to,
                    });
                }
            }
            // `current_step` keeps Core's own meaning — the 0-based index of
            // the last step that *finished* (`embarch-core` decision 43).
            // Nothing here renumbers it.
            state.current_step = Some(step_index);
            // A step completing is proof the run is running: Core sends no
            // event for that status, and `pending` must not outlive it.
            promote_pending(&mut state);
            let feed = state.push_feed("step", label);
            // The band belongs on the chart the instant the step lands, not
            // whenever the next mark happens to arrive — so the throttle is
            // skipped. **Not an axis change**: the marks already sent are
            // exactly where they were.
            let chart = state.time_chart_frame(false, true);
            if let Some(chart) = chart {
                session.send(chart);
            }
            Some(frame(
                "step",
                json!({ "step": row_json, "status": state.status_json(), "row": feed }),
            ))
        }
        FollowItem::Event(StudyEvent::SampleBatch { stream_name, samples, .. }) => {
            let series = state.series.entry(stream_name.clone()).or_default();
            if series.unit.is_none() {
                // Once per series, not per sample: a 32 ksps tap is 9.6 M
                // samples in five minutes.
                if let Some(first) = samples.first() {
                    series.unit = serde_json::to_value(first.unit)
                        .ok()
                        .and_then(|v| v.as_str().map(|s| s.to_string()));
                    if first.unit == embarch_study_designer::Unit::Raw {
                        series.rails = Some(adc_rails(ADC_RESOLUTION_BITS_ASSUMED));
                    }
                }
            }
            let mut added: Vec<[f64; 2]> = Vec::new();
            for sample in &samples {
                if let Some(point) = series.push(sample.rx_utc_ms, f64::from(sample.value)) {
                    added.push(point);
                }
            }
            let clipped = {
                let values: Vec<f64> = samples.iter().map(|s| f64::from(s.value)).collect();
                series.note_block(&values)
            };
            let (from, replace, columns) = series.take_columns();
            let stride = series.per_column();
            let total = series.total;
            let clipped_blocks = series.clipped_blocks;
            let clipped_samples = series.clipped_samples;
            let rails = series.rails;
            let feed_counts =
                series.take_feed_counts(samples.len() as u64, samples.last().map(|s| s.rx_utc_ms));
            let feed = feed_counts.map(|(blocks, block_samples)| {
                state.push_feed(
                    "samples",
                    format!(
                        "{stream_name}: {block_samples} sample(s) in {blocks} block(s), {total} in all"
                    ),
                )
            });
            Some(frame(
                "samples",
                json!({
                    "tap": stream_name,
                    "points": added,
                    "columns": columns,
                    "columns_from": from,
                    "columns_replace": replace,
                    "stride": stride,
                    "total": total,
                    "rails": rails,
                    "clipped": clipped,
                    "clipped_blocks": clipped_blocks,
                    "clipped_samples": clipped_samples,
                    "row": feed,
                }),
            ))
        }
        // `chart_field`'s live half (`embarch-study-designer` decision 52) —
        // one point per declared field, reusing the exact `Series`/`samples`
        // frame `SampleBatch` above already feeds the browser's live SVG
        // plot. The only new thing is `field_name`, threaded through so the
        // plot can be labelled "stream · field" instead of a bare tap name —
        // see `Series::field_name`.
        FollowItem::Event(StudyEvent::StructChartValue {
            stream_name,
            field_name,
            value,
            core_rx_utc_ms,
            ..
        }) => {
            let series = state.series.entry(stream_name.clone()).or_default();
            if series.field_name.is_none() {
                series.field_name = Some(field_name.clone());
            }
            let added: Vec<[f64; 2]> = series.push(core_rx_utc_ms, value).into_iter().collect();
            let (from, replace, columns) = series.take_columns();
            let stride = series.per_column();
            let total = series.total;
            let feed = series.take_feed_counts(1, Some(core_rx_utc_ms)).map(|(values, _)| {
                state.push_feed(
                    "struct_chart",
                    format!("{stream_name}: {field_name}, {values} value(s), {total} in all"),
                )
            });
            Some(frame(
                "samples",
                json!({
                    "tap": stream_name,
                    "field_name": field_name,
                    "points": added,
                    "columns": columns,
                    "columns_from": from,
                    "columns_replace": replace,
                    "stride": stride,
                    "total": total,
                    "row": feed,
                }),
            ))
        }
        FollowItem::Event(StudyEvent::GattTranscript {
            step_index,
            entry,
            core_rx_utc_ms,
            ..
        }) => {
            // The entry's own `rx_utc_ms` is dev-bench uptime, so it is not a
            // clock this mark can be laid against anything else on. An older
            // Core pushes no `core_rx_utc_ms` at all, and a mark with no clock
            // is one this chart does not draw rather than one it guesses at.
            if let Some(stamp) = core_rx_utc_ms {
                state.push_mark(
                    "gatt:gatt",
                    "gatt",
                    "gatt",
                    LiveMark {
                        core_rx_utc_ms: stamp,
                        sub: format!("{} {}", entry.direction.as_str(), entry.kind.as_str()),
                        label: format!(
                            "{} {} · {} · {} bytes",
                            entry.direction.as_str(),
                            entry.kind.as_str(),
                            entry
                                .characteristic_uuid
                                .map(|u| u.to_hyphenated().to_string())
                                .unwrap_or_else(|| "(no characteristic)".to_string()),
                            entry.payload.len()
                        ),
                    },
                );
            }
            if let Some(chart) = state.time_chart_frame(false, false) {
                session.send(chart);
            }
            let feed = state.push_feed(
                "gatt",
                format!(
                    "step {}: {} {} ({} byte payload)",
                    step_index + 1,
                    entry.direction.as_str(),
                    entry.kind.as_str(),
                    entry.payload.len()
                ),
            );
            Some(frame(
                "gatt",
                json!({
                    "step_index": step_index,
                    "entry": serde_json::to_value(&*entry).unwrap_or(Value::Null),
                    "row": feed,
                }),
            ))
        }
        FollowItem::Event(StudyEvent::OutpostRows {
            stream_name,
            header_seen,
            rows,
            ..
        }) => {
            // **The axis, built as the trace arrives** — `embarch-outpost`
            // decision 10's live half, on this side. The rows decode through
            // `trace::parse_rows`, which is literally the function the
            // post-hoc path uses on the rendered file; that is the whole point
            // of Core pushing CSV rows rather than a struct.
            let bumped = state.axis.ingest(&stream_name, header_seen, &rows);
            state.time_chart_frame(bumped, false)
        }
        FollowItem::Event(StudyEvent::StreamText {
            stream_name,
            step_index,
            rx_utc_ms,
            core_rx_utc_ms,
            text,
            ..
        }) => {
            let mut seq = state.seq;
            let console = state.consoles.entry(stream_name.clone()).or_default();
            let completed = console.push_chunk(&mut seq, step_index, rx_utc_ms, &text);
            let partial = console.partial.clone();
            let dropped = console.dropped;
            let total = console.total;
            state.seq = seq;
            // **A console line is placeable live because Core stamps the chunk
            // that carried it**, and every line completed by one chunk shares
            // that chunk's instant — which is exactly as precise as the
            // recording is, and is the same rule the post-hoc path applies to
            // the arrival sidecar. `rx_utc_ms` is not used for this: on a
            // bench-mediated tap it is dev-bench uptime (suite decision 3).
            let stamp = core_rx_utc_ms.unwrap_or(rx_utc_ms);
            let key = format!("console:{stream_name}");
            for line in &completed {
                state.push_mark(
                    &key,
                    &stream_name,
                    "console",
                    LiveMark {
                        core_rx_utc_ms: stamp,
                        sub: String::new(),
                        label: line.text.chars().take(160).collect(),
                    },
                );
            }
            // No feed row per chunk: a console is chatty by nature and one
            // feed row per chunk would bury every step completion. The
            // console card is where its content belongs.
            //
            // The chart frame is throttled and rides alongside — on a study
            // with no trace this is what makes the axis appear at all, since
            // nothing else here is on embarch-core's clock as often.
            if let Some(chart) = state.time_chart_frame(false, false) {
                session.send(chart);
            }
            Some(frame(
                "console",
                json!({
                    "tap": stream_name,
                    "lines": completed,
                    "partial": partial,
                    "dropped": dropped,
                    "total": total,
                }),
            ))
        }
    }
}

// ---- routes -----------------------------------------------------------------

#[derive(Debug, serde::Deserialize)]
pub struct LiveEventsQuery {
    /// Which study to watch. Omitted means "whatever is running or ran last
    /// in this process", which is what makes the tab useful the moment it is
    /// opened after a run was started elsewhere in the UI.
    study: Option<String>,
}

/// `GET /api/live/events` — the Live Study tab's stream.
///
/// **A full snapshot frame on connect, then incremental frames.** That
/// ordering is the whole feature: a browser that opens the tab mid-run, or
/// reloads it, replays the run so far from this process's own rings rather
/// than starting at "now" with a hole Core cannot fill (`embarch-core`
/// decision 41).
pub async fn api_live_events(
    State(state): State<crate::AppState>,
    axum::extract::Query(q): axum::extract::Query<LiveEventsQuery>,
) -> axum::response::Response {
    let session = match q.study {
        // Opening a study by id registers a session for it if there is not
        // one — that is what makes "open a study Core reports as running"
        // work from a fresh browser.
        Some(id) if !id.is_empty() => state.live.ensure(&id),
        _ => match state.live.latest() {
            Some(session) => session,
            None => {
                return (
                    axum::http::StatusCode::NOT_FOUND,
                    "no study has been run or opened in this embarch-ui process yet",
                )
                    .into_response()
            }
        },
    };

    let snapshot = session.snapshot();
    let rx = session.subscribe();
    let stream = futures_util::stream::unfold(
        (rx, Some(snapshot)),
        |(mut rx, pending)| async move {
            if let Some(first) = pending {
                let event = Event::default().event("live").data(first);
                return Some((Ok::<Event, Infallible>(event), (rx, None)));
            }
            {
                match rx.recv().await {
                    Ok(payload) => {
                        let event = Event::default().event("live").data(payload);
                        Some((Ok(event), (rx, None)))
                    }
                    // This *browser* fell behind embarch-ui's own broadcast,
                    // which is a different fact from Core's `lagged` and is
                    // reported as its own frame rather than folded into it.
                    // The rings are intact, so the remedy is a reload, and
                    // the frame says so.
                    Err(broadcast::error::RecvError::Lagged(missed)) => {
                        let event = Event::default().event("live").data(
                            json!({
                                "kind": "browser_lagged",
                                "missed": missed,
                            })
                            .to_string(),
                        );
                        Some((Ok(event), (rx, None)))
                    }
                    Err(broadcast::error::RecvError::Closed) => None,
                }
            }
        },
    );
    Sse::new(stream).keep_alive(KeepAlive::default()).into_response()
}

/// `POST /api/live/run` — run a saved study from the Live Study tab.
///
/// The Study Designer still owns building and validating a study: it holds
/// the project, the registry, the struct layouts and the `.eap` protocols,
/// and re-deriving any of that here would be a second authority on what a
/// saved file means. **Only the hand-off changed** — a run registers a
/// [`LiveSession`] instead of writing a single process-wide `RunState`.
pub async fn api_live_run(
    State(state): State<crate::AppState>,
    axum::extract::Json(req): axum::extract::Json<LiveRunRequest>,
) -> axum::response::Response {
    crate::study_designer::run_saved_study(&state, &req.slug, req.allow_version_mismatch).await
}

/// `GET /api/prompts/events` — the page's one stream of operator prompts,
/// from every study this process follows. First frame is `prompts`, the ones
/// waiting now; then a `prompt` frame per change. The modal is driven by this
/// alone, so it opens on any tab and for a study nobody opened here.
pub async fn api_prompt_events(State(state): State<crate::AppState>) -> axum::response::Response {
    // Subscribe first: a frame landing between the two is then delivered
    // twice rather than lost, and the page keys a prompt by study and id.
    let rx = state.live.prompts.subscribe();
    let first = frame("prompts", json!({ "pending": state.live.pending_prompts() }));
    let live = state.live.clone();
    let stream = futures_util::stream::unfold((rx, Some(first)), move |(mut rx, pending)| {
        let live = live.clone();
        async move {
        if let Some(first) = pending {
            return Some((Ok::<Event, Infallible>(Event::default().event("prompt").data(first)), (rx, None)));
        }
        match rx.recv().await {
            Ok(payload) => Some((Ok(Event::default().event("prompt").data(payload)), (rx, None))),
            // Fell behind: resend what is pending now, which is the
            // whole truth a missed frame could have changed.
            Err(broadcast::error::RecvError::Lagged(_)) => {
                let payload = frame("prompts", json!({ "pending": live.pending_prompts() }));
                Some((Ok(Event::default().event("prompt").data(payload)), (rx, None)))
            }
            Err(broadcast::error::RecvError::Closed) => None,
        }
        }
    });
    Sse::new(stream).keep_alive(KeepAlive::default()).into_response()
}

#[derive(Debug, serde::Deserialize)]
pub struct PromptAnswerBody {
    pub study_id: String,
    pub prompt_id: u32,
    /// `confirmed` or `cancelled`.
    pub answer: String,
    /// A session Start's run field values (`embarch-core` decision 127); absent
    /// for every other prompt.
    #[serde(default)]
    pub run_fields: Vec<RunFieldAnswer>,
    /// An observation's answer: one of its declared choices (a string) or a
    /// number. Core judges it; this page only relays it (`ui/124`).
    #[serde(default)]
    pub value: Option<Value>,
}

/// `POST /api/live/prompt` — the modal's Confirm / Cancel. Relays through
/// `answer_prompt` as `answered_by: "ui"`, with the person's token (the one
/// client this process holds, `ui/103`) and a session Start's `run_fields`.
/// **A `409` is passed on as a `409` with Core's own text** (the prompt already
/// ended, or someone else answered first), never turned into a success or a
/// generic failure. **A `400` or `403` is passed on the same way, with Core's
/// reason alone** (a run field it refused, a token it will not take): the
/// prompt is still pending in Core, and the modal keeps it open to correct.
pub async fn api_live_prompt(
    State(state): State<crate::AppState>,
    axum::extract::Json(body): axum::extract::Json<PromptAnswerBody>,
) -> axum::response::Response {
    use axum::http::StatusCode;
    if !matches!(body.answer.as_str(), "confirmed" | "cancelled") {
        return (StatusCode::BAD_REQUEST, "answer must be 'confirmed' or 'cancelled'").into_response();
    }
    let req = PromptAnswerRequest {
        prompt_id: body.prompt_id,
        answer: body.answer,
        answered_by: "ui".to_string(),
        run_fields: body.run_fields,
        value: body.value,
    };
    match state.core.answer_prompt(&body.study_id, &req).await {
        Ok(done) => (StatusCode::OK, axum::Json(json!({
            "study_id": done.study_id,
            "prompt_id": done.prompt_id,
            "answer": done.answer,
            "answered_by": done.answered_by,
        })))
        .into_response(),
        Err(e) => {
            let text = format!("{e:#}");
            if text.contains("returned 409") {
                return (StatusCode::CONFLICT, text).into_response();
            }
            // Core's own words for a refusal, without the client's "returned 400 ...: " prefix.
            for (marker, code) in [("returned 400", StatusCode::BAD_REQUEST), ("returned 403", StatusCode::FORBIDDEN)] {
                if text.contains(marker) {
                    let reason = text.split_once(": ").map(|(_, r)| r.trim().to_string()).unwrap_or(text);
                    return (code, reason).into_response();
                }
            }
            (StatusCode::BAD_GATEWAY, text).into_response()
        }
    }
}

#[derive(Debug, serde::Deserialize)]
pub struct CancelBody {
    pub study_id: String,
}

/// `POST /api/live/cancel` — the running study's Cancel button. Relays through
/// `cancel_study` with the lease this process's one client holds (`embarch-core`
/// decision 128). Core answers `202 cancelling` at once; the study's end
/// arrives on the live feed as Core records it, so this route says only that
/// the stop was asked for. **Core's refusal comes back as its own status with
/// its own reason** (`404` unknown, `409` not running or a lease held by
/// another), never a success and never a generic failure.
pub async fn api_live_cancel(
    State(state): State<crate::AppState>,
    axum::extract::Json(body): axum::extract::Json<CancelBody>,
) -> axum::response::Response {
    use axum::http::StatusCode;
    match state.core.cancel_study(&body.study_id).await {
        Ok(done) => (StatusCode::ACCEPTED, axum::Json(json!({ "study_id": done.study_id, "status": done.status })))
            .into_response(),
        Err(e) => {
            if let Some(held) = e.downcast_ref::<embarch_core_client::LeaseHeldError>() {
                return (StatusCode::CONFLICT, held.to_string()).into_response();
            }
            let text = format!("{e:#}");
            for (marker, code) in [("returned 404", StatusCode::NOT_FOUND), ("returned 409", StatusCode::CONFLICT)] {
                if text.contains(marker) {
                    let reason = text.split_once(": ").map(|(_, r)| r.trim().to_string()).unwrap_or(text);
                    return (code, reason).into_response();
                }
            }
            (StatusCode::BAD_GATEWAY, text).into_response()
        }
    }
}

#[derive(Debug, serde::Deserialize)]
pub struct LiveRunRequest {
    pub slug: String,
    #[serde(default)]
    pub allow_version_mismatch: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tap_that_never_sends_a_newline_is_capped_not_grown() {
        let mut console = Console::default();
        let mut seq = 0;
        let chunk = "é".repeat(500); // 1000 bytes, multi-byte
        let mut cut_lines = 0u64;
        for i in 0..4000u64 {
            for l in console.push_chunk(&mut seq, 0, i, &chunk) {
                assert!(l.truncated);
                assert!(l.text.len() <= MAX_CONSOLE_LINE_BYTES);
                cut_lines += 1;
            }
            assert!(console.partial.len() <= MAX_CONSOLE_LINE_BYTES);
            let frame = console.to_json("t").to_string().len();
            assert!(frame < MAX_CONSOLE_BYTES + 200_000, "frame stays bounded");
        }
        assert!(cut_lines > 100);
        assert_eq!(console.total, cut_lines);
        assert_eq!(console.total, console.lines.len() as u64 + console.dropped);
        assert!(console.dropped > 0, "cut lines count towards the ring's dropped");
    }

    #[test]
    fn a_chunk_that_ends_mid_line_is_held_as_partial_and_never_padded() {
        // The console invariant: this module assembles lines, and a chunk
        // that has not finished one is shown as partial rather than
        // completed. Core frames nothing (`embarch-core` decision 70) and
        // neither does this until a newline actually arrives.
        let mut console = Console::default();
        let mut seq = 0;

        let done = console.push_chunk(&mut seq, 0, 10, "uart:~$ hal");
        assert!(done.is_empty(), "no newline arrived, so no line completed");
        assert_eq!(console.partial, "uart:~$ hal");
        assert_eq!(console.total, 0);

        let done = console.push_chunk(&mut seq, 0, 11, "f a line\nand the start of");
        assert_eq!(done.len(), 1);
        assert_eq!(done[0].text, "uart:~$ half a line");
        // The line carries the stamp of the chunk it *started* in, not the
        // one that finished it.
        assert_eq!(done[0].rx_utc_ms, 10);
        assert_eq!(console.partial, "and the start of");
    }

    #[test]
    fn a_crlf_console_does_not_leave_a_carriage_return_on_every_line() {
        let mut console = Console::default();
        let mut seq = 0;
        let done = console.push_chunk(&mut seq, 0, 1, "one\r\ntwo\r\n");
        assert_eq!(done.len(), 2);
        assert_eq!(done[0].text, "one");
        assert_eq!(done[1].text, "two");
    }

    #[test]
    fn a_console_over_its_cap_drops_the_oldest_and_counts_what_it_dropped() {
        // A capped ring that said nothing would make a short console and a
        // complete one indistinguishable.
        let mut console = Console::default();
        let mut seq = 0;
        for i in 0..(MAX_CONSOLE_LINES + 10) {
            console.push_chunk(&mut seq, 0, i as u64, &format!("line {i}\n"));
        }
        assert_eq!(console.lines.len(), MAX_CONSOLE_LINES);
        assert_eq!(console.dropped, 10);
        assert_eq!(console.total, MAX_CONSOLE_LINES as u64 + 10);
        assert_eq!(console.lines.front().unwrap().text, "line 10");
    }

    #[test]
    fn one_enormous_line_is_cut_and_says_it_was_cut() {
        let mut console = Console::default();
        let mut seq = 0;
        let huge = "x".repeat(MAX_CONSOLE_LINE_BYTES * 2);
        let done = console.push_chunk(&mut seq, 0, 1, &format!("{huge}\n"));
        assert_eq!(done.len(), 1);
        assert!(done[0].truncated, "a cut line that read as whole would be a lie");
        assert_eq!(done[0].text.len(), MAX_CONSOLE_LINE_BYTES);
    }

    #[test]
    fn a_series_under_its_cap_keeps_every_sample_as_a_point() {
        let mut series = Series::default();
        for i in 0..MAX_SERIES_POINTS {
            assert_eq!(series.push(i as u64, i as f64), Some([i as f64, i as f64]));
        }
        assert_eq!(series.points.len(), MAX_SERIES_POINTS);
        assert!(series.columns.is_empty());
        assert_eq!(series.per_column(), 1);
        assert_eq!(series.total, MAX_SERIES_POINTS as u64);
    }

    #[test]
    fn a_series_past_its_cap_folds_into_min_max_columns_and_drops_nothing() {
        let mut series = Series::default();
        for i in 0..(MAX_SERIES_POINTS + 1) {
            series.push(i as u64, i as f64);
        }
        assert!(series.points.is_empty());
        assert!(series.columns.len() <= MAX_SERIES_COLUMNS);
        assert_eq!(series.total, MAX_SERIES_POINTS as u64 + 1);
        // The first sample is the first column's minimum and the last sample
        // the last column's maximum: nothing at either end was lost.
        assert_eq!(series.columns[0].min, 0.0);
        assert_eq!(series.columns.last().unwrap().max, MAX_SERIES_POINTS as f64);
        let folded: u64 = series.columns.iter().map(|c| u64::from(c.n)).sum();
        assert_eq!(folded, series.total, "every sample is in exactly one column");
    }

    /// The reason for the columns: a 5-minute 32 ksps series is 9.6 M samples,
    /// a burst of a few milliseconds is a few hundred of them, and one point in
    /// 200 loses every one. Each burst here has a peak of its own, above the
    /// noise, and each must be a column maximum afterwards.
    ///
    /// Run with `--release --nocapture` for the timing in the commit message.
    #[test]
    fn every_burst_in_a_five_minute_32_ksps_series_keeps_its_peak() {
        const RATE_HZ: u64 = 32_000;
        const SECONDS: u64 = 300;
        const SAMPLES: u64 = RATE_HZ * SECONDS;
        const BURSTS: u64 = 60;
        const BURST_SAMPLES: u64 = 160; // 5 ms
        const MID: f64 = 2048.0;
        const BATCH: usize = 512;

        let burst_start = |k: u64| (k + 1) * (SAMPLES / (BURSTS + 1)) + 37 * k;
        let peak_of = |k: u64| MID + 100.0 + k as f64;
        let trough_of = |k: u64| MID - 100.0 - k as f64;
        let mut noise = 0x2545_f491_4f6c_dd1du64;
        let mut value_at = |i: u64| {
            noise ^= noise << 13;
            noise ^= noise >> 7;
            noise ^= noise << 17;
            let base = MID + ((noise % 41) as f64 - 20.0);
            // A burst starts within 37 * BURSTS samples of its even slot, so
            // only the slots just below `i` can hold it.
            let slot = i / (SAMPLES / (BURSTS + 1));
            for k in slot.saturating_sub(2)..slot.min(BURSTS) {
                let start = burst_start(k);
                if i >= start && i < start + BURST_SAMPLES {
                    // One peak and one trough inside the burst, the rest
                    // swinging at half their size.
                    return match i - start {
                        40 => peak_of(k),
                        80 => trough_of(k),
                        n if n % 2 == 0 => MID + 50.0,
                        _ => MID - 50.0,
                    };
                }
            }
            base
        };

        let mut series = Series::default();
        let mut frames = 0u64;
        let started = std::time::Instant::now();
        let mut i = 0u64;
        while i < SAMPLES {
            for _ in 0..BATCH {
                // Arrival stamps are the sample's own time in ms.
                series.push(i * 1_000 / RATE_HZ, value_at(i));
                i += 1;
            }
            series.take_columns();
            frames += 1;
        }
        let ingest = started.elapsed();

        let drawn = std::time::Instant::now();
        let snapshot = series.to_json("mic").to_string();
        let snapshot_time = drawn.elapsed();
        eprintln!(
            "EMB-476 timing: {SAMPLES} samples in {frames} blocks ingested in {ingest:?}; \
             {} columns of {} samples, snapshot {} bytes in {snapshot_time:?}",
            series.columns.len(),
            series.per_column(),
            snapshot.len()
        );

        assert_eq!(series.total, SAMPLES);
        assert!(series.columns.len() <= MAX_SERIES_COLUMNS);
        let maxes: Vec<f64> = series.columns.iter().map(|c| c.max).collect();
        let mins: Vec<f64> = series.columns.iter().map(|c| c.min).collect();
        for k in 0..BURSTS {
            assert!(maxes.contains(&peak_of(k)), "burst {k}'s peak is not in any column");
            assert!(mins.contains(&trough_of(k)), "burst {k}'s trough is not in any column");
        }
        // And the columns are in time order, so the picture is not scrambled.
        assert!(series.columns.windows(2).all(|w| w[0].x <= w[1].x));
    }

    #[test]
    fn a_frame_carries_only_the_columns_a_browser_has_not_seen() {
        let mut series = Series::default();
        for i in 0..(MAX_SERIES_POINTS + 1) {
            series.push(i as u64, i as f64);
        }
        let (from, replace, all) = series.take_columns();
        assert!(replace, "turning into columns replaces the browser's points");
        assert_eq!((from, all.len()), (0, series.columns.len()));

        series.push(1_000_000, 5.0);
        let (from, replace, tail) = series.take_columns();
        assert!(!replace);
        assert_eq!(from, series.columns.len() - 1, "only the still-filling last column is resent");
        assert_eq!(tail.len(), 1);
    }

    fn sample_batch(study: &str, values: &[u16]) -> FollowItem {
        FollowItem::Event(StudyEvent::SampleBatch {
            study_id: study.to_string(),
            stream_id: 0,
            stream_name: "mic".to_string(),
            samples: values
                .iter()
                .enumerate()
                .map(|(i, v)| embarch_study_designer::Sample {
                    rx_utc_ms: i as u64,
                    value: f32::from(*v),
                    unit: embarch_study_designer::Unit::Raw,
                    channel_id: 0,
                })
                .collect(),
            core_rx_utc_ms: None,
        })
    }

    #[test]
    fn a_block_with_a_sample_at_an_adc_rail_is_flagged_and_counted() {
        let session = LiveSession::new("abc".to_string());
        let top = ((1u32 << ADC_RESOLUTION_BITS_ASSUMED) - 1) as u16;
        let frame_of = |values: &[u16]| -> Value {
            serde_json::from_str(&ingest(&session, sample_batch("abc", values)).unwrap()).unwrap()
        };

        let quiet = frame_of(&[2040, 2048, 2060]);
        assert_eq!(quiet["clipped"], false);
        assert_eq!(quiet["clipped_blocks"], 0);
        assert_eq!(quiet["rails"], json!([0.0, f64::from(top)]));

        let loud = frame_of(&[2048, top, 2100, top, 0]);
        assert_eq!(loud["clipped"], true);
        assert_eq!(loud["clipped_blocks"], 1);
        assert_eq!(loud["clipped_samples"], 3);

        let after = frame_of(&[2050]);
        assert_eq!(after["clipped"], false, "a clipped block does not flag the next one");
        assert_eq!(after["clipped_blocks"], 1);
    }

    const ANALOG_HZ: u64 = 32_000;
    const ANALOG_BLOCK_SAMPLES: u64 = 256;
    const MS_PER_SECOND: u64 = 1_000;
    const BLOCKS_PER_SECOND: u64 = ANALOG_HZ / ANALOG_BLOCK_SAMPLES;
    const MS_PER_BLOCK: u64 = ANALOG_BLOCK_SAMPLES * MS_PER_SECOND / ANALOG_HZ;
    const SECONDS_STREAMED: u64 = 3;

    fn analog_block_at(first_ms: u64) -> FollowItem {
        FollowItem::Event(StudyEvent::SampleBatch {
            study_id: "abc".to_string(),
            stream_id: 0,
            stream_name: "mic".to_string(),
            samples: (0..ANALOG_BLOCK_SAMPLES)
                .map(|i| embarch_study_designer::Sample {
                    rx_utc_ms: first_ms + i * MS_PER_SECOND / ANALOG_HZ,
                    value: 2048.0,
                    unit: embarch_study_designer::Unit::Raw,
                    channel_id: 0,
                })
                .collect(),
            core_rx_utc_ms: None,
        })
    }

    const STRUCT_NOTIFIES_PER_SECOND: u64 = 100;
    const MS_PER_STRUCT_NOTIFY: u64 = MS_PER_SECOND / STRUCT_NOTIFIES_PER_SECOND;

    fn struct_value_at(at_ms: u64) -> FollowItem {
        FollowItem::Event(StudyEvent::StructChartValue {
            study_id: "abc".to_string(),
            stream_id: 0,
            stream_name: "imu".to_string(),
            field_name: "ax".to_string(),
            value: 1.5,
            core_rx_utc_ms: at_ms,
        })
    }

    #[test]
    fn struct_values_reach_the_feed_once_a_second_and_every_frame_still_carries_its_point() {
        let session = LiveSession::new("abc".to_string());
        let values = SECONDS_STREAMED * STRUCT_NOTIFIES_PER_SECOND;
        let frames: Vec<Value> = (0..values)
            .map(|i| serde_json::from_str(&ingest(&session, struct_value_at(i * MS_PER_STRUCT_NOTIFY)).unwrap()).unwrap())
            .collect();

        for (i, f) in frames.iter().enumerate() {
            assert_eq!(f["kind"], "samples");
            assert_eq!(f["tap"], "imu");
            assert_eq!(f["total"], i as u64 + 1);
            assert_eq!(f["points"], json!([[(i as u64 * MS_PER_STRUCT_NOTIFY) as f64, 1.5]]));
        }

        let rows = frames.iter().filter(|f| !f["row"].is_null()).count();
        assert!(rows <= SECONDS_STREAMED as usize + 1, "{rows} feed rows");
        let state = session.state.lock().unwrap();
        let struct_rows = state.feed.iter().filter(|r| r.kind == "struct_chart").count();
        assert_eq!(struct_rows, rows);
        assert!(struct_rows <= SECONDS_STREAMED as usize + 1);
    }

    #[test]
    fn sample_blocks_reach_the_feed_once_a_second_of_their_own_clock_and_every_frame_still_carries_its_samples() {
        let session = LiveSession::new("abc".to_string());
        let blocks = SECONDS_STREAMED * BLOCKS_PER_SECOND;
        let frames: Vec<Value> = (0..blocks)
            .map(|b| serde_json::from_str(&ingest(&session, analog_block_at(b * MS_PER_BLOCK)).unwrap()).unwrap())
            .collect();

        for (b, f) in frames.iter().enumerate() {
            assert_eq!(f["kind"], "samples");
            assert_eq!(f["tap"], "mic");
            assert_eq!(f["total"], (b as u64 + 1) * ANALOG_BLOCK_SAMPLES);
            let points = f["points"].as_array().unwrap().len() as u64;
            let columns = f["columns"].as_array().unwrap().len();
            assert!(points == ANALOG_BLOCK_SAMPLES || columns > 0, "block {b}: {points} point(s), {columns} column(s)");
        }

        let rows: Vec<(usize, String)> = frames
            .iter()
            .enumerate()
            .filter(|(_, f)| !f["row"].is_null())
            .map(|(b, f)| (b, f["row"]["text"].as_str().unwrap().to_string()))
            .collect();
        let per_second = BLOCKS_PER_SECOND * ANALOG_BLOCK_SAMPLES;
        assert_eq!(
            rows,
            vec![
                (0, format!("mic: {ANALOG_BLOCK_SAMPLES} sample(s) in 1 block(s), {ANALOG_BLOCK_SAMPLES} in all")),
                (
                    BLOCKS_PER_SECOND as usize,
                    format!("mic: {per_second} sample(s) in {BLOCKS_PER_SECOND} block(s), {} in all", ANALOG_BLOCK_SAMPLES + per_second)
                ),
                (
                    2 * BLOCKS_PER_SECOND as usize,
                    format!("mic: {per_second} sample(s) in {BLOCKS_PER_SECOND} block(s), {} in all", ANALOG_BLOCK_SAMPLES + 2 * per_second)
                ),
            ]
        );
        assert_eq!(session.state.lock().unwrap().feed.len(), rows.len());
    }

    #[test]
    fn a_sample_clock_that_jumps_back_still_reaches_the_feed() {
        let session = LiveSession::new("abc".to_string());
        let later = SECONDS_STREAMED * MS_PER_SECOND;
        let row_of = |first_ms: u64| -> Value {
            serde_json::from_str::<Value>(&ingest(&session, analog_block_at(first_ms)).unwrap()).unwrap()["row"].clone()
        };
        assert!(!row_of(later).is_null());
        assert!(row_of(later + MS_PER_BLOCK).is_null());
        assert!(!row_of(0).is_null(), "a tap whose clock restarted is not silenced until it catches up");
    }

    #[test]
    fn a_series_that_is_not_raw_codes_has_no_rails_and_is_never_flagged() {
        let mut series = Series::default();
        assert!(!series.note_block(&[0.0, 4095.0]));
        assert_eq!(series.clipped_blocks, 0);
    }

    #[test]
    fn the_feed_ring_counts_its_drops() {
        let mut state = SessionState::default();
        for i in 0..(MAX_FEED_EVENTS + 5) {
            state.push_feed("step", format!("row {i}"));
        }
        assert_eq!(state.feed.len(), MAX_FEED_EVENTS);
        assert_eq!(state.feed_dropped, 5);
        assert_eq!(state.feed_total, MAX_FEED_EVENTS as u64 + 5);
    }

    #[test]
    fn a_snapshot_carries_the_whole_run_so_far() {
        // The one frame that makes opening the tab mid-run work.
        let session = LiveSession::new("abc".to_string());
        {
            let mut state = session.state.lock().unwrap();
            state.status = "running".to_string();
            state.push_feed("step", "step 1: connect".to_string());
            let mut seq = state.seq;
            let console = state.consoles.entry("dev-bench".to_string()).or_default();
            console.push_chunk(&mut seq, 0, 1, "booted\npartial");
            state.seq = seq;
            state.series.entry("rail".to_string()).or_default().push(1, 1.5);
        }

        let snapshot: Value = serde_json::from_str(&session.snapshot()).unwrap();
        assert_eq!(snapshot["kind"], "snapshot");
        assert_eq!(snapshot["study_id"], "abc");
        assert_eq!(snapshot["status"]["status"], "running");
        assert_eq!(snapshot["feed"].as_array().unwrap().len(), 1);
        let console = &snapshot["consoles"][0];
        assert_eq!(console["tap"], "dev-bench");
        assert_eq!(console["lines"][0]["text"], "booted");
        assert_eq!(console["partial"], "partial", "the remainder is published as partial");
        assert_eq!(snapshot["series"][0]["points"][0][1], 1.5);
    }

    #[test]
    fn a_live_run_reads_running_with_its_total_from_the_first_item_on() {
        let session = LiveSession::new("abc".to_string());
        // The pre-follow status read, then a step arrives with no status event.
        seed_status(&mut session.state.lock().unwrap(), "running", Some(0), Some(3));
        let v: Value = serde_json::from_str(&session.snapshot()).unwrap();
        assert_eq!(v["status"]["status"], "running");
        assert_eq!(v["status"]["total_steps"], 3);

        // The sequence a live run produces: subscribe, status read, steps, done.
        ingest(&session, FollowItem::Transport { mode: FollowMode::Live, detail: "live".into() });
        promote_pending(&mut session.state.lock().unwrap());
        assert_eq!(session.state.lock().unwrap().status, "running");
        session.state.lock().unwrap().current_step = Some(1);
        ingest(&session, FollowItem::Event(StudyEvent::StatusChanged {
            status: "completed".into(), reason: None, study_id: "abc".into(),
        }));
        // A stale non-terminal reading does not un-say it server-side either.
        seed_status(&mut session.state.lock().unwrap(), "running", None, None);
        assert_eq!(session.state.lock().unwrap().status, "completed");
    }

    #[test]
    fn a_failed_status_read_still_promotes_pending_on_the_first_step() {
        let bare = LiveSession::new("def".to_string());
        assert_eq!(bare.state.lock().unwrap().status, "pending");
        promote_pending(&mut bare.state.lock().unwrap());
        assert_eq!(bare.state.lock().unwrap().status, "running");
    }

    #[test]
    fn a_terminal_status_is_never_replaced_by_a_seed() {
        let session = LiveSession::new("abc".to_string());
        ingest(&session, FollowItem::Polled {
            status: "interrupted".to_string(), current_step: Some(1), total_steps: Some(3), reason: None,
        });
        seed_status(&mut session.state.lock().unwrap(), "running", Some(0), Some(3));
        assert_eq!(session.state.lock().unwrap().status, "interrupted");
    }

    #[test]
    fn lagged_is_carried_into_the_status_rather_than_swallowed() {
        let session = LiveSession::new("abc".to_string());
        let payload = ingest(&session, FollowItem::Lagged { missed: 12 }).unwrap();
        let value: Value = serde_json::from_str(&payload).unwrap();
        assert_eq!(value["status"]["lagged"], 12);
        assert_eq!(value["row"]["kind"], "lagged");

        // And it accumulates: two lagged frames are 12 + 3 missed, not 3.
        ingest(&session, FollowItem::Lagged { missed: 3 });
        assert_eq!(session.state.lock().unwrap().lagged, 15);
    }

    #[test]
    fn a_transport_change_is_recorded_so_the_tab_can_say_which_mode_is_in_force() {
        let session = LiveSession::new("abc".to_string());
        ingest(
            &session,
            FollowItem::Transport {
                mode: FollowMode::Polling,
                detail: "the event stream would not open; polling instead".to_string(),
            },
        );
        let state = session.state.lock().unwrap();
        assert_eq!(state.mode, "polling");
        assert!(state.mode_detail.as_deref().unwrap().contains("polling instead"));
    }

    // ---- the live axis ---------------------------------------------------

    /// One frame's worth of pushed rows, in `outpost::csv_header()`'s shape.
    /// `us` is what makes a row anchor the axis; an empty one is a row that
    /// arrived before the capture's header.
    fn trace_rows(frame: u64, rx_utc_ms: u64, us: &[&str]) -> Vec<String> {
        us.iter()
            .map(|u| {
                format!("{frame},1,{rx_utc_ms},1000,{u},thread_switch_in,3,0,main")
            })
            .collect()
    }

    /// **A non-monotone anchor is rejected and counted, never inserted.**
    /// `current_utc_ms()` is not monotonic — an NTP correction mid-capture
    /// makes an arrival go backwards — and the post-hoc path sorts and dedups
    /// its anchors, which an append-only live push cannot do. Inserting one
    /// would break the projection's binary-search precondition and land a mark
    /// anywhere.
    #[test]
    fn a_non_monotone_anchor_is_rejected_and_counted() {
        let mut axis = LiveAxis { declares_trace: true, ..Default::default() };
        axis.ingest("outpost", true, &trace_rows(0, 1_000, &["10000"]));
        axis.ingest("outpost", true, &trace_rows(1, 1_010, &["20000"]));
        assert_eq!(axis.anchors.len(), 2);

        // The wall clock steps back 40 ms between two frames.
        axis.ingest("outpost", true, &trace_rows(2, 970, &["30000"]));
        assert_eq!(axis.anchors.len(), 2, "a backwards arrival must not be inserted");
        assert_eq!(axis.non_monotone, 1, "and it must be counted, not swallowed");

        // A later, forward one still lands.
        axis.ingest("outpost", true, &trace_rows(3, 1_020, &["30000"]));
        assert_eq!(axis.anchors.len(), 3);
    }

    /// **The axis does not exist until the trace has given it two frames
    /// carrying both clocks**, and a study that declares a trace says it is
    /// waiting rather than drawing a guessed one.
    #[test]
    fn the_axis_waits_for_the_trace_rather_than_being_invented() {
        let mut axis = LiveAxis { declares_trace: true, ..Default::default() };
        assert!(!axis.projection().placeable());

        // A frame before the header: the rows carry a cycle count and no rate
        // to divide it by, so `us` is empty and nothing anchors.
        axis.ingest("outpost", false, &trace_rows(0, 1_000, &["", ""]));
        assert!(!axis.projection().placeable());
        assert!(axis.describe(&axis.projection())["note"]
            .as_str()
            .unwrap()
            .contains("header frame has not"));

        // One stamped frame still is not a tie between two clocks.
        axis.ingest("outpost", true, &trace_rows(1, 1_010, &["10000"]));
        assert!(!axis.projection().placeable());

        // Two is.
        axis.ingest("outpost", true, &trace_rows(2, 1_020, &["20000"]));
        let proj = axis.projection();
        assert!(proj.placeable() && proj.projected());
        assert_eq!(proj.place(1_015), Some(15_000));
    }

    /// **The header arriving promotes the tier, and a promotion is an epoch
    /// bump rather than a silent move.** Everything already drawn was drawn
    /// with no axis at all; the browser re-snapshots rather than receiving
    /// marks on an axis it has never seen.
    #[test]
    fn the_header_arriving_bumps_the_epoch_rather_than_promoting_silently() {
        let mut axis = LiveAxis { declares_trace: true, ..Default::default() };
        assert!(!axis.ingest("outpost", false, &trace_rows(0, 1_000, &[""])));
        assert_eq!(axis.epoch, 0);
        assert!(axis.ingest("outpost", true, &trace_rows(1, 1_010, &["10000"])));
        assert_eq!(axis.epoch, 1, "the tier improved, so the epoch moved with it");
        // And it moves once, not on every frame after it.
        assert!(!axis.ingest("outpost", true, &trace_rows(2, 1_020, &["20000"])));
        assert_eq!(axis.epoch, 1);
    }

    /// **A mark is never placed eagerly, and a mark past the leading edge is a
    /// count rather than a position.** A lane hands out only what the axis can
    /// place *now*, walks forward, and stops at the first one it cannot —
    /// because anchors are monotone, so is everything after it.
    #[test]
    fn a_mark_past_the_leading_edge_is_pending_and_is_placed_when_the_axis_reaches_it() {
        let mut axis = LiveAxis { declares_trace: true, ..Default::default() };
        axis.ingest("outpost", true, &trace_rows(0, 1_000, &["10000"]));
        axis.ingest("outpost", true, &trace_rows(1, 1_010, &["20000"]));

        let mut lane = LiveLane { label: "gatt".into(), kind: "gatt", ..Default::default() };
        for ms in [1_005u64, 1_009, 1_040] {
            lane.push(LiveMark { core_rx_utc_ms: ms, sub: String::new(), label: String::new() });
        }

        let (placed, pending) = lane.take_placeable(&axis.projection(), true);
        assert_eq!(placed.len(), 2, "two marks are inside the axis so far");
        assert_eq!(pending, 1, "the third is past its leading edge and is counted, not drawn");
        // Halfway between the two anchors in the host clock, so halfway
        // between their DUT stamps — the projection interpolates, it does not
        // re-origin.
        assert_eq!(placed[0]["t"], 15_000);
        assert!(placed[0]["uncertain"].as_bool().unwrap());

        // The axis grows past it, and only then is it placed — once.
        axis.ingest("outpost", true, &trace_rows(2, 1_050, &["60000"]));
        let (placed, pending) = lane.take_placeable(&axis.projection(), true);
        assert_eq!(placed.len(), 1, "exactly the one that was pending");
        assert_eq!(pending, 0);
        // And a mark already sent is never re-sent, which is what stops a
        // reader watching a mark move.
        assert_eq!(lane.take_placeable(&axis.projection(), true).0.len(), 0);
    }

    /// **A study that declared no trace does not wait for one.** There is no
    /// second clock coming, so embarch-core's own receipt clock *is* the axis
    /// from the first two things it receives, and every mark on it is exact.
    /// That is the same `Projection::core_clock` the post-hoc chart uses for
    /// such a study — one code path, not a live approximation of it.
    #[test]
    fn with_no_trace_declared_the_live_axis_is_cores_clock_and_waits_for_nothing() {
        let mut axis = LiveAxis::default();
        assert!(!axis.projection().placeable(), "one instant is not yet an extent");
        axis.note_core_instant(1_700_000_000_000);
        axis.note_core_instant(1_700_000_005_000);
        let proj = axis.projection();
        assert!(proj.placeable());
        assert!(!proj.projected(), "there is nothing to project onto");
        assert_eq!(proj.accuracy_ms, None, "an exact placement states no accuracy");
        assert_eq!(proj.place(1_700_000_002_500), Some(1_700_000_002_500));
        let described = axis.describe(&proj);
        assert_eq!(described["axis_clock"], "core-clock");
        assert_eq!(described["unit"], "ms");

        // And growing it moves nothing already on it: a placement here is the
        // identity, so the same instant places to the same position after.
        axis.note_core_instant(1_700_000_009_000);
        assert_eq!(axis.projection().place(1_700_000_002_500), Some(1_700_000_002_500));
    }

    /// A live console line and a live GATT entry land on the same lane keys the
    /// post-hoc chart uses, so a run watched live and the same run reloaded are
    /// one chart rather than two.
    #[test]
    fn a_live_console_line_becomes_a_mark_on_the_lane_the_reload_will_use() {
        let session = LiveSession::new("abc".to_string());
        ingest(
            &session,
            FollowItem::Event(StudyEvent::StreamText {
                study_id: "abc".to_string(),
                stream_id: 1,
                stream_name: "dev-bench".to_string(),
                step_index: 0,
                rx_utc_ms: 5,
                core_rx_utc_ms: Some(1_700_000_000_005),
                text: "booted\nready\n".to_string(),
            }),
        );
        let state = session.state.lock().unwrap();
        let lane = state.lanes.get("console:dev-bench").expect("the console lane exists");
        assert_eq!(lane.total, 2, "one mark per completed line");
        assert_eq!(lane.kind, "console");
        // Unplaced, deliberately: there is no axis yet, and the mark holds the
        // one thing that will place it later.
        assert_eq!(lane.marks[0].core_rx_utc_ms, 1_700_000_000_005);
    }

    #[test]
    fn a_text_event_produces_a_console_frame_and_no_feed_row() {
        // One feed row per console chunk would bury every step completion,
        // and a chatty dev-bench is present in every study.
        let session = LiveSession::new("abc".to_string());
        let payload = ingest(
            &session,
            FollowItem::Event(StudyEvent::StreamText {
                study_id: "abc".to_string(),
                stream_id: 1,
                stream_name: "dev-bench".to_string(),
                step_index: 0,
                rx_utc_ms: 5,
                core_rx_utc_ms: Some(1_700_000_000_005),
                text: "hello\n".to_string(),
            }),
        )
        .unwrap();
        let value: Value = serde_json::from_str(&payload).unwrap();
        assert_eq!(value["kind"], "console");
        assert_eq!(value["lines"][0]["text"], "hello");
        assert_eq!(session.state.lock().unwrap().feed.len(), 0);
    }

    fn prompt_event(id: u32, deadline: u64) -> StudyEvent {
        StudyEvent::PromptPending {
            study_id: "abc".to_string(),
            prompt_id: id,
            list: embarch_study_designer::HostList::Steps,
            step_index: 2,
            step_name: "swap the cable".to_string(),
            text: "Move the probe to J4, then confirm".to_string(),
            bench_config: None,
            opened_utc_ms: 1_000,
            deadline_utc_ms: deadline,
            session: None,
            prompt_kind: None,
            observation: None,
            switched_on: Vec::new(),
        }
    }

    #[test]
    fn a_session_prompt_carries_its_phase_and_run_fields_and_a_host_prompt_carries_no_key() {
        let far = now_utc_ms() + 60_000;
        let session = LiveSession::new("abc".to_string());
        let host: Value = serde_json::from_str(&ingest(&session, FollowItem::Event(prompt_event(1, far))).unwrap()).unwrap();
        assert!(host["pending"].get("session").is_none(), "{host}");

        let mut event = prompt_event(1, far);
        if let StudyEvent::PromptPending { session: s, .. } = &mut event {
            *s = serde_json::from_value(json!({
                "phase": "start",
                "run_fields": [{ "name": "serial", "label": "Sensor serial", "required": true }],
            }))
            .unwrap();
        }
        let session = LiveSession::new("abc".to_string());
        let v: Value = serde_json::from_str(&ingest(&session, FollowItem::Event(event)).unwrap()).unwrap();
        assert_eq!(v["pending"]["session"]["phase"], "start");
        assert_eq!(v["pending"]["session"]["run_fields"][0]["name"], "serial");
        assert_eq!(v["pending"]["session"]["run_fields"][0]["required"], true);
        // The snapshot a reloaded page reads carries it too.
        let snap: Value = serde_json::from_str(&session.snapshot()).unwrap();
        assert_eq!(snap["pending_prompt"]["session"]["phase"], "start");
    }

    #[test]
    fn a_pending_prompt_carries_its_bench_config_to_the_browser_as_text() {
        let session = LiveSession::new("abc".to_string());
        let far = now_utc_ms() + 60_000;
        let mut event = prompt_event(1, far);
        if let StudyEvent::PromptPending { bench_config, .. } = &mut event {
            *bench_config = Some("analyzer in line".to_string());
        }
        let v: Value = serde_json::from_str(&ingest(&session, FollowItem::Event(event)).unwrap()).unwrap();
        assert_eq!(v["pending"]["bench_config"], "analyzer in line");
        // A prompt that names none says so as null.
        let session = LiveSession::new("abc".to_string());
        let v: Value = serde_json::from_str(&ingest(&session, FollowItem::Event(prompt_event(1, far))).unwrap()).unwrap();
        assert!(v["pending"]["bench_config"].is_null(), "{v}");
    }

    #[test]
    fn a_test_run_prompt_event_carries_its_kind_in_the_one_frame() {
        use embarch_core_client::SwitchedOn;
        use embarch_study_designer::host_study::PromptKind;
        let session = LiveSession::new("abc".to_string());
        let far = now_utc_ms() + 60_000;
        let mut event = prompt_event(1, far);
        if let StudyEvent::PromptPending { prompt_kind, observation, switched_on, .. } = &mut event {
            *prompt_kind = Some(PromptKind::Observation);
            *observation = Some(json!({ "name": "led", "answers": ["red", "green"] }));
            *switched_on = vec![SwitchedOn { target: "led".into(), line: "on".into(), step: "s1".into() }];
        }
        let v: Value = serde_json::from_str(&ingest(&session, FollowItem::Event(event)).unwrap()).unwrap();
        assert_eq!(v["pending"]["kind"], "observation");
        assert!(v["resolved"].is_null());
        // Outputs and the observation travel as Core sent them.
        assert_eq!(v["pending"]["switched_on"][0]["target"], "led");
        assert_eq!(v["pending"]["observation"]["answers"][1], "green");
        let snap: Value = serde_json::from_str(&session.snapshot()).unwrap();
        assert_eq!(snap["pending_prompt"]["kind"], "observation");
    }

    #[test]
    fn a_host_prompt_has_a_null_kind_and_no_outputs() {
        let session = LiveSession::new("abc".to_string());
        let far = now_utc_ms() + 60_000;
        let v: Value = serde_json::from_str(&ingest(&session, FollowItem::Event(prompt_event(1, far))).unwrap()).unwrap();
        assert!(v["pending"]["kind"].is_null());
        assert!(v["pending"]["observation"].is_null());
        assert_eq!(v["pending"]["switched_on"], json!([]));
    }

    #[test]
    fn a_pending_prompt_is_in_the_snapshot_and_a_resolve_clears_it() {
        let session = LiveSession::new("abc".to_string());
        let far = now_utc_ms() + 60_000;
        let payload = ingest(&session, FollowItem::Event(prompt_event(1, far))).unwrap();
        let v: Value = serde_json::from_str(&payload).unwrap();
        assert_eq!(v["kind"], "prompt");
        assert_eq!(v["pending"]["prompt_id"], 1);
        assert_eq!(v["pending"]["step_name"], "swap the cable");
        let left = v["pending"]["remaining_ms"].as_u64().unwrap();
        assert!(left > 50_000 && left <= 60_000, "{left}");

        // A page opened now sees it.
        let snap: Value = serde_json::from_str(&session.snapshot()).unwrap();
        assert_eq!(snap["pending_prompt"]["prompt_id"], 1);
        assert_eq!(snap["pending_prompt"]["text"], "Move the probe to J4, then confirm");

        let resolved = StudyEvent::PromptResolved {
            study_id: "abc".to_string(),
            prompt_id: 1,
            answer: "confirmed".to_string(),
            answered_by: Some("mcp".to_string()),
            resolved_utc_ms: 2_000,
        };
        let payload = ingest(&session, FollowItem::Event(resolved)).unwrap();
        let v: Value = serde_json::from_str(&payload).unwrap();
        assert_eq!(v["resolved"]["answered_by"], "mcp");
        assert!(v["pending"].is_null());
        let snap: Value = serde_json::from_str(&session.snapshot()).unwrap();
        assert!(snap["pending_prompt"].is_null());
    }

    #[test]
    fn a_late_resolve_of_an_old_prompt_does_not_close_a_newer_one() {
        let session = LiveSession::new("abc".to_string());
        let far = now_utc_ms() + 60_000;
        ingest(&session, FollowItem::Event(prompt_event(2, far)));
        ingest(
            &session,
            FollowItem::Event(StudyEvent::PromptResolved {
                study_id: "abc".to_string(),
                prompt_id: 1,
                answer: "timed_out".to_string(),
                answered_by: None,
                resolved_utc_ms: 3,
            }),
        );
        assert_eq!(session.state.lock().unwrap().pending_prompt.as_ref().unwrap().prompt_id, 2);
    }

    #[test]
    fn an_overdue_prompt_counts_down_from_zero_not_below() {
        let session = LiveSession::new("abc".to_string());
        let payload = ingest(&session, FollowItem::Event(prompt_event(1, 5))).unwrap();
        let v: Value = serde_json::from_str(&payload).unwrap();
        assert_eq!(v["pending"]["remaining_ms"], 0);
    }
}
