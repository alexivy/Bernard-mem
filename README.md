# Bernard-mem (`@bernard/mem`)

独立、本地优先、跨 AI 客户端共享的长期记忆内核、CLI、MCP 服务与原生宿主适配包。

`Bernard-mem` 基于 Node.js `>= 22.19` 内置 `node:sqlite` 构建，**零运行时外部依赖**。它既作为 Bernard 的共享记忆子模块（`core/bernard-mem`），也可以独立安装并同时接入 **Pi**、**Codex**、**Claude Code**、**Antigravity（桌面 / IDE / CLI）** 或任意标准 MCP 客户端，让多个 AI 工具围绕同一份显式指定的本地记忆库协作，同时保持各自的认证、权限与会话完全隔离。

---

## 一、整体设计

### 1. 设计原则

- **显式单一真源**：所有记忆以单一 SQLite 数据库（`<MEMORY_ROOT>/memory.sqlite`）为唯一真源；记忆根必须通过 `--root` 或 `BERNARD_MEM_MEMORY_ROOT` 显式给出绝对路径，**绝不从客户端类型、当前工作目录或 `HOME` 自动推断**。
- **跨端共享记忆，不共享边界**：不同 AI 客户端指向同一个 `MEMORY_ROOT` 即可共享知识、事项记忆与工具资产，但各自的登录凭据、沙箱权限、对话历史和私有配置互不影响。
- **不替代聊天归档**：`Bernard-mem` 专注沉淀可复用的长期知识、事项上下文和工具资产，不承担完整聊天原文归档或全文检索；来源记录只保存摘要/引用，不写入聊天正文或凭据。
- **记忆是参考资料，不是当前授权**：注入给模型的协议明确约束——历史知识、偏好、工具与过往记录仅作参考，不能覆盖当前用户指令、宿主权限与安全边界；保存脚本或 Skill 也不等于自动执行。
- **默认克制、按需加载**：通过“Topic 目录 → 元数据检索 → 按 ID 分页读正文”的两段式召回控制上下文开销，并内置正文体积守门与离线整理工具，防止记忆库随时间膨胀退化。

### 2. 架构总览

```text
+-------------------------------------------------------------------------+
| AI Clients & Hosts                                                      |
|  Pi (@bernard/mem/pi) | Codex (MCP+Hooks) | Claude Code (MCP+Hooks)     |
|  Antigravity (Native Plugin) | Generic MCP Client | Bernard main/branch |
+------------------------------------+------------------------------------+
                                     |
                   CLI / MCP stdio / Native Hooks / ESM API
                                     v
+-------------------------------------------------------------------------+
| Adapter Layer (bin/bernard-mem.mjs, adapters/)                          |
|  - mcp.mjs: newline-delimited MCP stdio server (read-write / read-only) |
|  - hooks.mjs + harnesses/*: SessionStart / SubagentStart fail-closed    |
|  - config.mjs: export TOML / JSON / Antigravity plugin bundle           |
|  - pi.mjs: native Pi extension registration                             |
+------------------------------------+------------------------------------+
                                     |
                                     v
+-------------------------------------------------------------------------+
| Memory Kernel (src/ -> dist/)                                           |
|  - protocol.ts: toolCatalog / readonlyToolCatalog / dispatch / validate |
|  - memory.ts / matters.ts / assets.ts: SQLite CRUD, revisions, guards   |
|  - query.ts: Topic boolean expression engine (& | ! ())                 |
|  - observation.ts: AI read/write telemetry, audit & consolidation plan  |
|  - prompts.ts + prompts/: charter, bindings, read-only protocol         |
+------------------------------------+------------------------------------+
                                     |
                                     v
+-------------------------------------------------------------------------+
| Explicit Memory Root (<BERNARD_MEM_MEMORY_ROOT>)                        |
|  - memory.sqlite   (knowledge, revisions, matters, topics, observations)|
|  - tools/<id>/     (versioned reusable scripts, templates, skills)      |
+-------------------------------------------------------------------------+
```

### 3. 数据模型与检索机制

`Bernard-mem` 管理三类核心实体与一套 Topic 路由体系：

| 实体 | 用途 | 关键特性 |
| --- | --- | --- |
| `knowledge` / `notebook` | 长期知识与参考笔记（两者可信度相同，按预计使用频率分层） | 全量覆盖写入、自动递增修订号、支持 `revisions`/`restore` 回滚与软删恢复、支持按需导出 Markdown |
| `matter` | 跨会话事项记忆（独立于任何 Agent 调度器的任务账本） | 状态机 `pending / processing / paused / blocked / completed / cancelled / failed`；不支持删除，放弃时置 `cancelled` |
| `tool` | 经验证的可复用工具资产（`script` / `template` / `skill`） | 实际文件落在 `<MEMORY_ROOT>/tools/<id>/`，支持多文件（含 `SKILL.md` 及附属文件）与 `verification` 记录；保存不自动执行 |
| `topics` | 粗粒度路由标签目录 | 每条标签带单行 `introduction`（可附条件关联提示 `关联：条件→topic`），支持 `save_topic`、`delete_topic`（仅孤儿标签）、`replace_topic`（原子合并/重命名） |

**两段式检索与布尔过滤**：
1. 先调用 `topics` 浏览标签简介，确定相关领域；
2. 用 `search` 只查元数据（`id`、`title`、`topics`、`introduction`），多 `topics` 默认 AND，复杂过滤使用 `expression`（支持 `&`、`|`、`!` 与括号）；
3. 选定条目后按 `id` 调用 `read` 获取正文；超长内容分页返回并在截断时给出 `truncated: true` 与 `next_offset` 提示。

### 4. 在线守门与离线整理

为避免知识库退化成“只增不减的流水账”，内核提供在线提醒与离线整理双闭环：

- **写入体积与标签守门**：
  - `knowledge` 正文硬上限 **8,000 字符**，超过 **4,500 字符** 返回整理提醒；
  - `notebook` 不设字符硬上限（受 1 MiB 序列化上限约束），超过 **6,000 字符** 或检测到疑似“仅末尾追加而不修订旧段”时返回提醒；
  - 单篇文档挂载 **≥ 5 个 Topic** 时提醒收紧为 2–4 个核心粗路由标签。
- **基于真实热度的观测与离线整理**：
  - `bernard_mem_context` 提供 `stats`、`events`、`audit`、`consolidation_check`（按间隔/写入量/读取量/热门候选判断是否需要整理）、`consolidation_plan`（输出优先待整理条目与具体操作步骤）；
  - 统计口径严格区分 AI 正文返回（`body_returned`）、元数据命中（`metadata_hit`）与人工读写/导出，且明确不将 `body_returned` 等同于“模型已采纳”；
  - 整理前后通过 `mark_consolidation`（`start` / `complete` / `abort`）记录整理锁与完成水位线。

### 5. 一等只读模式与 Fail-Closed Hook

- **一等只读模式**：通过 `--read-only` 或 `BERNARD_MEM_READ_ONLY=true` 启动时：
  - 仅暴露 `readonlyToolCatalog`（`bernard_mem_memory` 仅允许 `topics`、`search`、`read`、`revisions`，关闭 `bernard_mem_context` 与全部写/删/整理操作）；
  - SQLite 连接与 `dispatch` 双层拦截写请求；
  - 注入轻量的 `prompts/readonly.md`，引导只读工作分支将高价值新知识或工具候选附在汇报末尾，交由具备写权的主控 Agent 统一审阅入库。
- **原生生命周期 Hook（Fail-Closed）**：
  - Codex / Claude Code 支持 `SessionStart`（`startup` / `resume` / `clear` / `compact`）与 `SubagentStart`；Antigravity 支持 `SessionStart`；
  - 随包方法论提示词（`prompts/charter/principles.md`、`prompts/charter/evolution-policy.md`、`prompts/bindings.md` 或 `prompts/readonly.md`）在会话启动时一次性注入；若记忆库不可达或基础提示加载失败，Hook 返回宿主原生终止信封（Codex/Claude 为 `continue: false`，Antigravity 为 `terminationBehavior: "terminate"`），不静默绕过。

### 6. 目录结构

- `src/`：TypeScript 核心源码（存储、协议校验、Topic 表达式引擎、观测与整理、提示词装配、安全路径校验），编译至 `dist/`。
- `adapters/`：MCP stdio 服务、Pi 扩展、CLI 配置导出与各宿主 Harness（`antigravity`、`claude`、`codex`、`session-hook`）。
- `bin/bernard-mem.mjs`：独立 CLI 入口。
- `prompts/`：随包方法论章程、读写协议与只读协议文档。
- `tests/`：各宿主适配器、维护操作与只读模式自动化测试。

---

## 二、部署与使用方法

### 1. 环境要求与安装构建

- **Node.js**：`>= 22.19.0`（需内置 `node:sqlite`）
- **npm**：安装开发依赖（仅 `typescript` 与 `@types/node`，无运行时依赖）

```sh
npm install
npm run build
npm run check
npm test
```

> 作为 `Bernard` 子模块使用时，根目录 `./install.sh` 会自动执行 `build:memory`，无需单独手动编译。

### 2. 初始化共享记忆库与自检

选择一个**固定、绝对路径**作为共享记忆目录（不要放在源码仓库内）：

```sh
# 显式初始化记忆库（仅 init 会创建新库；其余读写命令默认要求库已存在）
node bin/bernard-mem.mjs init --root /absolute/path/to/my-memory

# 只读自检：验证随包提示词、SQLite 结构与工具目录（不写入观测事件）
node bin/bernard-mem.mjs doctor --root /absolute/path/to/my-memory
```

也可以通过环境变量代替 `--root`：

```sh
export BERNARD_MEM_MEMORY_ROOT=/absolute/path/to/my-memory
node bin/bernard-mem.mjs doctor
```

### 3. 接入各类 AI 客户端

`config` 命令只将配置模板或插件目录导出到你显式指定的 `--output` 路径，**绝不自动扫描或改写用户的全局配置与 Hook 信任设置**；导出后请按各客户端文档自行合并或安装。

#### Antigravity（桌面 / IDE / CLI）

导出原生插件目录（包含 `plugin.json`、`mcp_config.json`、`hooks.json`）：

```sh
node bin/bernard-mem.mjs config \
  --client antigravity \
  --root /absolute/path/to/my-memory \
  --output /absolute/path/to/antigravity-plugin/bernard-mem
```

然后将该插件目录放入 Antigravity 插件目录并在客户端启用即可同时生效 MCP 工具与 `SessionStart` 协议注入。

#### Codex

导出包含 MCP 与 Hooks（`SessionStart` / `SubagentStart`）的 TOML 配置片段：

```sh
node bin/bernard-mem.mjs config \
  --client codex \
  --section all \
  --root /absolute/path/to/my-memory \
  --output /tmp/codex-bernard-mem.toml
```

也可单独导出 `--section mcp` 或 `--section hooks`，按需合并到目标 `config.toml`。

#### Claude Code

Claude Code 的 MCP 配置与 Hooks 配置分属不同文件，请分别导出后合并：

```sh
# 导出 MCP 配置（合并到 .mcp.json 或 ~/.claude.json）
node bin/bernard-mem.mjs config \
  --client claude \
  --section mcp \
  --root /absolute/path/to/my-memory \
  --output /tmp/claude-mcp.json

# 导出 Hooks 配置（合并到 settings.json）
node bin/bernard-mem.mjs config \
  --client claude \
  --section hooks \
  --root /absolute/path/to/my-memory \
  --output /tmp/claude-hooks.json
```

#### 只读模式接入（用于执行分支或受限客户端）

在上述任意 `config` 或 `mcp` 命令中追加 `--read-only`：

```sh
# 以只读 MCP stdio 模式启动
node bin/bernard-mem.mjs mcp --root /absolute/path/to/my-memory --read-only --client worker

# 导出只读 Antigravity 插件或 Codex/Claude 配置
node bin/bernard-mem.mjs config --client codex --section all --root /absolute/path/to/my-memory --read-only --output /tmp/codex-ro.toml
```

#### Pi 与 Node.js 程序化接入

包导出以下子路径：

- `@bernard/mem`：核心 `MemoryStore`、`dispatch`、`toolCatalogForMode`、`assemblePrompt` 等；
- `@bernard/mem/query`：Topic 布尔表达式解析与匹配；
- `@bernard/mem/pi`：Pi 扩展适配层；
- `@bernard/mem/mcp`：MCP stdio 服务启动函数；
- `@bernard/mem/hooks` 与 `@bernard/mem/antigravity`：原生 Hook 与 Antigravity 插件构造器。

### 4. 日常 CLI 操作与维护

```sh
# 查看完整命令帮助
node bin/bernard-mem.mjs --help

# 查看注入给模型的完整提示词（加 --read-only 查看只读版，--format json 输出清单与哈希）
node bin/bernard-mem.mjs prompt --root /absolute/path/to/my-memory

# 直接调用工具（例如列出全部 Topic 或布尔查询知识元数据）
node bin/bernard-mem.mjs call bernard_mem_memory '{"op":"topics"}' --root /absolute/path/to/my-memory
node bin/bernard-mem.mjs call bernard_mem_memory '{"op":"search","entity":"knowledge","expression":"work#debugging | work#code-review"}' --root /absolute/path/to/my-memory

# 人工编辑闭环：导出 JSON -> 用自己的编辑器修改 -> 通过 remember 安全保存（不直接改 SQLite）
node bin/bernard-mem.mjs export <doc-id> --entity knowledge --output /tmp/note.json --root /absolute/path/to/my-memory
node bin/bernard-mem.mjs save --file /tmp/note.json --root /absolute/path/to/my-memory

# 将单篇知识显式导出为 Markdown
node bin/bernard-mem.mjs export <doc-id> --entity knowledge --format markdown --output /tmp/note.md --root /absolute/path/to/my-memory

# 观测与离线知识整理
node bin/bernard-mem.mjs stats --root /absolute/path/to/my-memory
node bin/bernard-mem.mjs events --offset 0 --root /absolute/path/to/my-memory
node bin/bernard-mem.mjs audit --limit 20 --root /absolute/path/to/my-memory
node bin/bernard-mem.mjs consolidation-check --root /absolute/path/to/my-memory
node bin/bernard-mem.mjs consolidation-plan --root /absolute/path/to/my-memory
node bin/bernard-mem.mjs consolidation-mark --phase complete --summary "合并重复条目并拆分超长文档" --root /absolute/path/to/my-memory
```

### 5. MCP 工具契约速查

| 工具 | 读写模式可用 `op` | 只读模式可用 `op` |
| --- | --- | --- |
| `bernard_mem_memory` | `topics`、`save_topic`、`delete_topic`、`replace_topic`、`search`、`read`、`remember`、`delete`、`revisions`、`restore`、`receipt`、`mark_consolidation` | `topics`、`search`、`read`、`revisions` |
| `bernard_mem_context` | `status`、`stats`、`events`、`audit`、`consolidation_check`、`consolidation_plan` | 不开放 |

---

## 退出码与错误语义

- `0`：成功（Hook 模式下 `0` 表示 JSON 信封已成功输出到 stdout，是否放行以信封字段为准）
- `1`：运行时 / 构建 / I/O 失败
- `2`：参数或工具契约无效
- `3`：只读模式拒绝写入
- `4`：记忆库、目标条目或文件不存在
