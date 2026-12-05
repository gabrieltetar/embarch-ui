use std::collections::{BTreeSet, HashMap, HashSet};

use serde_json::Value;

const FIXTURE: &str = include_str!("fixtures/atlas/pl1/graph.v2.json");
const MAP_JS: &str = include_str!("../assets/atlas-map.js");
const ATLAS_JS: &str = include_str!("../assets/atlas.js");
const STYLE_CSS: &str = include_str!("../assets/style.css");

const DRAWN_AT_EVERY_LEVEL: [&str; 3] = ["strip", "pin-stub", "cite"];

fn graph() -> Value {
    serde_json::from_str(FIXTURE).expect("the PL-1 fixture parses")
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
    let g = graph();
    let mut unknown = BTreeSet::new();
    for level in g["map"]["levels"].as_array().unwrap() {
        for (_plane, lists) in level["planes"].as_object().unwrap() {
            for (list, prefix) in [("draw", "d-"), ("label", "l-")] {
                for token in strs(lists, list) {
                    let class = format!("{prefix}{token}");
                    let drawn = STYLE_CSS.contains(&format!(".{class}")) || MAP_JS.contains(&format!("\"{class}\""));
                    if !drawn && !DRAWN_AT_EVERY_LEVEL.contains(&token) {
                        unknown.insert(class);
                    }
                }
            }
        }
    }
    assert!(unknown.is_empty(), "level tokens the tab does not draw: {unknown:?}");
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
    ] {
        assert!(!MAP_JS.contains(word), "atlas-map.js restates served vocabulary: {word}");
    }
    for served in ["VOC.prov", "VOC.roles", "VOC.item_status", "VOC.port_dirs", "MAP.levels", "MAP.lenses", "MAP.footprints", "G.why", "G.planes"] {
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
