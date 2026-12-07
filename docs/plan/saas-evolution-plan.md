# Omnipost 极简内容中台与 SaaS 演进规划

> 文档日期：2026-12-05
> 定位：以「人设 Soul + 项目脚本 + 视频多版本 + 标准化发布」为核心的极简创作者内容中台；当下本地免登录单人即用，架构原生支持未来平滑演进为多用户 SaaS。

## 1. 产品定位与边界（先定“不做清单”）

参考 `ruyi` 的人设（`persona`）与多版本成片（`content_asset` + `ContentVideoCard`）结构，但严格保持**极简**，避免沦为重型 MCN/电商系统。

### Omnipost 只做四件事

1. **人设与品味（Persona & Soul）**：沉淀创作者的灵魂与表达一致性，让 AI 跨主题（《人体的河流》、《金刚经》、《易经》等）创作时始终保持同一个账号的调调与品味。
2. **项目与脚本管理（Project → Episode → Script Versions）**：以系列/项目为维度管理分节脚本，支持本地 AI（Workbuddy、Codex、Claude 等）通过 MCP 直接批量同步与迭代版本，也支持在 Web 端阅读和微调。
3. **视频多版本展示与管理（Video Versions）**：同一分集支持保存与预览多个成片版本（如初剪、重配音版、终版），可直观切换对比，并选定某一版本用于发布。
4. **标准化发布调度（Publish & Schedule）**：AI 通过 MCP 或人在 Web 端提交发布/定时任务；底层统一抽象为「浏览器插件执行」与「平台 API 直发」双通道。

### 明确不做（Non-Goals）

- 不内置大模型对话、生图、生视频引擎（创作仍由外部 AI 工具和本地剪辑流完成，通过 MCP 同步结果到 Omnipost）。
- 不做 `ruyi` 中的经营单元（operating_unit）、配角体系（cast）、选品带货、爆款广场、参考片拆解、复杂审批流。
- 当下不做用户登录、多团队权限与计费体系（仅在数据模型和中间件层预留多租户扩展位）。

## 2. 总体架构

```
                   ┌───────────────────────────────────────────┐
                   │   外部 AI 客户端 (Workbuddy / Codex 等)    │
                   │        通过标准 MCP (HTTP / stdio)         │
                   └─────────────────────┬─────────────────────┘
                                         │
┌────────────────────┐                   ▼
│   Omnipost Web     │◄────► ┌───────────────────────────────┐
│ (人设/项目/脚本/   │ HTTP  │    Omnipost Core Server       │
│  多版本视频/发布)  │       │  REST API + MCP Server (/mcp) │
└────────────────────┘       │  Auth中间件 + 业务服务 + 存储  │
                             └──────┬─────────────────┬──────┘
                                    │                 │
                       通道 A（现有）│                 │ 通道 B（演进）
                         WebSocket  ▼                 ▼ HTTPS OAuth/API
                       ┌───────────────────┐   ┌───────────────────┐
                       │  Chrome 扩展      │   │  平台官方 API     │
                       │ (纯浏览器执行器)   │   │ (YouTube / X /    │
                       │ 填表/传片/定时/   │   │  TikTok / 公众号) │
                       │ 换源/回执         │   │  直接发布，免控浏览器│
                       └───────────────────┘   └───────────────────┘
```

### 三个关键架构原则

1. **Web 控制台接管管理界面，Chrome 扩展退回纯执行器**：
   - 现在的 `extension/workbench.js` 承担了预览、管理、状态查看等大量 UI；改造后这些能力迁移到独立的 **Omnipost Web**（本地端口 4318，未来直接部署为公网 SaaS 域名）。
   - Chrome 扩展只负责两件事：连上 Omnipost 服务端领取浏览器任务（打开投稿页、分片上传、填入文案/封面/定时、回传回执），以及保留当前发布页的侧栏辅助填充（`panel.js`）。
2. **当下无登录，但所有数据天然带租户隔离字段**：
   - 当下本地模式自动注入固定上下文 `{ userId: "local-default", personaId: "default" }`，无需登录、无需配对令牌。
   - 未来上线 SaaS 时，打开登录与个人访问令牌鉴权中间件即可切换为多用户、多人设，**数据表和业务接口零重构**。
3. **发布通道统一抽象**：
   - AI（MCP）和 Web 端只关心“把某分集的指定视频版本发到某平台（或定时）”，不关心底层是 `browser_extension` 还是 `direct_api`。
   - 哪个平台具备官方直发 API，就平滑切换该平台的执行器为 `direct_api`，省去操控浏览器的不稳定成本。

## 3. 核心数据模型（极简 6 张核心表 + 2 张 SaaS 预留表）

本地阶段使用 **SQLite**（单文件 `.local/omnipost.db`，零运维依赖），表结构按标准 SQL 设计，未来上线 SaaS 可无缝迁至 **PostgreSQL**。

### 3.1 身份与租户层（当下默认单行，未来直接启用多用户）

| 表名 | 核心字段 | 当下（Phase 1） | 未来 SaaS（Phase 3） |
| --- | --- | --- | --- |
| `users` | `id`, `email`, `name`, `credential_digest`, `created_at` | 内置 1 条 `local-default` | 注册登录、Session / OAuth |
| `api_tokens` | `id`, `user_id`, `name`, `prefix`, `digest`, `revoked_at`, `last_used_at` | 暂不启用（本地免令牌） | 借鉴 `ruyi`，每个用户在 Web 生成个人 MCP 令牌，库里只存哈希摘要 |

### 3.2 业务核心层（6 张表）

#### 1) `personas`（人设 / 品味与 Soul）

一个用户未来可创建多个人设；当下默认 1 个。字段刻意精简，重在表达「想做什么」和「品味一致性」：

- `id` (PK), `user_id` (FK → `users.id`)
- `name`：人设名称（如账号名/主理人名）
- `tagline`：一句话定位（做这个内容想干什么）
- `soul_markdown`：核心灵魂文档（Markdown，包含：表达语调、审美品味、核心观点/视角、禁忌红线；AI 写任何主题前直接读取这份文档保持一致性）
- `avatar_url`（可选）
- `is_default` (boolean), `created_at`, `updated_at`

#### 2) `projects`（主题 / 系列项目）

挂在 `persona` 下，如《人体的河流》、《金刚经：破幻见真》、《易经》：

- `id` (PK), `user_id`, `persona_id` (FK → `personas.id`)
- `slug`（同一人设下唯一，方便 AI/MCP 用可读标识如 `body-river`、`diamond-sutra` 定位）
- `title`：项目名称
- `description`：系列简介/主旨
- `status`：`active` | `archived`
- `sort_order`, `created_at`, `updated_at`

#### 3) `episodes`（分集 / 分节）

一个项目拆出来的每一集/每一节（例如 EP01–EP07）：

- `id` (PK), `user_id`, `project_id` (FK → `projects.id`)
- `episode_no`：节号/集号（如 `1`, `2`, `3`）
- `title`：本节标题
- `summary`：一句话大纲
- `status`：`scripting`（写稿中） | `producing`（制作中） | `ready`（待发布） | `published`（已发布）
- `active_script_version_id`：当前选用的脚本版本
- `active_video_version_id`：当前选用的视频版本
- `platform_overrides` (JSON)：逐平台微调文案（标题、简介、标签、合集、分区），直接兼容现有 `omnipost` 规则
- `created_at`, `updated_at`

#### 4) `script_versions`（脚本多版本）

参考 `ruyi` 的 `script_draft` 版本链思路，去掉复杂分镜字段，回归纯文本/Markdown：

- `id` (PK), `user_id`, `episode_id` (FK → `episodes.id`)
- `version_no`：`1, 2, 3...`（`UNIQUE(episode_id, version_no)`）
- `content_markdown`：完整脚本文本（口播稿/文章正文）
- `change_note`：本版改动说明（如「压缩开头 15 秒」「多音字校对」）
- `source`：`user`（Web 编辑） | `mcp`（AI 同步）
- `created_at`

#### 5) `video_versions`（视频多版本与封面）

参考 `ruyi` 的 `content_asset` 多版本存储，支持同一分集沉淀多个版本并在界面中直接切换播放：

- `id` (PK), `user_id`, `episode_id` (FK → `episodes.id`)
- `version_no`：`1, 2, 3...`（`UNIQUE(episode_id, version_no)`）
- `label`：版本标签（如「初剪 v1」「重配音版」「4K 终版」）
- `storage_driver`：`local_fs`（当下） | `oss` / `s3`（未来 SaaS）
- `storage_key`：本地绝对路径或对象存储 Key
- `content_hash`：文件 SHA-256（去重与校验）
- `byte_size`, `duration_seconds`, `mime_type`
- `cover_landscape_key`, `cover_portrait_key`：横/竖封面路径或 Key
- `note`：版本备注
- `created_at`

#### 6) `assets`（轻量 Brand Kit 资产清单）

不做重型 DAM；本地阶段只存索引指针与给 AI 看的使用说明，不搬运大文件；未来 SaaS 化无缝升级为云端 Brand Kit：

- `id` (PK), `user_id`
- `scope`：`persona`（账号级通用：音色、固定片头/片尾、“叮”音效、水印） | `project`（系列专属：3D 人体 `.glb` 模型、系列专属素材）
- `scope_id`：对应 `persona.id` 或 `project.id`
- `kind`：`model_3d` | `sfx` | `intro` | `outro` | `voice` | `reference_video` | `image` | `other`
- `name`：可读名称（如 `人体经络3D模型`、`观点切换-叮`、`固定片头`）
- `usage_note`：给 AI 看的触发/复用规则（例如“每次切换核心观点时在 0.2s 处叠加”“本系列器官镜头必须加载此模型”）
- `storage_driver`：`local_fs`（当下） | `oss` / `s3`（未来 SaaS）
- `storage_key`：本地绝对路径或对象存储 Key
- `content_hash`, `byte_size`, `mime_type`, `created_at`, `updated_at`

#### 7) `publish_jobs`（发布与定时任务）

向下兼容当前 `omnipost` 的多平台草稿、原生定时、换源与已发布核对：

- `id` (PK), `user_id`, `episode_id` (FK, 可空以兼容独立快发任务), `video_version_id` (FK, 可空)
- `platform`：`xiaohongshu` | `douyin` | `channels` | `bilibili` | `youtube` | `x` | `wechat` | `tiktok` | `instagram`
- `channel`：`browser_extension` | `direct_api`
- `mode`：`draft` | `stage` | `schedule` | `publish`
- `schedule_at`（可选 ISO 时间）
- `state`：`queued` | `running` | `ready` | `draft_ready` | `schedule_ready` | `scheduled` | `published` | `needs_attention` | `failed`
- `receipt` (JSON)：平台草稿 URL、作品 ID、回执证据、报错信息
- `created_at`, `updated_at`

## 4. MCP 工具接口设计（供 Workbuddy / Codex / Claude 调用）

延续当前已落地的标准 MCP 端点（Streamable HTTP `/mcp` + stdio `omnipost mcp`），按业务维度分为四组：

| 分组 | MCP Tool | 用途 |
| --- | --- | --- |
| **人设与品味** | `omnipost_get_persona` | 读取当前人设、`soul_markdown` 及账号级 Brand Kit 资产清单 |
| | `omnipost_update_persona` | 更新人设简介或灵魂文档 |
| **项目与模板** | `omnipost_list_projects` | 查看当前人设下的所有系列项目 |
| | `omnipost_upsert_project` | 创建或更新项目、风格配方（`style_recipe`）与标杆样片（`template_episode_id`） |
| | `omnipost_get_project_context` | **一站式上下文**：一次返回人设 Soul + 项目配方/标杆样片 + 账号与项目资产清单（含 `usage_note` 与路径）+ 历史分节 |
| | `omnipost_sync_episodes` | 批量创建/更新项目下的分节结构（支持一次性同步分拆好的多节） |
| **Brand Kit 资产** | `omnipost_upsert_asset` | 为人设或项目登记/更新硬资产指针（3D 模型 `.glb`、音效、固定片头/片尾、音色等）与用途说明 |
| | `omnipost_delete_asset` | 删除资产索引记录（保留本地源文件） |
| **脚本与视频版本** | `omnipost_save_script` | 为指定分节写入新版本脚本（自动递增 `v1/v2/...` 并设为当前版本） |
| | `omnipost_register_video_version` | 为指定分节登记一个新版本视频与横竖封面（自动算 SHA-256、递增版本号） |
| | `omnipost_get_episode` | 读取分节详情：当前脚本、历史脚本版本列表、所有视频版本与各平台发布状态 |
| **发布与控制** | `omnipost_publish` | 将指定分集（默认用 `active_video_version`）推送到目标平台（草稿/交接/定时/API 直发） |
| | `omnipost_get_publish_status` | 查询发布/定时任务状态与平台回执 |
| | `omnipost_retry_publish` | 对失败平台单独重试 |
| | `omnipost_health` | 检查服务状态、浏览器扩展在线状态及各平台直发 API 可用性 |

> 现有 `omnipost_draft_article`、`omnipost_video`、`omnipost_replace_video` 等工具保持兼容，不破坏已有脚本与工作流。

## 5. Web 控制台页面规划（极简 3 个主视图）

借鉴 `ruyi` 的视觉呈现（尤其是 `ContentVideoCard` 的紧凑视频卡片与状态标签），但全站只保留 **3 个核心页面**，不堆砌复杂菜单：

1. **人设页（Persona & Soul）**
   - 顶部预留「人设切换器」位置（当下仅展示当前 1 个人设，未来多个人设可直接下拉切换）。
   - 展示与编辑：名称、一句话定位、`Soul（品味与写作原则）` Markdown 编辑器。
   - 右侧/底部预留「接入配置」卡片（当下展示本地 MCP 端点路径 `/mcp`；未来 SaaS 展示个人 MCP 令牌生成与吊销）。

2. **项目与脚本工作台（Projects → Episodes）**
   - 左侧：项目列表（如《人体的河流》、《金刚经》）+ 本项目下的分节目录（EP01、EP02…，显示每节的脚本状态、视频版本数、已发平台数）。
   - 主区域（单节详情，两个 Tab 或左右分栏）：
     - **脚本区**：查看/编辑当前 Markdown 脚本，顶部下拉切换历史脚本版本（`v1 / v2 / v3`）并显示 `change_note` 与来源（`MCP` / `人工`）。
     - **视频多版本区**：参考 `ruyi` 的卡片网格展示该分节的所有视频版本（支持鼠标悬停静音预览、点开播放、切换横竖封面、标记「设为发布版本」），清晰标注 `v1`、`v2`、时长、文件大小和备注。

3. **发布视图（分节内直发 + 全局发布队列）**
   - 在分节详情底部直接勾选目标平台、调整单平台文案/定时时间、点击「推送草稿 / 定时 / API 直发」。
   - 每个平台行清晰显示通道标识（`插件` 或 `API`）与实时状态（待填充 / 草稿已存 / 定时已提交 / 已发布）。

## 6. 分阶段实施路线图

坚持「每一阶段都独立可用、可验证、不过度设计」：

### Phase 1：数据中台化 + Web 极简控制台（当下核心，免登录单人设）

- **存储升级**：引入轻量 SQLite（`.local/omnipost.db`），落地 `users`、`personas`、`projects`、`episodes`、`script_versions`、`video_versions`、`publish_jobs` 7 张表；启动时自动初始化默认用户和 1 个默认人设。
- **MCP 扩展**：在 `bridge/mcp.mjs` 新增人设、项目、分节、脚本版本、视频多版本、基于分节发布的 MCP Tools，让 Workbuddy / Codex 可直接同步整个系列的脚本与视频。
- **Web 极简端**：在本地服务托管精简 Web 控制台，实现人设 Soul 编辑、项目/分节脚本查看、视频多版本卡片预览与一键发布。
- **扩展瘦身**：Chrome 扩展保留核心执行器（`background.js` + `runner.js` + `panel.js`），点击扩展图标可直接跳转到 Omnipost Web 控制台。

### Phase 2：平台官方 API 直发通道（减少对浏览器插件的依赖）

- 抽象统一的 `PublishDriver` 接口（`browser_extension` vs `direct_api`）。
- 优先接入官方开放且稳定的 API 通道（建议顺序：**YouTube Data API** → **X API** → **TikTok Content Posting API** → **微信公众号草稿箱 API**）。
- 小红书、抖音、视频号、B 站等无开放个人直发 API 的平台继续走 Chrome 扩展通道，做到“能 API 直发就直发，不能直发无缝回退浏览器插件”。

### Phase 3：多用户 SaaS 化上线（需要对外开放时再启动）

- **账号与多租户**：启用 `users` 注册登录（邮箱/OAuth）+ Session，开放「创建/切换多个人设」入口。
- **SaaS MCP 鉴权**：启用 `api_tokens` 表，每个用户在 Web 后台签发个人 MCP 令牌（仅存哈希摘要），复用 `bridge/server.mjs` 已预留的 Bearer 鉴权中间件。
- **云端存储与部署**：`StorageProvider` 从 `local_fs` 切换到 OSS/S3（预签名上传与播放），数据库从 SQLite 切换到 PostgreSQL；本地用户如果仍需用浏览器插件发小红书/抖音，扩展只需登录 SaaS 账号即可连上云端任务队列。

## 7. 关键技术选型建议（保持轻量化）

| 模块 | Phase 1（本地极简） | Phase 3（线上 SaaS） | 平滑演进方式 |
| --- | --- | --- | --- |
| 后端运行 | 现有 Node.js 22+ HTTP/WS 服务 | 同代码容器化部署 | 保持无状态 API + 独立 `service` 层 |
| 数据库 | SQLite（Node 内置 `node:sqlite`） | PostgreSQL | 封装极薄 Repository 层，SQL 保持标准 |
| 文件存储 | 本机路径（`local_fs`） | 阿里云 OSS / S3 | 抽象 `StorageProvider`（`put/getStream/signUrl`） |
| 前端 Web | Vite + 轻量前端（复用现有 Tailwind CSS v4） | 同前端静态托管 | 纯前后端分离，调用 REST API |
| MCP 协议 | 已有自研零依赖 JSON-RPC 2.0 (`/mcp` + stdio) | 同协议 + Bearer `api_tokens` | 已预留 `authRequired` 开关 |
