---
name: omnipost
description: End-to-end creator studio MCP & CLI skill for Omnipost. 当用户说要「做视频」「制作视频」「写口播/分镜」「发布」「发视频」「发文章」「定时发布」「多平台发布」「同步素材/资源」或提到「omnipost」时务必触发本技能。用于做视频前从线上幂等拉取人设/Playbook/Brand Kit 资产与正音词库到固定本地目录（本地已有则跳过），制作完成后在发布前将口播稿、分镜、词库、新增素材与成片/封面同步到线上中台（DB + OSS），并执行多平台草稿或原生定时发布（小红书、视频号、抖音、B站、YouTube、TikTok、Instagram、公众号、X）。
---

# Omnipost

Omnipost 是创作者内容中台与多平台发布桥接（Web 控制台 `http://127.0.0.1:4318/`、MCP 端点 `http://127.0.0.1:4318/mcp`、CLI 与 Chrome 扩展）。

## 1. 接入与健康检查

- **MCP 端点**：HTTP `http://127.0.0.1:4318/mcp`，或 stdio `omnipost mcp`（仓库内 `node cli.mjs mcp`）。
- **服务未启动时**：在 Omnipost 仓库目录（`/Users/frankqian/works/omnipost`）后台运行 `omnipost serve`（或 `npm start`）。令牌保存在 `.local/config.json`，不要打印或提交到仓库。
- 调用 `omnipost_health` 或运行 `omnipost doctor` 确认服务与 Chrome 扩展在线。

## 2. 本地资源标准目录（禁止重复拉取）

所有视频制作工作区**共用同一份全局本地资产目录**，默认根目录为 `~/.omnipost/assets`（可通过环境变量 `OMNIPOST_ASSETS_DIR` 覆盖）：

```text
~/.omnipost/assets/
├── persona/<personaId>/<kind>/<filename>            # 人设级 Brand Kit（如 voice/钱陈声音.m4a、sfx/、intro/、outro/）
└── projects/<projectSlug>/
    ├── <kind>/<filename>                            # 系列级 Brand Kit（如 model_3d/*.glb、sfx/、image/）
    ├── pronunciation-lexicon.json                   # 合并后的正音词库（人设通用 + 系列专名）
    └── template/ep<集号>-v<版本>.mp4                 # 标杆样片（仅按需拉取）
```

**去重规则**：
- 做视频前必须通过 `omnipost_pull_assets(project)` 拉取资源，**不要**把云端素材重复下载到当前视频工作区目录。
- `omnipost_pull_assets` 会检查 `~/.omnipost/assets` 中对应路径：本地已存在且文件大小一致时直接返回 `status: "cached"` 并跳过下载；仅拉取缺失或变更的文件，并直接返回每个资源的本地绝对路径 `localPath` 供配音/渲染脚本引用。

## 3. 做视频前：拉取线上真源与资产（必做）

开始新视频或进入视频制作工作区时，按顺序执行：

1. `omnipost_list_projects()` 确认目标系列（`project` ID 或 `slug`）。
2. `omnipost_get_project_context(project)` 一次性读取人设 Soul、规范文档、多渠道配置、系列 Playbook、标杆样片元数据与分集目录。
3. `omnipost_pull_assets(project)` 将人设级 + 系列级 Brand Kit 资产及合并正音词库幂等拉取到 `~/.omnipost/assets`（本地已有自动跳过；如需对照标杆样片，传 `includeTemplateVideo: true`）。
4. `omnipost_get_episode(episodeId)` 查看目标分集当前口播稿、分镜表、历史视频版本与各平台发布状态（新分集先用 `omnipost_sync_episodes` 创建）。

## 4. 视频制作与中台沉淀流程

1. **口播稿与粗分镜入库**：
   - 定稿纯口播正文后调用 `omnipost_save_script(episodeId, contentMarkdown, changeNote)`。
   - 配音前写出按口播锚点组织的初版分镜，调用 `omnipost_save_storyboard(episodeId, contentMarkdown, stage="rough", changeNote)`。
2. **配音前多音字与专名正音审计（必做）**：
   - 对照合并词库（`omnipost_get_lexicon(projectId)` 或本地 `pronunciation-lexicon.json`）逐句排查多音字、变调、领域专名与外文音译。字幕始终保留原字（`word`），TTS 覆写写入 `indextts`（`<原词|PINYIN>`）与可选 `edge` / `alignHint`。
   - 发现新词立即调用 `omnipost_upsert_lexicon_entries` 沉淀回库（跨系列通用词入 `scope="persona"`，本系列专名入 `scope="project"`）。
3. **本地配音（IndexTTS-2.5）与 Qwen3 逐字对齐**：
   - 直接引用 `~/.omnipost/assets` 中的音色参考与正音词库生成旁白，再用 Qwen3-ForcedAligner 生成逐字对齐时间轴；禁止按字数估算最终镜头时间。
4. **回写精分镜**：
   - 拿到实测音频时长与对齐时间轴后，调用 `omnipost_save_storyboard(episodeId, contentMarkdown, stage="timed", audioDurationSeconds=<秒数>, changeNote)`。

## 5. 发布前强制同步门禁（Sync-before-Publish）

**铁律：做完视频准备发布，或用户直接说“发布这个视频”时，在调用任何发布工具之前，必须先确认该视频相关的全部资源已同步到线上中台（DB + OSS），禁止跳过中台直接裸发！**

发布前逐项核对并同步：
1. **口播稿**：最终口播正文已通过 `omnipost_save_script` 入库。
2. **精分镜**：带实测音频时长的精分镜已通过 `omnipost_save_storyboard(stage="timed")` 入库。
3. **正音词库**：本集新增或修正的词条已通过 `omnipost_upsert_lexicon_entries` 回写。
4. **新增可复用素材**：本集新制作且后续可复用的素材（3D 模型、参考图、音效、音色、片头片尾等）已通过 `omnipost_upsert_asset` 登记并自动上传 OSS。
5. **成片版本与封面**：渲染验收后的最终视频及横/竖封面已通过 `omnipost_register_video_version(episodeId, filePath, label, coverLandscape, coverPortrait, note)` 登记（启用 OSS 时自动上传并切换为当前选用版本）。

## 6. 多渠道发布与平台原生定时（仅用户要求时）

- 同步门禁全部通过后，调用 `omnipost_publish_episode(episodeId, platforms, scheduleAt, collection, stage, submitScheduled, aiGenerated)` 发起多平台草稿或原生定时发布。
- 定时发布直接写入目标平台原生后台定时，不依赖本地服务常驻。
- 仅当发布的是**不属于任何系列分集**的临时单条视频或公众号/小红书/X 图文时，才使用 `omnipost_video` 或 `omnipost_draft_article`。

## 7. 常用 MCP 工具速查

- 上下文与拉取：`omnipost_list_projects`、`omnipost_get_project_context`、`omnipost_pull_assets`、`omnipost_get_episode`、`omnipost_sync_episodes`
- 正音词库：`omnipost_get_lexicon`、`omnipost_upsert_lexicon_entries`、`omnipost_delete_lexicon_entry`
- 稿件与分镜：`omnipost_save_script`、`omnipost_save_storyboard`
- 视频与资产同步：`omnipost_register_video_version`、`omnipost_upsert_asset`、`omnipost_delete_asset`
- 发布与诊断：`omnipost_publish_episode`、`omnipost_video`、`omnipost_draft_article`、`omnipost_health`
