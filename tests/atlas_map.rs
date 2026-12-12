use std::collections::{BTreeSet, HashMap, HashSet};

use serde_json::Value;

const FIXTURE: &str = include_str!("fixtures/atlas/pl1/graph.v2.json");
const FIXTURE_V3: &str = include_str!("fixtures/atlas/pl1/graph.v3.json");
const FIXTURE_V3_CHANGED: &str = include_str!("fixtures/atlas/pl1/graph.v3.changed.json");
const FIXTURE_V4: &str = include_str!("fixtures/atlas/pl1/graph.v4.json");
const MAP_JS: &str = include_str!("../assets/atlas-map.js");
const PLANES_JS: &str = include_str!("../assets/atlas-planes.js");
const INDEX_HTML: &str = include_str!("../assets/index.html");
const FIXTURE_CODE: &str = include_str!("fixtures/atlas/pl1-code/graph.json");
const ATLAS_JS: &str = include_str!("../assets/atlas.js");
const STYLE_CSS: &str = include_str!("../assets/style.css");

const DRAWN_AT_EVERY_LEVEL: [&str; 3] = ["strip", "pin-stub", "cite"];
const NO_GEOMETRY_IN_THE_CONTRACT: [&str; 1] = ["wire"];
const FOOTPRINT_KINDS: [&str; 9] = ["feature", "group", "unassigned", "not-grouped", "no-home", "origin-card", "periph", "periph-ref", "periph-fold"];
const PLANE_FOOTPRINT_KINDS: [&str; 1] = ["strip"];
const FIRMWARE_PLANES: [&str; 3] = ["bind", "code", "prod"];
const PLANE_TOKENS: [&str; 29] = [
    "fw-strip", "strip-mark", "activity-row", "driver-card", "state-strip", "route", "plane-link", "api-chip", "lane-hop",
    "flow-cover", "block-mark", "pin-chip", "node-chip", "setting-chip", "pinout", "req-card", "coverage-bar", "ifc-item",
    "mode-chip", "outside-tile", "activity-name", "trigger", "thread-tag", "state-tag", "reach", "rate", "count", "prop-value",
    "req-text",
];
const PLANE_SECTIONS: [&str; 9] = ["activities", "threads", "machines", "objects", "apis", "cards", "settings", "ifc", "modes"];

fn graph() -> Value {
    serde_json::from_str(FIXTURE).expect("the PL-1 fixture parses")
}

fn graph_v3() -> Value {
    serde_json::from_str(FIXTURE_V3).expect("the PL-1 schema-3 fixture parses")
}

fn graph_v3_changed() -> Value {
    serde_json::from_str(FIXTURE_V3_CHANGED).expect("the PL-1 build B fixture parses")
}

fn graph_v4() -> Value {
    serde_json::from_str(FIXTURE_V4).expect("the PL-1 schema-4 planes fixture parses")
}

fn plane_token_lists(level: &Value) -> Vec<(&str, &str, Vec<&str>)> {
    let mut out = Vec::new();
    for (plane, lists) in level["planes"].as_object().unwrap() {
        for list in ["draw", "label"] {
            out.push((plane.as_str(), list, strs(lists, list)));
        }
        if let Some(by_tier) = lists["by_tier"].as_object() {
            for (_tier, tl) in by_tier {
                for list in ["draw", "label"] {
                    out.push((plane.as_str(), list, strs(tl, list)));
                }
            }
        }
    }
    out
}

fn token_lists(level: &Value) -> Vec<(&str, Vec<&str>)> {
    let mut out = Vec::new();
    for (_plane, lists) in level["planes"].as_object().unwrap() {
        for list in ["draw", "label"] {
            out.push((list, strs(lists, list)));
        }
        if let Some(by_tier) = lists["by_tier"].as_object() {
            for (_tier, tl) in by_tier {
                for list in ["draw", "label"] {
                    out.push((list, strs(tl, list)));
                }
            }
        }
    }
    out
}

fn strs<'a>(v: &'a Value, key: &str) -> Vec<&'a str> {
    v[key].as_array().map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default()
}

#[test]
fn the_fixture_is_a_schema_2_graph_that_still_holds_schema_1() {
    let g = graph();
    assert_eq!(g["schema"], 2);
    for key in ["vocab", "layout", "clusters", "nodes", "edges", "nets", "problems", "docs", "counts"] {
        assert!(!g[key].is_null(), "schema-1 field {key} is gone");
    }
    assert_eq!(g["clusters_use"], "draft-hint");
    for key in ["product", "boards", "groups", "features", "entities", "planes", "map", "why", "trails"] {
        assert!(!g[key].is_null(), "schema-2 field {key} is missing");
    }
}

#[test]
fn every_level_token_is_one_the_tab_draws() {
    let mut unknown = BTreeSet::new();
    for g in [graph(), graph_v3(), graph_v3_changed()] {
        for level in g["map"]["levels"].as_array().unwrap() {
            for (list, tokens) in token_lists(level) {
                let prefix = if list == "draw" { "d-" } else { "l-" };
                for token in tokens {
                    let class = format!("{prefix}{token}");
                    let drawn = STYLE_CSS.contains(&format!(".{class}")) || MAP_JS.contains(&format!("\"{class}\""));
                    if !drawn && !DRAWN_AT_EVERY_LEVEL.contains(&token) && !NO_GEOMETRY_IN_THE_CONTRACT.contains(&token) {
                        unknown.insert(class);
                    }
                }
            }
        }
    }
    assert!(unknown.is_empty(), "level tokens the tab does not draw: {unknown:?}");
}

#[test]
fn the_schema_3_fixture_keeps_schema_2_and_adds_the_organizer() {
    let g = graph_v3();
    assert_eq!(g["schema"], 3);
    for key in ["product", "boards", "groups", "features", "entities", "planes", "map", "why", "trails", "story", "near"] {
        assert!(!g[key].is_null(), "schema-3 field {key} is missing");
    }
    for key in ["origin", "zones", "home", "core", "drawer", "chains", "panel", "moved"] {
        assert!(!g["map"][key].is_null(), "map.{key} is missing");
    }
    assert!(!g["vocab"]["tiers"].as_array().unwrap().is_empty());
}

#[test]
fn every_schema_4_plane_token_is_drawn_or_one_the_planes_registry_will_draw() {
    let mut unknown = BTreeSet::new();
    for level in graph_v4()["map"]["levels"].as_array().unwrap() {
        for (plane, list, tokens) in plane_token_lists(level) {
            let prefix = if list == "draw" { "d-" } else { "l-" };
            for token in tokens {
                let class = format!("{prefix}{token}");
                let drawn = STYLE_CSS.contains(&format!(".{class}")) || MAP_JS.contains(&format!("\"{class}\""));
                let planned = FIRMWARE_PLANES.contains(&plane) && PLANE_TOKENS.contains(&token);
                if !drawn && !planned && !DRAWN_AT_EVERY_LEVEL.contains(&token) && !NO_GEOMETRY_IN_THE_CONTRACT.contains(&token) {
                    unknown.insert(format!("{plane}:{class}"));
                }
            }
        }
    }
    assert!(unknown.is_empty(), "schema-4 level tokens nobody draws: {unknown:?}");
}

#[test]
fn the_schema_4_fixture_keeps_schema_3_and_adds_the_firmware_planes() {
    let g = graph_v4();
    assert_eq!(g["schema"], 4);
    assert!(ATLAS_JS.contains("KNOWN_SCHEMAS = [1, 2, 3, 4]"));
    for key in ["product", "boards", "groups", "features", "entities", "planes", "map", "why", "trails", "story", "near"] {
        assert!(!g[key].is_null(), "schema-3 field {key} is missing");
    }
    for key in PLANE_SECTIONS {
        assert!(g[key].is_array(), "schema-4 list {key} is missing");
    }
    for key in ["rows", "blocks", "routes", "plane_links"] {
        assert!(g["map"][key]["code"].is_object() || g["map"][key]["code"].is_array(), "map.{key}.code is missing");
    }
    for key in ["reach", "via", "trigger", "break", "hop"] {
        assert!(g["vocab"][key].is_object(), "vocab.{key} is missing");
    }
    assert_eq!(g["vocab"]["reach"]["product"]["name"], "reached from a product entry");
    assert!(g["vocab"]["disclaimer"].as_str().unwrap().contains("never a claim about run time"));
    let mut by_module: HashMap<&str, Vec<&str>> = HashMap::new();
    for c in g["cards"].as_array().unwrap() {
        let id = c["id"].as_str().unwrap();
        assert!(id.starts_with("dt:") || id.starts_with("code:"), "card {id} is neither a device nor a stack");
        by_module.entry(c["module"].as_str().unwrap()).or_default().push(id);
    }
    assert!(by_module.values().any(|ids| ids.len() > 1), "the fixture holds two devices of one driver");
}

#[test]
fn the_code_plane_draws_every_token_its_built_graph_names_from_served_data_only() {
    let g: Value = serde_json::from_str(FIXTURE_CODE).expect("the PL-1 code-plane fixture parses");
    let mut undrawn = BTreeSet::new();
    for level in g["map"]["levels"].as_array().unwrap() {
        for (plane, list, tokens) in plane_token_lists(level) {
            if plane != "code" {
                continue;
            }
            let prefix = if list == "draw" { "d-" } else { "l-" };
            for token in tokens {
                let class = format!("{prefix}{token}");
                if !STYLE_CSS.contains(&format!(".{class}")) && !MAP_JS.contains(&format!("\"{class}\"")) {
                    undrawn.insert(class);
                }
            }
        }
    }
    assert!(undrawn.is_empty(), "code-plane tokens nothing draws: {undrawn:?}");
    for served in ["VOC.reach", "VOC.hop", "VOC.disclaimer", "MAP.rows", "MAP.roster", "MAP.routes", "MAP.blocks", "G.activities", "G.cards"] {
        assert!(PLANES_JS.contains(served), "atlas-planes.js no longer reads {served}");
    }
    for banned in ["fetch(", "XMLHttpRequest", "localStorage", "\"reached from a product entry\"", "sort("] {
        assert!(!PLANES_JS.contains(banned), "atlas-planes.js must read served words and orders only, found {banned}");
    }
    let planes = INDEX_HTML.find("/atlas-planes.js").expect("index.html loads the planes registry");
    assert!(planes < INDEX_HTML.find("/atlas-map.js").unwrap(), "the registry loads before the map");
    assert!(MAP_JS.contains("window.EmbarchAtlasPlanes"));
}

#[test]
fn the_binding_and_product_planes_draw_every_token_their_built_graph_names_from_served_data_only() {
    let g: Value = serde_json::from_str(FIXTURE_CODE).expect("the PL-1 code-plane fixture parses");
    let mut undrawn = BTreeSet::new();
    let mut seen = HashSet::new();
    for level in g["map"]["levels"].as_array().unwrap() {
        for (plane, list, tokens) in plane_token_lists(level) {
            if plane != "bind" && plane != "prod" {
                continue;
            }
            seen.insert(plane);
            let prefix = if list == "draw" { "d-" } else { "l-" };
            for token in tokens {
                let class = format!("{prefix}{token}");
                if !STYLE_CSS.contains(&format!(".{class}")) && !MAP_JS.contains(&format!("\"{class}\"")) {
                    undrawn.insert(format!("{plane}:{class}"));
                }
            }
        }
    }
    assert_eq!(seen.len(), 2, "the fixture names tokens for both planes");
    assert!(undrawn.is_empty(), "binding and product tokens nothing draws: {undrawn:?}");
    for p in g["planes"].as_array().unwrap() {
        if p["id"] == "bind" || p["id"] == "prod" {
            assert_eq!(p["drawn"], true, "plane {} is drawn in the fixture", p["id"]);
        }
    }
    for served in ["VOC.cover", "G.settings", "G.modes", "G.problems", "row.tint", "row.bar", "b.rows", "b.at"] {
        assert!(PLANES_JS.contains(served), "atlas-planes.js no longer reads {served}");
    }
    assert!(PLANES_JS.contains("bind: bind") && PLANES_JS.contains("prod: prod"), "the registry has binding and product entries");
    for plane in ["code", "bind", "prod"] {
        assert!(STYLE_CSS.contains(&format!(".atlas-map-wrap:not(.pl-{plane}) .mp-{plane}")), "{plane} draws only on its own plane");
    }
}

#[test]
fn the_core_sample_draws_the_served_cells_and_computes_no_cut() {
    let g: Value = serde_json::from_str(FIXTURE_CODE).expect("the PL-1 code-plane fixture parses");
    let cells = g["sample"]["hw:main:U6"].as_array().expect("U6 has a core sample");
    assert!(cells.iter().any(|c| c["break"].is_object()), "the U6 sample carries a break");
    for c in cells {
        assert!(FIRMWARE_PLANES.contains(&c["plane"].as_str().unwrap()) || ["feat", "sch"].contains(&c["plane"].as_str().unwrap()));
    }
    assert!(MAP_JS.contains("G.sample") && MAP_JS.contains("SAMPLE[cur]"), "the core strip reads the served sample");
    assert!(STYLE_CSS.contains(".mp-core-sbreak") && STYLE_CSS.contains(".mp-sghost"), "break chips and the hover ghost are styled");
}

#[test]
fn a_strip_footprint_is_never_drawn_as_a_tile_or_a_block() {
    for f in graph_v4()["map"]["footprints"].as_array().unwrap() {
        let kind = f["kind"].as_str().unwrap();
        assert!(FOOTPRINT_KINDS.contains(&kind) || PLANE_FOOTPRINT_KINDS.contains(&kind), "footprint kind {kind} is unknown to the tab");
    }
    for line in MAP_JS.lines().filter(|l| l.contains("var TILE_KINDS") || l.contains("var BLOCK_KINDS")) {
        for kind in PLANE_FOOTPRINT_KINDS {
            assert!(!line.contains(&format!("\"{kind}\"")), "{kind} footprints must not be drawn as tiles or blocks");
        }
    }
}

#[test]
fn every_footprint_kind_is_one_the_tab_draws() {
    for g in [graph(), graph_v3()] {
        for f in g["map"]["footprints"].as_array().unwrap() {
            let kind = f["kind"].as_str().unwrap();
            assert!(FOOTPRINT_KINDS.contains(&kind), "footprint kind {kind} is unknown to the tab");
        }
    }
    for kind in FOOTPRINT_KINDS {
        assert!(MAP_JS.contains(&format!("\"{kind}\"")), "atlas-map.js never names footprint kind {kind}");
    }
}

#[test]
fn every_coordinate_the_tab_draws_from_is_inside_the_floor() {
    let g = graph_v3();
    let (w, h) = (g["map"]["w"].as_f64().unwrap(), g["map"]["h"].as_f64().unwrap());
    let inside = |r: &Value, what: &str| {
        let (x, y, rw, rh) = (r["x"].as_f64().unwrap(), r["y"].as_f64().unwrap(), r["w"].as_f64().unwrap(), r["h"].as_f64().unwrap());
        assert!(x >= 0.0 && y >= 0.0 && x + rw <= w + 0.5 && y + rh <= h + 0.5, "{what} lies outside the floor");
    };
    for f in g["map"]["footprints"].as_array().unwrap() {
        inside(f, f["id"].as_str().unwrap());
    }
    for key in ["home", "core", "drawer"] {
        inside(&g["map"][key], key);
    }
    for chain in g["map"]["chains"].as_array().unwrap() {
        for chip in chain["chips"].as_array().unwrap() {
            inside(chip, chip["label"].as_str().unwrap());
        }
    }
}

#[test]
fn build_b_names_its_base_serves_the_changed_lens_and_draws_ghosts_on_the_floor() {
    let g = graph_v3_changed();
    let base = g["changes"]["base"].as_str().expect("build B names its base");
    assert!(base.starts_with("pl1@"));
    let entities = g["changes"]["entities"].as_object().unwrap();
    let lens = g["map"]["lenses"].as_array().unwrap().iter().find(|l| l["id"] == "changed").expect("the changed lens is served");
    for mark in strs(lens, "marks") {
        assert!(entities.contains_key(mark), "the changed lens marks {mark}, which changes does not name");
    }
    let (w, h) = (g["map"]["w"].as_f64().unwrap(), g["map"]["h"].as_f64().unwrap());
    let ghosts = g["map"]["ghosts"].as_array().unwrap();
    assert!(!ghosts.is_empty());
    for gh in ghosts {
        let id = gh["id"].as_str().unwrap();
        assert_eq!(entities[id]["kind"], "removed", "ghost {id} is not a removed entity");
        assert!(gh["x"].as_f64().unwrap() >= 0.0 && gh["x"].as_f64().unwrap() <= w && gh["y"].as_f64().unwrap() <= h, "ghost {id} lies off the floor");
    }
}

#[test]
fn every_top_level_tile_lies_inside_home() {
    let g = graph_v3();
    let home = &g["map"]["home"];
    let (hx, hy, hw, hh) = (home["x"].as_f64().unwrap(), home["y"].as_f64().unwrap(), home["w"].as_f64().unwrap(), home["h"].as_f64().unwrap());
    for f in g["map"]["footprints"].as_array().unwrap() {
        if f["kind"] != "feature" || !f["parent"].is_null() {
            continue;
        }
        let (x, y, w, h) = (f["x"].as_f64().unwrap(), f["y"].as_f64().unwrap(), f["w"].as_f64().unwrap(), f["h"].as_f64().unwrap());
        assert!(x >= hx && y >= hy && x + w <= hx + hw && y + h <= hy + hh, "{} lies outside map.home", f["id"]);
    }
}

#[test]
fn what_the_tab_assumes_about_footprints_and_positions_holds() {
    let g = graph();
    let mut footprints: HashMap<&str, u32> = HashMap::new();
    for f in g["map"]["footprints"].as_array().unwrap() {
        *footprints.entry(f["id"].as_str().unwrap()).or_insert(0) += 1;
    }
    for key in ["features", "groups"] {
        for item in g[key].as_array().unwrap() {
            let id = item["id"].as_str().unwrap();
            assert_eq!(footprints.get(id), Some(&1), "{id} needs exactly one footprint");
        }
    }
    let lowest = g["planes"].as_array().unwrap().iter().min_by_key(|p| p["order"].as_i64()).unwrap();
    let pos = &g["map"]["pos"][lowest["id"].as_str().unwrap()];
    for node in g["nodes"].as_array().unwrap() {
        if node["kind"] != "part" {
            continue;
        }
        let id = node["id"].as_str().unwrap();
        let place = &pos[id];
        let holder = place["in"].as_str().unwrap_or_else(|| panic!("{id} has no position on the lowest plane"));
        assert!(footprints.contains_key(holder), "{id} sits in {holder}, which is no footprint");
    }
}

#[test]
fn every_provenance_class_names_an_outline_the_stylesheet_draws() {
    let g = graph();
    let outlines: HashSet<&str> =
        g["vocab"]["prov"].as_object().unwrap().values().filter_map(|v| v["outline"].as_str()).collect();
    assert!(outlines.len() >= 3);
    for outline in outlines {
        assert!(STYLE_CSS.contains(&format!(".mp-pv.ol-{outline}")) || outline == "solid", "no style for outline {outline}");
    }
}

#[test]
fn the_map_restates_no_served_vocabulary() {
    for word in [
        "\"drafted by LLM\"",
        "\"engineer-confirmed\"",
        "\"engineer-declared\"",
        "\"llm-unverified\"",
        "\"deterministic\"",
        "\"dotted\"",
        "\"dashed\"",
        "\"Schematic\"",
        "\"Features\"",
        "\"pull-up\"",
        "\"decoupling\"",
        "\"Circuit group\"",
        "\"Devicetree node\"",
        "\"Requirement\"",
        "\"Core\"",
        "\"Transport\"",
        "\"Interface\"",
        "\"Auxiliary\"",
        "\"Platform\"",
        "\"Dormant\"",
        "\"Service\"",
    ] {

        assert!(!MAP_JS.contains(word), "atlas-map.js restates served vocabulary: {word}");
    }
    for served in [
        "VOC.prov",
        "VOC.roles",
        "VOC.item_status",
        "VOC.port_dirs",
        "VOC.tiers",
        "MAP.levels",
        "MAP.lenses",
        "MAP.footprints",
        "MAP.zones",
        "MAP.chains",
        "MAP.panel",
        "MAP.home",
        "MAP.core",
        "MAP.moved",
        "MAP.ghosts",

        "G.why",
        "G.planes",
        "G.story",
    ] {

        assert!(MAP_JS.contains(served), "atlas-map.js no longer reads {served}");
    }
}

#[test]
fn the_map_writes_nothing_and_calls_nothing() {
    for banned in ["fetch(", "XMLHttpRequest", "method:", "\"POST\"", "\"PUT\"", "\"DELETE\"", "localStorage"] {
        assert!(!MAP_JS.contains(banned), "atlas-map.js must stay read-only, found {banned}");
    }
    assert!(MAP_JS.contains("confirm_cmd"));
}

#[test]
fn a_schema_1_graph_never_reaches_the_map() {
    assert!(ATLAS_JS.contains("g.schema >= 2 && g.map && window.EmbarchAtlasMap"));
    let old: Value = serde_json::from_str(include_str!("fixtures/atlas/graph.json")).unwrap();
    assert!(old["schema"].as_i64().unwrap_or(1) < 2 && old["map"].is_null());
}

#[test]
fn the_map_draws_work_in_flight_from_the_served_ledger_only() {
    for served in ["FLIGHT.ghosts", "FLIGHT.hops", "FLIGHT.marks", "FLIGHT.strips", "FLIGHT.lens", "FLIGHT.near"] {
        assert!(MAP_JS.contains(served), "atlas-map.js no longer reads {served}");
    }
    assert!(ATLAS_JS.contains("/flight\""), "atlas.js no longer asks for flight.json");
    assert!(!MAP_JS.contains("flight.json\")"), "the map must not fetch the ledger itself");
}

#[test]
fn the_scripts_walk_nothing_the_backend_serves_every_walk() {
    for (name, js) in [("atlas.js", ATLAS_JS), ("atlas-map.js", MAP_JS), ("atlas-planes.js", PLANES_JS)] {
        for gone in ["function chainOf", "function boardNeighbours", "function netMembers", "function featChain", "function pathOf",
                     "function related(", "chainOf(", "boardNeighbours(", "featChain(", "isHub(", "adj[", "q.shift()",
                     "while (id && fp[id])"] {
            assert!(!js.contains(gone), "{name} still walks the graph itself: {gone}");
        }
    }
    for lookup in ["served.chain", "served.neighbours", "served.members"] {
        assert!(ATLAS_JS.contains(lookup), "atlas.js reads no {lookup}");
    }
    for lookup in [".walks || {}).path", ".walks || {}).part_path", ".walks || {}).related"] {
        assert!(MAP_JS.contains(lookup), "atlas-map.js reads no {lookup}");
    }
    assert!(ATLAS_JS.contains("(g.vocab || {}).styles"), "atlas.js styles edges from the served predicate styles");
}

#[test]
fn every_fixture_graph_carries_the_backend_walks_and_predicate_styles() {
    for (name, raw) in [("v2", FIXTURE), ("v3", FIXTURE_V3), ("v3 changed", FIXTURE_V3_CHANGED), ("v4", FIXTURE_V4), ("code", FIXTURE_CODE)] {
        let g: Value = serde_json::from_str(raw).unwrap();
        let w = &g["walks"];
        for n in g["nodes"].as_array().unwrap() {
            let id = n["id"].as_str().unwrap();
            let c = &w["chain"][id];
            assert!(c["on"].as_array().unwrap().iter().any(|x| x == id), "{name}: {id} has no served chain");
        }
        let styles = g["vocab"]["styles"].as_object().unwrap();
        for e in g["edges"].as_array().unwrap() {
            let p = e["p"].as_str().unwrap_or_else(|| panic!("{name}: an edge has no predicate: {e}"));
            assert!(styles[p]["class"].as_str().unwrap().starts_with("k-"), "{name}: no served style for {p}");
        }
        assert!(w["members"].is_object() && w["path"].is_object() && w["related"].is_object(), "{name}: walks sections");
    }
}
