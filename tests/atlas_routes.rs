//! The 1.0 atlas routes, over HTTP, on the real binary with a stand-in
//! `embarch-atlas` first on its PATH: what is refused, that one server is
//! reused and restarted, and that it ends with the UI.
#![cfg(unix)]

use std::os::unix::fs::{symlink, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use reqwest::StatusCode;
use serde_json::{json, Value};

/// It cites the files `cites.txt` of its tree lists, tells its pid, and dies when asked to.
const STAND_IN: &str = r#"#!/usr/bin/env python3
import json, os, sys
argv = sys.argv[1:]
if "serve" not in argv:
    if os.path.exists("broken"):
        sys.exit("the stand-in is broken")
    print(json.dumps({"argv": argv, "cwd": os.getcwd()}))
    sys.exit()
tree = argv[argv.index("--repo") + 1]
for line in sys.stdin:
    m = json.loads(line)
    if "id" not in m:
        continue
    r = {}
    if m["method"] == "tools/call":
        args = m["params"]["arguments"]
        thing = args.get("thing")
        if thing == "die" or thing == "die once" and not os.path.exists(tree + "/died"):
            open(tree + "/died", "w").close()
            sys.exit("the stand-in fell over")
        if "bad" in args:
            r = {"content": [{"type": "text", "text": "unknown argument bad"}], "isError": True}
        else:
            cites = [{"src": "src:doc:x", "file": f} for f in open(tree + "/cites.txt").read().split("\n") if f]
            data = {"tool": m["params"]["name"], "args": args, "rows": [{"a": "part:x:U1", "cites": cites}], "walks": [],
                    "pid": os.getpid(), "argv": argv, "cache": os.environ.get("ATLAS_INDEX_CACHE")}
            r = {"content": [{"type": "text", "text": "x"}], "isError": False, "structuredContent": data}
    print(json.dumps({"jsonrpc": "2.0", "id": m["id"], "result": r}), flush=True)
"#;

struct Ui {
    child: Child,
    url: String,
    dir: PathBuf,
    http: reqwest::Client,
}

impl Drop for Ui {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn git(repo: &Path, args: &[&str]) {
    let who = ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "core.hooksPath=/dev/null"];
    let done = Command::new("git").arg("-C").arg(repo).args(who).args(args).output().unwrap();
    assert!(done.status.success(), "{args:?}: {}", String::from_utf8_lossy(&done.stderr));
}

fn write(path: PathBuf, text: impl AsRef<[u8]>) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

/// Every path under a folder with its size and time: equal before and after when nothing was written.
fn snapshot(folder: &Path) -> Vec<(PathBuf, u64, std::time::SystemTime)> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(folder).unwrap().flatten() {
        let meta = entry.path().symlink_metadata().unwrap();
        out.push((entry.path(), meta.len(), meta.modified().unwrap()));
        if meta.is_dir() {
            out.extend(snapshot(&entry.path()));
        }
    }
    out.sort();
    out
}

fn alive(pid: u64) -> bool {
    std::fs::read_to_string(format!("/proc/{pid}/stat")).is_ok_and(|s| !s.rsplit(')').next().unwrap().trim().starts_with('Z'))
}

fn ends(pid: u64) -> bool {
    let until = Instant::now() + Duration::from_secs(5);
    while alive(pid) && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(20));
    }
    !alive(pid)
}

impl Ui {
    /// A project `fw` with an atlas, its worktrees `two` and `three`, and a folder `outside` it all.
    async fn start(name: &str) -> Ui {
        let dir = std::env::temp_dir().join(format!("embarch-ui-atlas-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let dir = dir.canonicalize().unwrap();
        let fw = dir.join("fw");
        write(dir.join("bin/embarch-atlas"), STAND_IN);
        std::fs::set_permissions(dir.join("bin/embarch-atlas"), PermissionsExt::from_mode(0o755)).unwrap();
        write(fw.join("src/a.c"), (1..=40).map(|n| format!("line {n}\n")).collect::<String>());
        git(&dir, &["init", "-q", "fw"]);
        git(&fw, &["add", "."]);
        git(&fw, &["commit", "-qm", "one"]);
        for tree in ["two", "three"] {
            git(&fw, &["worktree", "add", "-q", "--detach", dir.join(tree).to_str().unwrap()]);
            write(dir.join(tree).join("cites.txt"), "");
        }
        write(fw.join("cites.txt"), "");
        std::fs::create_dir_all(fw.join("embarch/atlas/states")).unwrap();
        write(dir.join("outside/secret.txt"), "secret\n");
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        write(
            dir.join("ui.toml"),
            format!("[core]\nbase_url = \"http://127.0.0.1:9\"\ntoken = \"a\"\nperson_token = \"p\"\n[study_designer]\nfirmware_repo_path = {fw:?}\n"),
        );
        let path = format!("{}:{}", dir.join("bin").display(), std::env::var("PATH").unwrap());
        let child = Command::new(env!("CARGO_BIN_EXE_embarch-ui"))
            .env("PATH", path)
            .env("HOME", dir.join("home"))
            .env("EMBARCH_UI_HOST", "127.0.0.1")
            .env("EMBARCH_UI_PORT", port.to_string())
            .env("EMBARCH_UI_CONFIG", dir.join("ui.toml"))
            .env("EMBARCH_UI_STATE", dir.join("state/recent.json"))
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let ui = Ui { child, url: format!("http://127.0.0.1:{port}"), dir, http: reqwest::Client::new() };
        let until = Instant::now() + Duration::from_secs(20);
        while ui.http.get(format!("{}/style.css", ui.url)).send().await.is_err() {
            assert!(Instant::now() < until, "the UI did not start");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        ui
    }

    async fn post(&self, body: Value) -> (StatusCode, String) {
        let r = self.http.post(format!("{}/api/atlas/ask", self.url)).json(&body).send().await.unwrap();
        (r.status(), r.text().await.unwrap())
    }

    async fn ask(&self, thing: &str, tree: Option<&str>) -> Value {
        let tree = tree.map(|t| self.dir.join(t));
        let (status, text) = self.post(json!({"tool": "about", "args": {"thing": thing}, "tree": tree})).await;
        assert_eq!(status, StatusCode::OK, "{text}");
        serde_json::from_str(&text).unwrap()
    }

    async fn get(&self, route: &str, query: &[(&str, &str)]) -> (StatusCode, Vec<u8>) {
        // The query is encoded by hand: reqwest's `query` feature is not in this build.
        let hex = |s: &str| s.bytes().map(|b| format!("%{b:02X}")).collect::<String>();
        let query: Vec<String> = query.iter().map(|(k, v)| format!("{k}={}", hex(v))).collect();
        let r = self.http.get(format!("{}/api/atlas/{route}?{}", self.url, query.join("&"))).send().await.unwrap();
        (r.status(), r.bytes().await.unwrap().to_vec())
    }
}

fn pid(reply: &Value) -> u64 {
    reply["pid"].as_u64().unwrap()
}

#[tokio::test]
async fn an_unknown_tool_tree_or_argument_is_refused() {
    let ui = Ui::start("refused").await;
    for tool in ["", "About", "relay", "../about", "tools/list"] {
        assert_eq!(ui.post(json!({"tool": tool})).await.0, StatusCode::BAD_REQUEST, "{tool}");
    }
    let fw = ui.dir.join("fw");
    symlink(&fw, ui.dir.join("link")).unwrap();
    for tree in ["", "/", ".", "fw", ui.dir.join("outside").to_str().unwrap(), ui.dir.join("two/../outside").to_str().unwrap(), ui.dir.join("link").to_str().unwrap(), fw.join("src").to_str().unwrap()] {
        assert_eq!(ui.post(json!({"tool": "about", "tree": tree})).await.0, StatusCode::FORBIDDEN, "{tree}");
        for route in ["waiting", "names"] {
            assert_eq!(ui.get(route, &[("tree", tree)]).await.0, StatusCode::FORBIDDEN, "{route} {tree}");
        }
        for route in ["source/page", "source/code"] {
            assert_eq!(ui.get(route, &[("tree", tree), ("file", "x"), ("page", "1")]).await.0, StatusCode::FORBIDDEN, "{route} {tree}");
        }
    }
    assert!(ui.post(json!({"tool": "about", "stores": "/tmp"})).await.0.is_client_error());
    assert!(ui.post(json!({"tool": "about", "args": ["x"]})).await.0.is_client_error());
    let (status, why) = ui.post(json!({"tool": "about", "args": {"bad": 1}})).await;
    assert_eq!((status, why.as_str()), (StatusCode::BAD_REQUEST, "unknown argument bad"));
}

#[tokio::test]
async fn one_server_a_tree_is_reused_restarted_when_it_dies_and_ended_with_the_ui() {
    let mut ui = Ui::start("process").await;
    let first = ui.ask("U1", None).await;
    assert_eq!(pid(&ui.ask("U2", None).await), pid(&first), "the same process answers again");
    let argv: Vec<&str> = first["argv"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
    let (fw, stores) = (ui.dir.join("fw"), ui.dir.join("fw/embarch/atlas/states"));
    assert_eq!(argv[..6], ["serve", "--data", "--stores", stores.to_str().unwrap(), "--repo", fw.to_str().unwrap()]);

    // Killed from outside, then by a question: another process answers.
    Command::new("kill").args(["-9", &pid(&first).to_string()]).status().unwrap();
    let second = ui.ask("U1", None).await;
    assert_ne!(pid(&second), pid(&first));
    let third = ui.ask("die once", None).await;
    assert_ne!(pid(&third), pid(&second));
    // A question that always kills it says so, and the next one is answered.
    let (status, why) = ui.post(json!({"tool": "about", "args": {"thing": "die"}})).await;
    assert!(status == StatusCode::BAD_GATEWAY && why.contains("the stand-in fell over"), "{status} {why}");

    // A linked worktree reads the clone's atlas; a third tree ends the one used longest ago.
    let main = ui.ask("U1", None).await;
    let two = ui.ask("U1", Some("two")).await;
    assert_eq!(two["argv"][3], main["argv"][3]);
    assert_eq!(two["argv"][5], json!(ui.dir.join("two")));
    assert!(alive(pid(&main)) && alive(pid(&two)));
    let three = ui.ask("U1", Some("three")).await;
    assert!(ends(pid(&main)) && alive(pid(&two)) && alive(pid(&three)));

    ui.child.kill().unwrap();
    assert!(ends(pid(&two)) && ends(pid(&three)), "no server outlives the UI, even one killed outright");
}

#[tokio::test]
async fn questions_at_once_get_their_own_answers_from_one_server() {
    let ui = Ui::start("together").await;
    let things: Vec<String> = (0..12).map(|n| format!("U{n}")).collect();
    let replies = futures_util::future::join_all(things.iter().map(|t| ui.ask(t, None))).await;
    for (thing, reply) in things.iter().zip(&replies) {
        assert_eq!(reply["args"]["thing"], json!(thing));
        assert_eq!(pid(reply), pid(&replies[0]));
    }
}

#[tokio::test]
async fn only_a_cited_file_inside_the_allowed_folders_opens() {
    let ui = Ui::start("files").await;
    let (fw, outside) = (ui.dir.join("fw"), ui.dir.join("outside"));
    let s = |p: PathBuf| p.to_str().unwrap().to_string();
    let code = s(fw.join("src/a.c"));
    let secret = s(outside.join("secret.txt"));
    let climbing = s(fw.join("../outside/secret.txt"));
    let (link, folder_link) = (s(fw.join("link.txt")), s(fw.join("linked/secret.txt")));
    symlink(outside.join("secret.txt"), &link).unwrap();
    symlink(&outside, fw.join("linked")).unwrap();
    let read = |file: String| {
        let ui = &ui;
        async move { ui.get("source/code", &[("file", &file), ("line", "10")]).await.0 }
    };

    assert_eq!(read(code.clone()).await, StatusCode::FORBIDDEN, "nothing is cited yet");
    // A file the browser itself named in a question is not a file a reply cited.
    ui.post(json!({"tool": "about", "args": {"thing": {"src": "src:x", "file": code}}})).await;
    assert_eq!(read(code.clone()).await, StatusCode::FORBIDDEN);

    let gone = s(fw.join("gone.c"));
    let folder = s(fw.join("src"));
    write(fw.join("cites.txt"), [&code, &secret, &climbing, &link, &folder_link, &gone, &folder].map(String::as_str).join("\n"));
    ui.ask("U1", None).await;
    assert_eq!(read(code.clone()).await, StatusCode::OK);
    for file in [&secret, &climbing, &link, &folder_link] {
        assert_eq!(read(file.clone()).await, StatusCode::FORBIDDEN, "{file}");
        assert_eq!(ui.get("source/page", &[("file", file), ("page", "1")]).await.0, StatusCode::FORBIDDEN, "{file}");
    }
    assert_eq!(read(gone).await, StatusCode::NOT_FOUND);
    assert_eq!(read(folder).await, StatusCode::NOT_FOUND);
    assert_eq!(read(s(fw.join("src/../src/a.c"))).await, StatusCode::FORBIDDEN, "another spelling is not the cited one");
    assert_eq!(read(s(fw.join("cites.txt"))).await, StatusCode::FORBIDDEN, "in the project, but not cited");
    let two = s(ui.dir.join("two"));
    assert_eq!(ui.get("source/code", &[("tree", &two), ("file", &code)]).await.0, StatusCode::FORBIDDEN, "cited in another tree");

    // The folder the store's documents came from is allowed once the store names it; `/` never is.
    let request = |fw_path: &str| json!({"hardware": {"fw_path": fw_path}}).to_string();
    write(fw.join("embarch/atlas/states/app@1/request.json"), request("/"));
    assert_eq!(read(secret.clone()).await, StatusCode::FORBIDDEN);
    write(fw.join("embarch/atlas/states/app@1/request.json"), request(outside.to_str().unwrap()));
    assert_eq!(read(secret).await, StatusCode::OK);
}

#[tokio::test]
async fn code_comes_as_lines_and_a_page_as_an_image() {
    let ui = Ui::start("sources").await;
    let fw = ui.dir.join("fw");
    let (code, pdf) = (fw.join("src/a.c"), fw.join("sheet.pdf"));
    write(
        pdf.clone(),
        "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n\
         3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 72 72]>>endobj\ntrailer<</Root 1 0 R/Size 4>>\n%%EOF\n",
    );
    let (code, pdf) = (code.to_str().unwrap(), pdf.to_str().unwrap());
    write(fw.join("cites.txt"), format!("{code}\n{pdf}\n"));
    ui.ask("U1", None).await;
    let (status, body) = ui.get("source/code", &[("file", code), ("line", "20"), ("end", "22")]).await;
    assert_eq!(status, StatusCode::OK);
    let got: Value = serde_json::from_slice(&body).unwrap();
    let lines = got["lines"].as_array().unwrap();
    assert_eq!((&lines[0], &lines[lines.len() - 1]), (&json!([17, "line 17"]), &json!([28, "line 28"])));
    assert!(got["link"].as_str().unwrap().ends_with("/src/a.c:20"));
    let (status, _) = ui.get("source/code", &[("file", code), ("line", "4294967295"), ("end", "1")]).await;
    assert_eq!(status, StatusCode::OK, "a line past the end is no lines");
    assert_eq!(ui.get("source/code", &[("file", pdf)]).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(ui.get("source/page", &[("file", code), ("page", "1")]).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(ui.get("source/page", &[("file", pdf), ("page", "0")]).await.0, StatusCode::BAD_REQUEST);
    let (status, body) = ui.get("source/page", &[("file", pdf), ("page", "1")]).await;
    assert!(status == StatusCode::OK && body.starts_with(b"\x89PNG"), "{status} {}", String::from_utf8_lossy(&body));
    assert_eq!(ui.get("source/page", &[("file", pdf), ("page", "2")]).await.0, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn the_lists_come_as_printed_and_no_route_writes_in_the_project() {
    let ui = Ui::start("lists").await;
    let fw = ui.dir.join("fw");
    write(fw.join("cites.txt"), fw.join("src/a.c").to_str().unwrap());
    let before = snapshot(&fw);
    let (_, body) = ui.get("trees", &[]).await;
    let trees: Vec<Value> = serde_json::from_slice(&body).unwrap();
    let mut found: Vec<(&str, bool)> = trees.iter().map(|t| (t["path"].as_str().unwrap().rsplit('/').next().unwrap(), t["open"].as_bool().unwrap())).collect();
    found.sort();
    assert_eq!(found, [("fw", true), ("three", false), ("two", false)]);
    let two = ui.dir.join("two");
    for (route, verb) in [("waiting", vec!["relay", "open", "--json"]), ("names", vec!["names", "--json"])] {
        let (status, body) = ui.get(route, &[("tree", two.to_str().unwrap())]).await;
        assert_eq!(status, StatusCode::OK);
        let got: Value = serde_json::from_slice(&body).unwrap();
        let mut argv = vec![json!("--atlas-dir"), json!(fw.join("embarch/atlas"))];
        argv.extend(verb.iter().map(|v| json!(v)));
        assert_eq!((&got["argv"], &got["cwd"]), (&json!(argv), &json!(two)));
    }
    let reply = ui.ask("U1", None).await;
    ui.get("source/code", &[("file", fw.join("src/a.c").to_str().unwrap())]).await;
    assert_eq!(snapshot(&fw), before);
    // What the server itself may write goes to the UI's own folder.
    let (state, argv) = (ui.dir.join("state/atlas"), reply["argv"].as_array().unwrap());
    let log = argv[argv.iter().position(|a| a == "--miss-log").unwrap() + 1].as_str().unwrap();
    assert!(Path::new(log).starts_with(&state) && Path::new(reply["cache"].as_str().unwrap()).starts_with(&state));

    write(two.join("broken"), "");
    let (status, why) = ui.get("waiting", &[("tree", two.to_str().unwrap())]).await;
    assert!(status == StatusCode::BAD_GATEWAY && String::from_utf8_lossy(&why).contains("the stand-in is broken"));
}
