# Bernard-mem (`@bernard/mem`)

**English** | [简体中文](README.zh-CN.md)

[![Node.js >= 22.19](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Zero Runtime Dependencies](https://img.shields.io/badge/Runtime%20Dependencies-0-0A7EA4)](#why-bernard-mem)
[![Storage: node:sqlite](https://img.shields.io/badge/Storage-node%3Asqlite-003B57?logo=sqlite&logoColor=white)](#architecture-overview)
[![Protocol: MCP stdio](https://img.shields.io/badge/Protocol-MCP%20stdio-6E40C9)](#mcp-tool-contract)
[![Clients: Claude Code · Codex · Antigravity · Pi](https://img.shields.io/badge/Clients-Claude%20Code%20%7C%20Codex%20%7C%20Antigravity%20%7C%20Pi-111827)](#quick-start)

**Local-first, zero-dependency shared long-term memory MCP server, CLI, and native host harness for AI coding agents.**

`Bernard-mem` gives **Claude Code**, **OpenAI Codex**, **Antigravity (Desktop / IDE / CLI)**, **Pi**, and any standard **Model Context Protocol (MCP)** client a single explicit local SQLite memory store — with **no Docker, no vector database, no cloud API, and strict boundary isolation**. Built on Node.js `>= 22.19` native `node:sqlite`, it runs both standalone and as the shared memory submodule (`core/bernard-mem`) of [Bernard](https://github.com/alexivy/Bernard).

[Why Bernard-mem?](#why-bernard-mem) · [Quick Start](#quick-start) · [Architecture](#architecture-overview) · [Anti-Bloat & Consolidation](#anti-bloat-write-guardrails--heat-based-consolidation) · [Read-Only & Hooks](#first-class-read-only-mode--fail-closed-lifecycle-hooks) · [CLI & MCP Reference](#cli-reference--daily-maintenance) · [FAQ](#faq)

---

## Why Bernard-mem?

Most AI coding agents forget everything between sessions — or trap your working knowledge inside one vendor's history. Heavy memory stacks often pull in Docker, vector databases, embedding APIs, and opaque RAG retrieval that silently bloats context windows.

`Bernard-mem` takes a deterministic, local-first engineering approach:

- **Zero runtime dependencies**: Built purely on Node.js `>= 22.19` built-in `node:sqlite`. No Docker containers, no Python virtualenvs, no vector database, and no external API keys.
- **Cross-client shared memory, isolated trust boundaries**: Point Claude Code, Codex, Antigravity, Pi, and any MCP client at the same explicit `--root` (`BERNARD_MEM_MEMORY_ROOT`). They share structured knowledge, active matters, and verified tool assets while keeping login credentials, sandboxes, permissions, and chat logs strictly separate.
- **Two-stage deterministic recall (no black-box RAG bloat)**: Browse lightweight `topics` -> filter metadata with boolean expressions (`&`, `|`, `!`, `()`) -> paginated `read` by document ID. Models pull only the exact documents needed instead of stuffing fuzzy top-K chunks into every prompt.
- **Built-in anti-bloat guardrails & heat-based consolidation**: Online write guards enforce document size limits, warn on append-only drift and over-tagging, and pair with real AI read/write telemetry (`stats`, `audit`, `consolidation_check`, `consolidation_plan`) so memory stays sharp instead of decaying into an unmaintainable log.
- **First-class read-only mode & fail-closed lifecycle hooks**: Give subagents or restricted workers `--read-only` access (enforced at both MCP tool catalog and SQLite/dispatch layers), and inject bundled methodology prompts via native `SessionStart` / `SubagentStart` hooks that fail closed if the store is unreachable.
- **Versioned revisions & reusable tool/skill assets**: Every knowledge update preserves full revision history with `revisions` and `restore`, alongside versioned local `script`, `template`, and `SKILL.md` assets stored safely under `<MEMORY_ROOT>/tools/<id>/`.

### How It Compares

| Capability | Bernard-mem | Cloud / Vector RAG Memory | Raw Markdown / Chat Logs |
| --- | --- | --- | --- |
| Local-first, zero external runtime deps | Yes (`node:sqlite` only) | Usually needs Docker, vector DB, or cloud API | Yes |
| Shared across Claude Code, Codex, Antigravity, Pi & MCP | Yes (native MCP + hooks + plugin export) | Partial / adapter-dependent | Manual copy-paste |
| Deterministic, token-efficient recall | Two-stage topic/boolean metadata + paginated read | Fuzzy top-K chunk injection | Manual search or full-file dumps |
| Built-in anti-bloat & heat-based cleanup | Write size/tag guards + `audit` / `consolidation_plan` | Rare; embeddings grow unbounded | Manual cleanup |
| First-class read-only mode for subagents | Yes (catalog + SQLite + dispatch + read-only prompt) | Rare | File-permission hacks |
| Revision history & rollback | Built-in (`revisions` / `restore` / soft delete) | Varies | External Git only |

---

## Quick Start

### 1. Prerequisites & Build

- **Node.js**: `>= 22.19.0` (required for built-in `node:sqlite`)
- **npm**: installs dev-only dependencies (`typescript` and `@types/node`; **0 runtime dependencies**)

```sh
git clone https://github.com/alexivy/Bernard-mem.git
cd Bernard-mem
npm install
npm run build
npm run check
npm test
```

> When used as a submodule inside [Bernard](https://github.com/alexivy/Bernard), the root `./install.sh` automatically runs `build:memory`.

### 2. Initialize an Explicit Shared Memory Root

Choose a **fixed, absolute path** outside your source repositories:

```sh
# Explicitly create/open the shared SQLite memory store
# (Only `init` creates a new store; all other commands require an existing store)
node bin/bernard-mem.mjs init --root /absolute/path/to/my-memory

# Read-only health check: validates bundled prompts, SQLite schema, and tools dir
node bin/bernard-mem.mjs doctor --root /absolute/path/to/my-memory
```

You can also pass the root via environment variable instead of `--root`:

```sh
export BERNARD_MEM_MEMORY_ROOT=/absolute/path/to/my-memory
node bin/bernard-mem.mjs doctor
```

### 3. Connect Your AI Clients

The `config` command only writes templates or plugin bundles to the `--output` path you explicitly choose. It **never scans or mutates global user configs or hook trust settings**; review and merge/install the generated output according to your client's docs.

#### Claude Code (MCP + Hooks)

Claude Code stores MCP and Hook configurations in separate files — export and merge each:

```sh
# Export MCP server config (merge into .mcp.json or ~/.claude.json)
node bin/bernard-mem.mjs config \
  --client claude \
  --section mcp \
  --root /absolute/path/to/my-memory \
  --output /tmp/claude-mcp.json

# Export SessionStart / SubagentStart hooks (merge into settings.json)
node bin/bernard-mem.mjs config \
  --client claude \
  --section hooks \
  --root /absolute/path/to/my-memory \
  --output /tmp/claude-hooks.json
```

#### OpenAI Codex (MCP + Hooks)

Export a TOML snippet covering MCP and `SessionStart` / `SubagentStart` hooks:

```sh
node bin/bernard-mem.mjs config \
  --client codex \
  --section all \
  --root /absolute/path/to/my-memory \
  --output /tmp/codex-bernard-mem.toml
```

Use `--section mcp` or `--section hooks` to export only one section and merge it into your `config.toml`.

#### Antigravity (Desktop / IDE / CLI)

Export a native Antigravity plugin directory (`plugin.json`, `mcp_config.json`, `hooks.json`):

```sh
node bin/bernard-mem.mjs config \
  --client antigravity \
  --root /absolute/path/to/my-memory \
  --output /absolute/path/to/antigravity-plugin/bernard-mem
```

Place the exported directory in your Antigravity plugins folder and enable it to activate both MCP tools and `SessionStart` protocol injection.

#### Generic MCP Clients (stdio)

Run the newline-delimited MCP stdio server directly in any MCP-compatible host:

```sh
node bin/bernard-mem.mjs mcp --root /absolute/path/to/my-memory --client my-mcp-client
```

#### Read-Only Mode (for Subagents & Restricted Workers)

Append `--read-only` (or set `BERNARD_MEM_READ_ONLY=true`) on any `mcp` or `config` command:

```sh
# Start a read-only MCP stdio server
node bin/bernard-mem.mjs mcp --root /absolute/path/to/my-memory --read-only --client worker

# Export a read-only Codex, Claude, or Antigravity config
node bin/bernard-mem.mjs config \
  --client codex \
  --section all \
  --root /absolute/path/to/my-memory \
  --read-only \
  --output /tmp/codex-ro.toml
```

#### Pi & Programmatic Node.js ESM API

`@bernard/mem` exports clean ESM subpaths:

- `@bernard/mem`: core `MemoryStore`, `dispatch`, `toolCatalogForMode`, `assemblePrompt`, etc.
- `@bernard/mem/query`: topic boolean expression parser and matcher
- `@bernard/mem/pi`: native Pi extension adapter
- `@bernard/mem/mcp`: MCP stdio server launcher
- `@bernard/mem/hooks` & `@bernard/mem/antigravity`: native lifecycle hook handlers and Antigravity plugin builder

---

## Architecture Overview

```text
+-----------------------------------------------------------------------------+
| AI Clients & Hosts                                                          |
|  Claude Code (MCP+Hooks) | OpenAI Codex (MCP+Hooks) | Pi (@bernard/mem/pi)  |
|  Antigravity (Native Plugin) | Generic MCP Client | Bernard main/branch     |
+--------------------------------------+--------------------------------------+
                                       |
                     CLI / MCP stdio / Native Hooks / ESM API
                                       v
+-----------------------------------------------------------------------------+
| Adapter Layer (bin/bernard-mem.mjs, adapters/)                              |
|  - mcp.mjs: newline-delimited MCP stdio server (read-write / read-only)     |
|  - hooks.mjs + harnesses/*: SessionStart / SubagentStart fail-closed        |
|  - config.mjs: export TOML / JSON / Antigravity native plugin bundle        |
|  - pi.mjs: native Pi extension registration                                 |
+--------------------------------------+--------------------------------------+
                                       |
                                       v
+-----------------------------------------------------------------------------+
| Memory Kernel (src/ -> dist/)                                               |
|  - protocol.ts: toolCatalog / readonlyToolCatalog / dispatch / validate     |
|  - memory.ts / matters.ts / assets.ts: SQLite CRUD, revisions, write guards |
|  - query.ts: Topic boolean expression engine (& | ! ())                     |
|  - observation.ts: AI read/write telemetry, audit & consolidation plan      |
|  - prompts.ts + prompts/: charter, bindings, read-only protocol             |
+--------------------------------------+--------------------------------------+
                                       |
                                       v
+-----------------------------------------------------------------------------+
| Explicit Memory Root (<BERNARD_MEM_MEMORY_ROOT>)                            |
|  - memory.sqlite   (knowledge, revisions, matters, topics, observations)    |
|  - tools/<id>/     (versioned reusable scripts, templates, skills)          |
+-----------------------------------------------------------------------------+
```

### Core Design Principles

1. **Explicit single source of truth**: Every memory record lives in a single SQLite database (`<MEMORY_ROOT>/memory.sqlite`). The root must be provided explicitly as an absolute path via `--root` or `BERNARD_MEM_MEMORY_ROOT` — **never inferred from client type, current working directory, or `$HOME`**.
2. **Shared memory without shared boundaries**: Different AI clients share knowledge, matter state, and verified tool assets by pointing at the same `MEMORY_ROOT`, while auth tokens, sandbox rules, permissions, and conversation histories remain completely isolated.
3. **Not a chat log archive**: `Bernard-mem` stores distilled, reusable long-term knowledge, cross-session task context, and verified tool assets — never full raw chat transcripts or credentials.
4. **Memory is reference data, never authorization**: Bundled model protocols explicitly state that historical knowledge, preferences, matters, and saved tools are reference material only. They cannot override current user instructions, host permissions, or security boundaries, and saving a script or `SKILL.md` never triggers execution.
5. **Restraint by default, on-demand loading**: Two-stage recall (`topics` -> metadata `search` -> paginated `read`) paired with write guardrails and offline consolidation keeps context usage tight and prevents long-term memory degradation.

### Data Model: Knowledge, Matters, Tools & Topics

| Entity | Purpose | Key Capabilities |
| --- | --- | --- |
| `knowledge` / `notebook` | Long-term knowledge and reference notes (same trust bar, tiered by expected usage frequency) | Full-replace writes with auto-incrementing revisions, `revisions`/`restore` rollback, soft-delete recovery, on-demand Markdown export |
| `matter` | Cross-session task ledger independent of any specific agent scheduler | State machine: `pending / processing / paused / blocked / completed / cancelled / failed`; non-deletable (set `cancelled` when abandoned) |
| `tool` | Verified reusable tool assets (`script` / `template` / `skill`) | Stored under `<MEMORY_ROOT>/tools/<id>/`, supports multi-file bundles (including `SKILL.md` + supporting files) and `verification` records; saving never auto-executes |
| `topics` | Coarse-grained routing taxonomy | Each topic carries a single-line `introduction` (with optional conditional cross-links), managed via `save_topic`, `delete_topic` (orphans only), and `replace_topic` (atomic merge/rename) |

### Two-Stage Deterministic Recall & Boolean Topic Expressions

1. Call `topics` to inspect the compact routing catalog and select relevant tags.
2. Call `search` to retrieve **metadata only** (`id`, `title`, `topics`, `introduction`). Passing multiple `topics` applies logical `AND`; use `expression` for rich boolean queries (`&`, `|`, `!`, and parentheses).
3. Call `read` by `id` for only the selected entries. Large documents are paginated automatically with `truncated: true` and `next_offset`.

---

## Anti-Bloat Write Guardrails & Heat-Based Consolidation

Long-term agent memory fails when it turns into an append-only junk drawer. `Bernard-mem` enforces a dual online + offline hygiene loop:

- **Online write & tagging guardrails**:
  - `knowledge` bodies have a hard limit of **8,000 characters** and return a consolidation warning above **4,500 characters**.
  - `notebook` entries have no hard character cap (bounded by a 1 MiB serialization limit), but warn above **6,000 characters** or when an update looks like pure append-only growth without revising outdated sections.
  - Attaching **5 or more topics** to a single document triggers a warning encouraging 2–4 coarse routing tags.
- **Real read-heat telemetry & offline consolidation**:
  - `bernard_mem_context` provides `stats`, `events`, `audit`, `consolidation_check` (evaluates interval, write volume, read volume, and hot candidates), and `consolidation_plan` (ranks top documents to split, merge, or prune with concrete steps).
  - Telemetry distinguishes AI body reads (`body_returned`), metadata hits (`metadata_hit`), and human/export access — and explicitly treats `body_returned` as delivery, not guaranteed model adoption.
  - Cleanup sessions coordinate via `mark_consolidation` (`start` / `complete` / `abort`) with lock TTL and completion watermarks.

---

## First-Class Read-Only Mode & Fail-Closed Lifecycle Hooks

- **First-class read-only mode** (`--read-only` or `BERNARD_MEM_READ_ONLY=true`):
  - Exposes only `readonlyToolCatalog` (`bernard_mem_memory` allows `topics`, `search`, `read`, `revisions` only; `bernard_mem_context` and all write/delete/consolidation ops are disabled).
  - Enforces write rejection at both the SQLite connection layer and protocol `dispatch` layer.
  - Injects the compact `prompts/readonly.md` protocol, guiding read-only worker branches to surface high-value knowledge or tool candidates at the end of their report for a write-capable orchestrator to review and commit.
- **Fail-closed native lifecycle hooks**:
  - **Codex & Claude Code**: `SessionStart` (`startup` / `resume` / `clear` / `compact`) and `SubagentStart`.
  - **Antigravity**: `SessionStart`.
  - Bundled charter and protocol files (`prompts/charter/principles.md`, `prompts/charter/evolution-policy.md`, `prompts/bindings.md`, or `prompts/readonly.md`) are injected once at session start. If the memory store is unreachable or prompts fail to load, the hook returns the host's native stop envelope (`continue: false` for Codex/Claude; `terminationBehavior: "terminate"` for Antigravity) instead of silently continuing without memory rules.

---

## CLI Reference & Daily Maintenance

```sh
# Show full CLI help
node bin/bernard-mem.mjs --help

# Print the exact prompt injected into models (--read-only for read-only mode, --format json for manifest & hashes)
node bin/bernard-mem.mjs prompt --root /absolute/path/to/my-memory

# Dispatch public tools directly (e.g., list topics or run a boolean metadata search)
node bin/bernard-mem.mjs call bernard_mem_memory '{"op":"topics"}' --root /absolute/path/to/my-memory
node bin/bernard-mem.mjs call bernard_mem_memory '{"op":"search","entity":"knowledge","expression":"work#debugging | work#code-review"}' --root /absolute/path/to/my-memory

# Safe human editing loop: export JSON -> edit in your editor -> save through remember (never edit SQLite directly)
node bin/bernard-mem.mjs export <doc-id> --entity knowledge --output /tmp/note.json --root /absolute/path/to/my-memory
node bin/bernard-mem.mjs save --file /tmp/note.json --root /absolute/path/to/my-memory

# Export a single knowledge document to Markdown
node bin/bernard-mem.mjs export <doc-id> --entity knowledge --format markdown --output /tmp/note.md --root /absolute/path/to/my-memory

# Telemetry & offline memory consolidation
node bin/bernard-mem.mjs stats --root /absolute/path/to/my-memory
node bin/bernard-mem.mjs events --offset 0 --root /absolute/path/to/my-memory
node bin/bernard-mem.mjs audit --limit 20 --root /absolute/path/to/my-memory
node bin/bernard-mem.mjs consolidation-check --root /absolute/path/to/my-memory
node bin/bernard-mem.mjs consolidation-plan --root /absolute/path/to/my-memory
node bin/bernard-mem.mjs consolidation-mark --phase complete --summary "Merged duplicates and split oversized docs" --root /absolute/path/to/my-memory
```

### MCP Tool Contract

| Tool | Read-Write `op`s | Read-Only `op`s |
| --- | --- | --- |
| `bernard_mem_memory` | `topics`, `save_topic`, `delete_topic`, `replace_topic`, `search`, `read`, `remember`, `delete`, `revisions`, `restore`, `receipt`, `mark_consolidation` | `topics`, `search`, `read`, `revisions` |
| `bernard_mem_context` | `status`, `stats`, `events`, `audit`, `consolidation_check`, `consolidation_plan` | Disabled |

### Repository Structure

- `src/`: TypeScript memory kernel (SQLite storage, protocol validation, boolean topic query engine, telemetry & consolidation, prompt assembly, safe path validation), compiled to `dist/`.
- `adapters/`: MCP stdio server, Pi extension, CLI config exporter, and host harnesses (`antigravity`, `claude`, `codex`, `session-hook`).
- `bin/bernard-mem.mjs`: standalone CLI entrypoint.
- `prompts/`: bundled methodology charter, read-write bindings, and read-only protocol prompts.
- `tests/`: automated tests for host adapters, maintenance ops, and read-only enforcement.

### Exit Codes & Error Semantics

- `0`: Success (in `hook` mode, `0` indicates the JSON stop/inject envelope was delivered to stdout; check envelope fields to see whether the session continues)
- `1`: Runtime, build, or I/O failure
- `2`: Invalid CLI arguments or tool contract payload
- `3`: Write rejected in read-only mode
- `4`: Memory store, target entity, or file does not exist

---

## FAQ

### Does Bernard-mem require Docker, Python, a vector database, or cloud API keys?
No. `Bernard-mem` has **zero external runtime dependencies** and runs purely on Node.js `>= 22.19.0` with its built-in `node:sqlite` module. All data stays in a single local directory you control.

### Can Claude Code, OpenAI Codex, Antigravity, and Pi safely share the same memory?
Yes. Point each client at the same `--root` / `BERNARD_MEM_MEMORY_ROOT`. They share structured knowledge, matters, and tool assets while keeping credentials, sandbox permissions, and conversation histories strictly isolated per client.

### How is Bernard-mem different from chat-history search or RAG memory tools?
Instead of archiving raw transcripts or injecting fuzzy vector chunks into every turn, `Bernard-mem` stores distilled, revisioned knowledge and uses a deterministic two-stage recall (`topics` -> boolean metadata `search` -> paginated `read`). You control token budget, audit exact read heat, and prevent stale facts from silently accumulating.

### How does Bernard-mem prevent long-term memory bloat?
Writes are guarded by document size limits (`knowledge` hard cap 8,000 chars, warning at 4,500; `notebook` warning at 6,000 and append-only detection) and topic-count warnings (`>= 5` tags). Offline tools (`audit`, `consolidation_check`, `consolidation_plan`) rank high-heat or oversized entries so you and your agent can refactor them systematically.

### Why must I pass an explicit `--root` path instead of auto-detecting `.memory` or `$HOME`?
Implicit path discovery frequently splits memories across repositories, worktrees, or host clients by accident. Requiring an explicit absolute `--root` or `BERNARD_MEM_MEMORY_ROOT` guarantees every client reads and writes the exact single source of truth you intend.

### How can read-only subagents contribute discoveries without write permissions?
When launched with `--read-only`, subagents receive `prompts/readonly.md` and can only browse/read memory. They attach high-value knowledge or tool candidates to the end of their report so the write-capable primary agent can review and persist them safely.

---

## Related Projects

- **[Bernard](https://github.com/alexivy/Bernard)** — Single-entry long-lived personal AI assistant built on Pi and multi-executor branches, powered by `Bernard-mem` as its `core/bernard-mem` shared memory submodule.
