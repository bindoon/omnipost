import { importTask, summarizeJob } from "../src/task-import.mjs";

export const MCP_PROTOCOL_VERSION = "2025-03-26";
const SUPPORTED_PROTOCOLS = new Set([
  "2024-11-05",
  "2025-03-26",
  "2025-06-18",
]);

export const MCP_TOOLS = [
  // ---- Studio: Persona, Projects, Episodes, Scripts, Video Versions & Brand Kit ----
  {
    name: "omnipost_get_persona",
    description:
      "Get the creator persona (name, tagline, soulMarkdown for consistent taste/voice) and its persona-level Brand Kit assets (voice, intro/outro clips, SFX).",
    inputSchema: {
      type: "object",
      properties: {
        personaId: {
          type: "string",
          description: "Optional persona ID. Omit to use the default persona.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "omnipost_update_persona",
    description:
      "Update the creator persona's name, tagline, soulMarkdown, or multi-channel publishConfig defaults.",
    inputSchema: {
      type: "object",
      properties: {
        personaId: { type: "string", description: "Optional persona ID." },
        name: { type: "string", description: "Persona display name." },
        tagline: { type: "string", description: "One-line positioning." },
        soulMarkdown: {
          type: "string",
          description: "Core Soul document in Markdown defining tone, taste, and principles.",
        },
        publishConfig: {
          type: "object",
          description: "Multi-channel publish configuration (defaultPlatforms, defaultMode, channels, etc.).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "omnipost_upsert_persona_doc",
    description:
      "Create or update a Markdown guide/reference document under the persona (e.g. 文章写作规范, 脚本写作规范, 审校清单).",
    inputSchema: {
      type: "object",
      properties: {
        personaId: { type: "string", description: "Optional persona ID." },
        id: { type: "string", description: "Optional existing document ID to update." },
        slug: { type: "string", description: "Stable slug (e.g. 'article-guide', 'script-guide')." },
        title: { type: "string", description: "Document title." },
        category: {
          type: "string",
          enum: ["guide", "reference", "checklist", "other"],
          description: "Document category.",
        },
        contentMarkdown: { type: "string", description: "Markdown document body." },
      },
      required: ["title"],
      additionalProperties: false,
    },
  },
  {
    name: "omnipost_delete_persona_doc",
    description: "Delete a Markdown document under the persona by ID.",
    inputSchema: {
      type: "object",
      properties: {
        personaId: { type: "string", description: "Optional persona ID." },
        docId: { type: "string", description: "Document ID to delete." },
      },
      required: ["docId"],
      additionalProperties: false,
    },
  },
  {
    name: "omnipost_list_projects",
    description:
      "List all content series/projects under the persona (e.g. 人体的河流, 金刚经, 易经).",
    inputSchema: {
      type: "object",
      properties: {
        personaId: { type: "string", description: "Optional persona ID." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "omnipost_upsert_project",
    description:
      "Create or update a content series/project, including its styleRecipe (Playbook rules), optional voiceConfig (inheritGlobal or series-level speech rate override), and optional templateEpisodeId (benchmark video template).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Existing project ID to update." },
        slug: {
          type: "string",
          description: "Stable readable slug (e.g. 'body-river', 'diamond-sutra').",
        },
        title: { type: "string", description: "Project title." },
        description: { type: "string", description: "Series description." },
        styleRecipe: {
          type: "string",
          description: "Markdown rules describing intro/outro structure, pacing, SFX cues.",
        },
        voiceConfig: {
          type: "object",
          description:
            "Optional series voice speed config: { inheritGlobal?: boolean, speedRate?: number, durationFactor?: number, maxDurationFactor?: number, targetCharsPerSec?: number, minCharsPerSec?: number, maxCharsPerSec?: number, benchmark?: string, note?: string }.",
        },
        templateEpisodeId: {
          type: "string",
          description: "Optional episode ID designated as the benchmark template for this series.",
        },
        status: { type: "string", enum: ["active", "archived"] },
        personaId: { type: "string", description: "Optional persona ID." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "omnipost_get_project_context",
    description:
      "One-shot creative context for a project: returns Persona Soul + Project Playbook (styleRecipe) + Resolved Voice Speed Config (voiceConfig: global persona default merged with series override + reference voice asset) + Benchmark Template Episode + Persona & Project Brand Kit Assets + Episodes list.",
    inputSchema: {
      type: "object",
      properties: {
        project: {
          type: "string",
          description: "Project ID or slug.",
        },
      },
      required: ["project"],
      additionalProperties: false,
    },
  },
  {
    name: "omnipost_sync_episodes",
    description:
      "Batch create or update episodes/sections under a project (e.g. syncing all split chapters/scripts of a series at once).",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project ID or slug." },
        episodes: {
          type: "array",
          description: "Ordered list of episodes/sections to upsert.",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              episodeNo: { type: "integer" },
              title: { type: "string" },
              summary: { type: "string" },
              status: {
                type: "string",
                enum: ["scripting", "producing", "ready", "published"],
              },
              scriptMarkdown: {
                type: "string",
                description: "Optional script content; if provided, saves a new script version.",
              },
              changeNote: { type: "string" },
              platformOverrides: { type: "object" },
            },
            required: ["title"],
          },
        },
      },
      required: ["project", "episodes"],
      additionalProperties: false,
    },
  },
  {
    name: "omnipost_get_episode",
    description:
      "Get full episode details including all script versions, all video versions, and linked publish job statuses.",
    inputSchema: {
      type: "object",
      properties: {
        episodeId: { type: "string", description: "Episode ID." },
      },
      required: ["episodeId"],
      additionalProperties: false,
    },
  },
  {
    name: "omnipost_save_script",
    description:
      "Save a new versioned narration script (pure spoken text, auto-incrementing v1, v2, ...) for an episode and mark it active.",
    inputSchema: {
      type: "object",
      properties: {
        episodeId: { type: "string", description: "Episode ID." },
        contentMarkdown: { type: "string", description: "Pure narration script Markdown." },
        changeNote: { type: "string", description: "Short summary of what changed in this version." },
      },
      required: ["episodeId", "contentMarkdown"],
      additionalProperties: false,
    },
  },
  {
    name: "omnipost_save_storyboard",
    description:
      "Save a new versioned storyboard/shot list for an episode. Supports two stages: 'rough' (text-cue anchored visual intent before TTS) and 'timed' (exact timestamps locked after audio alignment).",
    inputSchema: {
      type: "object",
      properties: {
        episodeId: { type: "string", description: "Episode ID." },
        contentMarkdown: { type: "string", description: "Storyboard Markdown table (shots, cues, visuals, lighting/motion, SFX/tone, timings)." },
        stage: {
          type: "string",
          enum: ["rough", "timed"],
          description: "'rough' before audio alignment, 'timed' once exact timestamps are locked.",
        },
        audioDurationSeconds: {
          type: "number",
          description: "Optional measured total audio duration in seconds (for 'timed' stage).",
        },
        changeNote: { type: "string", description: "Short summary of what changed." },
      },
      required: ["episodeId", "contentMarkdown"],
      additionalProperties: false,
    },
  },
  {
    name: "omnipost_get_lexicon",
    description:
      "Retrieve the pronunciation lexicon for Chinese TTS (IndexTTS-2.5 / Edge TTS) and Qwen3 forced alignment. Pass projectId (or slug) to get the merged Persona + Project lexicon sorted by word length descending, or pass scope/scopeId to inspect one level.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: {
          type: "string",
          description:
            "Project ID or slug (e.g. 'diamond-sutra', 'meridian-rivers'). Returns merged Persona + Project entries.",
        },
        scope: {
          type: "string",
          enum: ["persona", "project"],
          description: "Optional scope filter when projectId is omitted.",
        },
        scopeId: {
          type: "string",
          description: "Optional personaId or projectId/slug when projectId is omitted.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "omnipost_upsert_lexicon_entries",
    description:
      "Batch create or update pronunciation lexicon entries (polyphones, domain terminology, foreign transliterations, tone sandhi) in Persona (global) or Project (series-specific) scope. Subtitles always keep original 'word'; TTS uses 'indextts' (<词|PINYIN>) or 'edge'.",
    inputSchema: {
      type: "object",
      properties: {
        scope: {
          type: "string",
          enum: ["persona", "project"],
          description: "'persona' for cross-series general polyphones, 'project' for series-specific terminology.",
        },
        scopeId: {
          type: "string",
          description: "Persona ID (default 'default') or Project ID/slug.",
        },
        entries: {
          type: "array",
          items: {
            type: "object",
            properties: {
              word: { type: "string", description: "Original text shown in subtitles." },
              indextts: { type: "string", description: "IndexTTS-2.5 override, e.g. '<般若|BO1 RE3>'." },
              edge: { type: "string", description: "Optional Edge TTS homophone override, e.g. '波惹'." },
              alignHint: { type: "string", description: "Optional Qwen3-ForcedAligner phonetic hint." },
              category: {
                type: "string",
                enum: ["polyphone", "terminology", "foreign", "sandhi", "other"],
              },
              note: { type: "string", description: "Pronunciation note." },
            },
            required: ["word"],
          },
        },
      },
      required: ["scope", "entries"],
      additionalProperties: false,
    },
  },
  {
    name: "omnipost_delete_lexicon_entry",
    description: "Delete a pronunciation lexicon entry by ID.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Lexicon entry ID." },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "omnipost_register_video_version",
    description:
      "Register a new rendered video version (auto-incrementing v1, v2, ...) for an episode with optional landscape/portrait covers, computing SHA-256 and setting it active.",
    inputSchema: {
      type: "object",
      properties: {
        episodeId: { type: "string", description: "Episode ID." },
        filePath: { type: "string", description: "Absolute local path to the video file." },
        label: {
          type: "string",
          description: "Short version label (e.g. '初剪', '重配音版', '4K终版').",
        },
        coverLandscape: { type: "string", description: "Optional absolute path to landscape cover." },
        coverPortrait: { type: "string", description: "Optional absolute path to portrait cover." },
        durationSeconds: { type: "number", description: "Optional video duration in seconds." },
        note: { type: "string", description: "Optional notes about this version." },
      },
      required: ["episodeId", "filePath"],
      additionalProperties: false,
    },
  },
  {
    name: "omnipost_upsert_asset",
    description:
      "Register or update a reusable Brand Kit asset pointer (e.g. 3D .glb model, 'ding' SFX, fixed intro/outro clip, voice reference) scoped to either the persona or a specific project.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Optional existing asset ID to update." },
        scope: {
          type: "string",
          enum: ["persona", "project"],
          description: "'persona' for cross-series assets; 'project' for series-specific assets.",
        },
        scopeId: {
          type: "string",
          description: "Persona ID (optional for default persona) or Project ID/slug.",
        },
        kind: {
          type: "string",
          enum: ["model_3d", "sfx", "intro", "outro", "voice", "reference_video", "image", "other"],
          description: "Asset category.",
        },
        name: { type: "string", description: "Readable asset name." },
        filePath: { type: "string", description: "Absolute local path to the asset file." },
        usageNote: {
          type: "string",
          description: "Instructions for AI on when and how to use this asset.",
        },
      },
      required: ["scope", "kind", "name", "filePath"],
      additionalProperties: false,
    },
  },
  {
    name: "omnipost_delete_asset",
    description:
      "Remove a Brand Kit asset index entry (does NOT delete the underlying local file).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Asset ID." },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "omnipost_pull_assets",
    description:
      "Idempotently pull Brand Kit assets (voice references, 3D models, SFX, intro/outro, reference images/videos) and merged pronunciation lexicon for a project into the local standard directory (~/.omnipost/assets by default). Skips any file that already exists locally with matching size so assets are never downloaded twice.",
    inputSchema: {
      type: "object",
      properties: {
        project: {
          type: "string",
          description: "Project ID or slug (e.g. 'diamond-sutra', 'meridian-rivers').",
        },
        targetDir: {
          type: "string",
          description: "Optional local asset root directory. Defaults to ~/.omnipost/assets (or OMNIPOST_ASSETS_DIR).",
        },
        kinds: {
          type: "array",
          items: {
            type: "string",
            enum: ["model_3d", "sfx", "intro", "outro", "voice", "reference_video", "image", "other"],
          },
          description: "Optional filter of asset kinds to pull; omit to pull all persona + project assets.",
        },
        includeLexicon: {
          type: "boolean",
          description: "Write/update local pronunciation-lexicon.json (default true).",
        },
        includeTemplateVideo: {
          type: "boolean",
          description: "Also pull the project's benchmark template episode video (default false).",
        },
      },
      required: ["project"],
      additionalProperties: false,
    },
  },
  {
    name: "omnipost_publish_episode",
    description:
      "Submit a publish/draft/schedule job for an episode using its active (or specified) video version and platform overrides.",
    inputSchema: {
      type: "object",
      properties: {
        episodeId: { type: "string", description: "Episode ID." },
        videoVersionId: {
          type: "string",
          description: "Optional specific video version ID; defaults to the episode's active video version.",
        },
        platforms: {
          type: "array",
          items: {
            type: "string",
            enum: [
              "xiaohongshu",
              "x",
              "channels",
              "douyin",
              "bilibili",
              "youtube",
              "instagram",
              "tiktok",
            ],
          },
          description: "Target platforms.",
        },
        stage: { type: "boolean", description: "Stage in extension for manual fill." },
        scheduleAt: { type: "string", description: "Optional ISO-8601 schedule timestamp." },
        collection: { type: "string", description: "Optional collection name." },
        submitScheduled: { type: "boolean", description: "Authorize native schedule submission." },
        aiGenerated: { type: "boolean", description: "Mark AI-generated disclosure." },
        description: { type: "string", description: "Optional description override." },
        overrides: { type: "object", description: "Optional per-platform copy overrides." },
      },
      required: ["episodeId", "platforms"],
      additionalProperties: false,
    },
  },

  // ---- Direct / Legacy Publish & Worker Tools ----
  {
    name: "omnipost_health",
    description:
      "Check Omnipost local service status, whether the Chrome extension is connected, and supported native scheduling / video replacement capabilities.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "omnipost_draft_article",
    description:
      "Import a local Markdown article (with its local images) and push draft tasks to selected platforms (wechat, xiaohongshu, x).",
    inputSchema: {
      type: "object",
      properties: {
        filePath: {
          type: "string",
          description: "Absolute local path to the Markdown (.md) article file.",
        },
        platforms: {
          type: "array",
          items: { type: "string", enum: ["wechat", "xiaohongshu", "x"] },
          description: "Target platforms. Defaults to ['wechat', 'xiaohongshu', 'x'].",
        },
        title: { type: "string", description: "Optional title override." },
        overrides: {
          type: "object",
          description:
            "Optional per-platform overrides object keyed by platform id (title, description, tags).",
        },
        aiGenerated: {
          type: "boolean",
          description: "Mark content as containing AI-generated material.",
        },
        id: {
          type: "string",
          description: "Optional idempotent job ID to reuse an existing task.",
        },
        full: {
          type: "boolean",
          description: "Return full job object instead of compact summary.",
        },
      },
      required: ["filePath"],
      additionalProperties: false,
    },
  },
  {
    name: "omnipost_video",
    description:
      "Import a local video (with optional covers, per-platform copy overrides, staging mode, or native scheduling) and push it to the Omnipost Chrome extension.",
    inputSchema: {
      type: "object",
      properties: {
        filePath: {
          type: "string",
          description: "Absolute local path to the video file (.mp4, .mov, .webm).",
        },
        title: { type: "string", description: "Video title." },
        description: { type: "string", description: "Video description." },
        descriptionFile: {
          type: "string",
          description: "Optional absolute path to a UTF-8 text file containing the description.",
        },
        platforms: {
          type: "array",
          items: {
            type: "string",
            enum: [
              "xiaohongshu",
              "x",
              "channels",
              "douyin",
              "bilibili",
              "youtube",
              "instagram",
              "tiktok",
            ],
          },
          description: "Target platforms. Defaults to ['xiaohongshu', 'x', 'channels', 'douyin'].",
        },
        cover: { type: "string", description: "Optional absolute path to a single cover image." },
        coverLandscape: {
          type: "string",
          description: "Optional absolute path to landscape cover image.",
        },
        coverPortrait: {
          type: "string",
          description: "Optional absolute path to portrait cover image.",
        },
        overrides: {
          type: "object",
          description:
            "Optional per-platform overrides object keyed by platform id (title, description, tags, collection, category).",
        },
        stage: {
          type: "boolean",
          description:
            "If true, only stage assets in the extension for manual page fill instead of auto-opening editors.",
        },
        scheduleAt: {
          type: "string",
          description: "Optional ISO-8601 schedule timestamp (e.g. '2026-12-10T07:00:00+08:00').",
        },
        collection: {
          type: "string",
          description: "Optional collection name when scheduling.",
        },
        submitScheduled: {
          type: "boolean",
          description:
            "Explicit authorization to submit native platform schedule (supported on xiaohongshu and douyin).",
        },
        aiGenerated: {
          type: "boolean",
          description: "Mark video as containing AI-generated material.",
        },
        id: {
          type: "string",
          description: "Optional explicit job ID. When omitted, identical video requests are deduplicated.",
        },
        full: {
          type: "boolean",
          description: "Return full job object instead of compact summary.",
        },
      },
      required: ["filePath", "title"],
      additionalProperties: false,
    },
  },
  {
    name: "omnipost_list_jobs",
    description: "List all Omnipost jobs currently tracked by the local service.",
    inputSchema: {
      type: "object",
      properties: {
        full: {
          type: "boolean",
          description: "Return full job objects instead of compact summaries.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "omnipost_get_job",
    description: "Get the current status and per-platform results of an Omnipost job by ID.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Job ID." },
        full: {
          type: "boolean",
          description: "Return full job object instead of compact summary.",
        },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "omnipost_open_draft",
    description:
      "Ask the connected Chrome extension to open or resume the platform draft/editor page for a job.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Job ID." },
        platform: { type: "string", description: "Platform ID (e.g. xiaohongshu, x, wechat, douyin, bilibili)." },
      },
      required: ["id", "platform"],
      additionalProperties: false,
    },
  },
  {
    name: "omnipost_retry_platform",
    description:
      "Retry a failed or needs_attention platform on an existing Omnipost job without re-running completed platforms.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Job ID." },
        platform: { type: "string", description: "Platform ID to retry." },
        full: {
          type: "boolean",
          description: "Return full job object instead of compact summary.",
        },
      },
      required: ["id", "platform"],
      additionalProperties: false,
    },
  },
  {
    name: "omnipost_replace_video",
    description:
      "Replace the video file inside an already-open scheduled post editor on xiaohongshu or bilibili using a staged video job.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Staged video job ID." },
        platform: {
          type: "string",
          enum: ["xiaohongshu", "bilibili"],
          description: "Platform ID.",
        },
        workId: {
          type: "string",
          description: "Existing platform work ID (Xiaohongshu note ID or Bilibili BV ID).",
        },
      },
      required: ["id", "platform", "workId"],
      additionalProperties: false,
    },
  },
  {
    name: "omnipost_delete_job",
    description: "Delete a non-active job record from the local Omnipost service (local source files are preserved).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Job ID to delete." },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
];

function jsonRpcError(id, code, message) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

function toolResult(value, isError = false) {
  return {
    content: [
      {
        type: "text",
        text: typeof value === "string" ? value : JSON.stringify(value, null, 2),
      },
    ],
    ...(isError ? { isError: true } : {}),
  };
}

export function createMcpHandler(service) {
  async function callTool(name, args = {}, ctx = {}) {
    const userId = ctx.userId || "local-default";
    const format = (job) => (args.full ? job : summarizeJob(job));
    switch (name) {
      // ---- Studio tools ----
      case "omnipost_get_persona":
        return await service.studio.getPersona(userId, args.personaId);
      case "omnipost_update_persona":
        return await service.studio.updatePersona(userId, args.personaId, args);
      case "omnipost_upsert_persona_doc":
        return await service.studio.upsertPersonaDoc(userId, args.personaId, args);
      case "omnipost_delete_persona_doc":
        return await service.studio.deletePersonaDoc(userId, args.personaId, args.docId);
      case "omnipost_list_projects":
        return { projects: await service.studio.listProjects(userId, args.personaId) };
      case "omnipost_upsert_project":
        return await service.studio.upsertProject(userId, args);
      case "omnipost_get_project_context":
        return await service.studio.getProjectContext(userId, args.project);
      case "omnipost_sync_episodes":
        return {
          episodes: await service.studio.syncEpisodes(
            userId,
            args.project,
            args.episodes,
            "mcp",
          ),
        };
      case "omnipost_get_episode":
        return await service.getEpisodeWithJobs(userId, args.episodeId);
      case "omnipost_save_script":
        return await service.studio.saveScriptVersion(userId, args.episodeId, {
          contentMarkdown: args.contentMarkdown,
          changeNote: args.changeNote,
          source: "mcp",
        });
      case "omnipost_save_storyboard":
        return await service.studio.saveStoryboardVersion(userId, args.episodeId, {
          contentMarkdown: args.contentMarkdown,
          stage: args.stage,
          audioDurationSeconds: args.audioDurationSeconds,
          changeNote: args.changeNote,
          source: "mcp",
        });
      case "omnipost_register_video_version":
        return await service.studio.registerVideoVersion(userId, args.episodeId, args);
      case "omnipost_upsert_asset":
        return await service.studio.upsertAsset(userId, args);
      case "omnipost_delete_asset":
        return await service.studio.deleteAsset(userId, args.id);
      case "omnipost_pull_assets":
        return await service.pullProjectAssets(userId, args);
      case "omnipost_get_lexicon":
        if (args.projectId) {
          return await service.studio.getMergedLexicon(userId, args.projectId);
        }
        return {
          entries: await service.studio.listLexiconEntries(
            userId,
            args.scope,
            args.scopeId,
          ),
        };
      case "omnipost_upsert_lexicon_entries":
        return await service.studio.upsertLexiconEntries(userId, args);
      case "omnipost_delete_lexicon_entry":
        return await service.studio.deleteLexiconEntry(userId, args.id);
      case "omnipost_publish_episode":
        return await service.publishEpisode(userId, args.episodeId, args);

      // ---- Direct / legacy publish tools ----
      case "omnipost_health":
        return service.getHealth();
      case "omnipost_draft_article": {
        const task = await importTask("article", args.filePath, {
          platforms: args.platforms,
          title: args.title,
          overrides: args.overrides,
          aiGenerated: args.aiGenerated,
          id: args.id,
        });
        const { value } = await service.createJob(task);
        return format(value);
      }
      case "omnipost_video": {
        const task = await importTask("video", args.filePath, {
          title: args.title,
          description: args.description,
          descriptionFile: args.descriptionFile,
          platforms: args.platforms,
          cover: args.cover,
          coverLandscape: args.coverLandscape,
          coverPortrait: args.coverPortrait,
          overrides: args.overrides,
          stage: args.stage,
          scheduleAt: args.scheduleAt,
          collection: args.collection,
          submitScheduled: args.submitScheduled,
          aiGenerated: args.aiGenerated,
          id: args.id,
        });
        const { value } = await service.createJob(
          !args.id ? { ...task, deduplicate: true } : task,
        );
        return format(value);
      }
      case "omnipost_list_jobs": {
        const jobs = service.listJobs();
        return { jobs: args.full ? jobs : jobs.map(summarizeJob) };
      }
      case "omnipost_get_job":
        return format(service.getJob(args.id));
      case "omnipost_open_draft":
        return service.openDraft(args.id, args.platform);
      case "omnipost_retry_platform":
        return format(await service.retryPlatform(args.id, args.platform));
      case "omnipost_replace_video":
        return service.replaceVideo(args.id, args.platform, args.workId);
      case "omnipost_delete_job":
        return service.deleteJob(args.id);
      default:
        throw Object.assign(new Error("Unknown tool: " + name), {
          rpcCode: -32601,
        });
    }
  }

  async function handleOne(message, ctx) {
    if (!message || typeof message !== "object" || message.jsonrpc !== "2.0") {
      return jsonRpcError(message?.id, -32600, "Invalid JSON-RPC request");
    }
    const { id, method, params } = message;
    const isNotification = id === undefined;
    if (typeof method !== "string") {
      return isNotification
        ? null
        : jsonRpcError(id, -32600, "Invalid JSON-RPC method");
    }
    if (
      method === "notifications/initialized" ||
      method === "notifications/cancelled"
    ) {
      return null;
    }
    if (method === "initialize") {
      const requested = params?.protocolVersion;
      const protocolVersion = SUPPORTED_PROTOCOLS.has(requested)
        ? requested
        : MCP_PROTOCOL_VERSION;
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "omnipost", version: "0.2.0" },
        },
      };
    }
    if (method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }
    if (method === "tools/list") {
      return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
    }
    if (method === "tools/call") {
      const toolName = params?.name;
      if (typeof toolName !== "string" || !toolName) {
        return jsonRpcError(id, -32602, "Missing tool name");
      }
      if (!MCP_TOOLS.some((t) => t.name === toolName)) {
        return jsonRpcError(id, -32601, "Unknown tool: " + toolName);
      }
      try {
        const result = await callTool(toolName, params?.arguments || {}, ctx);
        return { jsonrpc: "2.0", id, result: toolResult(result, false) };
      } catch (error) {
        if (error?.rpcCode) {
          return jsonRpcError(id, error.rpcCode, error.message);
        }
        return {
          jsonrpc: "2.0",
          id,
          result: toolResult({ ok: false, error: error.message }, true),
        };
      }
    }
    return isNotification
      ? null
      : jsonRpcError(id, -32601, "Method not found: " + method);
  }

  return async function handleMcpPayload(payload, ctx = {}) {
    if (Array.isArray(payload)) {
      if (!payload.length) {
        return {
          status: 400,
          body: jsonRpcError(null, -32600, "Empty batch"),
        };
      }
      const responses = (
        await Promise.all(payload.map((item) => handleOne(item, ctx)))
      ).filter(Boolean);
      return responses.length
        ? { status: 200, body: responses }
        : { status: 202, body: null };
    }
    const response = await handleOne(payload, ctx);
    return response
      ? { status: 200, body: response }
      : { status: 202, body: null };
  };
}
