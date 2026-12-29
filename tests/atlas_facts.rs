//! Guards over the Atlas tab's scripts that need no browser: they read only,
//! put a reply's text into the page as text, and stay apart from the old map.
//! What the views show is checked by `tests/browser/drive_atlas_facts.py`.

const FACTS_JS: &str = include_str!("../assets/atlas-facts.js");
const FINDINGS_JS: &str = include_str!("../assets/atlas-findings.js");
const INDEX_HTML: &str = include_str!("../assets/index.html");

#[test]
fn a_reply_never_becomes_markup() {
    for (name, js) in [("atlas-facts.js", FACTS_JS), ("atlas-findings.js", FINDINGS_JS)] {
        for way in ["innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "createContextualFragment", "DOMParser"] {
            assert!(!js.contains(way), "{name} uses {way}");
        }
    }
}

#[test]
fn the_only_request_with_a_body_is_a_question() {
    assert_eq!(FACTS_JS.matches("method:").count(), 1);
    assert!(FACTS_JS.contains("request(\"/api/atlas/ask\", {\n      method: \"POST\""));
    assert!(!FINDINGS_JS.contains("fetch(") && !FINDINGS_JS.contains("method:"));
    assert_eq!(FACTS_JS.matches("fetch(").count(), 1, "every request goes through `request`");
}

#[test]
fn the_views_know_nothing_of_the_old_map() {
    for js in [FACTS_JS, FINDINGS_JS] {
        assert!(!js.contains("map-on") && !js.contains("__atlas") && !js.contains("/graph"));
    }
    let at = |script: &str| INDEX_HTML.find(script).unwrap_or_else(|| panic!("index.html loads no {script}"));
    assert!(at("/atlas-facts.js") < at("/atlas-findings.js"), "the findings view is drawn with atlas-facts.js's parts");
}
