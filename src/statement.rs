use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Serialize;
use serde_json::{json, Value};

const MS_PER_DAY: i64 = 86_400_000;
const DAYS_FROM_CIVIL_EPOCH_SHIFT: i64 = 719_468;
const DAYS_PER_ERA: i64 = 146_097;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ContainerStatement {
    pub text: String,
    pub warning: bool,
}

impl ContainerStatement {
    pub fn pending() -> ContainerStatement {
        ContainerStatement { text: "Container statement: not read yet".to_string(), warning: false }
    }

    pub fn unread(why: &str) -> ContainerStatement {
        ContainerStatement { text: format!("Container statement: not read ({why})"), warning: true }
    }

    pub fn from_answer(answer: &Value) -> ContainerStatement {
        let in_container = answer["stated"].as_bool() == Some(true) && answer["agent_in_container"].as_bool() == Some(true);
        if in_container {
            let date = answer["date"].as_i64().map(utc_date).unwrap_or_else(|| "an unknown date".to_string());
            return ContainerStatement { text: format!("Agent in a container: stated by the engineer on {date}"), warning: false };
        }
        ContainerStatement { text: "No container stated: the person's acts here are not protected".to_string(), warning: true }
    }
}

pub fn utc_date(at_utc_ms: i64) -> String {
    let days = at_utc_ms.div_euclid(MS_PER_DAY) + DAYS_FROM_CIVIL_EPOCH_SHIFT;
    let era = days.div_euclid(DAYS_PER_ERA);
    let day_of_era = days.rem_euclid(DAYS_PER_ERA);
    let year_of_era = (day_of_era - day_of_era / 1460 + day_of_era / 36524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 { shifted_month + 3 } else { shifted_month - 9 };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}")
}

pub async fn read_line(core: &embarch_core_client::CoreClient) -> ContainerStatement {
    match core.statement().await {
        Ok(answer) => ContainerStatement::from_answer(&answer),
        Err(e) => ContainerStatement::unread(&format!("{e:#}")),
    }
}

pub async fn api_statement(State(state): State<crate::AppState>) -> Response {
    (StatusCode::OK, axum::Json(read_line(&state.core).await)).into_response()
}

pub async fn api_statement_card(State(state): State<crate::AppState>) -> Response {
    match state.core.statement_card().await {
        Ok(mut card) => {
            card["line"] = json!(read_line(&state.core).await);
            (StatusCode::OK, axum::Json(card)).into_response()
        }
        Err(e) => crate::confirmations::refusal(&format!("{e:#}")),
    }
}

#[derive(Debug, serde::Deserialize)]
pub struct StatementBody {
    pub agent_in_container: bool,
    pub nonce: String,
}

pub async fn api_put_statement(State(state): State<crate::AppState>, axum::extract::Json(body): axum::extract::Json<StatementBody>) -> Response {
    match state.core.put_statement(body.agent_in_container, &body.nonce).await {
        Ok(done) => {
            let mut done = done;
            done["line"] = json!(read_line(&state.core).await);
            (StatusCode::CREATED, axum::Json(done)).into_response()
        }
        Err(e) => crate::confirmations::refusal(&format!("{e:#}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stated_container_names_the_date() {
        let line = ContainerStatement::from_answer(&json!({ "stated": true, "agent_in_container": true, "date": 1_796_256_000_000_i64, "seq": 3 }));
        assert_eq!(line.text, "Agent in a container: stated by the engineer on 2026-12-03");
        assert!(!line.warning);
    }

    #[test]
    fn no_statement_and_a_cleared_one_read_as_unprotected() {
        let none = ContainerStatement::from_answer(&json!({ "stated": false }));
        let cleared = ContainerStatement::from_answer(&json!({ "stated": true, "agent_in_container": false, "date": 1, "seq": 4 }));
        assert_eq!(none.text, "No container stated: the person's acts here are not protected");
        assert_eq!(none, cleared);
        assert!(none.warning);
    }

    #[test]
    fn the_date_is_civil_utc() {
        assert_eq!(utc_date(0), "1970-01-01");
        assert_eq!(utc_date(951_782_400_000), "2000-02-29");
    }

    use axum::extract::{Json as J, State as S};
    use axum::routing::get;
    use std::sync::{Arc, Mutex};

    const MARKUP: &str = "<img src=x onerror=alert(1)>";

    #[derive(Default)]
    struct Stub {
        puts: Vec<Value>,
        auth: Vec<String>,
        in_container: Option<bool>,
    }
    type Shared = Arc<Mutex<Stub>>;

    async fn serve(stub: Shared) -> String {
        let app = axum::Router::new()
            .route(
                "/statement",
                get(|S(s): S<Shared>| async move {
                    match s.lock().unwrap().in_container {
                        Some(v) => axum::Json(json!({ "stated": true, "agent_in_container": v, "date": 1_796_256_000_000_i64, "seq": 1 })),
                        None => axum::Json(json!({ "stated": false })),
                    }
                })
                .put(|S(s): S<Shared>, h: axum::http::HeaderMap, J(v): J<Value>| async move {
                    let mut s = s.lock().unwrap();
                    s.auth.push(h.get("authorization").and_then(|v| v.to_str().ok()).unwrap_or_default().to_string());
                    let replayed = !s.puts.is_empty();
                    s.puts.push(v.clone());
                    if replayed {
                        return (StatusCode::FORBIDDEN, "nonce used, expired or unknown").into_response();
                    }
                    s.in_container = v["agent_in_container"].as_bool();
                    (StatusCode::CREATED, axum::Json(json!({ "entry": {}, "hash": "e" }))).into_response()
                }),
            )
            .route(
                "/statement/card",
                get(|S(s): S<Shared>| async move {
                    axum::Json(json!({ "statement": { "stated": s.lock().unwrap().in_container.is_some() }, "text": MARKUP, "nonce": "st-1", "expires_utc_ms": 9 }))
                }),
            )
            .fallback(|| async { StatusCode::NOT_FOUND })
            .with_state(stub);
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
        format!("http://{addr}")
    }

    async fn ui_over(core_url: &str) -> String {
        let cfg: embarch_core_client::CoreConfig =
            toml::from_str(&format!("base_url = \"{core_url}\"\nperson_token = \"person-x\"\n")).unwrap();
        let core = Arc::new(crate::config::core_client(&cfg).unwrap());
        let state = crate::AppState::headless(core, std::env::temp_dir(), None).await;
        let app = axum::Router::new()
            .route("/api/statement", get(api_statement).put(api_put_statement))
            .route("/api/statement/card", get(api_statement_card))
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
    async fn the_line_reads_both_states_from_a_fake_core() {
        let stub = Shared::default();
        let ui = ui_over(&serve(stub.clone()).await).await;
        let none: Value = http().get(format!("{ui}/api/statement")).send().await.unwrap().json().await.unwrap();
        assert_eq!(none["text"], "No container stated: the person's acts here are not protected");
        assert_eq!(none["warning"], true);
        stub.lock().unwrap().in_container = Some(true);
        let stated: Value = http().get(format!("{ui}/api/statement")).send().await.unwrap().json().await.unwrap();
        assert_eq!(stated["text"], "Agent in a container: stated by the engineer on 2026-12-03");
        assert_eq!(stated["warning"], false);
    }

    #[tokio::test]
    async fn the_statement_is_set_once_and_a_second_post_is_refused_with_cores_words() {
        let stub = Shared::default();
        let ui = ui_over(&serve(stub.clone()).await).await;
        let card: Value = http().get(format!("{ui}/api/statement/card")).send().await.unwrap().json().await.unwrap();
        assert_eq!(card["text"], MARKUP, "the text is served as data");
        assert_eq!(card["line"]["warning"], true);
        let body = json!({ "agent_in_container": true, "nonce": card["nonce"] });
        let first = http().put(format!("{ui}/api/statement")).json(&body).send().await.unwrap();
        assert_eq!(first.status(), StatusCode::CREATED);
        assert_eq!(first.json::<Value>().await.unwrap()["line"]["text"], "Agent in a container: stated by the engineer on 2026-12-03");
        let second = http().put(format!("{ui}/api/statement")).json(&body).send().await.unwrap();
        assert_eq!(second.status(), StatusCode::FORBIDDEN);
        assert_eq!(second.text().await.unwrap(), "nonce used, expired or unknown");
        let s = stub.lock().unwrap();
        assert_eq!(s.puts, vec![json!({ "agent_in_container": true, "nonce": "st-1" }); 2], "one attempt per click");
        assert!(s.auth.iter().all(|a| a == "Bearer person-x"), "{:?}", s.auth);
    }

    #[test]
    fn the_page_draws_the_statement_and_both_cards_carry_the_line_as_text() {
        let js = include_str!("../assets/confirm.js");
        assert!(js.contains("/api/statement/card") && js.contains("cf-statement-line") && js.contains("gc-line"));
        for banned in ["innerHTML", "outerHTML", "insertAdjacentHTML", "document.write"] {
            assert!(!js.contains(banned), "confirm.js uses {banned}");
        }
        let html = include_str!("../assets/index.html");
        assert!(html.contains("id=\"container-statement\"") && html.contains("id=\"cf-statement-line\"") && html.contains("id=\"gc-line\""));
        assert!(include_str!("../assets/app.js").contains("renderContainerStatement(snapshot)"));
    }
}
