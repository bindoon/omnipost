import { DatabaseSync } from "node:sqlite";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createStorageProvider } from "./storage.mjs";

export const DEFAULT_USER_ID = "local-default";
export const DEFAULT_PERSONA_ID = "default";

const MIME_BY_EXT = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".fbx": "application/octet-stream",
  ".obj": "text/plain",
  ".json": "application/json",
  ".md": "text/markdown",
};

const ASSET_KINDS = new Set([
  "model_3d",
  "sfx",
  "intro",
  "outro",
  "voice",
  "reference_video",
  "image",
  "other",
]);

const EPISODE_STATUSES = new Set([
  "scripting",
  "producing",
  "ready",
  "published",
]);

const PROJECT_STATUSES = new Set(["active", "archived"]);
const DOC_CATEGORIES = new Set(["guide", "reference", "checklist", "other"]);
const STORYBOARD_STAGES = new Set(["rough", "timed"]);

export const DEFAULT_VOICE_CONFIG = {
  ttsEngine: "IndexTTS-2.5",
  referenceAssetId: "",
  cosyVoiceId: "",
  cosyVoiceModel: "cosyvoice-v3.5-plus",
  cosyVoiceCache: {},
  speedRate: 1.0,
  durationFactor: 1.0,
  maxDurationFactor: 1.05,
  targetCharsPerSec: 3.95,
  minCharsPerSec: 3.7,
  maxCharsPerSec: 4.3,
  benchmark: "金刚经 EP04（实测 3.95 字/秒 · 237 字/分，duration_factor=1.0）",
  note: "以原声自然语速（1.0x）和 EP04 节奏为全局基准；严禁在 index-voice-controls.json 中使用超过 1.05 的 duration_factor 拉慢语速。",
};

const DEFAULT_PUBLISH_CONFIG = {
  defaultPlatforms: ["xiaohongshu", "douyin"],
  defaultMode: "draft",
  defaultAiGenerated: false,
  defaultSubmitScheduled: false,
  channels: {},
  voiceConfig: DEFAULT_VOICE_CONFIG,
};

function normalizeVoiceConfig(raw = {}, fallback = DEFAULT_VOICE_CONFIG) {
  const src = raw && typeof raw === "object" ? raw : {};
  const num = (v, fb) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : fb);
  const rawCache =
    src.cosyVoiceCache && typeof src.cosyVoiceCache === "object"
      ? src.cosyVoiceCache
      : fallback.cosyVoiceCache && typeof fallback.cosyVoiceCache === "object"
        ? fallback.cosyVoiceCache
        : {};
  return {
    ttsEngine: String(src.ttsEngine || fallback.ttsEngine || "IndexTTS-2.5"),
    referenceAssetId: String(src.referenceAssetId ?? fallback.referenceAssetId ?? ""),
    cosyVoiceId: String(src.cosyVoiceId ?? fallback.cosyVoiceId ?? ""),
    cosyVoiceModel: String(
      src.cosyVoiceModel || fallback.cosyVoiceModel || "cosyvoice-v3.5-plus",
    ),
    cosyVoiceCache: { ...rawCache },
    speedRate: num(src.speedRate, fallback.speedRate),
    durationFactor: num(src.durationFactor, fallback.durationFactor),
    maxDurationFactor: num(src.maxDurationFactor, fallback.maxDurationFactor),
    targetCharsPerSec: num(src.targetCharsPerSec, fallback.targetCharsPerSec),
    minCharsPerSec: num(src.minCharsPerSec, fallback.minCharsPerSec),
    maxCharsPerSec: num(src.maxCharsPerSec, fallback.maxCharsPerSec),
    benchmark: String(src.benchmark ?? fallback.benchmark ?? ""),
    note: String(src.note ?? fallback.note ?? ""),
  };
}

function normalizeProjectVoiceConfig(raw = {}) {
  const src = raw && typeof raw === "object" ? raw : {};
  const inheritGlobal = src.inheritGlobal !== false;
  return {
    inheritGlobal,
    ...(src.ttsEngine ? { ttsEngine: String(src.ttsEngine) } : {}),
    ...(src.cosyVoiceId ? { cosyVoiceId: String(src.cosyVoiceId) } : {}),
    ...(src.cosyVoiceModel ? { cosyVoiceModel: String(src.cosyVoiceModel) } : {}),
    ...(Number.isFinite(Number(src.speedRate)) ? { speedRate: Number(src.speedRate) } : {}),
    ...(Number.isFinite(Number(src.durationFactor)) ? { durationFactor: Number(src.durationFactor) } : {}),
    ...(Number.isFinite(Number(src.maxDurationFactor)) ? { maxDurationFactor: Number(src.maxDurationFactor) } : {}),
    ...(Number.isFinite(Number(src.targetCharsPerSec)) ? { targetCharsPerSec: Number(src.targetCharsPerSec) } : {}),
    ...(Number.isFinite(Number(src.minCharsPerSec)) ? { minCharsPerSec: Number(src.minCharsPerSec) } : {}),
    ...(Number.isFinite(Number(src.maxCharsPerSec)) ? { maxCharsPerSec: Number(src.maxCharsPerSec) } : {}),
    ...(src.benchmark !== undefined ? { benchmark: String(src.benchmark) } : {}),
    ...(src.note !== undefined ? { note: String(src.note) } : {}),
  };
}

function resolveEffectiveVoiceConfig(persona, project) {
  const globalCfg = normalizeVoiceConfig(persona?.publishConfig?.voiceConfig, DEFAULT_VOICE_CONFIG);
  const projRaw = project?.voiceConfig || {};
  const inheritGlobal = projRaw.inheritGlobal !== false;
  const effective = inheritGlobal
    ? globalCfg
    : normalizeVoiceConfig(projRaw, globalCfg);
  const allAssets = [...(persona?.assets || []), ...(project?.assets || [])];
  const refAsset =
    (effective.referenceAssetId && allAssets.find((a) => a.id === effective.referenceAssetId)) ||
    (persona?.assets || []).find((a) => a.kind === "voice") ||
    (project?.assets || []).find((a) => a.kind === "voice") ||
    null;
  return {
    source: inheritGlobal ? "persona" : "project",
    inheritGlobal,
    ...effective,
    referenceAssetId: refAsset?.id || effective.referenceAssetId || "",
    referenceAsset: refAsset
      ? {
          id: refAsset.id,
          name: refAsset.name,
          kind: refAsset.kind,
          storageDriver: refAsset.storageDriver,
          storageKey: refAsset.storageKey,
          mimeType: refAsset.mimeType,
        }
      : null,
  };
}

function nowIso() {
  return new Date().toISOString();
}

function guessMime(filePath) {
  return (
    MIME_BY_EXT[path.extname(String(filePath || "")).toLowerCase()] ||
    "application/octet-stream"
  );
}

async function inspectLocalFile(filePath, computeHash = true) {
  if (!filePath || !path.isAbsolute(filePath)) {
    throw new Error("本地文件必须提供绝对路径");
  }
  const st = await fs.stat(filePath).catch(() => null);
  if (!st?.isFile()) {
    throw new Error("文件不存在或不是普通文件：" + filePath);
  }
  let hash = "";
  if (computeHash) {
    const h = crypto.createHash("sha256");
    for await (const chunk of createReadStream(filePath)) h.update(chunk);
    hash = h.digest("hex");
  }
  return {
    byteSize: st.size,
    mimeType: guessMime(filePath),
    contentHash: hash,
  };
}

function parseJson(text, fallback) {
  if (!text) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function slugify(input) {
  const clean = String(input || "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return clean || "project-" + crypto.randomBytes(3).toString("hex");
}

function mapPersona(row) {
  if (!row) return null;
  const parsedConfig = parseJson(row.publish_config, {});
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    tagline: row.tagline,
    soulMarkdown: row.soul_markdown,
    avatarUrl: row.avatar_url || "",
    publishConfig: {
      ...DEFAULT_PUBLISH_CONFIG,
      ...parsedConfig,
      channels: {
        ...(parsedConfig?.channels || {}),
      },
      voiceConfig: normalizeVoiceConfig(parsedConfig?.voiceConfig, DEFAULT_VOICE_CONFIG),
    },
    isDefault: Boolean(row.is_default),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapPersonaDoc(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    personaId: row.persona_id,
    slug: row.slug,
    title: row.title,
    category: row.category || "guide",
    contentMarkdown: row.content_markdown || "",
    sortOrder: Number(row.sort_order || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapProject(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    personaId: row.persona_id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    styleRecipe: row.style_recipe,
    voiceConfig: normalizeProjectVoiceConfig(parseJson(row.voice_config, {})),
    templateEpisodeId: row.template_episode_id || null,
    status: row.status,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapEpisode(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    projectId: row.project_id,
    episodeNo: row.episode_no,
    title: row.title,
    summary: row.summary,
    status: row.status,
    activeScriptVersionId: row.active_script_version_id || null,
    activeStoryboardVersionId: row.active_storyboard_version_id || null,
    activeVideoVersionId: row.active_video_version_id || null,
    platformOverrides: parseJson(row.platform_overrides, {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapScriptVersion(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    episodeId: row.episode_id,
    versionNo: row.version_no,
    contentMarkdown: row.content_markdown,
    changeNote: row.change_note,
    source: row.source,
    createdAt: row.created_at,
  };
}

function mapStoryboardVersion(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    episodeId: row.episode_id,
    versionNo: row.version_no,
    stage: row.stage || "rough",
    contentMarkdown: row.content_markdown,
    audioDurationSeconds: row.audio_duration_seconds ?? null,
    changeNote: row.change_note,
    source: row.source,
    createdAt: row.created_at,
  };
}

function mapVideoVersion(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    episodeId: row.episode_id,
    versionNo: row.version_no,
    label: row.label,
    storageDriver: row.storage_driver,
    storageKey: row.storage_key,
    contentHash: row.content_hash,
    byteSize: row.byte_size,
    durationSeconds: row.duration_seconds ?? null,
    mimeType: row.mime_type,
    coverLandscapeKey: row.cover_landscape_key || "",
    coverPortraitKey: row.cover_portrait_key || "",
    note: row.note,
    createdAt: row.created_at,
  };
}

function mapAsset(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    scope: row.scope,
    scopeId: row.scope_id,
    kind: row.kind,
    name: row.name,
    usageNote: row.usage_note,
    storageDriver: row.storage_driver,
    storageKey: row.storage_key,
    contentHash: row.content_hash || "",
    byteSize: row.byte_size ?? 0,
    mimeType: row.mime_type || "application/octet-stream",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function createStudioStore(dataDir) {
  await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
  const dbPath = path.join(dataDir, "omnipost.db");
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT,
      name TEXT NOT NULL DEFAULT '',
      credential_digest TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS api_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      prefix TEXT NOT NULL,
      digest TEXT NOT NULL UNIQUE,
      revoked_at TEXT,
      last_used_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS personas (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      tagline TEXT NOT NULL DEFAULT '',
      soul_markdown TEXT NOT NULL DEFAULT '',
      avatar_url TEXT NOT NULL DEFAULT '',
      publish_config TEXT NOT NULL DEFAULT '{}',
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS persona_docs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      persona_id TEXT NOT NULL REFERENCES personas(id) ON DELETE CASCADE,
      slug TEXT NOT NULL,
      title TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'guide',
      content_markdown TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (persona_id, slug)
    );

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      persona_id TEXT NOT NULL REFERENCES personas(id) ON DELETE CASCADE,
      slug TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      style_recipe TEXT NOT NULL DEFAULT '',
      voice_config TEXT NOT NULL DEFAULT '{}',
      template_episode_id TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (persona_id, slug)
    );

    CREATE TABLE IF NOT EXISTS episodes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      episode_no INTEGER NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'scripting',
      active_script_version_id TEXT,
      active_video_version_id TEXT,
      platform_overrides TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (project_id, episode_no)
    );

    CREATE TABLE IF NOT EXISTS script_versions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      episode_id TEXT NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
      version_no INTEGER NOT NULL,
      content_markdown TEXT NOT NULL,
      change_note TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'user',
      created_at TEXT NOT NULL,
      UNIQUE (episode_id, version_no)
    );

    CREATE TABLE IF NOT EXISTS storyboard_versions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      episode_id TEXT NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
      version_no INTEGER NOT NULL,
      stage TEXT NOT NULL DEFAULT 'rough',
      content_markdown TEXT NOT NULL,
      audio_duration_seconds REAL,
      change_note TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'user',
      created_at TEXT NOT NULL,
      UNIQUE (episode_id, version_no)
    );

    CREATE TABLE IF NOT EXISTS video_versions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      episode_id TEXT NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
      version_no INTEGER NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      storage_driver TEXT NOT NULL DEFAULT 'local_fs',
      storage_key TEXT NOT NULL,
      content_hash TEXT NOT NULL DEFAULT '',
      byte_size INTEGER NOT NULL DEFAULT 0,
      duration_seconds REAL,
      mime_type TEXT NOT NULL DEFAULT 'video/mp4',
      cover_landscape_key TEXT NOT NULL DEFAULT '',
      cover_portrait_key TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      UNIQUE (episode_id, version_no)
    );

    CREATE TABLE IF NOT EXISTS assets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      scope TEXT NOT NULL CHECK (scope IN ('persona', 'project')),
      scope_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      usage_note TEXT NOT NULL DEFAULT '',
      storage_driver TEXT NOT NULL DEFAULT 'local_fs',
      storage_key TEXT NOT NULL,
      content_hash TEXT NOT NULL DEFAULT '',
      byte_size INTEGER NOT NULL DEFAULT 0,
      mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS episode_publishes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      episode_id TEXT NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
      video_version_id TEXT,
      job_id TEXT NOT NULL,
      platforms TEXT NOT NULL DEFAULT '[]',
      mode TEXT NOT NULL DEFAULT 'draft',
      schedule_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pronunciation_entries (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      scope TEXT NOT NULL CHECK (scope IN ('persona', 'project')),
      scope_id TEXT NOT NULL,
      word TEXT NOT NULL,
      indextts TEXT NOT NULL DEFAULT '',
      edge TEXT NOT NULL DEFAULT '',
      align_hint TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'polyphone',
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (scope, scope_id, word)
    );

    CREATE INDEX IF NOT EXISTS idx_projects_persona ON projects(user_id, persona_id, sort_order, created_at);
    CREATE INDEX IF NOT EXISTS idx_episodes_project ON episodes(user_id, project_id, episode_no);
    CREATE INDEX IF NOT EXISTS idx_assets_scope ON assets(user_id, scope, scope_id);
    CREATE INDEX IF NOT EXISTS idx_persona_docs ON persona_docs(user_id, persona_id, sort_order, created_at);
    CREATE INDEX IF NOT EXISTS idx_ep_publishes_episode ON episode_publishes(user_id, episode_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS articles (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      persona_id TEXT NOT NULL REFERENCES personas(id) ON DELETE CASCADE,
      project_id TEXT,
      slug TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      content_markdown TEXT NOT NULL DEFAULT '',
      cover_image_key TEXT NOT NULL DEFAULT '',
      assets TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'drafting',
      wechat_published_at TEXT,
      source TEXT NOT NULL DEFAULT 'user',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS article_publishes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      article_id TEXT NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
      job_id TEXT NOT NULL,
      platform TEXT NOT NULL DEFAULT 'wechat',
      mode TEXT NOT NULL DEFAULT 'draft',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_pronunciation_scope ON pronunciation_entries(user_id, scope, scope_id);
    CREATE INDEX IF NOT EXISTS idx_articles_persona ON articles(user_id, persona_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_article_publishes ON article_publishes(user_id, article_id, created_at DESC);
  `);

  // Safe migration for existing databases created before publish_config existed.
  const storage = createStorageProvider({ cacheDir: path.join(dataDir, "oss-cache") });
  const personaCols = db.prepare(`PRAGMA table_info(personas)`).all();
  if (!personaCols.some((c) => c.name === "publish_config")) {
    db.exec(`ALTER TABLE personas ADD COLUMN publish_config TEXT NOT NULL DEFAULT '{}'`);
  }
  const episodeCols = db.prepare(`PRAGMA table_info(episodes)`).all();
  if (!episodeCols.some((c) => c.name === "active_storyboard_version_id")) {
    db.exec(`ALTER TABLE episodes ADD COLUMN active_storyboard_version_id TEXT`);
  }
  const projectCols = db.prepare(`PRAGMA table_info(projects)`).all();
  if (!projectCols.some((c) => c.name === "voice_config")) {
    db.exec(`ALTER TABLE projects ADD COLUMN voice_config TEXT NOT NULL DEFAULT '{}'`);
  }

  // Seed default local user + default persona so local mode works with zero setup.
  const ts = nowIso();
  db.prepare(
    `INSERT OR IGNORE INTO users (id, email, name, created_at) VALUES (?, ?, ?, ?)`,
  ).run(DEFAULT_USER_ID, "local@omnipost.local", "默认创作者", ts);
  db.prepare(
    `INSERT OR IGNORE INTO personas (id, user_id, name, tagline, soul_markdown, publish_config, is_default, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
  ).run(
    DEFAULT_PERSONA_ID,
    DEFAULT_USER_ID,
    "默认人设",
    "用一致的品味与克制的表达，持续创作有生命力的系列内容。",
    "# 表达原则\n- 保持同一视角与克制语调，不煽情、不喊口号。\n- 跨主题保持统一的叙事节奏与审美气质。\n\n# 禁忌\n- 不在正文里堆砌空洞热词与硬广。",
    JSON.stringify(DEFAULT_PUBLISH_CONFIG),
    ts,
    ts,
  );

  // Seed starter guide docs for the default persona if none exist yet.
  const existingDocCount = Number(
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM persona_docs WHERE user_id = ? AND persona_id = ?`)
      .get(DEFAULT_USER_ID, DEFAULT_PERSONA_ID)?.cnt || 0,
  );
  if (existingDocCount === 0) {
    const seedDocs = [
      {
        id: "doc-article-guide",
        slug: "article-guide",
        title: "文章写作规范",
        category: "guide",
        sortOrder: 1,
        content:
          "# 文章写作规范\n\n## 结构要求\n- 开头 3 句内抛清核心问题或反常识观察，不做冗长铺垫。\n- 每段只讲一个意思，优先短句，适当留白。\n\n## 事实与出处\n- 引用古籍或经典原话时标明篇名，不把个人演绎混作原文。\n- 避免空洞形容词、感叹号堆砌与营销号腔调。",
      },
      {
        id: "doc-script-guide",
        slug: "script-guide",
        title: "脚本写作规范",
        category: "guide",
        sortOrder: 2,
        content:
          "# 脚本写作规范\n\n## 节奏与时长\n- 前 3–6 秒给出可回答的问题或强画面切入。\n- 单期控制在 1–3 分钟，每一节脚本按镜头/场景分段。\n\n## 口播与字幕\n- 适合朗读的口语化短句，单行字幕控制在 14–18 字内。\n- 进入 TTS 配音前必须完成中文多音字与专有名词读音核查。",
      },
    ];
    const insertDoc = db.prepare(
      `INSERT OR IGNORE INTO persona_docs (id, user_id, persona_id, slug, title, category, content_markdown, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const d of seedDocs) {
      insertDoc.run(
        d.id,
        DEFAULT_USER_ID,
        DEFAULT_PERSONA_ID,
        d.slug,
        d.title,
        d.category,
        d.content,
        d.sortOrder,
        ts,
        ts,
      );
    }
  }

  function resolvePersonaRow(userId, personaId) {
    if (personaId) {
      return db
        .prepare(`SELECT * FROM personas WHERE user_id = ? AND id = ?`)
        .get(userId, personaId);
    }
    return (
      db
        .prepare(
          `SELECT * FROM personas WHERE user_id = ? ORDER BY is_default DESC, created_at ASC LIMIT 1`,
        )
        .get(userId) || null
    );
  }

  function resolveProjectRow(userId, idOrSlug) {
    if (!idOrSlug) return null;
    return (
      db
        .prepare(
          `SELECT * FROM projects WHERE user_id = ? AND (id = ? OR slug = ?) LIMIT 1`,
        )
        .get(userId, idOrSlug, idOrSlug) || null
    );
  }

  function listAssets(userId, scope, scopeId) {
    let rows;
    if (scope && scopeId) {
      rows = db
        .prepare(
          `SELECT * FROM assets WHERE user_id = ? AND scope = ? AND scope_id = ? ORDER BY created_at ASC`,
        )
        .all(userId, scope, scopeId);
    } else if (scope) {
      rows = db
        .prepare(
          `SELECT * FROM assets WHERE user_id = ? AND scope = ? ORDER BY created_at ASC`,
        )
        .all(userId, scope);
    } else {
      rows = db
        .prepare(
          `SELECT * FROM assets WHERE user_id = ? ORDER BY scope ASC, created_at ASC`,
        )
        .all(userId);
    }
    return rows.map(mapAsset);
  }

  function getAssetById(userId, id) {
    return mapAsset(
      db
        .prepare(`SELECT * FROM assets WHERE user_id = ? AND id = ?`)
        .get(userId, id),
    );
  }

  async function upsertAsset(userId, input = {}) {
    const scope = input.scope === "project" ? "project" : "persona";
    let scopeId = input.scopeId;
    if (scope === "persona") {
      const persona = resolvePersonaRow(userId, scopeId);
      if (!persona) throw new Error("人设不存在");
      scopeId = persona.id;
    } else {
      const project = resolveProjectRow(userId, scopeId);
      if (!project) throw new Error("项目不存在");
      scopeId = project.id;
    }
    const kind = ASSET_KINDS.has(input.kind) ? input.kind : "other";
    const name = String(input.name || "").trim();
    if (!name) throw new Error("资产名称不能为空");
    const storageKey = String(input.storageKey || input.filePath || "").trim();
    if (!storageKey) throw new Error("资产文件路径不能为空");
    const storageDriver = input.storageDriver || "local_fs";
    let meta = {
      byteSize: Number(input.byteSize || 0),
      mimeType: input.mimeType || guessMime(storageKey),
      contentHash: String(input.contentHash || ""),
    };
    if (storageDriver === "local_fs" && path.isAbsolute(storageKey)) {
      const st = await fs.stat(storageKey).catch(() => null);
      if (st?.isFile()) {
        const shouldHash = st.size <= 64 * 1024 ** 2;
        meta = await inspectLocalFile(storageKey, shouldHash);
      }
    }
    const tsNow = nowIso();
    const usageNote = String(input.usageNote || "");
    const existing = input.id
      ? db
          .prepare(`SELECT * FROM assets WHERE user_id = ? AND id = ?`)
          .get(userId, input.id)
      : db
          .prepare(
            `SELECT * FROM assets WHERE user_id = ? AND scope = ? AND scope_id = ? AND name = ?`,
          )
          .get(userId, scope, scopeId, name);
    if (existing) {
      db.prepare(
        `UPDATE assets
         SET kind = ?, name = ?, usage_note = ?, storage_driver = ?, storage_key = ?,
             content_hash = ?, byte_size = ?, mime_type = ?, updated_at = ?
         WHERE user_id = ? AND id = ?`,
      ).run(
        kind,
        name,
        usageNote,
        storageDriver,
        storageKey,
        meta.contentHash,
        meta.byteSize,
        meta.mimeType,
        tsNow,
        userId,
        existing.id,
      );
      return getAssetById(userId, existing.id);
    }
    const id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO assets
       (id, user_id, scope, scope_id, kind, name, usage_note, storage_driver, storage_key, content_hash, byte_size, mime_type, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      userId,
      scope,
      scopeId,
      kind,
      name,
      usageNote,
      storageDriver,
      storageKey,
      meta.contentHash,
      meta.byteSize,
      meta.mimeType,
      tsNow,
      tsNow,
    );
    return getAssetById(userId, id);
  }

  function deleteAsset(userId, id) {
    const res = db
      .prepare(`DELETE FROM assets WHERE user_id = ? AND id = ?`)
      .run(userId, id);
    if (!res.changes) throw new Error("资产不存在");
    return { ok: true, id };
  }

  function listPersonas(userId) {
    return db
      .prepare(
        `SELECT * FROM personas WHERE user_id = ? ORDER BY is_default DESC, created_at ASC`,
      )
      .all(userId)
      .map(mapPersona);
  }

  function listPersonaDocs(userId, personaId) {
    const persona = resolvePersonaRow(userId, personaId);
    if (!persona) return [];
    return db
      .prepare(
        `SELECT * FROM persona_docs WHERE user_id = ? AND persona_id = ? ORDER BY sort_order ASC, created_at ASC`,
      )
      .all(userId, persona.id)
      .map(mapPersonaDoc);
  }

  function upsertPersonaDoc(userId, personaId, input = {}) {
    const persona = resolvePersonaRow(userId, personaId);
    if (!persona) throw new Error("人设不存在");
    const tsNow = nowIso();
    const existing = input.id
      ? db
          .prepare(`SELECT * FROM persona_docs WHERE user_id = ? AND persona_id = ? AND id = ?`)
          .get(userId, persona.id, input.id)
      : input.slug
        ? db
            .prepare(`SELECT * FROM persona_docs WHERE user_id = ? AND persona_id = ? AND slug = ?`)
            .get(userId, persona.id, slugify(input.slug))
        : null;
    if (existing) {
      const title =
        input.title !== undefined ? String(input.title).trim() : existing.title;
      if (!title) throw new Error("文档标题不能为空");
      const slug =
        input.slug !== undefined ? slugify(input.slug) : existing.slug;
      const category = DOC_CATEGORIES.has(input.category)
        ? input.category
        : existing.category;
      const contentMarkdown =
        input.contentMarkdown !== undefined
          ? String(input.contentMarkdown)
          : existing.content_markdown;
      const sortOrder =
        input.sortOrder !== undefined
          ? Number(input.sortOrder)
          : existing.sort_order;
      db.prepare(
        `UPDATE persona_docs
         SET slug = ?, title = ?, category = ?, content_markdown = ?, sort_order = ?, updated_at = ?
         WHERE user_id = ? AND id = ?`,
      ).run(slug, title, category, contentMarkdown, sortOrder, tsNow, userId, existing.id);
      return mapPersonaDoc(
        db.prepare(`SELECT * FROM persona_docs WHERE id = ?`).get(existing.id),
      );
    }
    const title = String(input.title || "").trim();
    if (!title) throw new Error("文档标题不能为空");
    const id = crypto.randomUUID();
    const slug = slugify(input.slug || title);
    const category = DOC_CATEGORIES.has(input.category) ? input.category : "guide";
    const last = db
      .prepare(`SELECT MAX(sort_order) AS max_ord FROM persona_docs WHERE persona_id = ?`)
      .get(persona.id);
    const sortOrder =
      input.sortOrder !== undefined
        ? Number(input.sortOrder)
        : Number(last?.max_ord || 0) + 1;
    db.prepare(
      `INSERT INTO persona_docs (id, user_id, persona_id, slug, title, category, content_markdown, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      userId,
      persona.id,
      slug,
      title,
      category,
      String(input.contentMarkdown || ""),
      sortOrder,
      tsNow,
      tsNow,
    );
    return mapPersonaDoc(db.prepare(`SELECT * FROM persona_docs WHERE id = ?`).get(id));
  }

  function deletePersonaDoc(userId, personaId, docId) {
    const persona = resolvePersonaRow(userId, personaId);
    if (!persona) throw new Error("人设不存在");
    const res = db
      .prepare(`DELETE FROM persona_docs WHERE user_id = ? AND persona_id = ? AND id = ?`)
      .run(userId, persona.id, docId);
    if (!res.changes) throw new Error("文档不存在");
    return { ok: true, id: docId };
  }

  function getPersona(userId, personaId) {
    const row = resolvePersonaRow(userId, personaId);
    if (!row) throw new Error("人设不存在");
    const persona = mapPersona(row);
    return {
      ...persona,
      docs: listPersonaDocs(userId, persona.id),
      assets: listAssets(userId, "persona", persona.id),
    };
  }

  function createPersona(userId, input = {}) {
    const name = String(input.name || "").trim();
    if (!name) throw new Error("人设名称不能为空");
    const id = crypto.randomUUID();
    const tsNow = nowIso();
    db.prepare(
      `INSERT INTO personas (id, user_id, name, tagline, soul_markdown, avatar_url, publish_config, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    ).run(
      id,
      userId,
      name,
      String(input.tagline || ""),
      String(input.soulMarkdown || ""),
      String(input.avatarUrl || ""),
      JSON.stringify(input.publishConfig || DEFAULT_PUBLISH_CONFIG),
      tsNow,
      tsNow,
    );
    return getPersona(userId, id);
  }

  function updatePersona(userId, personaId, patch = {}) {
    const existing = resolvePersonaRow(userId, personaId);
    if (!existing) throw new Error("人设不存在");
    const name =
      patch.name !== undefined ? String(patch.name).trim() : existing.name;
    if (!name) throw new Error("人设名称不能为空");
    const tagline =
      patch.tagline !== undefined ? String(patch.tagline) : existing.tagline;
    const soulMarkdown =
      patch.soulMarkdown !== undefined
        ? String(patch.soulMarkdown)
        : existing.soul_markdown;
    const avatarUrl =
      patch.avatarUrl !== undefined
        ? String(patch.avatarUrl)
        : existing.avatar_url;
    const publishConfig =
      patch.publishConfig !== undefined
        ? JSON.stringify(patch.publishConfig || {})
        : existing.publish_config || "{}";
    db.prepare(
      `UPDATE personas SET name = ?, tagline = ?, soul_markdown = ?, avatar_url = ?, publish_config = ?, updated_at = ?
       WHERE user_id = ? AND id = ?`,
    ).run(
      name,
      tagline,
      soulMarkdown,
      avatarUrl,
      publishConfig,
      nowIso(),
      userId,
      existing.id,
    );
    return getPersona(userId, existing.id);
  }

  function listProjects(userId, personaId) {
    const persona = resolvePersonaRow(userId, personaId);
    if (!persona) return [];
    const rows = db
      .prepare(
        `SELECT p.*,
                (SELECT COUNT(*) FROM episodes e WHERE e.project_id = p.id) AS episode_count,
                (SELECT COUNT(*) FROM video_versions v JOIN episodes e ON v.episode_id = e.id WHERE e.project_id = p.id) AS video_version_count
         FROM projects p
         WHERE p.user_id = ? AND p.persona_id = ?
         ORDER BY p.sort_order ASC, p.created_at DESC`,
      )
      .all(userId, persona.id);
    return rows.map((row) => ({
      ...mapProject(row),
      episodeCount: Number(row.episode_count || 0),
      videoVersionCount: Number(row.video_version_count || 0),
    }));
  }

  function upsertProject(userId, input = {}) {
    const persona = resolvePersonaRow(userId, input.personaId);
    if (!persona) throw new Error("人设不存在");
    const existing = input.id
      ? resolveProjectRow(userId, input.id)
      : input.slug
        ? resolveProjectRow(userId, input.slug)
        : null;
    const tsNow = nowIso();
    if (existing) {
      const title =
        input.title !== undefined
          ? String(input.title).trim()
          : existing.title;
      if (!title) throw new Error("项目名称不能为空");
      const slug =
        input.slug !== undefined ? slugify(input.slug) : existing.slug;
      const description =
        input.description !== undefined
          ? String(input.description)
          : existing.description;
      const styleRecipe =
        input.styleRecipe !== undefined
          ? String(input.styleRecipe)
          : existing.style_recipe;
      const voiceConfig =
        input.voiceConfig !== undefined
          ? JSON.stringify(normalizeProjectVoiceConfig(input.voiceConfig))
          : existing.voice_config || "{}";
      const templateEpisodeId =
        input.templateEpisodeId !== undefined
          ? input.templateEpisodeId || null
          : existing.template_episode_id;
      const status =
        input.status && PROJECT_STATUSES.has(input.status)
          ? input.status
          : existing.status;
      db.prepare(
        `UPDATE projects
         SET slug = ?, title = ?, description = ?, style_recipe = ?, voice_config = ?, template_episode_id = ?, status = ?, updated_at = ?
         WHERE user_id = ? AND id = ?`,
      ).run(
        slug,
        title,
        description,
        styleRecipe,
        voiceConfig,
        templateEpisodeId,
        status,
        tsNow,
        userId,
        existing.id,
      );
      return getProject(userId, existing.id);
    }
    const title = String(input.title || "").trim();
    if (!title) throw new Error("项目名称不能为空");
    const id = crypto.randomUUID();
    const slug = slugify(input.slug || title);
    const status = PROJECT_STATUSES.has(input.status) ? input.status : "active";
    db.prepare(
      `INSERT INTO projects
       (id, user_id, persona_id, slug, title, description, style_recipe, voice_config, template_episode_id, status, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      userId,
      persona.id,
      slug,
      title,
      String(input.description || ""),
      String(input.styleRecipe || ""),
      JSON.stringify(normalizeProjectVoiceConfig(input.voiceConfig || {})),
      input.templateEpisodeId || null,
      status,
      Number(input.sortOrder || 0),
      tsNow,
      tsNow,
    );
    return getProject(userId, id);
  }

  function deleteProject(userId, idOrSlug) {
    const existing = resolveProjectRow(userId, idOrSlug);
    if (!existing) throw new Error("项目不存在");
    db.prepare(`DELETE FROM projects WHERE user_id = ? AND id = ?`).run(
      userId,
      existing.id,
    );
    return { ok: true, id: existing.id };
  }

  function listEpisodes(userId, projectIdOrSlug) {
    const project = resolveProjectRow(userId, projectIdOrSlug);
    if (!project) throw new Error("项目不存在");
    const rows = db
      .prepare(
        `SELECT e.*,
                (SELECT COUNT(*) FROM script_versions s WHERE s.episode_id = e.id) AS script_version_count,
                (SELECT COUNT(*) FROM video_versions v WHERE v.episode_id = e.id) AS video_version_count,
                (SELECT version_no FROM script_versions s WHERE s.id = e.active_script_version_id) AS active_script_version_no,
                (SELECT version_no FROM video_versions v WHERE v.id = e.active_video_version_id) AS active_video_version_no
         FROM episodes e
         WHERE e.user_id = ? AND e.project_id = ?
         ORDER BY e.episode_no ASC, e.created_at ASC`,
      )
      .all(userId, project.id);
    return rows.map((row) => ({
      ...mapEpisode(row),
      scriptVersionCount: Number(row.script_version_count || 0),
      videoVersionCount: Number(row.video_version_count || 0),
      activeScriptVersionNo: row.active_script_version_no ?? null,
      activeVideoVersionNo: row.active_video_version_no ?? null,
    }));
  }

  function getProject(userId, idOrSlug) {
    const row = resolveProjectRow(userId, idOrSlug);
    if (!row) throw new Error("项目不存在");
    const project = mapProject(row);
    return {
      ...project,
      episodes: listEpisodes(userId, project.id),
      assets: listAssets(userId, "project", project.id),
    };
  }

  function getEpisode(userId, episodeId) {
    const row = db
      .prepare(`SELECT * FROM episodes WHERE user_id = ? AND id = ?`)
      .get(userId, episodeId);
    if (!row) throw new Error("分集不存在");
    const episode = mapEpisode(row);
    const scriptVersions = db
      .prepare(
        `SELECT * FROM script_versions WHERE user_id = ? AND episode_id = ? ORDER BY version_no DESC`,
      )
      .all(userId, episode.id)
      .map(mapScriptVersion);
    const storyboardVersions = db
      .prepare(
        `SELECT * FROM storyboard_versions WHERE user_id = ? AND episode_id = ? ORDER BY version_no DESC`,
      )
      .all(userId, episode.id)
      .map(mapStoryboardVersion);
    const videoVersions = db
      .prepare(
        `SELECT * FROM video_versions WHERE user_id = ? AND episode_id = ? ORDER BY version_no DESC`,
      )
      .all(userId, episode.id)
      .map(mapVideoVersion);
    const publishes = db
      .prepare(
        `SELECT * FROM episode_publishes WHERE user_id = ? AND episode_id = ? ORDER BY created_at DESC`,
      )
      .all(userId, episode.id)
      .map((p) => ({
        id: p.id,
        episodeId: p.episode_id,
        videoVersionId: p.video_version_id || null,
        jobId: p.job_id,
        platforms: parseJson(p.platforms, []),
        mode: p.mode,
        scheduleAt: p.schedule_at || null,
        createdAt: p.created_at,
      }));
    return {
      ...episode,
      scriptVersions,
      storyboardVersions,
      videoVersions,
      publishes,
    };
  }

  function getProjectContext(userId, idOrSlug) {
    const project = getProject(userId, idOrSlug);
    const persona = getPersona(userId, project.personaId);
    const voiceConfig = resolveEffectiveVoiceConfig(persona, project);
    const templateEpisode = project.templateEpisodeId
      ? (() => {
          try {
            return getEpisode(userId, project.templateEpisodeId);
          } catch {
            return null;
          }
        })()
      : null;
    return {
      persona: {
        id: persona.id,
        name: persona.name,
        tagline: persona.tagline,
        soulMarkdown: persona.soulMarkdown,
        docs: persona.docs,
        publishConfig: persona.publishConfig,
      },
      project: {
        id: project.id,
        slug: project.slug,
        title: project.title,
        description: project.description,
        styleRecipe: project.styleRecipe,
        voiceConfig: project.voiceConfig,
        templateEpisodeId: project.templateEpisodeId,
        status: project.status,
      },
      voiceConfig,
      templateEpisode: templateEpisode
        ? {
            id: templateEpisode.id,
            episodeNo: templateEpisode.episodeNo,
            title: templateEpisode.title,
            activeScript:
              templateEpisode.scriptVersions.find(
                (s) => s.id === templateEpisode.activeScriptVersionId,
              ) || templateEpisode.scriptVersions[0] || null,
            activeVideo:
              templateEpisode.videoVersions.find(
                (v) => v.id === templateEpisode.activeVideoVersionId,
              ) || templateEpisode.videoVersions[0] || null,
          }
        : null,
      assets: {
        persona: persona.assets,
        project: project.assets,
      },
      episodes: project.episodes,
    };
  }

  function saveScriptVersion(userId, episodeId, input = {}) {
    const episodeRow = db
      .prepare(`SELECT * FROM episodes WHERE user_id = ? AND id = ?`)
      .get(userId, episodeId);
    if (!episodeRow) throw new Error("分集不存在");
    const contentMarkdown = String(input.contentMarkdown ?? "");
    if (!contentMarkdown.trim()) throw new Error("脚本正文不能为空");
    const last = db
      .prepare(
        `SELECT MAX(version_no) AS max_ver FROM script_versions WHERE episode_id = ?`,
      )
      .get(episodeId);
    const versionNo = Number(last?.max_ver || 0) + 1;
    const id = crypto.randomUUID();
    const tsNow = nowIso();
    const source = input.source === "mcp" ? "mcp" : "user";
    db.prepare(
      `INSERT INTO script_versions (id, user_id, episode_id, version_no, content_markdown, change_note, source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      userId,
      episodeId,
      versionNo,
      contentMarkdown,
      String(input.changeNote || ""),
      source,
      tsNow,
    );
    db.prepare(
      `UPDATE episodes SET active_script_version_id = ?, updated_at = ? WHERE user_id = ? AND id = ?`,
    ).run(id, tsNow, userId, episodeId);
    return mapScriptVersion(
      db.prepare(`SELECT * FROM script_versions WHERE id = ?`).get(id),
    );
  }

  function saveStoryboardVersion(userId, episodeId, input = {}) {
    const episodeRow = db
      .prepare(`SELECT * FROM episodes WHERE user_id = ? AND id = ?`)
      .get(userId, episodeId);
    if (!episodeRow) throw new Error("分集不存在");
    const contentMarkdown = String(input.contentMarkdown ?? "");
    if (!contentMarkdown.trim()) throw new Error("分镜表正文不能为空");
    const stage = STORYBOARD_STAGES.has(input.stage) ? input.stage : "rough";
    const last = db
      .prepare(
        `SELECT MAX(version_no) AS max_ver FROM storyboard_versions WHERE episode_id = ?`,
      )
      .get(episodeId);
    const versionNo = Number(last?.max_ver || 0) + 1;
    const id = crypto.randomUUID();
    const tsNow = nowIso();
    const source = input.source === "mcp" ? "mcp" : "user";
    const audioDurationSeconds = Number.isFinite(Number(input.audioDurationSeconds))
      ? Number(input.audioDurationSeconds)
      : null;
    db.prepare(
      `INSERT INTO storyboard_versions (id, user_id, episode_id, version_no, stage, content_markdown, audio_duration_seconds, change_note, source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      userId,
      episodeId,
      versionNo,
      stage,
      contentMarkdown,
      audioDurationSeconds,
      String(input.changeNote || ""),
      source,
      tsNow,
    );
    db.prepare(
      `UPDATE episodes SET active_storyboard_version_id = ?, updated_at = ? WHERE user_id = ? AND id = ?`,
    ).run(id, tsNow, userId, episodeId);
    return mapStoryboardVersion(
      db.prepare(`SELECT * FROM storyboard_versions WHERE id = ?`).get(id),
    );
  }

  function upsertEpisode(userId, projectIdOrSlug, input = {}) {
    const project = resolveProjectRow(userId, projectIdOrSlug);
    if (!project) throw new Error("项目不存在");
    const tsNow = nowIso();
    let existing = input.id
      ? db
          .prepare(
            `SELECT * FROM episodes WHERE user_id = ? AND project_id = ? AND id = ?`,
          )
          .get(userId, project.id, input.id)
      : null;
    if (!existing && Number.isInteger(Number(input.episodeNo))) {
      existing = db
        .prepare(
          `SELECT * FROM episodes WHERE user_id = ? AND project_id = ? AND episode_no = ?`,
        )
        .get(userId, project.id, Number(input.episodeNo));
    }
    let episodeId;
    if (existing) {
      episodeId = existing.id;
      const title =
        input.title !== undefined
          ? String(input.title).trim()
          : existing.title;
      if (!title) throw new Error("分集标题不能为空");
      const summary =
        input.summary !== undefined
          ? String(input.summary)
          : existing.summary;
      const status =
        input.status && EPISODE_STATUSES.has(input.status)
          ? input.status
          : existing.status;
      const overrides =
        input.platformOverrides !== undefined
          ? JSON.stringify(input.platformOverrides || {})
          : existing.platform_overrides;
      db.prepare(
        `UPDATE episodes SET title = ?, summary = ?, status = ?, platform_overrides = ?, updated_at = ?
         WHERE user_id = ? AND id = ?`,
      ).run(title, summary, status, overrides, tsNow, userId, episodeId);
    } else {
      const title = String(input.title || "").trim();
      if (!title) throw new Error("分集标题不能为空");
      let episodeNo = Number(input.episodeNo);
      if (!Number.isInteger(episodeNo) || episodeNo < 1) {
        const last = db
          .prepare(
            `SELECT MAX(episode_no) AS max_no FROM episodes WHERE project_id = ?`,
          )
          .get(project.id);
        episodeNo = Number(last?.max_no || 0) + 1;
      }
      episodeId = crypto.randomUUID();
      const status = EPISODE_STATUSES.has(input.status)
        ? input.status
        : "scripting";
      db.prepare(
        `INSERT INTO episodes
         (id, user_id, project_id, episode_no, title, summary, status, platform_overrides, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        episodeId,
        userId,
        project.id,
        episodeNo,
        title,
        String(input.summary || ""),
        status,
        JSON.stringify(input.platformOverrides || {}),
        tsNow,
        tsNow,
      );
    }
    if (input.scriptMarkdown && String(input.scriptMarkdown).trim()) {
      saveScriptVersion(userId, episodeId, {
        contentMarkdown: input.scriptMarkdown,
        changeNote: input.changeNote || "同步脚本",
        source: input.source || "mcp",
      });
    }
    return getEpisode(userId, episodeId);
  }

  function syncEpisodes(userId, projectIdOrSlug, items = [], source = "mcp") {
    if (!Array.isArray(items) || !items.length) {
      throw new Error("请提供至少一条分集数据");
    }
    const results = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      results.push(
        upsertEpisode(userId, projectIdOrSlug, {
          ...item,
          episodeNo: item.episodeNo ?? i + 1,
          source: item.source || source,
        }),
      );
    }
    return results;
  }

  function updateEpisode(userId, episodeId, patch = {}) {
    const existing = db
      .prepare(`SELECT * FROM episodes WHERE user_id = ? AND id = ?`)
      .get(userId, episodeId);
    if (!existing) throw new Error("分集不存在");
    const title =
      patch.title !== undefined ? String(patch.title).trim() : existing.title;
    if (!title) throw new Error("分集标题不能为空");
    const summary =
      patch.summary !== undefined ? String(patch.summary) : existing.summary;
    const status =
      patch.status && EPISODE_STATUSES.has(patch.status)
        ? patch.status
        : existing.status;
    const activeScriptVersionId =
      patch.activeScriptVersionId !== undefined
        ? patch.activeScriptVersionId || null
        : existing.active_script_version_id;
    const activeVideoVersionId =
      patch.activeVideoVersionId !== undefined
        ? patch.activeVideoVersionId || null
        : existing.active_video_version_id;
    const platformOverrides =
      patch.platformOverrides !== undefined
        ? JSON.stringify(patch.platformOverrides || {})
        : existing.platform_overrides;
    db.prepare(
      `UPDATE episodes
       SET title = ?, summary = ?, status = ?, active_script_version_id = ?, active_video_version_id = ?, platform_overrides = ?, updated_at = ?
       WHERE user_id = ? AND id = ?`,
    ).run(
      title,
      summary,
      status,
      activeScriptVersionId,
      activeVideoVersionId,
      platformOverrides,
      nowIso(),
      userId,
      episodeId,
    );
    return getEpisode(userId, episodeId);
  }

  function deleteEpisode(userId, episodeId) {
    const res = db
      .prepare(`DELETE FROM episodes WHERE user_id = ? AND id = ?`)
      .run(userId, episodeId);
    if (!res.changes) throw new Error("分集不存在");
    return { ok: true, id: episodeId };
  }

  async function registerVideoVersion(userId, episodeId, input = {}) {
    const episodeRow = db
      .prepare(`SELECT * FROM episodes WHERE user_id = ? AND id = ?`)
      .get(userId, episodeId);
    if (!episodeRow) throw new Error("分集不存在");
    const storageDriver = input.storageDriver || "local_fs";
    const storageKey = String(input.filePath || input.storageKey || "").trim();
    let meta = {
      byteSize: Number(input.byteSize || 0),
      mimeType: input.mimeType || guessMime(storageKey),
      contentHash: String(input.contentHash || ""),
    };
    if (storageDriver !== "oss") {
      meta = await inspectLocalFile(storageKey, true);
      if (!meta.mimeType.startsWith("video/")) {
        throw new Error("仅支持 mp4 / mov / webm 视频文件");
      }
    }
    const coverLandscapeKey = String(
      input.coverLandscape || input.coverLandscapeKey || "",
    ).trim();
    const coverPortraitKey = String(
      input.coverPortrait || input.coverPortraitKey || "",
    ).trim();
    if (coverLandscapeKey && path.isAbsolute(coverLandscapeKey)) {
      await inspectLocalFile(coverLandscapeKey, false);
    }
    if (coverPortraitKey && path.isAbsolute(coverPortraitKey)) {
      await inspectLocalFile(coverPortraitKey, false);
    }
    const last = db
      .prepare(
        `SELECT MAX(version_no) AS max_ver FROM video_versions WHERE episode_id = ?`,
      )
      .get(episodeId);
    const versionNo = Number(last?.max_ver || 0) + 1;
    const id = crypto.randomUUID();
    const tsNow = nowIso();
    const label = String(input.label || `v${versionNo}`).trim();
    db.prepare(
      `INSERT INTO video_versions
       (id, user_id, episode_id, version_no, label, storage_driver, storage_key, content_hash, byte_size, duration_seconds, mime_type, cover_landscape_key, cover_portrait_key, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      userId,
      episodeId,
      versionNo,
      label,
      storageDriver,
      storageKey,
      meta.contentHash,
      meta.byteSize,
      Number.isFinite(Number(input.durationSeconds))
        ? Number(input.durationSeconds)
        : null,
      meta.mimeType,
      coverLandscapeKey,
      coverPortraitKey,
      String(input.note || ""),
      tsNow,
    );
    const nextStatus =
      episodeRow.status === "scripting" || episodeRow.status === "producing"
        ? "ready"
        : episodeRow.status;
    db.prepare(
      `UPDATE episodes SET active_video_version_id = ?, status = ?, updated_at = ? WHERE user_id = ? AND id = ?`,
    ).run(id, nextStatus, tsNow, userId, episodeId);
    return mapVideoVersion(
      db.prepare(`SELECT * FROM video_versions WHERE id = ?`).get(id),
    );
  }

  function getVideoVersion(userId, versionId) {
    return mapVideoVersion(
      db
        .prepare(`SELECT * FROM video_versions WHERE user_id = ? AND id = ?`)
        .get(userId, versionId),
    );
  }

  function linkPublishJob(userId, input) {
    const id = crypto.randomUUID();
    const tsNow = nowIso();
    db.prepare(
      `INSERT INTO episode_publishes (id, user_id, episode_id, video_version_id, job_id, platforms, mode, schedule_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      userId,
      input.episodeId,
      input.videoVersionId || null,
      input.jobId,
      JSON.stringify(input.platforms || []),
      input.mode || "draft",
      input.scheduleAt || null,
      tsNow,
    );
    return { id, ...input, createdAt: tsNow };
  }

  const LEXICON_CATEGORIES = new Set([
    "polyphone",
    "terminology",
    "foreign",
    "sandhi",
    "other",
  ]);

  function mapLexiconEntry(row) {
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      scope: row.scope,
      scopeId: row.scope_id,
      word: row.word,
      indextts: row.indextts || "",
      edge: row.edge || "",
      alignHint: row.align_hint || "",
      category: row.category || "polyphone",
      note: row.note || "",
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function resolveLexiconScope(userId, scope, scopeId) {
    const cleanScope = scope === "project" ? "project" : "persona";
    if (cleanScope === "persona") {
      const p = resolvePersonaRow(userId, scopeId);
      if (!p) throw new Error("人设不存在");
      return { scope: "persona", scopeId: p.id };
    }
    const proj = resolveProjectRow(userId, scopeId);
    if (!proj) throw new Error("项目不存在");
    return { scope: "project", scopeId: proj.id };
  }

  function listLexiconEntries(userId, scope, scopeId) {
    let rows;
    if (scope && scopeId) {
      const resolved = resolveLexiconScope(userId, scope, scopeId);
      rows = db
        .prepare(
          `SELECT * FROM pronunciation_entries WHERE user_id = ? AND scope = ? AND scope_id = ? ORDER BY LENGTH(word) DESC, updated_at DESC`,
        )
        .all(userId, resolved.scope, resolved.scopeId);
    } else if (scope) {
      rows = db
        .prepare(
          `SELECT * FROM pronunciation_entries WHERE user_id = ? AND scope = ? ORDER BY LENGTH(word) DESC, updated_at DESC`,
        )
        .all(userId, scope === "project" ? "project" : "persona");
    } else {
      rows = db
        .prepare(
          `SELECT * FROM pronunciation_entries WHERE user_id = ? ORDER BY scope ASC, LENGTH(word) DESC, updated_at DESC`,
        )
        .all(userId);
    }
    return rows.map(mapLexiconEntry);
  }

  function upsertLexiconEntries(userId, input = {}) {
    const resolved = resolveLexiconScope(userId, input.scope, input.scopeId);
    const items = Array.isArray(input.entries) ? input.entries : [input];
    if (!items.length) throw new Error("请提供至少一条正音词条");
    const tsNow = nowIso();
    const out = [];
    for (const item of items) {
      const word = String(item.word || "").trim();
      if (!word) continue;
      const indextts = String(item.indextts ?? "").trim();
      const edge = String(item.edge ?? "").trim();
      const alignHint = String(item.alignHint ?? item.align_hint ?? "").trim();
      const category = LEXICON_CATEGORIES.has(item.category)
        ? item.category
        : "polyphone";
      const note = String(item.note ?? "").trim();
      const existing = item.id
        ? db
            .prepare(
              `SELECT * FROM pronunciation_entries WHERE user_id = ? AND id = ?`,
            )
            .get(userId, item.id)
        : db
            .prepare(
              `SELECT * FROM pronunciation_entries WHERE user_id = ? AND scope = ? AND scope_id = ? AND word = ?`,
            )
            .get(userId, resolved.scope, resolved.scopeId, word);
      if (existing) {
        db.prepare(
          `UPDATE pronunciation_entries
           SET word = ?, indextts = ?, edge = ?, align_hint = ?, category = ?, note = ?, updated_at = ?
           WHERE user_id = ? AND id = ?`,
        ).run(
          word,
          indextts,
          edge,
          alignHint,
          category,
          note,
          tsNow,
          userId,
          existing.id,
        );
        out.push(
          mapLexiconEntry(
            db
              .prepare(`SELECT * FROM pronunciation_entries WHERE id = ?`)
              .get(existing.id),
          ),
        );
      } else {
        const id = crypto.randomUUID();
        db.prepare(
          `INSERT INTO pronunciation_entries
           (id, user_id, scope, scope_id, word, indextts, edge, align_hint, category, note, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          userId,
          resolved.scope,
          resolved.scopeId,
          word,
          indextts,
          edge,
          alignHint,
          category,
          note,
          tsNow,
          tsNow,
        );
        out.push(
          mapLexiconEntry(
            db.prepare(`SELECT * FROM pronunciation_entries WHERE id = ?`).get(id),
          ),
        );
      }
    }
    return { ok: true, count: out.length, entries: out };
  }

  function deleteLexiconEntry(userId, id) {
    const res = db
      .prepare(`DELETE FROM pronunciation_entries WHERE user_id = ? AND id = ?`)
      .run(userId, id);
    if (!res.changes) throw new Error("词条不存在");
    return { ok: true, id };
  }

  function getMergedLexicon(userId, projectIdOrSlug) {
    const project = resolveProjectRow(userId, projectIdOrSlug);
    if (!project) throw new Error("项目不存在");
    const personaEntries = listLexiconEntries(
      userId,
      "persona",
      project.persona_id,
    );
    const projectEntries = listLexiconEntries(userId, "project", project.id);
    const merged = new Map();
    for (const e of personaEntries) merged.set(e.word, e);
    for (const e of projectEntries) merged.set(e.word, e);
    const entries = [...merged.values()].sort(
      (a, b) => b.word.length - a.word.length || a.word.localeCompare(b.word),
    );
    return {
      schema: "omnipost-lexicon-v1",
      projectId: project.id,
      projectSlug: project.slug,
      projectTitle: project.title,
      description: `《${project.title}》合并正音词库（人设通用词库 + 系列专名词库，按词长倒序匹配；字幕始终保持原字）。`,
      entries,
    };
  }

  const ARTICLE_STATUSES = new Set(["drafting", "ready", "published"]);

  function mapArticle(row) {
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      personaId: row.persona_id,
      projectId: row.project_id || null,
      slug: row.slug,
      title: row.title,
      summary: row.summary || "",
      contentMarkdown: row.content_markdown || "",
      coverImageKey: row.cover_image_key || "",
      assets: parseJson(row.assets, []),
      status: row.status || "drafting",
      wechatPublishedAt: row.wechat_published_at || null,
      source: row.source || "user",
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function resolveArticleRow(userId, idOrSlug) {
    if (!idOrSlug) return null;
    return (
      db
        .prepare(
          `SELECT * FROM articles WHERE user_id = ? AND (id = ? OR slug = ?) LIMIT 1`,
        )
        .get(userId, idOrSlug, idOrSlug) || null
    );
  }

  function listArticles(userId, opts = {}) {
    const persona = resolvePersonaRow(userId, opts.personaId);
    if (!persona) return [];
    const clauses = ["a.user_id = ?", "a.persona_id = ?"];
    const params = [userId, persona.id];
    if (opts.projectId) {
      const proj = resolveProjectRow(userId, opts.projectId);
      if (proj) {
        clauses.push("a.project_id = ?");
        params.push(proj.id);
      }
    }
    if (opts.status && ARTICLE_STATUSES.has(opts.status)) {
      clauses.push("a.status = ?");
      params.push(opts.status);
    }
    const rows = db
      .prepare(
        `SELECT a.*,
                (SELECT COUNT(*) FROM article_publishes p WHERE p.article_id = a.id) AS publish_count,
                (SELECT job_id FROM article_publishes p WHERE p.article_id = a.id ORDER BY p.created_at DESC LIMIT 1) AS latest_job_id
         FROM articles a
         WHERE ${clauses.join(" AND ")}
         ORDER BY a.updated_at DESC, a.created_at DESC`,
      )
      .all(...params);
    return rows.map((row) => ({
      ...mapArticle(row),
      publishCount: Number(row.publish_count || 0),
      latestJobId: row.latest_job_id || null,
    }));
  }

  function getArticle(userId, idOrSlug) {
    const row = resolveArticleRow(userId, idOrSlug);
    if (!row) throw new Error("文章不存在");
    const article = mapArticle(row);
    const publishes = db
      .prepare(
        `SELECT * FROM article_publishes WHERE user_id = ? AND article_id = ? ORDER BY created_at DESC`,
      )
      .all(userId, article.id)
      .map((p) => ({
        id: p.id,
        articleId: p.article_id,
        jobId: p.job_id,
        platform: p.platform || "wechat",
        mode: p.mode || "draft",
        createdAt: p.created_at,
      }));
    return { ...article, publishes };
  }

  function upsertArticle(userId, input = {}) {
    const persona = resolvePersonaRow(userId, input.personaId);
    if (!persona) throw new Error("人设不存在");
    const existing = input.id
      ? resolveArticleRow(userId, input.id)
      : input.slug
        ? resolveArticleRow(userId, input.slug)
        : null;
    let projectId = existing?.project_id || null;
    if (input.projectId !== undefined) {
      if (!input.projectId) {
        projectId = null;
      } else {
        const proj = resolveProjectRow(userId, input.projectId);
        projectId = proj ? proj.id : null;
      }
    }
    const tsNow = nowIso();
    if (existing) {
      const title =
        input.title !== undefined
          ? String(input.title).trim()
          : existing.title;
      if (!title) throw new Error("文章标题不能为空");
      const slug =
        input.slug !== undefined ? slugify(input.slug) : existing.slug;
      const summary =
        input.summary !== undefined ? String(input.summary) : existing.summary;
      const contentMarkdown =
        input.contentMarkdown !== undefined
          ? String(input.contentMarkdown)
          : existing.content_markdown;
      const coverImageKey =
        input.coverImageKey !== undefined
          ? String(input.coverImageKey || "")
          : existing.cover_image_key;
      const assets =
        input.assets !== undefined
          ? JSON.stringify(Array.isArray(input.assets) ? input.assets : [])
          : existing.assets || "[]";
      const status =
        input.status && ARTICLE_STATUSES.has(input.status)
          ? input.status
          : existing.status;
      const wechatPublishedAt =
        input.wechatPublishedAt !== undefined
          ? input.wechatPublishedAt || null
          : existing.wechat_published_at;
      db.prepare(
        `UPDATE articles
         SET project_id = ?, slug = ?, title = ?, summary = ?, content_markdown = ?, cover_image_key = ?, assets = ?, status = ?, wechat_published_at = ?, updated_at = ?
         WHERE user_id = ? AND id = ?`,
      ).run(
        projectId,
        slug,
        title,
        summary,
        contentMarkdown,
        coverImageKey,
        assets,
        status,
        wechatPublishedAt,
        tsNow,
        userId,
        existing.id,
      );
      return getArticle(userId, existing.id);
    }
    const title = String(input.title || "").trim();
    if (!title) throw new Error("文章标题不能为空");
    const id = crypto.randomUUID();
    const baseSlug = slugify(input.slug || title);
    const slugExists = resolveArticleRow(userId, baseSlug);
    const slug = slugExists
      ? `${baseSlug}-${crypto.randomBytes(2).toString("hex")}`
      : baseSlug;
    const status = ARTICLE_STATUSES.has(input.status) ? input.status : "drafting";
    const source = input.source === "mcp" ? "mcp" : "user";
    db.prepare(
      `INSERT INTO articles
       (id, user_id, persona_id, project_id, slug, title, summary, content_markdown, cover_image_key, assets, status, wechat_published_at, source, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      userId,
      persona.id,
      projectId,
      slug,
      title,
      String(input.summary || ""),
      String(input.contentMarkdown || ""),
      String(input.coverImageKey || ""),
      JSON.stringify(Array.isArray(input.assets) ? input.assets : []),
      status,
      input.wechatPublishedAt || null,
      source,
      tsNow,
      tsNow,
    );
    return getArticle(userId, id);
  }

  function deleteArticle(userId, id) {
    const res = db
      .prepare(`DELETE FROM articles WHERE user_id = ? AND id = ?`)
      .run(userId, id);
    if (!res.changes) throw new Error("文章不存在");
    return { ok: true, id };
  }

  function linkArticlePublishJob(userId, input) {
    const id = crypto.randomUUID();
    const tsNow = nowIso();
    db.prepare(
      `INSERT INTO article_publishes (id, user_id, article_id, job_id, platform, mode, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      userId,
      input.articleId,
      input.jobId,
      "wechat",
      input.mode || "draft",
      tsNow,
    );
    return { id, ...input, platform: "wechat", createdAt: tsNow };
  }

  function getArticleContext(userId, personaId) {
    const persona = getPersona(userId, personaId);
    const articles = listArticles(userId, { personaId: persona.id });
    const projects = listProjects(userId, persona.id);
    const articleGuide =
      persona.docs.find((d) => d.slug === "article-guide") ||
      persona.docs.find((d) => d.category === "guide") ||
      null;
    return {
      persona: {
        id: persona.id,
        name: persona.name,
        tagline: persona.tagline,
        soulMarkdown: persona.soulMarkdown,
        docs: persona.docs,
        articleGuide,
        wechatChannel: persona.publishConfig?.channels?.wechat || {},
      },
      targetPlatform: "wechat",
      projects: projects.map((p) => ({ id: p.id, slug: p.slug, title: p.title })),
      articles: articles.map((a) => ({
        id: a.id,
        slug: a.slug,
        title: a.title,
        summary: a.summary,
        status: a.status,
        projectId: a.projectId,
        wechatPublishedAt: a.wechatPublishedAt,
        updatedAt: a.updatedAt,
      })),
    };
  }

  return {
    driver: "sqlite",
    storage,
    dbPath,
    listPersonas,
    getPersona,
    createPersona,
    updatePersona,
    listPersonaDocs,
    upsertPersonaDoc,
    deletePersonaDoc,
    listProjects,
    getProject,
    upsertProject,
    deleteProject,
    getProjectContext,
    listEpisodes,
    getEpisode,
    upsertEpisode,
    syncEpisodes,
    updateEpisode,
    deleteEpisode,
    saveScriptVersion,
    saveStoryboardVersion,
    registerVideoVersion,
    getVideoVersion,
    listAssets,
    getAssetById,
    upsertAsset,
    deleteAsset,
    linkPublishJob,
    listLexiconEntries,
    upsertLexiconEntries,
    deleteLexiconEntry,
    getMergedLexicon,
    listArticles,
    getArticle,
    upsertArticle,
    deleteArticle,
    linkArticlePublishJob,
    getArticleContext,
    close() {
      db.close();
    },
  };
}
