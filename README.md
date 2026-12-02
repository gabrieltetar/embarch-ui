# embarch-ui

Part of the [EmbArch](https://github.com/gabrieltetar/embarch-doc) suite — a set of tools for firmware engineers that spans from software to the physical hardware bench.

`embarch-ui` is the one place a firmware engineer looks to exercise suite features **by hand** — day to day, not only when an agent needs a hardware read. It is a single Rust binary that serves a local web app on `http://127.0.0.1:4890` and talks to [`embarch-core`](https://github.com/gabrieltetar/embarch-core) over HTTP+Bearer for everything hardware-adjacent.

It replaced three separate ad hoc UI surfaces outright rather than adding a fourth: `embarch-topology`'s read-only board view, `embarch-study-designer`'s standalone study builder, and Core's own enroll page. All three are retired.

It is **not** a build-toolchain project, not a VS Code webview, not a second owner of hardware mutation, and not a replacement for [`embarch-api`](https://github.com/gabrieltetar/embarch-api)'s MCP/CLI surface — agents keep talking to `embarch-api`.

## The six tabs

One persistent left sidebar, one top status bar, client-side navigation by URL fragment (`#topology`, `#trace?study=<id>&tap=<name>`).

| Tab | What it does |
|---|---|
| **Dashboard** | Active study and alert cards, live |
| **Topology** | The board/probe diagram, the alert list, and signal routing — the one human surface for declaring a DUT signal's route |
| **Study Designer** | Authoring a study: steps, the two `requires` fields, security levels, GATT capture taps, the declared-GATT picker, opening a firmware project |
| **Enroll** | Submits to Core's enroll endpoint |
| **Trace** | Renders a completed study's outpost capture: lanes, gap bands, a load repartition, a study-step row |
| **Debug** | Live log tail, switchable between Core and `embarch-api` |

Everything live reaches the browser as **SSE** served by this binary — there is no client-side interval polling anywhere. Where a source has no push surface this repo consumes, the polling is server-side and the browser never sees it.

## Shape

```
embarch-ui (one Rust binary, axum, zero-build — no bundler, assets include_str!-embedded)
  |
  +-- links embarch-study-designer  in-process: merged action list, custom-action
  |                                 registry, study building, outpost trace decode
  |                                 — pure data, no I/O
  +-- links embarch-core-client     the one implementation of "reach Core over
  |                                 HTTP+Bearer", shared with embarch-api
  |
  +-- HTTP + Bearer --> embarch-core --probe-rs/serialport--> hardware

embarch-ui.service (systemd user unit, `embarch-ui service install`)
  runs the binary, one per machine, with or without a VS Code window
```

**Every hardware-adjacent call, read or write, goes over HTTP+Bearer to Core**, and that is structural rather than a convention: `embarch-topology` is in the tree transitively via `embarch-core-client`, but only its `software` feature — never `hardware` — so neither `probe-rs` nor `serialport` appears in `cargo tree -e normal`. A board read done in-process would enumerate whichever machine `embarch-ui` runs on, not Core's.

## Running it

Requires a running [`embarch-core`](https://github.com/gabrieltetar/embarch-core).

**And this repo does not build on its own.** It has the deepest sibling reach in the
suite — five repos must be cloned into the same parent directory, because they are
depended on by relative path:

| Sibling | Why |
|---|---|
| [`embarch-study-designer`](https://github.com/gabrieltetar/embarch-study-designer) | the shared study/registry type model, named by this repo's own `Cargo.toml` |
| [`embarch-api`](https://github.com/gabrieltetar/embarch-api) | **not for itself** — for `crates/embarch-core-client` and `crates/embarch-firmware-build`, two crates that live *inside* that repo, both named by this repo's `Cargo.toml` |
| [`embarch-desk`](https://github.com/gabrieltetar/embarch-desk) | for `crates/embarch-user-unit`, a crate that lives inside that repo, named by this repo's `Cargo.toml` |
| [`embarch-topology`](https://github.com/gabrieltetar/embarch-topology) | named by neither manifest you would think to read: `embarch-core-client` depends on it, so it is needed transitively |
| [`embarch-core`](https://github.com/gabrieltetar/embarch-core) | likewise transitive: `embarch-core-client` depends on `crates/embarch-core-wire` inside it |

The last two are the trap. Reading this repo's `Cargo.toml` alone gives you a checkout
that still fails its first build, with `failed to read
.../embarch-topology/Cargo.toml` — an error naming a path outside this repo, which
means nothing more than "the sibling is not there".

So the layout cargo expects is `<parent>/embarch-ui`, `<parent>/embarch-study-designer`,
`<parent>/embarch-api`, `<parent>/embarch-desk`, `<parent>/embarch-topology`,
`<parent>/embarch-core`.

Path dependencies rather than git or registry ones is a deliberate choice, not an
oversight: `embarch-study-designer` decision 8 and `embarch-topology` decision 13.

```sh
cargo run --release      # then open http://127.0.0.1:4890
```

No CLI flags — the whole surface is four environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `EMBARCH_UI_HOST` | `127.0.0.1` | Bind address. Loopback-only by default: no TLS, and no reason to expose a tool one engineer runs on their own machine. |
| `EMBARCH_UI_PORT` | `4890` | Bind port. An unparseable value falls back to the default rather than refusing to start; the address actually bound is logged on every start. |
| `EMBARCH_UI_CONFIG` | unset | Path to an optional TOML config file (below). |
| `EMBARCH_UI_STATE` | unset | Path to the recent-projects list, which otherwise lives at `<per-user data dir>/embarch/ui/recent-projects.json`. **Not the config file** — that one an engineer writes and this process only reads; process-written state goes to the per-user data dir instead. An unreadable or unparseable file is an empty list, logged, never an error. |

## Config

**None is needed for the common single-machine case.** Without `EMBARCH_UI_CONFIG` the defaults are `base_url = "auto"` — resolve Core at first use, because the WSL2 host-gateway address changes on every WSL restart and any literal IP goes stale — and token discovery falling through to the machine-wide token file `embarch-core` generates.

The file, when you want one:

```toml
[core]                       # identical schema to embarch-api's own [core]:
base_url = "auto"            # both are the same embarch_core_client::CoreConfig
# host = "192.168.1.50"      # only consulted by base_url = "auto", as its last candidate
# port = 8080
# token_env = "EMBARCH_TOKEN"

[study_designer]             # optional: the zero-click default for a single-repo bench.
firmware_repo_path = "/path/to/firmware"   # its embarch/study-actions.toml is the registry;
                                           # the static GATT extractor reads its source too
```

Omitting `[study_designer]` does not disable the tab — "Open project" can pick a firmware repo at runtime.

## Running it as a service

```sh
embarch-ui service install     # writes, enables and starts embarch-ui.service
embarch-ui service status
embarch-ui service uninstall
```

The unit runs the binary that installed it, so installing from `target/debug` makes `cargo build && systemctl --user restart embarch-ui` the restart. It carries `PATH` and any `EMBARCH_UI_HOST`, `EMBARCH_UI_PORT`, `EMBARCH_UI_CONFIG` and `WSL_DISTRO_NAME` set in the installing shell, nothing else. Its log is `journalctl --user -u embarch-ui`.

## The VS Code launcher

The launcher is part of [`embarch-chat`](../embarch-chat) and installs with it; this repo ships no extension of its own. It spawns nothing: it reads `embarch-ui.service` and drives it through `systemctl --user`, with the commands `EmbArch UI: Start`, `Stop`, `Restart` and `Open in Browser`. Start also focuses the tab already showing the UI, or opens one. It renders nothing inside the editor.

Its status bar item has three states:

- `embarch-ui` — the unit is running (ours).
- `embarch-ui (external)` — a server answers on the address, but not as the unit.
- `embarch-ui (stopped)` — the unit is stopped; clicking starts it.

When the unit was never installed, the item reads `embarch-ui (not installed)` and its tooltip says to run `embarch-ui service install`.

## Testing

```sh
cargo test
cargo clippy --all-targets -- -D warnings
```

`tests/element_ids.rs` is a static guard over the id surface of `assets/index.html` and `assets/app.js`: no id declared twice, and no `getElementById`/`sdEl`/`trEl`/`sigEl` lookup dangling. It exists because "tested in Rust, never looked at" is how this repo's worst defects hid — the two instruments that catch the rest of that shape (a headless-Firefox harness over `app.js`, and driving the deployed binary with real clicks) are described under *Verification technique* in the spec. The assets are `include_str!`-embedded, so for anything that depends on them the deployed artifact is the only thing that can be checked.

## Design doc

Current truth: [`embarch-doc/embarch-ui/spec.md`](https://github.com/gabrieltetar/embarch-doc/blob/main/embarch-ui/spec.md) — including the invariants this UI holds itself to. Why it is that way: [`decisions.md`](https://github.com/gabrieltetar/embarch-doc/blob/main/embarch-ui/decisions.md). Unresolved: [`open.md`](https://github.com/gabrieltetar/embarch-doc/blob/main/embarch-ui/open.md). Reference: [`interfaces.md`](https://github.com/gabrieltetar/embarch-doc/blob/main/embarch-ui/interfaces.md).

## License

MIT — see [LICENSE](LICENSE).
