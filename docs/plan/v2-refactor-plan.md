# Omnipost V2 改造方案：层级重构 + 两阶段分镜 + PostgreSQL & 阿里云 OSS

> 文档日期：2026-12-06
> 目标：把 Omnipost 从本地 SQLite 原型直接升级为「生产级基础设施（Docker PostgreSQL + 阿里云 OSS）+ 清晰三层信息架构（人设 → 项目 Playbook → 单集口播/分镜/成片）」的极简内容中台，当下本地零登录即用，未来零重构上线 SaaS。

---

## 1. 信息架构与 UI 布局重构（彻底理顺三层边界）

把「系列 Playbook」从分集 Tab 中抽离，提升到**项目级**，让全站呈现严格的三层归属：

| 层级 | 界面入口 | 管什么（边界） | 归属内容 |
| --- | --- | --- | --- |
| **L0 全局人设** | 右上角人设胶囊 → 5-Tab 设置页 | 账号是谁（跨所有系列共用） | 基础与 Soul、规范与资料多文档（文章写作规范 / 脚本写作规范）、多渠道发布配置、账号级 Brand Kit、MCP 接入 |
| **L1 项目级** | 左侧选定项目 → 顶栏双视图切换：**`分集工作台`** / **`系列 Playbook 与资产`** | 这套系列长什么样（36 集只写一份） | 系列定位、画幅与视觉美术 Playbook、固定叙事结构、标杆样片指定、项目级 3D 模型与专属 Brand Kit |
| **L2 单集级** | 分集工作台右侧 4 个单集 Tab | 这一集具体怎么演与怎么发 | **`视频多版本`** · **`口播稿`** · **`分镜表`** · **`发布与定时`** |

### 关键界面变化
1. **项目顶栏增加双模式切换**：选中《人体的河流》或《金刚经》后，顶栏清晰显示 `[ 分集工作台 ]` 和 `[ 系列 Playbook 与资产 ]`，不再把系列配置藏在某一集的 Tab 里。
2. **分集下明确拆分「口播稿」与「分镜表」**：
   - **口播稿（Narration）**：纯口播正文 + 版本历史（v1/v2…），可直接喂给 TTS 与字幕对齐。
   - **分镜表（Storyboard）**：支持两阶段演进（见第 2 节），顶部显示阶段徽标（`粗分镜 · 未锁时间` / `精分镜 · 已对齐 132s`），支持 Markdown 表格渲染预览与源码编辑切换。
3. **视频多版本卡片支持直传 OSS 与流畅播放**：
   - 支持直接从浏览器选择本地 `.mp4` / 封面上传到阿里云 OSS，也支持 AI 通过 MCP 传本机路径自动上传；
   - 播放器直接加载 OSS 签名 URL，支持原生 Range 拖动与高速缓冲。

---

## 2. 两阶段分镜表设计（解决“配音前无法定精确秒数”）

不在 Omnipost 造重型时间轴 UI，而是让**同一份分镜表通过版本自然演进**：

1. **阶段一 · 粗分镜（`stage = 'rough'`，配音前）**：
   - 按**口播文本锚点（触发句/关键词）**写画面、灯光、背景、动效与音效意图，不强求精确秒数。
   - 改口播稿时，视觉意图基本不用重写。
2. **阶段二 · 精分镜（`stage = 'timed'`，配音对齐后）**：
   - `videos-cut` 生成 TTS 并完成强制对齐（`timeline.json`）后，AI 通过 MCP 自动把精确时间区间（如 `0.0s–26.4s`）与实测总时长回填，保存为新版本分镜表并标记 `timed`。
3. **返工迭代**：
   - 只调画面/灯光/动效：直接改分镜表，不动口播与配音，直接重渲 `v2`；
   - 改口播词：更新口播稿为新版本，AI 重新配音对齐并刷新分镜时间轴再出片。

---

## 3. 数据库升级：PostgreSQL + Docker

直接切换到生产级 **PostgreSQL 16**，本地与未来线上 SaaS 共用同一套 Schema 和驱动（`pg`）。

### 3.1 本地 Docker 编排（`docker-compose.yml`）
- 镜像：`postgres:16-alpine`
- 端口映射：`127.0.0.1:5439:5432`（避开本机可能已占用的 5432 端口）
- 数据卷：`omnipost_pgdata:/var/lib/postgresql/data`（重启容器不丢数据）
- 快捷脚本：`package.json` 增加 `npm run db:up` / `npm run db:down`

### 3.2 核心表结构（11 张标准 PG 表，全部带 `user_id` 租户隔离）
- 身份与 SaaS 预留：`users`、`api_tokens`
- 人设层：`personas`（含 `publish_config JSONB`）、`persona_docs`（文章/脚本规范等多文档）
- 项目与单集层：`projects`（含 `style_recipe`、`template_episode_id`）、`episodes`（新增 `active_storyboard_version_id`、`platform_overrides JSONB`）
- 内容多版本层：
  - `script_versions`（纯口播稿多版本）
  - `storyboard_versions`（**新增**：`version_no`, `stage` (`rough` | `timed`), `content_markdown`, `audio_duration_seconds`, `change_note`, `source`）
  - `video_versions`（多版本成片 + 横竖封面，`storage_driver` 支持 `oss` / `local_fs`）
- 资产与发布层：`assets`（Brand Kit，`oss` / `local_fs`）、`episode_publishes`

### 3.3 存量数据平滑迁移
- 提供幂等迁移脚本，将现有 `.local/omnipost.db` 中的 2 个项目、43 集、43 份纯口播稿、101 个视频版本、5 项资产无损导入 PostgreSQL；
- 同时从 `myskills` 提取 43 集现有的 `镜头展示方案 + 朗读语气 + 出处边界`，写入各集分镜表 `v1 (rough)`。

---

## 4. 对象存储升级：阿里云 OSS（复用 `taxin`）

复用 `/Users/frankqian/works/yi` 中现有的阿里云 OSS（Bucket：`taxin`，Region：`oss-cn-beijing`），凭据仅存于本地 `/Users/frankqian/works/omnipost/.env`（已加入 `.gitignore`，绝不写入代码或文档）。

### 4.1 路径隔离规范（避免与 `yi` 业务文件混杂）
所有 Omnipost 上传对象统一落在 `omnipost/` 前缀下：
- 视频成片：`omnipost/{userId}/videos/{episodeId}/v{versionNo}-{hash8}.{ext}`
- 横竖封面：`omnipost/{userId}/covers/{episodeId}/v{versionNo}-{slot}.{ext}`
- Brand Kit 资产：`omnipost/{userId}/assets/{scope}/{scopeId}/{assetId}-{safeName}.{ext}`

### 4.2 统一存储抽象（`bridge/storage.mjs`）
- **`oss` 驱动（默认）**：
  - 使用 `ali-oss` 官方 SDK，大视频走 `multipartUpload` 分片上传；
  - 播放与预览接口 `/api/media/video/:id`、`/api/media/cover/:id/:slot`、`/api/media/asset/:id` 直接 `302` 重定向到短时有效的 OSS 签名 URL（如 1 小时），浏览器直接从阿里云 OSS 拉流，支持原生拖动进度条、零本地带宽压力。
- **`local_fs` 兼容驱动**：
  - 保留对存量本机路径记录的读取兼容；
  - 可选择**按需上传**（新登记的视频/封面/Web 上传自动进 OSS，存量 101 个大视频支持一条命令按项目或只把「当前选用版」批量同步到 OSS，省时间也省流量）。
- **与 Chrome 扩展发布的配合**：
  - 发布到小红书/抖音等平台时，如果本机仍保留源文件且 SHA-256 一致，直接零下载走本地分片喂给扩展；如果源文件不在本机（或未来 SaaS 场景），自动通过 OSS 签名 URL 下载缓存后交接给扩展。

---

## 5. MCP 接口增量升级

| 新增/调整 Tool | 说明 |
| --- | --- |
| `omnipost_save_storyboard`（新增） | 保存分集分镜表新版本，支持 `stage: "rough" \| "timed"`、`audioDurationSeconds`、`changeNote` |
| `omnipost_get_project_context`（增强） | 返回人设 Soul + 规范多文档 + 渠道配置 + 系列 Playbook + 标杆样片（含口播与分镜）+ Brand Kit（附 OSS 签名下载地址） |
| `omnipost_get_episode`（增强） | 同时返回 `scriptVersions`（纯口播）、`storyboardVersions`（粗/精分镜）与 `videoVersions` |
| `omnipost_register_video_version`（增强） | 支持传本机 `filePath` 时默认自动分片上传至 OSS（可选 `uploadToOss: false` 仅登记本地指针），也支持直接传已有 `ossKey` |
| `omnipost_upsert_asset`（增强） | 同上，支持自动上传 3D 模型 / 音效 / 音色到 OSS |

---

## 6. 实施步骤（4 步落地，每步可独立验收）

1. **Step 1：Docker PostgreSQL + PG 存储层**
   - 编写 `docker-compose.yml`、`.env.example`（配置 `.env` 并确保 `.gitignore` 忽略）、`bridge/pg-store.mjs`；
   - 启动本地 Postgres 容器，跑通表结构迁移，并将现有 `.local/omnipost.db` 数据无损迁入 PG。
2. **Step 2：阿里云 OSS (`taxin`) 存储层**
   - 引入 `ali-oss` 与 `pg` 依赖，落地 `bridge/storage.mjs`；
   - 打通视频/封面/Brand Kit 的 OSS 分片上传、302 签名播放，以及 Web 端直接上传文件能力。
3. **Step 3：UI 层级重构 + 两阶段分镜表**
   - 把「系列 Playbook 与资产」提升到项目顶栏；
   - 分集下拆分「口播稿」与「分镜表」Tab（含 `rough` / `timed` 状态徽标与表格渲染预览）；
   - 将 `myskills` 现有 43 集分镜方案批量导入 PG。
4. **Step 4：MCP 升级 + 存量视频同步 + 回归验证**
   - 更新 `bridge/mcp.mjs` 与全量测试，验证 Docker PG + OSS 读写、播放、上传与 MCP 全链路。
