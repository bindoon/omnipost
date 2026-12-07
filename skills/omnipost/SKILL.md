---
name: omnipost
description: End-to-end creator studio MCP & CLI skill for Omnipost. Use in any empty or active workspace to pull persona/playbook/Brand Kit assets, fetch & update Chinese TTS pronunciation lexicons, manage scripts & two-stage storyboards, register rendered video versions (with covers), and draft or natively schedule posts across Xiaohongshu, WeChat Channels, Douyin, Bilibili, YouTube, TikTok, Instagram, WeChat Official Account, and X.
---

# Omnipost

Omnipost 是本机创作者内容中台与多平台发布桥接（Web 控制台 `http://127.0.0.1:4318/`、MCP 端点 `http://127.0.0.1:4318/mcp`、CLI 与 Chrome 扩展）。在空项目或任何视频制作工作区中，优先通过 MCP 工具拉取真源并在制作完成后同步回库。

## 1. 接入与健康检查

- **MCP 端点**：HTTP `http://127.0.0.1:4318/mcp`，或 stdio `omnipost mcp`（仓库内 `node cli.mjs mcp`）。
- **服务未启动时**：在 Omnipost 目录后台运行 `omnipost serve`（或 `npm start`）。令牌保存在 `.local/config.json`，不要打印或提交到仓库。
- 调用 `omnipost_health` 或运行 `omnipost doctor` 确认服务与 Chrome 扩展在线。

## 2. 空项目视频制作与中台同步全链路（MCP 优先）

1. **拉取真源上下文与正音词库**：
   - `omnipost_list_projects()` 查看系列列表。
   - `omnipost_get_project_context(projectId)` 一次性读取人设 Soul、规范文档、多渠道配置、系列 Playbook、标杆样片、Brand Kit 资产（音色参考 `钱陈声音.m4a`、3D 模型等）与分集目录。
   - `omnipost_get_episode(episodeId)` 查看目标分集当前口播稿、分镜表、历史视频版本与各平台发布状态。
   - `omnipost_get_lexicon(projectId)` 拉取「人设通用 + 系列专名」合并正音词库（已按词长倒序排列）。
2. **口播稿与粗分镜入库**：
   - 定稿纯口播正文后调用 `omnipost_save_script(episodeId, contentMarkdown, changeNote)`。
   - 配音前写出按口播锚点组织的初版分镜，调用 `omnipost_save_storyboard(episodeId, contentMarkdown, stage="rough", changeNote)`。
3. **配音前多音字与专名正音审计（必做）**：
   - 对照合并词库逐句排查多音字、变调、领域专名与外文音译。字幕始终保留原字（`word`），TTS 覆写写入 `indextts`（`<原词|PINYIN>`）与可选 `edge` / `alignHint`。
   - 发现新词立即调用 `omnipost_upsert_lexicon_entries` 沉淀回库（跨系列通用词入 `scope="persona"`，本系列专名入 `scope="project"`）。
4. **本地配音（IndexTTS-2.5）与 Qwen3 逐字对齐**：
   - 使用 Brand Kit 音色参考与 `GET http://127.0.0.1:4318/api/projects/<slug>/lexicon`（离线回退本地 `pronunciation-lexicon.json`）生成旁白，再用 Qwen3-ForcedAligner 生成逐字对齐时间轴；禁止按字数估算最终镜头时间。
5. **回写精分镜**：
   - 拿到实测音频时长与对齐时间轴后，调用 `omnipost_save_storyboard(episodeId, contentMarkdown, stage="timed", audioDurationSeconds=<秒数>, changeNote)`。
6. **登记成片与新增资产**：
   - 渲染并验收画面/音画同步后，调用 `omnipost_register_video_version(episodeId, filePath, label, coverLandscape, coverPortrait, note)` 登记成片版本（启用 OSS 时自动上传并切换为当前选用版本）。
   - 新增可复用素材（3D 模型、参考图、音效、音色）调用 `omnipost_upsert_asset` 同步入 Brand Kit。
7. **多渠道发布与平台原生定时（仅用户要求时）**：
   - 调用 `omnipost_publish_episode(episodeId, platforms, scheduleAt, collection, stage, submitScheduled, aiGenerated)`。
   - 定时发布直接写入目标平台原生后台定时，不依赖本地服务常驻。

## 3. 常用 MCP 工具速查

- 上下文与分集：`omnipost_list_projects`、`omnipost_get_project_context`、`omnipost_get_episode`、`omnipost_upsert_episode`
- 正音词库：`omnipost_get_lexicon`、`omnipost_upsert_lexicon_entries`、`omnipost_delete_lexicon_entry`
- 稿件与分镜：`omnipost_save_script`、`omnipost_save_storyboard`
- 视频与资产：`omnipost_register_video_version`、`omnipost_upsert_asset`
- 发布与诊断：`omnipost_publish_episode`、`omnipost_health`

