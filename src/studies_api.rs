//! Reading a past study back: the listing, one study's record, and the three
//! ways the Live Study tab renders a tap's capture.
//!
//! # The browser parses no CSV
//!
//! The same rule the Trace view already holds (`embarch-ui` decision 18, and
//! suite decision 4): **decode lives in Rust, drawing lives in `app.js`.** A
//! tap's rendered file is a CSV whose column order is
//! `embarch-study-designer`'s business, and a browser that learned that order
//! would be a second place the suite's column knowledge lives. So these
//! routes hand back columns and rows by name, and bins with numbers in them —
//! never a file for the browser to split.
//!
//! # Why the CSV split is a plain `split(',')`
//!
//! Because the crate that writes these files refuses a value containing a
//! comma rather than quoting it (`csv_escape_ok`, and `DecodeError`'s own
//! "no commas in any of these"). A quote-aware parser here would be code
//! handling a case the writer makes impossible, and would quietly start
//! accepting files this suite does not produce.

use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json, Response};
use embarch_study_designer::analog::{
    block_len, decode_block, decode_start_header, verify_blocks, AnalogBlock, HeaderError,
    start_header_len, BLOCK_MAGIC, BLOCK_PREFIX_BYTES, CRC_BYTES, DEFAULT_SAMPLES_PER_BLOCK,
};
use embarch_study_designer::Unit;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::live_study::{adc_rails, Series};
use crate::AppState;

/// Rows served in one page of `/rows`. A table this tab renders is read by a
/// person; past a few hundred rows they are scrolling, not reading, and the
/// download link beside the card is the right tool.
const MAX_ROWS_PER_PAGE: usize = 500;
/// Bins in one `/series` answer. A plot is at most a couple of thousand CSS
/// pixels wide, and a bin narrower than a pixel is not a bin.
const MAX_SERIES_BINS: usize = 4_000;
/// Console lines in one page of `/text`.
const MAX_TEXT_LINES: usize = 2_000;

/// `GET /api/studies` — every study still on Core's disk.
///
/// A proxy rather than a browser-to-Core call, the same two reasons
/// `/api/enroll` is one: this handler holds the bearer token and the browser
/// does not.
pub async fn api_studies(State(state): State<AppState>) -> Response {
    match state.core.list_studies().await {
        Ok(listing) => (
            StatusCode::OK,
            Json(json!({
                "keep": listing.keep,
                "studies": listing
                    .studies
                    .iter()
                    .map(|s| json!({
                        "study_id": s.study_id,
                        "study_name": s.study_name,
                        // Core's own word, unchanged. `interrupted` in
                        // particular is neither `completed` nor `failed`
                        // (`embarch-core` decision 69) and this tab renders
                        // it as its own thing.
                        "status": s.status,
                        "started_utc_ms": s.started_utc_ms,
                        "ended_utc_ms": s.ended_utc_ms,
                        // Absent, not zeroed, when Core could not read the
                        // record — the two are opposite facts.
                        "steps": s.steps.as_ref().map(|t| json!({
                            "total": t.total,
                            "passed": t.passed,
                            "failed": t.failed,
                            "timed_out": t.timed_out,
                            "unknown": t.unknown,
                        })),
                        "taps": s.taps.as_ref().map(|taps| taps
                            .iter()
                            .map(|t| json!({
                                "name": t.name,
                                "encoding": t.encoding,
                                "rendered": t.rendered,
                                "named": t.named,
                                "timed": t.timed,
                                "self_excluded": t.self_excluded,
                                "source_deferred": t.source_deferred,
                            }))
                            .collect::<Vec<_>>()),
                        "note": s.note,
                    }))
                    .collect::<Vec<_>>(),
            })),
        )
            .into_response(),
        Err(e) => (StatusCode::BAD_GATEWAY, format!("{e:#}")).into_response(),
    }
}

/// `GET /api/lease` — the bench lease Core holds live, `{"lease": null}` when
/// none is.
pub async fn api_lease(State(state): State<AppState>) -> Response {
    match state.core.lease_show().await {
        Ok(lease) => (StatusCode::OK, Json(json!({ "lease": lease }))).into_response(),
        Err(e) => (StatusCode::BAD_GATEWAY, format!("{e:#}")).into_response(),
    }
}

/// `GET /api/studies/{id}` — one call for opening a past study.
///
/// Three of Core's routes in one answer, because opening a study needs all
/// three and three round trips from a browser would render the card in three
/// stages: its steps, its taps, and — only where Core still has the job or
/// the finished record — its status and provenance.
///
/// **A part that could not be read is reported as a part that could not be
/// read.** Each of the three carries its own `note` rather than the whole
/// call failing: a study whose `events.json` this Core cannot parse still has
/// a readable stream index, and a tab that showed nothing would be hiding it.
pub async fn api_study(State(state): State<AppState>, Path(study_id): Path<String>) -> Response {
    let steps = state.core.study_steps(&study_id).await;
    let streams = state.core.study_streams(&study_id).await;
    let status = state.core.get_study_status(&study_id).await;
    let log = state.core.study_log(&study_id).await;

    let (steps_json, steps_note) = match steps {
        Ok(Some(s)) => (
            Some(json!({
                "study_name": s.study_name,
                "timed": s.timed,
                "steps": s.steps.iter().map(|e| json!({
                    "index": e.index,
                    "step_name": e.step_name,
                    "outcome": e.outcome,
                    "reason": e.reason,
                    "delay_before_ms": e.delay_before_ms,
                    "started_utc_ms": e.started_utc_ms,
                    "ended_utc_ms": e.ended_utc_ms,
                })).collect::<Vec<_>>(),
            })),
            None,
        ),
        Ok(None) => (
            None,
            Some("this study has no events.json — it never finished, or Core has since swept it".to_string()),
        ),
        Err(e) => (None, Some(format!("{e:#}"))),
    };

    let (taps_json, taps_note) = match streams {
        Ok(Some(index)) => (
            Some(
                index
                    .streams
                    .iter()
                    .map(|e| {
                        json!({
                            "id": e.id,
                            "name": e.name,
                            "encoding": e.encoding,
                            "rendered": e.rendered,
                            "note": e.note,
                            "named": e.is_named(),
                            "timed": e.is_timed(),
                            "self_excluded": e.self_excluded,
                            "is_outpost_trace": matches!(
                                e.encoding,
                                embarch_study_designer::StreamEncoding::OutpostTrace
                            ),
                            "is_text": matches!(
                                e.encoding,
                                embarch_study_designer::StreamEncoding::Text
                            ),
                        })
                    })
                    .collect::<Vec<_>>(),
            ),
            None,
        ),
        Ok(None) => (
            None,
            Some("this study recorded no streams (it may predate streams/, or never have started)".to_string()),
        ),
        Err(e) => (None, Some(format!("{e:#}"))),
    };

    // Core `404`s a study id its job registry has forgotten, which after a
    // restart is every study that ever ran — so this arm is the ordinary
    // case for a post-hoc read, not an error. The listing is where a past
    // study's status comes from instead.
    let (status_json, provenance) = match status {
        Ok(resp) => {
            let provenance = resp
                .result
                .as_ref()
                .map(|r| {
                    serde_json::to_value(crate::study_designer::provenance_view(&r.provenance))
                        .unwrap_or(Value::Null)
                });
            let streams = resp.result.as_ref().and_then(|r| serde_json::to_value(&r.streams).ok());
            (
                Some(json!({
                    "status": resp.status,
                    "current_step": resp.current_step,
                    "total_steps": resp.total_steps,
                    "reason": resp.reason,
                    "streams": streams,
                })),
                provenance,
            )
        }
        Err(_) => (None, None),
    };

    (
        StatusCode::OK,
        Json(json!({
            "study_id": study_id,
            "steps": steps_json,
            "steps_note": steps_note,
            "taps": taps_json,
            "taps_note": taps_note,
            "job": status_json,
            "provenance": provenance,
            "log": log.as_ref().ok(),
            "log_note": log.as_ref().err().map(|e| format!("{e:#}")),
        })),
    )
        .into_response()
}

pub async fn api_study_discard(State(state): State<AppState>, Path(study_id): Path<String>) -> Response {
    match state.core.discard_study(&study_id).await {
        Ok(entry) => (StatusCode::OK, Json(entry)).into_response(),
        Err(e) => crate::confirmations::refusal(&format!("{e:#}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct RowsQuery {
    from: Option<usize>,
    limit: Option<usize>,
}

/// `GET /api/studies/{id}/stream/{name}/rows` — one page of a tap's rendered
/// table, parsed here so the browser learns no column order.
pub async fn api_stream_rows(
    State(state): State<AppState>,
    Path((study_id, name)): Path<(String, String)>,
    Query(q): Query<RowsQuery>,
) -> Response {
    // A first-page read is the load, so it re-fetches; later pages reuse it.
    let load = q.from.unwrap_or(0) == 0;
    let table = match table_for(&state, &study_id, &name, load).await {
        Ok(t) => t,
        Err(resp) => return resp,
    };
    let from = q.from.unwrap_or(0).min(table.rows.len());
    let limit = q.limit.unwrap_or(100).clamp(1, MAX_ROWS_PER_PAGE);
    let to = (from + limit).min(table.rows.len());

    (
        StatusCode::OK,
        Json(json!({
            "columns": table.columns,
            "rows": &table.rows[from..to],
            "from": from,
            "total": table.rows.len(),
            // Which columns hold numbers this build could parse, so the plot
            // card offers exactly those and the table offers all of them.
            "numeric_columns": table.numeric_columns(),
            "time_column": table.time_column(),
            "axis_clock": table.axis_clock(),
        })),
    )
        .into_response()
}

#[derive(Debug, Deserialize)]
pub struct SeriesQuery {
    column: Option<String>,
    from: Option<f64>,
    to: Option<f64>,
    width: Option<usize>,
}

/// `GET /api/studies/{id}/stream/{name}/series` — one numeric column binned
/// for a plot, min/max/count per bin.
///
/// The same discipline `api_trace_bins` already uses: at most `width` bins
/// come back whatever the file holds, so a 600,000-sample capture costs the
/// browser a few thousand numbers rather than a few million. **Min and max
/// per bin, not an average** — an average hides the spike that is usually
/// the reason someone is looking.
pub async fn api_stream_series(
    State(state): State<AppState>,
    Path((study_id, name)): Path<(String, String)>,
    Query(q): Query<SeriesQuery>,
) -> Response {
    let table = match table_for(&state, &study_id, &name, false).await {
        Ok(t) => t,
        Err(resp) => return resp,
    };

    let numeric = table.numeric_columns();
    let column = match q.column {
        Some(c) => c,
        None => match numeric.first() {
            Some(c) => c.clone(),
            None => {
                return (
                    StatusCode::BAD_REQUEST,
                    format!(
                        "tap '{name}' has no numeric column to plot — its columns are: {}",
                        table.columns.join(", ")
                    ),
                )
                    .into_response()
            }
        },
    };
    let Some(col_index) = table.columns.iter().position(|c| *c == column) else {
        return (
            StatusCode::NOT_FOUND,
            format!(
                "tap '{name}' has no column named '{column}' — it has: {}",
                table.columns.join(", ")
            ),
        )
            .into_response();
    };

    // The x axis is the tap's own arrival stamp where it has one, and the
    // row's position where it does not. Said in the answer rather than
    // assumed by the browser: a plot against a row index is not a plot
    // against time, and the two must not look alike.
    let time_column = table.time_column();
    let time_index = time_column
        .as_ref()
        .and_then(|c| table.columns.iter().position(|col| col == c));

    let mut points: Vec<(f64, f64)> = Vec::new();
    let mut unparsed = 0usize;
    for (i, row) in table.rows.iter().enumerate() {
        let Some(raw) = row.get(col_index) else { continue };
        let Ok(value) = raw.trim().parse::<f64>() else {
            unparsed += 1;
            continue;
        };
        let x = match time_index.and_then(|ti| row.get(ti)) {
            Some(t) => match t.trim().parse::<f64>() {
                Ok(t) => t,
                Err(_) => i as f64,
            },
            None => i as f64,
        };
        points.push((x, value));
    }

    if points.is_empty() {
        return (
            StatusCode::OK,
            Json(json!({
                "column": column,
                "time_column": time_column,
                "axis_clock": table.axis_clock(),
                "bins": Vec::<Value>::new(),
                "points": 0,
                "unparsed": unparsed,
                "numeric_columns": numeric,
            })),
        )
            .into_response();
    }

    let data_from = points.iter().map(|p| p.0).fold(f64::INFINITY, f64::min);
    let data_to = points.iter().map(|p| p.0).fold(f64::NEG_INFINITY, f64::max);
    let from = q.from.unwrap_or(data_from);
    let to = q.to.unwrap_or(data_to);
    let width = q.width.unwrap_or(600).clamp(1, MAX_SERIES_BINS);

    let span = (to - from).max(f64::MIN_POSITIVE);
    let mut bins: Vec<Option<(f64, f64, u64)>> = vec![None; width];
    for (x, y) in &points {
        if *x < from || *x > to {
            continue;
        }
        let mut slot = (((x - from) / span) * width as f64) as usize;
        if slot >= width {
            slot = width - 1;
        }
        match &mut bins[slot] {
            Some((min, max, count)) => {
                if y < min {
                    *min = *y;
                }
                if y > max {
                    *max = *y;
                }
                *count += 1;
            }
            none => *none = Some((*y, *y, 1)),
        }
    }

    let step = span / width as f64;
    let out: Vec<Value> = bins
        .iter()
        .enumerate()
        .filter_map(|(i, bin)| {
            bin.map(|(min, max, count)| {
                json!({ "x": from + step * (i as f64 + 0.5), "min": min, "max": max, "count": count })
            })
        })
        .collect();

    (
        StatusCode::OK,
        Json(json!({
            "column": column,
            "time_column": time_column,
            // Which clock the x axis is, not merely which column. `rx_utc_ms`
            // is dev-bench uptime and `core_rx_utc_ms` is Core's real UTC; a
            // plot that did not say which it drew is a plot two people will
            // read as the same axis.
            "axis_clock": table.axis_clock(),
            "from": from,
            "to": to,
            "data_from": data_from,
            "data_to": data_to,
            "bins": out,
            "points": points.len(),
            // Rows whose value this build could not read as a number.
            // Reported, because a plot that quietly skipped them would be a
            // plot of a different dataset.
            "unparsed": unparsed,
            "numeric_columns": numeric,
        })),
    )
        .into_response()
}

#[derive(Debug, Deserialize)]
pub struct TextQuery {
    from: Option<usize>,
    limit: Option<usize>,
}

/// `GET /api/studies/{id}/stream/{name}/text` — a `Text` tap's console, read
/// back off disk once the run is over.
///
/// Lines are split here for the same reason `live_study` assembles them
/// there: the browser is handed lines, never a byte stream it would have to
/// frame itself. Unlike the live path there is no partial remainder — the
/// file is complete — except for a last line with no trailing newline, which
/// is reported as partial rather than padded.
pub async fn api_stream_text(
    State(state): State<AppState>,
    Path((study_id, name)): Path<(String, String)>,
    Query(q): Query<TextQuery>,
) -> Response {
    let bytes = match state.core.get_study_stream(&study_id, &name, false).await {
        Ok(bytes) => bytes,
        Err(e) => return (StatusCode::BAD_GATEWAY, format!("{e:#}")).into_response(),
    };
    // Lossy, deliberately: a `Text` tap that captured a byte that is not
    // valid UTF-8 still has a console worth reading, and refusing the whole
    // file over one byte would be losing the run to protect a character.
    let text = String::from_utf8_lossy(&bytes);
    let ends_complete = text.is_empty() || text.ends_with('\n');
    let mut lines: Vec<&str> = text.split('\n').collect();
    // `split` leaves a trailing empty element for a file that ends in a
    // newline — that is not a line.
    if ends_complete {
        lines.pop();
    }
    let partial = if ends_complete { None } else { lines.pop() };

    let total = lines.len();
    let from = q.from.unwrap_or(0).min(total);
    let limit = q.limit.unwrap_or(500).clamp(1, MAX_TEXT_LINES);
    let to = (from + limit).min(total);
    let page: Vec<String> = lines[from..to]
        .iter()
        .map(|l| l.strip_suffix('\r').unwrap_or(l).to_string())
        .collect();

    (
        StatusCode::OK,
        Json(json!({
            "lines": page,
            "from": from,
            "total": total,
            // The file's last line, if it never got a newline. Shown as
            // partial rather than as a line the capture did not contain.
            "partial": partial,
            "bytes": bytes.len(),
        })),
    )
        .into_response()
}


#[derive(Debug, Deserialize)]
pub struct HeadQuery {
    bytes: Option<usize>,
}

/// `GET /api/studies/{id}/stream/{name}/head` — the first bytes of a tap's
/// capture, as hex.
///
/// What a `Raw` tap gets instead of a table: nothing was declared to render
/// it as (`embarch-study-designer` decision 39), so there is no decoding to
/// offer and a hex head plus the whole file to download is the honest view.
/// **Not a sniff** — this renders bytes as bytes, and makes no guess about
/// what they mean.
pub async fn api_stream_head(
    State(state): State<AppState>,
    Path((study_id, name)): Path<(String, String)>,
    Query(q): Query<HeadQuery>,
) -> Response {
    let bytes = match state.core.get_study_stream(&study_id, &name, true).await {
        Ok(bytes) => bytes,
        Err(e) => return (StatusCode::BAD_GATEWAY, format!("{e:#}")).into_response(),
    };
    let want = q.bytes.unwrap_or(512).clamp(16, 8_192);
    let head = &bytes[..want.min(bytes.len())];
    let lines: Vec<String> = head
        .chunks(16)
        .enumerate()
        .map(|(i, chunk)| {
            let hex: Vec<String> = chunk.iter().map(|b| format!("{b:02x}")).collect();
            // The same bytes twice, hex and printable, for the same reason
            // `gatt.csv` carries `payload_hex` beside `payload_ascii`: one is
            // exact and the other is readable, and neither replaces the other.
            let ascii: String = chunk
                .iter()
                .map(|b| if (0x20..0x7f).contains(b) { *b as char } else { '.' })
                .collect();
            format!("{:08x}  {:<47}  {ascii}", i * 16, hex.join(" "))
        })
        .collect();

    (
        StatusCode::OK,
        Json(json!({
            "lines": lines,
            "shown_bytes": head.len(),
            "total_bytes": bytes.len(),
        })),
    )
        .into_response()
}

#[derive(Debug, Deserialize)]
pub struct AnalogQuery {
    channel: Option<u8>,
}

pub async fn api_stream_analog(
    State(state): State<AppState>,
    Path((study_id, name)): Path<(String, String)>,
    Query(q): Query<AnalogQuery>,
) -> Response {
    let bytes = match state.core.get_study_stream(&study_id, &name, true).await {
        Ok(bytes) => bytes,
        Err(e) => return (StatusCode::BAD_GATEWAY, format!("{e:#}")).into_response(),
    };
    match analog_trace(&name, &bytes, q.channel.unwrap_or(0)) {
        Ok(trace) => (StatusCode::OK, Json(trace)).into_response(),
        Err(refusal) => (refusal.status(), refusal.sentence(&name)).into_response(),
    }
}

const ANALOG_X_UNIT: &str = "ms since first sample";
const MS_PER_SECOND: f64 = 1_000.0;
const CODE_BYTES: usize = std::mem::size_of::<i16>();
const LAYOUT_SEARCH_STARTS: usize = 8;
const LAYOUT_SEARCH_ENDS: usize = 8;

#[derive(Debug, Clone, PartialEq)]
enum AnalogRefusal {
    NotAnalog,
    BadHeader(HeaderError),
    NoSuchChannel { channel: u8, channel_count: u8 },
}

impl AnalogRefusal {
    fn status(&self) -> StatusCode {
        match self {
            AnalogRefusal::NotAnalog | AnalogRefusal::BadHeader(_) => StatusCode::UNPROCESSABLE_ENTITY,
            AnalogRefusal::NoSuchChannel { .. } => StatusCode::BAD_REQUEST,
        }
    }

    fn sentence(&self, tap: &str) -> String {
        match self {
            AnalogRefusal::NotAnalog => {
                format!("Tap '{tap}' is not an analog capture: its bytes do not begin with an analog start header.")
            }
            AnalogRefusal::BadHeader(why) => {
                format!("Tap '{tap}' begins with an analog start header that fails its check ({why}), so its records cannot be decoded.")
            }
            AnalogRefusal::NoSuchChannel { channel, channel_count } => {
                format!("Tap '{tap}' has {channel_count} analog channel(s), so there is no channel {channel}.")
            }
        }
    }
}

fn analog_trace(tap: &str, bytes: &[u8], channel: u8) -> Result<Value, AnalogRefusal> {
    let Some(header_len) = start_header_len(bytes) else {
        return Err(AnalogRefusal::NotAnalog);
    };
    let header = decode_start_header(&bytes[..bytes.len().min(header_len)]).map_err(AnalogRefusal::BadHeader)?;
    let channel_count = header.channel_count;
    if channel >= channel_count {
        return Err(AnalogRefusal::NoSuchChannel { channel, channel_count });
    }

    let records = &bytes[header_len..];
    let found_frames = header.samples_per_block.or_else(|| samples_per_block_of(records, channel_count));
    let frames = found_frames.unwrap_or(DEFAULT_SAMPLES_PER_BLOCK);
    let report = verify_blocks(bytes, channel_count, frames);
    let header_records = u32::from(report.header_ok);

    let mut series = Series::default();
    series.unit = serde_json::to_value(Unit::Raw).ok().and_then(|v| v.as_str().map(str::to_string));
    series.rails = rails_for(header.resolution_bits);
    let ms_per_sample = MS_PER_SECOND / f64::from(header.sample_rate_hz);
    for block in verified_blocks(records, channel_count, frames) {
        let codes: Vec<f64> = block
            .codes()
            .skip(usize::from(channel))
            .step_by(usize::from(channel_count))
            .map(f64::from)
            .collect();
        for (frame, code) in codes.iter().enumerate() {
            let sample_index = u64::from(block.index) + frame as u64;
            series.push_at(sample_index as f64 * ms_per_sample, *code);
        }
        series.note_block(&codes);
    }

    let mut answer = series.to_json(tap);
    if let Value::Object(fields) = &mut answer {
        let records_total = report.records.total - header_records;
        let records_verified = report.records.verified - header_records;
        for (key, value) in [
            ("x_unit", json!(ANALOG_X_UNIT)),
            ("sample_hz", json!(header.sample_rate_hz)),
            ("resolution_bits", json!(header.resolution_bits)),
            ("channel", json!(channel)),
            ("channel_count", json!(channel_count)),
            ("samples_per_block", json!(frames)),
            ("layout_verified", json!(found_frames.is_some())),
            ("records_total", json!(records_total)),
            ("records_verified", json!(records_verified)),
            ("records_skipped", json!(records_total - records_verified)),
            ("gap_count", json!(report.gap_count)),
            ("missing_samples", json!(report.missing_samples)),
            ("input_name", json!(header.input_name.as_str())),
            ("board", json!(header.board.as_str())),
            ("image_version", json!(header.image_version.as_str())),
        ] {
            fields.insert(key.to_string(), value);
        }
    }
    Ok(answer)
}

fn rails_for(resolution_bits: u8) -> Option<[f64; 2]> {
    let bits = u32::from(resolution_bits);
    (bits <= i16::BITS).then(|| adc_rails(bits))
}

fn block_magic_offsets(bytes: &[u8], from: usize) -> impl Iterator<Item = usize> + '_ {
    bytes
        .get(from..)
        .unwrap_or_default()
        .windows(BLOCK_MAGIC.len())
        .enumerate()
        .filter(|(_, window)| *window == BLOCK_MAGIC)
        .map(move |(at, _)| from + at)
}

fn frames_spanning(span_bytes: usize, channels: u8) -> Option<u16> {
    let sample_bytes = span_bytes.checked_sub(BLOCK_PREFIX_BYTES + CRC_BYTES)?;
    let frame_bytes = CODE_BYTES * usize::from(channels);
    if sample_bytes == 0 || sample_bytes % frame_bytes != 0 {
        return None;
    }
    u16::try_from(sample_bytes / frame_bytes).ok()
}

fn samples_per_block_of(records: &[u8], channels: u8) -> Option<u16> {
    block_magic_offsets(records, 0).take(LAYOUT_SEARCH_STARTS).find_map(|start| {
        block_magic_offsets(records, start + 1)
            .take(LAYOUT_SEARCH_ENDS)
            .chain(std::iter::once(records.len()))
            .filter_map(|end| frames_spanning(end - start, channels))
            .find(|frames| {
                block_len(channels, *frames)
                    .and_then(|len| records.get(start..start + len))
                    .is_some_and(|span| decode_block(span, channels, *frames).is_ok())
            })
    })
}

fn verified_blocks(records: &[u8], channels: u8, frames: u16) -> Vec<AnalogBlock<'_>> {
    let Some(len) = block_len(channels, frames) else { return Vec::new() };
    let mut blocks = Vec::new();
    let mut pos = 0;
    while pos < records.len() {
        match records.get(pos..pos + len).and_then(|span| decode_block(span, channels, frames).ok()) {
            Some(block) => {
                blocks.push(block);
                pos += len;
            }
            None => pos = block_magic_offsets(records, pos + 1).next().unwrap_or(records.len()),
        }
    }
    blocks
}

#[derive(Debug, Deserialize)]
pub struct DownloadQuery {
    raw: Option<String>,
}

/// `GET /api/studies/{id}/stream/{name}/download` — one tap's capture,
/// proxied whole.
///
/// A proxy because the browser has no bearer token and never will (`/api/
/// enroll`'s own reasoning). `?raw=1` picks the byte-for-byte capture where
/// a tap has both files, exactly as embarch-core's own flag does; this
/// forwards the choice rather than making one.
pub async fn api_stream_download(
    State(state): State<AppState>,
    Path((study_id, name)): Path<(String, String)>,
    Query(q): Query<DownloadQuery>,
) -> Response {
    let raw = matches!(q.raw.as_deref(), Some("1") | Some("true"));
    match state.core.get_study_stream(&study_id, &name, raw).await {
        Ok(bytes) => (
            StatusCode::OK,
            [
                (axum::http::header::CONTENT_TYPE, "application/octet-stream".to_string()),
                (
                    axum::http::header::CONTENT_DISPOSITION,
                    // The tap's own name, sanitised: it reaches a filename,
                    // and embarch-core's own tap-name rules are not a browser
                    // header's.
                    format!(
                        "attachment; filename=\"{}-{}.dat\"",
                        safe_filename(&study_id),
                        safe_filename(&name)
                    ),
                ),
            ],
            bytes,
        )
            .into_response(),
        Err(e) => (StatusCode::BAD_GATEWAY, format!("{e:#}")).into_response(),
    }
}

fn safe_filename(s: &str) -> String {
    s.chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .collect()
}

/// One tap's rendered CSV, parsed into columns and rows.
pub struct Table {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<String>>,
}

impl Table {
    /// Splits a rendered CSV. See this module's own header for why a plain
    /// `split(',')` is the right parser for these files and a quote-aware
    /// one would not be.
    ///
    /// A row with a different column count than the header is **kept**, not
    /// dropped: the raw capture is on Core's disk either way, and a row this
    /// build cannot line up is evidence rather than noise. Short rows are
    /// padded and long ones keep their extra cells, so nothing shifts
    /// columns underneath a reader.
    pub fn parse(text: &str) -> Table {
        let mut lines = text.split('\n').filter(|l| !l.trim().is_empty());
        let columns: Vec<String> = match lines.next() {
            Some(header) => header
                .strip_suffix('\r')
                .unwrap_or(header)
                .split(',')
                .map(|c| c.trim().to_string())
                .collect(),
            None => Vec::new(),
        };
        let rows: Vec<Vec<String>> = lines
            .map(|line| {
                let mut cells: Vec<String> = line
                    .strip_suffix('\r')
                    .unwrap_or(line)
                    .split(',')
                    .map(|c| c.to_string())
                    .collect();
                while cells.len() < columns.len() {
                    cells.push(String::new());
                }
                cells
            })
            .collect();
        Table { columns, rows }
    }

    /// Columns whose values parse as numbers.
    ///
    /// Decided from the data, not from a column-name table: these files come
    /// from three different renderers plus whatever `StructLayout` an
    /// engineer declared, and a hard-coded list would be this tab holding a
    /// copy of column knowledge that lives in `embarch-study-designer`.
    ///
    /// A column is numeric when **every** non-empty value in the sample
    /// parses — one that is numeric most of the time is a column with a
    /// note in it, and plotting it would silently drop the note.
    pub fn numeric_columns(&self) -> Vec<String> {
        // Sampled rather than exhaustive: a 600,000-row capture is uniform
        // by construction (one renderer wrote every row), and scanning it
        // all to answer a question about column *kind* costs more than it
        // settles.
        let sample = self.rows.len().min(200);
        self.columns
            .iter()
            .enumerate()
            .filter(|(i, name)| {
                // A stamp is a number and is never what someone means by
                // "plot this column" — it is the axis.
                if is_time_column(name) {
                    return false;
                }
                let mut seen = false;
                for row in self.rows.iter().take(sample) {
                    let Some(cell) = row.get(*i) else { continue };
                    let cell = cell.trim();
                    if cell.is_empty() {
                        continue;
                    }
                    if cell.parse::<f64>().is_err() {
                        return false;
                    }
                    seen = true;
                }
                seen
            })
            .map(|(_, name)| name.clone())
            .collect()
    }

    /// The column to plot against, or `None` for a tap with no stamp of its
    /// own — in which case a caller plots against the row index and says so.
    ///
    /// **`core_rx_utc_ms` first, and that ordering was a real defect.** This
    /// used to take the *first* column matching [`is_time_column`], and in
    /// every rendering this suite writes `rx_utc_ms` is column 0 while Core
    /// appends `core_rx_utc_ms` last — so every Data-card plot ever drawn was
    /// drawn against **dev-bench uptime**, milliseconds since that board
    /// booted (suite decision 3). Within one tap that is not wrong, which is
    /// exactly why nothing ever looked broken: the intervals hold, and only
    /// the origin is a different clock's. It is one step from the trap, and
    /// the step is laying two taps side by side.
    ///
    /// The bench's own stamp is still offered where there is nothing else — a
    /// tap that predates `core_rx_utc_ms` has a real, usable axis of its own,
    /// and the answer for it is to plot it and name the clock
    /// ([`Self::axis_clock`]), not to refuse. What must never happen is
    /// *silently* choosing it over Core's.
    pub fn time_column(&self) -> Option<String> {
        self.columns
            .iter()
            .find(|c| *c == "core_rx_utc_ms")
            .or_else(|| self.columns.iter().find(|c| is_time_column(c)))
            .cloned()
    }

    /// Which clock [`Self::time_column`] picked, named rather than implied.
    ///
    /// `"core-clock"` is embarch-core's own receipt time, real UTC, comparable
    /// with every other stream in the study. `"bench-uptime"` is dev-bench's,
    /// comparable with nothing outside this tap. `"row-index"` is not a clock
    /// at all. A caller labelling an axis needs to say which of the three it
    /// got — "ms" alone does not say whose milliseconds these are, and two of
    /// these three look identical on a plot.
    pub fn axis_clock(&self) -> &'static str {
        match self.time_column().as_deref() {
            Some("core_rx_utc_ms") => "core-clock",
            Some(_) => "bench-uptime",
            None => "row-index",
        }
    }
}

/// Every arrival stamp this suite's renderers write. Three spellings because
/// three renderers wrote them: `Sample` and `GattTranscriptEntry` carry
/// `rx_utc_ms`, a `Struct` row gets Core's own `core_rx_utc_ms` appended, and
/// an outpost trace's own clock is `cycle`/`us` — which the Trace view draws,
/// not this one.
fn is_time_column(name: &str) -> bool {
    matches!(name, "rx_utc_ms" | "core_rx_utc_ms")
}

/// Fetches and parses one tap's rendered CSV, through a one-entry cache.
///
/// The same shape, and the same reasoning, as `trace_cache`: paging a table
/// and binning a plot are both many requests against one file, and re-fetching
/// a multi-megabyte CSV from Core per page would move the cost rather than
/// remove it.
///
/// **Loading the view is the refresh** (embarch-ui decision 64), as for `trace_cache`: a
/// `refresh` read (a first-page `/rows`) always re-fetches and replaces the
/// entry, so a table cached mid-run is never what the post-run re-read gets.
/// Paging and `/series` binning pass `refresh = false` and reuse what that
/// load produced.
async fn table_for(
    state: &AppState,
    study_id: &str,
    name: &str,
    refresh: bool,
) -> Result<Arc<Table>, Response> {
    if !refresh {
        let guard = state.table_cache.lock().await;
        if let Some(cached) = guard.as_ref() {
            if cached.study_id == study_id && cached.tap == name {
                return Ok(cached.table.clone());
            }
        }
    }

    let bytes = match state.core.get_study_stream(study_id, name, false).await {
        Ok(bytes) => bytes,
        Err(e) => return Err((StatusCode::BAD_GATEWAY, format!("{e:#}")).into_response()),
    };
    let text = String::from_utf8_lossy(&bytes);
    let table = Arc::new(Table::parse(&text));
    *state.table_cache.lock().await = Some(CachedTable {
        study_id: study_id.to_string(),
        tap: name.to_string(),
        table: table.clone(),
    });
    Ok(table)
}

pub struct CachedTable {
    pub study_id: String,
    pub tap: String,
    pub table: Arc<Table>,
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLES_CSV: &str = "rx_utc_ms,step_name,value,unit,channel_id\n\
                               1000,connect,1.5,Milliamps,0\n\
                               1001,connect,2.5,Milliamps,0\n\
                               1002,connect,0.5,Milliamps,0\n";

    #[test]
    fn a_rendered_samples_csv_parses_into_columns_and_rows() {
        let table = Table::parse(SAMPLES_CSV);
        assert_eq!(table.columns, ["rx_utc_ms", "step_name", "value", "unit", "channel_id"]);
        assert_eq!(table.rows.len(), 3);
        assert_eq!(table.rows[1][2], "2.5");
    }

    #[test]
    fn the_stamp_is_the_axis_and_never_offered_as_a_series() {
        // Plotting `rx_utc_ms` against `rx_utc_ms` is a straight line, and
        // offering it in the picker is how someone ends up drawing one.
        let table = Table::parse(SAMPLES_CSV);
        assert_eq!(table.time_column().as_deref(), Some("rx_utc_ms"));
        assert_eq!(table.numeric_columns(), ["value", "channel_id"]);
    }

    #[test]
    fn a_column_that_is_numeric_most_of_the_time_is_not_a_numeric_column() {
        // `payload_hex`/`decode_note` are exactly this: a Struct row whose
        // payload did not fit its layout carries the reason in a column that
        // holds numbers on every other row (`embarch-study-designer`
        // decision 52). Plotting it would drop the rows that say what went
        // wrong.
        let table = Table::parse(
            "core_rx_utc_ms,rep_index,temperature\n\
             1,0,21.5\n\
             2,0,short header: need 4 have 2\n",
        );
        assert_eq!(table.numeric_columns(), ["rep_index"]);
        assert_eq!(table.time_column().as_deref(), Some("core_rx_utc_ms"));
    }

    /// **Core's own stamp wins over the bench's, whatever order they sit in.**
    /// In every rendering this suite writes, `rx_utc_ms` is column 0 and
    /// `core_rx_utc_ms` is appended last — and the two are different clocks
    /// under one name (suite decision 3). Taking the first match plotted every
    /// Data card against dev-bench uptime, which within one tap looks exactly
    /// right because only the origin is wrong.
    #[test]
    fn cores_own_stamp_wins_over_the_benchs_whatever_order_they_sit_in() {
        let table = Table::parse(
            "rx_utc_ms,step_name,value,unit,channel_id,core_rx_utc_ms\n\
             120,connect,1.5,Milliamps,0,1700000000120\n",
        );
        assert_eq!(table.time_column().as_deref(), Some("core_rx_utc_ms"));
        assert_eq!(table.axis_clock(), "core-clock");
    }

    /// A tap that predates `core_rx_utc_ms` still has a usable axis of its
    /// own. The answer is to plot it and **name the clock**, not to refuse —
    /// what must never happen is choosing it silently over Core's.
    #[test]
    fn a_tap_with_only_the_benchs_stamp_is_plotted_and_says_whose_clock_it_is() {
        let table = Table::parse("rx_utc_ms,step_name,value,unit,channel_id\n120,c,1.5,mA,0\n");
        assert_eq!(table.time_column().as_deref(), Some("rx_utc_ms"));
        assert_eq!(table.axis_clock(), "bench-uptime");
    }

    /// And a tap with no stamp at all is plotted against its row index, which
    /// is not a clock and says so.
    #[test]
    fn a_tap_with_no_stamp_plots_against_its_row_index_and_says_so() {
        let table = Table::parse("a,b\n1,2\n");
        assert_eq!(table.time_column(), None);
        assert_eq!(table.axis_clock(), "row-index");
    }

    #[test]
    fn a_short_row_is_padded_rather_than_dropped_or_shifted() {
        // The raw capture is on disk either way; a row this build cannot
        // line up is evidence, and dropping it would make the table quietly
        // shorter than the file.
        let table = Table::parse("a,b,c\n1,2,3\n4,5\n");
        assert_eq!(table.rows.len(), 2);
        assert_eq!(table.rows[1], ["4", "5", ""]);
    }

    use crate::live_study::MAX_SERIES_COLUMNS;
    use embarch_study_designer::analog::{
        encode_block, encode_start_header, AnalogReference, EventWord, StartHeader, MAX_START_HEADER_BYTES,
    };

    const FIXTURE_HZ: u32 = 32_000;
    const FIXTURE_BITS: u8 = 12;
    const FIXTURE_FRAMES: u16 = 256;
    const FIXTURE_BLOCKS: u32 = 200;
    const CLIPPED_BLOCK: u32 = 3;
    const CORRUPTED_BLOCK: u32 = 5;
    const MID_CODE: i16 = 2048;
    const TOP_CODE: i16 = 4095;
    const CORRUPTED_ONLY_CODE: i16 = -500;
    const RIPPLE_PERIOD: usize = 32;
    const RIPPLE_HALF: i16 = 16;

    fn fixture_header(channels: u8, sample_rate_hz: u32) -> Vec<u8> {
        fixture_header_with(channels, sample_rate_hz, None)
    }

    fn fixture_header_with(channels: u8, sample_rate_hz: u32, samples_per_block: Option<u16>) -> Vec<u8> {
        let header = StartHeader {
            sample_rate_hz,
            resolution_bits: FIXTURE_BITS,
            gain_numerator: 1,
            gain_denominator: 4,
            reference: AnalogReference::VddDiv4,
            channel_count: channels,
            vdd_mv: 3_300,
            input_name: heapless::String::try_from("A0").unwrap(),
            board: heapless::String::try_from("test-board").unwrap(),
            image_version: heapless::String::try_from("v0").unwrap(),
            samples_per_block,
        };
        let mut out = vec![0u8; MAX_START_HEADER_BYTES];
        let n = encode_start_header(&mut out, &header).unwrap();
        out.truncate(n);
        out
    }

    fn capture_with_every_block_damaged(header: Vec<u8>, frames: u16) -> Vec<u8> {
        let mut capture = header;
        for block in 0..3 {
            let codes = vec![MID_CODE; usize::from(frames)];
            let mut bytes = fixture_block(block * u32::from(frames), &codes, 1, frames);
            let last = bytes.len() - 1;
            bytes[last] ^= 1;
            capture.extend_from_slice(&bytes);
        }
        capture
    }

    #[test]
    fn an_eah2_capture_takes_its_layout_from_the_header_and_an_eah1_one_infers_it() {
        const FRAMES: u16 = 4;
        let eah2 = capture_with_every_block_damaged(fixture_header_with(1, FIXTURE_HZ, Some(FRAMES)), FRAMES);
        let trace = analog_trace("mic", &eah2, 0).unwrap();
        assert_eq!(trace["samples_per_block"], FRAMES);
        assert_eq!(trace["layout_verified"], true);
        assert_eq!(trace["records_verified"], 0);

        let eah1 = capture_with_every_block_damaged(fixture_header(1, FIXTURE_HZ), FRAMES);
        let trace = analog_trace("mic", &eah1, 0).unwrap();
        assert_eq!(trace["samples_per_block"], DEFAULT_SAMPLES_PER_BLOCK);
        assert_eq!(trace["layout_verified"], false);
    }

    fn fixture_block(index: u32, codes: &[i16], channels: u8, frames: u16) -> Vec<u8> {
        let mut out = vec![0u8; block_len(channels, frames).unwrap()];
        encode_block(&mut out, index, EventWord::new(0, 0, false), codes, channels, frames).unwrap();
        out
    }

    fn mono_capture() -> Vec<u8> {
        let mut capture = fixture_header(1, FIXTURE_HZ);
        for block in 0..FIXTURE_BLOCKS {
            let mut codes: Vec<i16> = (0..usize::from(FIXTURE_FRAMES))
                .map(|frame| MID_CODE + (frame % RIPPLE_PERIOD) as i16 - RIPPLE_HALF)
                .collect();
            if block == CLIPPED_BLOCK {
                codes[10] = 0;
                codes[20] = TOP_CODE;
                codes[30] = TOP_CODE;
            }
            if block == CORRUPTED_BLOCK {
                codes[0] = CORRUPTED_ONLY_CODE;
                codes[1] = TOP_CODE;
            }
            let mut bytes = fixture_block(block * u32::from(FIXTURE_FRAMES), &codes, 1, FIXTURE_FRAMES);
            if block == CORRUPTED_BLOCK {
                bytes[BLOCK_PREFIX_BYTES + 7] ^= 0x5a;
            }
            capture.extend_from_slice(&bytes);
        }
        capture
    }

    fn column_extremes(trace: &Value) -> (f64, f64) {
        trace["columns"].as_array().unwrap().iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), c| {
            (lo.min(c[1].as_f64().unwrap()), hi.max(c[2].as_f64().unwrap()))
        })
    }

    #[test]
    fn an_analog_capture_folds_into_min_max_columns_skipping_the_record_that_fails_its_check() {
        let trace = analog_trace("mic", &mono_capture(), 0).unwrap();

        let verified_blocks = u64::from(FIXTURE_BLOCKS - 1);
        assert_eq!(trace["tap"], "mic");
        assert_eq!(trace["total"], verified_blocks * u64::from(FIXTURE_FRAMES));
        assert_eq!(trace["records_total"], FIXTURE_BLOCKS);
        assert_eq!(trace["records_verified"], FIXTURE_BLOCKS - 1);
        assert_eq!(trace["records_skipped"], 1);
        assert_eq!(trace["gap_count"], 1);
        assert_eq!(trace["missing_samples"], FIXTURE_FRAMES);
        assert_eq!(trace["samples_per_block"], FIXTURE_FRAMES);
        assert_eq!(trace["layout_verified"], true);
        assert_eq!(trace["sample_hz"], FIXTURE_HZ);
        assert_eq!(trace["resolution_bits"], FIXTURE_BITS);
        assert_eq!(trace["x_unit"], ANALOG_X_UNIT);
        assert_eq!(trace["unit"], "Raw");

        assert!(trace["points"].as_array().unwrap().is_empty());
        let columns = trace["columns"].as_array().unwrap();
        assert!(!columns.is_empty() && columns.len() <= MAX_SERIES_COLUMNS);
        let stride = trace["stride"].as_u64().unwrap();
        assert_eq!(columns.len() as u64, (verified_blocks * u64::from(FIXTURE_FRAMES)).div_ceil(stride));

        assert_eq!(column_extremes(&trace), (0.0, f64::from(TOP_CODE)));
        assert_eq!(trace["rails"], json!([0.0, f64::from(TOP_CODE)]));
        assert_eq!(trace["clipped_blocks"], 1);
        assert_eq!(trace["clipped_samples"], 3);

        let xs: Vec<f64> = columns.iter().map(|c| c[0].as_f64().unwrap()).collect();
        assert_eq!(xs[0], 0.0);
        assert!(xs.windows(2).all(|w| w[0] < w[1]));
        let ms_per_block = f64::from(FIXTURE_FRAMES) * MS_PER_SECOND / f64::from(FIXTURE_HZ);
        let skipped_from = f64::from(CORRUPTED_BLOCK) * ms_per_block;
        let skipped_to = skipped_from + ms_per_block;
        assert!(!xs.iter().any(|x| (skipped_from..skipped_to).contains(x)));
        assert!(xs.contains(&skipped_to));
        assert!(*xs.last().unwrap() < f64::from(FIXTURE_BLOCKS) * ms_per_block);
    }

    #[test]
    fn one_channel_of_an_interleaved_capture_is_plotted_against_its_own_sample_times() {
        const CHANNELS: u8 = 2;
        const FRAMES: u16 = 4;
        const BLOCKS: u32 = 3;
        const HZ: u32 = 2_000;
        let mut capture = fixture_header(CHANNELS, HZ);
        for block in 0..BLOCKS {
            let first = block * u32::from(FRAMES);
            let codes: Vec<i16> = (0..u32::from(FRAMES))
                .flat_map(|frame| [100 + (first + frame) as i16, 200 + (first + frame) as i16])
                .collect();
            capture.extend_from_slice(&fixture_block(first, &codes, CHANNELS, FRAMES));
        }

        let trace = analog_trace("pair", &capture, 1).unwrap();
        assert_eq!(trace["samples_per_block"], FRAMES);
        assert_eq!(trace["layout_verified"], true);
        assert_eq!(trace["channel_count"], CHANNELS);
        let expected: Vec<[f64; 2]> = (0..BLOCKS * u32::from(FRAMES))
            .map(|i| [f64::from(i) * MS_PER_SECOND / f64::from(HZ), f64::from(200 + i)])
            .collect();
        assert_eq!(trace["points"], json!(expected));

        assert_eq!(
            analog_trace("pair", &capture, CHANNELS),
            Err(AnalogRefusal::NoSuchChannel { channel: CHANNELS, channel_count: CHANNELS })
        );
    }

    #[test]
    fn bytes_with_no_analog_start_header_are_refused_as_not_analog() {
        let refusal = analog_trace("gatt", SAMPLES_CSV.as_bytes(), 0).unwrap_err();
        assert_eq!(refusal, AnalogRefusal::NotAnalog);
        assert_eq!(refusal.status(), StatusCode::UNPROCESSABLE_ENTITY);

        let mut damaged = mono_capture();
        damaged[20] ^= 0x01;
        assert!(matches!(analog_trace("mic", &damaged, 0), Err(AnalogRefusal::BadHeader(_))));
    }

    #[test]
    fn a_table_with_no_rows_is_a_table_and_not_an_error() {
        // A declared tap that captured nothing is a real, expected state
        // (`embarch-core`'s own `bytes_written: 0`), and it is not the same
        // as a tap that does not exist.
        let table = Table::parse("rx_utc_ms,step_name,value,unit,channel_id\n");
        assert_eq!(table.columns.len(), 5);
        assert!(table.rows.is_empty());
        assert!(table.numeric_columns().is_empty(), "no data means no column is numeric yet");
    }

    mod discard {
        use super::*;
        use axum::routing::{get, post};
        use std::sync::{Arc, Mutex};

        type Seen = Arc<Mutex<Vec<(String, String)>>>;

        async fn core_stub(seen: Seen, refuse: Option<(StatusCode, &'static str)>, discarded: bool) -> String {
            fn note(s: &Seen, what: &str, h: &axum::http::HeaderMap) {
                let auth = h.get("authorization").and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
                s.lock().unwrap().push((what.to_string(), auth));
            }
            let a = seen.clone();
            let b = seen.clone();
            let app = axum::Router::new()
                .route(
                    "/study/{id}/discard",
                    post(move |h: axum::http::HeaderMap| async move {
                        note(&a, "discard", &h);
                        match refuse {
                            Some((code, why)) => (code, why).into_response(),
                            None => Json(json!({ "type": "discarded", "files_removed": 2 })).into_response(),
                        }
                    }),
                )
                .route(
                    "/study/{id}/log",
                    get(move |h: axum::http::HeaderMap| async move {
                        note(&b, "log", &h);
                        let entry = json!({ "entry": { "type": "discarded", "scope": "person", "files_removed": 2, "at_utc_ms": 1700000000000u64 } });
                        Json(json!({ "run": {}, "published": null, "discarded": if discarded { entry } else { Value::Null }, "length": 1 }))
                    }),
                )
                .fallback(|| async { StatusCode::NOT_FOUND });
            let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = l.local_addr().unwrap();
            tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
            format!("http://{addr}")
        }

        async fn ui_over(core_url: &str) -> String {
            let cfg: embarch_core_client::CoreConfig =
                toml::from_str(&format!("base_url = \"{core_url}\"\nperson_token = \"person-x\"\n")).unwrap();
            let core = Arc::new(crate::config::core_client(&cfg).unwrap());
            let state = AppState::headless(core, std::env::temp_dir(), None).await;
            let app = axum::Router::new()
                .route("/api/studies/{study_id}", get(api_study))
                .route("/api/studies/{study_id}/discard", post(api_study_discard))
                .with_state(state);
            let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = l.local_addr().unwrap();
            tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
            format!("http://{addr}")
        }

        fn http() -> reqwest::Client {
            reqwest::Client::builder().no_proxy().build().unwrap()
        }

        #[tokio::test]
        async fn a_discard_is_relayed_with_the_person_token() {
            let seen = Seen::default();
            let ui = ui_over(&core_stub(seen.clone(), None, false).await).await;
            let resp = http().post(format!("{ui}/api/studies/s1/discard")).send().await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            assert_eq!(resp.json::<Value>().await.unwrap()["files_removed"], 2);
            let seen = seen.lock().unwrap();
            assert_eq!(*seen, vec![("discard".to_string(), "Bearer person-x".to_string())]);
        }

        #[tokio::test]
        async fn a_refused_discard_comes_back_with_cores_status_and_words() {
            for (code, why) in [(StatusCode::FORBIDDEN, "refused: the run failed"), (StatusCode::CONFLICT, "study s1 is still running")] {
                let ui = ui_over(&core_stub(Seen::default(), Some((code, why)), false).await).await;
                let resp = http().post(format!("{ui}/api/studies/s1/discard")).send().await.unwrap();
                assert_eq!(resp.status(), code);
                assert_eq!(resp.text().await.unwrap(), why);
            }
        }

        #[tokio::test]
        async fn the_study_record_carries_the_discard_when_the_log_has_one_and_none_when_it_has_not() {
            let ui = ui_over(&core_stub(Seen::default(), None, true).await).await;
            let rec: Value = http().get(format!("{ui}/api/studies/s1")).send().await.unwrap().json().await.unwrap();
            assert_eq!(rec["log"]["discarded"]["entry"]["scope"], "person");
            let ui = ui_over(&core_stub(Seen::default(), None, false).await).await;
            let rec: Value = http().get(format!("{ui}/api/studies/s1")).send().await.unwrap().json().await.unwrap();
            assert!(rec["log"]["discarded"].is_null());
            assert!(rec["log"].is_object());
        }

        #[test]
        fn the_page_asks_before_it_sends_and_names_what_goes_and_what_stays() {
            let js = include_str!("../assets/app.js");
            let at = js.find("async function lsDiscard").expect("lsDiscard");
            let body = &js[at..];
            let confirm = body.find("window.confirm").expect("confirm");
            let send = body.find("/discard").expect("the discard call");
            assert!(confirm < send, "the confirm comes before the request");
            assert!(body[..send].contains("run-log entry") && body[..send].contains("hashes"));
        }
    }
}
