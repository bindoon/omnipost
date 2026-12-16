import pg from "pg";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createStorageProvider } from "./storage.mjs";

const { Pool } = pg;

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

function slugify(input) {
  const clean = String(input || "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return clean || "item-" + crypto.randomBytes(3).toString("hex");
}

function toJsonObj(val, fallback) {
  if (!val) return fallback;
  if (typeof val === "object") return val;
  try {
    return JSON.parse(val);
  } catch {
    return fallback;
  }
}

function mapPersona(row) {
  if (!row) return null;
  const parsed = toJsonObj(row.publish_config, {});
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    tagline: row.tagline,
    soulMarkdown: row.soul_markdown,
    avatarUrl: row.avatar_url || "",
    publishConfig: {
      ...DEFAULT_PUBLISH_CONFIG,
      ...parsed,
      channels: { ...(parsed?.channels || {}) },
      voiceConfig: normalizeVoiceConfig(parsed?.voiceConfig, DEFAULT_VOICE_CONFIG),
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
    voiceConfig: normalizeProjectVoiceConfig(toJsonObj(row.voice_config, {})),
    templateEpisodeId: row.template_episode_id || null,
    status: row.status,
    sortOrder: Number(row.sort_order || 0),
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
    episodeNo: Number(row.episode_no),
    title: row.title,
    summary: row.summary,
    status: row.status,
    activeScriptVersionId: row.active_script_version_id || null,
    activeStoryboardVersionId: row.active_storyboard_version_id || null,
    activeVideoVersionId: row.active_video_version_id || null,
    platformOverrides: toJsonObj(row.platform_overrides, {}),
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
    versionNo: Number(row.version_no),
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
    versionNo: Number(row.version_no),
    stage: row.stage || "rough",
    contentMarkdown: row.content_markdown,
    audioDurationSeconds:
      row.audio_duration_seconds !== null && row.audio_duration_seconds !== undefined
        ? Number(row.audio_duration_seconds)
        : null,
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
    versionNo: Number(row.version_no),
    label: row.label,
    storageDriver: row.storage_driver,
    storageKey: row.storage_key,
    contentHash: row.content_hash,
    byteSize: Number(row.byte_size || 0),
    durationSeconds:
      row.duration_seconds !== null && row.duration_seconds !== undefined
        ? Number(row.duration_seconds)
        : null,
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
    byteSize: Number(row.byte_size || 0),
    mimeType: row.mime_type || "application/octet-stream",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function createPgStudioStore(connectionString, options = {}) {
  const pool = new Pool({ connectionString });
  const storage = options.storage || createStorageProvider();

  await pool.query(`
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
      publish_config JSONB NOT NULL DEFAULT '{}'::jsonb,
      is_default BOOLEAN NOT NULL DEFAULT FALSE,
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
      voice_config JSONB NOT NULL DEFAULT '{}'::jsonb,
      template_episode_id TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (persona_id, slug)
    );
    ALTER TABLE projects ADD COLUMN IF NOT EXISTS voice_config JSONB NOT NULL DEFAULT '{}'::jsonb;

    CREATE TABLE IF NOT EXISTS episodes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      episode_no INTEGER NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'scripting',
      active_script_version_id TEXT,
      active_storyboard_version_id TEXT,
      active_video_version_id TEXT,
      platform_overrides JSONB NOT NULL DEFAULT '{}'::jsonb,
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
      audio_duration_seconds DOUBLE PRECISION,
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
      byte_size BIGINT NOT NULL DEFAULT 0,
      duration_seconds DOUBLE PRECISION,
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
      byte_size BIGINT NOT NULL DEFAULT 0,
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
      platforms JSONB NOT NULL DEFAULT '[]'::jsonb,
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
      assets JSONB NOT NULL DEFAULT '[]'::jsonb,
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

  const ts = nowIso();
  await pool.query(
    `INSERT INTO users (id, email, name, created_at) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING`,
    [DEFAULT_USER_ID, "local@omnipost.local", "默认创作者", ts],
  );
  await pool.query(
    `INSERT INTO personas (id, user_id, name, tagline, soul_markdown, publish_config, is_default, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, TRUE, $7, $8) ON CONFLICT (id) DO NOTHING`,
    [
      DEFAULT_PERSONA_ID,
      DEFAULT_USER_ID,
      "默认人设",
      "用一致的品味与克制的表达，持续创作有生命力的系列内容。",
      "# 表达原则\n- 保持同一视角与克制语调，不煽情、不喊口号。\n- 跨主题保持统一的叙事节奏与审美气质。\n\n# 禁忌\n- 不在正文里堆砌空洞热词与硬广。",
      JSON.stringify(DEFAULT_PUBLISH_CONFIG),
      ts,
      ts,
    ],
  );

  const docCountRes = await pool.query(
    `SELECT COUNT(*)::int AS cnt FROM persona_docs WHERE user_id = $1 AND persona_id = $2`,
    [DEFAULT_USER_ID, DEFAULT_PERSONA_ID],
  );
  if ((docCountRes.rows[0]?.cnt || 0) === 0) {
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
    for (const d of seedDocs) {
      await pool.query(
        `INSERT INTO persona_docs (id, user_id, persona_id, slug, title, category, content_markdown, sort_order, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (id) DO NOTHING`,
        [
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
        ],
      );
    }
  }

  // One-time auto-sync of pronunciation_entries from local SQLite when PG table is empty
  const lexCountRes = await pool.query(
    `SELECT COUNT(*)::int AS cnt FROM pronunciation_entries WHERE user_id = $1`,
    [DEFAULT_USER_ID],
  );
  if ((lexCountRes.rows[0]?.cnt || 0) === 0) {
    try {
      const { DatabaseSync } = await import("node:sqlite");
      const localDbPath = path.resolve(".local", "omnipost.db");
      const st = await fs.stat(localDbPath).catch(() => null);
      if (st?.isFile()) {
        const ldb = new DatabaseSync(localDbPath, { readOnly: true });
        try {
          const sqliteProjects = Object.fromEntries(
            ldb.prepare(`SELECT id, slug FROM projects`).all().map((p) => [p.id, p.slug]),
          );
          const pgProjects = Object.fromEntries(
            (await pool.query(`SELECT id, slug FROM projects WHERE user_id = $1`, [DEFAULT_USER_ID]))
              .rows.map((p) => [p.slug, p.id]),
          );
          const rows = ldb
            .prepare(`SELECT * FROM pronunciation_entries WHERE user_id = ?`)
            .all(DEFAULT_USER_ID);
          let synced = 0;
          for (const r of rows) {
            let targetScopeId = r.scope_id;
            if (r.scope === "project") {
              const slug = sqliteProjects[r.scope_id];
              if (slug && pgProjects[slug]) targetScopeId = pgProjects[slug];
            }
            const ins = await pool.query(
              `INSERT INTO pronunciation_entries
               (id, user_id, scope, scope_id, word, indextts, edge, align_hint, category, note, created_at, updated_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
               ON CONFLICT (scope, scope_id, word) DO NOTHING`,
              [
                r.id,
                r.user_id,
                r.scope,
                targetScopeId,
                r.word,
                r.indextts || "",
                r.edge || "",
                r.align_hint || "",
                r.category || "polyphone",
                r.note || "",
                r.created_at || ts,
                r.updated_at || ts,
              ],
            );
            synced += ins.rowCount || 0;
          }
          if (synced > 0) {
            console.log(`[studio] auto-synced ${synced} pronunciation_entries into PostgreSQL`);
          }
        } finally {
          ldb.close();
        }
      }
    } catch (err) {
      console.warn(`[studio] pronunciation auto-sync skipped: ${err.message}`);
    }
  }

  async function resolvePersonaRow(userId, personaId) {
    if (personaId) {
      const r = await pool.query(
        `SELECT * FROM personas WHERE user_id = $1 AND id = $2 LIMIT 1`,
        [userId, personaId],
      );
      return r.rows[0] || null;
    }
    const r = await pool.query(
      `SELECT * FROM personas WHERE user_id = $1 ORDER BY is_default DESC, created_at ASC LIMIT 1`,
      [userId],
    );
    return r.rows[0] || null;
  }

  async function resolveProjectRow(userId, idOrSlug) {
    if (!idOrSlug) return null;
    const r = await pool.query(
      `SELECT * FROM projects WHERE user_id = $1 AND (id = $2 OR slug = $2) LIMIT 1`,
      [userId, idOrSlug],
    );
    return r.rows[0] || null;
  }

  async function listAssets(userId, scope, scopeId) {
    let r;
    if (scope && scopeId) {
      r = await pool.query(
        `SELECT * FROM assets WHERE user_id = $1 AND scope = $2 AND scope_id = $3 ORDER BY created_at ASC`,
        [userId, scope, scopeId],
      );
    } else if (scope) {
      r = await pool.query(
        `SELECT * FROM assets WHERE user_id = $1 AND scope = $2 ORDER BY created_at ASC`,
        [userId, scope],
      );
    } else {
      r = await pool.query(
        `SELECT * FROM assets WHERE user_id = $1 ORDER BY scope ASC, created_at ASC`,
        [userId],
      );
    }
    return r.rows.map(mapAsset);
  }

  async function getAssetById(userId, id) {
    const r = await pool.query(
      `SELECT * FROM assets WHERE user_id = $1 AND id = $2 LIMIT 1`,
      [userId, id],
    );
    return mapAsset(r.rows[0]);
  }

  async function upsertAsset(userId, input = {}) {
    const scope = input.scope === "project" ? "project" : "persona";
    let scopeId = input.scopeId;
    if (scope === "persona") {
      const persona = await resolvePersonaRow(userId, scopeId);
      if (!persona) throw new Error("人设不存在");
      scopeId = persona.id;
    } else {
      const project = await resolveProjectRow(userId, scopeId);
      if (!project) throw new Error("项目不存在");
      scopeId = project.id;
    }
    const kind = ASSET_KINDS.has(input.kind) ? input.kind : "other";
    const name = String(input.name || "").trim();
    if (!name) throw new Error("资产名称不能为空");
    let storageKey = String(input.storageKey || input.filePath || "").trim();
    if (!storageKey) throw new Error("资产文件路径不能为空");
    let storageDriver = input.storageDriver || "local_fs";
    let meta = {
      byteSize: Number(input.byteSize || 0),
      mimeType: input.mimeType || guessMime(storageKey),
      contentHash: String(input.contentHash || ""),
    };
    const existingRes = input.id
      ? await pool.query(
          `SELECT * FROM assets WHERE user_id = $1 AND id = $2 LIMIT 1`,
          [userId, input.id],
        )
      : await pool.query(
          `SELECT * FROM assets WHERE user_id = $1 AND scope = $2 AND scope_id = $3 AND name = $4 LIMIT 1`,
          [userId, scope, scopeId, name],
        );
    const existing = existingRes.rows[0] || null;
    const assetId = existing?.id || crypto.randomUUID();

    if (storageDriver === "local_fs" && path.isAbsolute(storageKey)) {
      const st = await fs.stat(storageKey).catch(() => null);
      if (st?.isFile()) {
        const shouldHash = st.size <= 64 * 1024 ** 2;
        meta = await inspectLocalFile(storageKey, shouldHash);
        if (input.uploadToOss !== false && storage.isOssEnabled()) {
          const objectKey = storage.buildAssetKey(
            userId,
            scope,
            scopeId,
            assetId,
            path.basename(storageKey),
          );
          const up = await storage.uploadLocalFile({
            filePath: storageKey,
            objectKey,
            mimeType: meta.mimeType,
          });
          storageDriver = up.storageDriver;
          storageKey = up.storageKey;
        }
      }
    }

    const tsNow = nowIso();
    const usageNote = String(input.usageNote || "");
    if (existing) {
      await pool.query(
        `UPDATE assets
         SET kind = $1, name = $2, usage_note = $3, storage_driver = $4, storage_key = $5,
             content_hash = $6, byte_size = $7, mime_type = $8, updated_at = $9
         WHERE user_id = $10 AND id = $11`,
        [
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
        ],
      );
      return getAssetById(userId, existing.id);
    }
    await pool.query(
      `INSERT INTO assets
       (id, user_id, scope, scope_id, kind, name, usage_note, storage_driver, storage_key, content_hash, byte_size, mime_type, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        assetId,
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
      ],
    );
    return getAssetById(userId, assetId);
  }

  async function deleteAsset(userId, id) {
    const r = await pool.query(
      `DELETE FROM assets WHERE user_id = $1 AND id = $2`,
      [userId, id],
    );
    if (!r.rowCount) throw new Error("资产不存在");
    return { ok: true, id };
  }

  async function listPersonas(userId) {
    const r = await pool.query(
      `SELECT * FROM personas WHERE user_id = $1 ORDER BY is_default DESC, created_at ASC`,
      [userId],
    );
    return r.rows.map(mapPersona);
  }

  async function listPersonaDocs(userId, personaId) {
    const persona = await resolvePersonaRow(userId, personaId);
    if (!persona) return [];
    const r = await pool.query(
      `SELECT * FROM persona_docs WHERE user_id = $1 AND persona_id = $2 ORDER BY sort_order ASC, created_at ASC`,
      [userId, persona.id],
    );
    return r.rows.map(mapPersonaDoc);
  }

  async function upsertPersonaDoc(userId, personaId, input = {}) {
    const persona = await resolvePersonaRow(userId, personaId);
    if (!persona) throw new Error("人设不存在");
    const tsNow = nowIso();
    const existingRes = input.id
      ? await pool.query(
          `SELECT * FROM persona_docs WHERE user_id = $1 AND persona_id = $2 AND id = $3 LIMIT 1`,
          [userId, persona.id, input.id],
        )
      : input.slug
        ? await pool.query(
            `SELECT * FROM persona_docs WHERE user_id = $1 AND persona_id = $2 AND slug = $3 LIMIT 1`,
            [userId, persona.id, slugify(input.slug)],
          )
        : { rows: [] };
    const existing = existingRes.rows[0] || null;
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
          : Number(existing.sort_order || 0);
      await pool.query(
        `UPDATE persona_docs
         SET slug = $1, title = $2, category = $3, content_markdown = $4, sort_order = $5, updated_at = $6
         WHERE user_id = $7 AND id = $8`,
        [
          slug,
          title,
          category,
          contentMarkdown,
          sortOrder,
          tsNow,
          userId,
          existing.id,
        ],
      );
      const r = await pool.query(`SELECT * FROM persona_docs WHERE id = $1`, [
        existing.id,
      ]);
      return mapPersonaDoc(r.rows[0]);
    }
    const title = String(input.title || "").trim();
    if (!title) throw new Error("文档标题不能为空");
    const id = crypto.randomUUID();
    const slug = slugify(input.slug || title);
    const category = DOC_CATEGORIES.has(input.category) ? input.category : "guide";
    const last = await pool.query(
      `SELECT COALESCE(MAX(sort_order), 0)::int AS max_ord FROM persona_docs WHERE persona_id = $1`,
      [persona.id],
    );
    const sortOrder =
      input.sortOrder !== undefined
        ? Number(input.sortOrder)
        : Number(last.rows[0]?.max_ord || 0) + 1;
    await pool.query(
      `INSERT INTO persona_docs (id, user_id, persona_id, slug, title, category, content_markdown, sort_order, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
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
      ],
    );
    const r = await pool.query(`SELECT * FROM persona_docs WHERE id = $1`, [id]);
    return mapPersonaDoc(r.rows[0]);
  }

  async function deletePersonaDoc(userId, personaId, docId) {
    const persona = await resolvePersonaRow(userId, personaId);
    if (!persona) throw new Error("人设不存在");
    const r = await pool.query(
      `DELETE FROM persona_docs WHERE user_id = $1 AND persona_id = $2 AND id = $3`,
      [userId, persona.id, docId],
    );
    if (!r.rowCount) throw new Error("文档不存在");
    return { ok: true, id: docId };
  }

  async function getPersona(userId, personaId) {
    const row = await resolvePersonaRow(userId, personaId);
    if (!row) throw new Error("人设不存在");
    const persona = mapPersona(row);
    const [docs, assets] = await Promise.all([
      listPersonaDocs(userId, persona.id),
      listAssets(userId, "persona", persona.id),
    ]);
    return { ...persona, docs, assets };
  }

  async function createPersona(userId, input = {}) {
    const name = String(input.name || "").trim();
    if (!name) throw new Error("人设名称不能为空");
    const id = crypto.randomUUID();
    const tsNow = nowIso();
    await pool.query(
      `INSERT INTO personas (id, user_id, name, tagline, soul_markdown, avatar_url, publish_config, is_default, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, FALSE, $8, $9)`,
      [
        id,
        userId,
        name,
        String(input.tagline || ""),
        String(input.soulMarkdown || ""),
        String(input.avatarUrl || ""),
        JSON.stringify(input.publishConfig || DEFAULT_PUBLISH_CONFIG),
        tsNow,
        tsNow,
      ],
    );
    return getPersona(userId, id);
  }

  async function updatePersona(userId, personaId, patch = {}) {
    const existing = await resolvePersonaRow(userId, personaId);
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
        : JSON.stringify(toJsonObj(existing.publish_config, {}));
    await pool.query(
      `UPDATE personas SET name = $1, tagline = $2, soul_markdown = $3, avatar_url = $4, publish_config = $5::jsonb, updated_at = $6
       WHERE user_id = $7 AND id = $8`,
      [
        name,
        tagline,
        soulMarkdown,
        avatarUrl,
        publishConfig,
        nowIso(),
        userId,
        existing.id,
      ],
    );
    return getPersona(userId, existing.id);
  }

  async function listProjects(userId, personaId) {
    const persona = await resolvePersonaRow(userId, personaId);
    if (!persona) return [];
    const r = await pool.query(
      `SELECT p.*,
              (SELECT COUNT(*)::int FROM episodes e WHERE e.project_id = p.id) AS episode_count,
              (SELECT COUNT(*)::int FROM video_versions v JOIN episodes e ON v.episode_id = e.id WHERE e.project_id = p.id) AS video_version_count
       FROM projects p
       WHERE p.user_id = $1 AND p.persona_id = $2
       ORDER BY p.sort_order ASC, p.created_at DESC`,
      [userId, persona.id],
    );
    return r.rows.map((row) => ({
      ...mapProject(row),
      episodeCount: Number(row.episode_count || 0),
      videoVersionCount: Number(row.video_version_count || 0),
    }));
  }

  async function upsertProject(userId, input = {}) {
    const persona = await resolvePersonaRow(userId, input.personaId);
    if (!persona) throw new Error("人设不存在");
    const existing = input.id
      ? await resolveProjectRow(userId, input.id)
      : input.slug
        ? await resolveProjectRow(userId, input.slug)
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
          : JSON.stringify(toJsonObj(existing.voice_config, {}));
      const templateEpisodeId =
        input.templateEpisodeId !== undefined
          ? input.templateEpisodeId || null
          : existing.template_episode_id;
      const status =
        input.status && PROJECT_STATUSES.has(input.status)
          ? input.status
          : existing.status;
      await pool.query(
        `UPDATE projects
         SET slug = $1, title = $2, description = $3, style_recipe = $4, voice_config = $5::jsonb, template_episode_id = $6, status = $7, updated_at = $8
         WHERE user_id = $9 AND id = $10`,
        [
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
        ],
      );
      return getProject(userId, existing.id);
    }
    const title = String(input.title || "").trim();
    if (!title) throw new Error("项目名称不能为空");
    const id = crypto.randomUUID();
    const slug = slugify(input.slug || title);
    const status = PROJECT_STATUSES.has(input.status) ? input.status : "active";
    await pool.query(
      `INSERT INTO projects
       (id, user_id, persona_id, slug, title, description, style_recipe, voice_config, template_episode_id, status, sort_order, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12, $13)`,
      [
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
      ],
    );
    return getProject(userId, id);
  }

  async function deleteProject(userId, idOrSlug) {
    const existing = await resolveProjectRow(userId, idOrSlug);
    if (!existing) throw new Error("项目不存在");
    await pool.query(`DELETE FROM projects WHERE user_id = $1 AND id = $2`, [
      userId,
      existing.id,
    ]);
    return { ok: true, id: existing.id };
  }

  async function listEpisodes(userId, projectIdOrSlug) {
    const project = await resolveProjectRow(userId, projectIdOrSlug);
    if (!project) throw new Error("项目不存在");
    const r = await pool.query(
      `SELECT e.*,
              (SELECT COUNT(*)::int FROM script_versions s WHERE s.episode_id = e.id) AS script_version_count,
              (SELECT COUNT(*)::int FROM storyboard_versions sb WHERE sb.episode_id = e.id) AS storyboard_version_count,
              (SELECT stage FROM storyboard_versions sb WHERE sb.id = e.active_storyboard_version_id) AS active_storyboard_stage,
              (SELECT COUNT(*)::int FROM video_versions v WHERE v.episode_id = e.id) AS video_version_count,
              (SELECT version_no FROM script_versions s WHERE s.id = e.active_script_version_id) AS active_script_version_no,
              (SELECT version_no FROM video_versions v WHERE v.id = e.active_video_version_id) AS active_video_version_no
       FROM episodes e
       WHERE e.user_id = $1 AND e.project_id = $2
       ORDER BY e.episode_no ASC, e.created_at ASC`,
      [userId, project.id],
    );
    return r.rows.map((row) => ({
      ...mapEpisode(row),
      scriptVersionCount: Number(row.script_version_count || 0),
      storyboardVersionCount: Number(row.storyboard_version_count || 0),
      activeStoryboardStage: row.active_storyboard_stage || null,
      videoVersionCount: Number(row.video_version_count || 0),
      activeScriptVersionNo: row.active_script_version_no ?? null,
      activeVideoVersionNo: row.active_video_version_no ?? null,
    }));
  }

  async function getProject(userId, idOrSlug) {
    const row = await resolveProjectRow(userId, idOrSlug);
    if (!row) throw new Error("项目不存在");
    const project = mapProject(row);
    const [episodes, assets] = await Promise.all([
      listEpisodes(userId, project.id),
      listAssets(userId, "project", project.id),
    ]);
    return { ...project, episodes, assets };
  }

  async function getEpisode(userId, episodeId) {
    const r = await pool.query(
      `SELECT * FROM episodes WHERE user_id = $1 AND id = $2 LIMIT 1`,
      [userId, episodeId],
    );
    const row = r.rows[0];
    if (!row) throw new Error("分集不存在");
    const episode = mapEpisode(row);
    const [scriptsRes, storyboardsRes, videosRes, publishesRes] = await Promise.all([
      pool.query(
        `SELECT * FROM script_versions WHERE user_id = $1 AND episode_id = $2 ORDER BY version_no DESC`,
        [userId, episode.id],
      ),
      pool.query(
        `SELECT * FROM storyboard_versions WHERE user_id = $1 AND episode_id = $2 ORDER BY version_no DESC`,
        [userId, episode.id],
      ),
      pool.query(
        `SELECT * FROM video_versions WHERE user_id = $1 AND episode_id = $2 ORDER BY version_no DESC`,
        [userId, episode.id],
      ),
      pool.query(
        `SELECT * FROM episode_publishes WHERE user_id = $1 AND episode_id = $2 ORDER BY created_at DESC`,
        [userId, episode.id],
      ),
    ]);
    return {
      ...episode,
      scriptVersions: scriptsRes.rows.map(mapScriptVersion),
      storyboardVersions: storyboardsRes.rows.map(mapStoryboardVersion),
      videoVersions: videosRes.rows.map(mapVideoVersion),
      publishes: publishesRes.rows.map((p) => ({
        id: p.id,
        episodeId: p.episode_id,
        videoVersionId: p.video_version_id || null,
        jobId: p.job_id,
        platforms: toJsonObj(p.platforms, []),
        mode: p.mode,
        scheduleAt: p.schedule_at || null,
        createdAt: p.created_at,
      })),
    };
  }

  async function getProjectContext(userId, idOrSlug) {
    const project = await getProject(userId, idOrSlug);
    const persona = await getPersona(userId, project.personaId);
    const voiceConfig = resolveEffectiveVoiceConfig(persona, project);
    let templateEpisode = null;
    if (project.templateEpisodeId) {
      templateEpisode = await getEpisode(userId, project.templateEpisodeId).catch(() => null);
    }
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
            activeStoryboard:
              templateEpisode.storyboardVersions.find(
                (s) => s.id === templateEpisode.activeStoryboardVersionId,
              ) || templateEpisode.storyboardVersions[0] || null,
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

  async function saveScriptVersion(userId, episodeId, input = {}) {
    const epRes = await pool.query(
      `SELECT id FROM episodes WHERE user_id = $1 AND id = $2 LIMIT 1`,
      [userId, episodeId],
    );
    if (!epRes.rows[0]) throw new Error("分集不存在");
    const contentMarkdown = String(input.contentMarkdown ?? "");
    if (!contentMarkdown.trim()) throw new Error("口播稿正文不能为空");
    const last = await pool.query(
      `SELECT COALESCE(MAX(version_no), 0)::int AS max_ver FROM script_versions WHERE episode_id = $1`,
      [episodeId],
    );
    const versionNo = Number(last.rows[0]?.max_ver || 0) + 1;
    const id = crypto.randomUUID();
    const tsNow = nowIso();
    const source = input.source === "mcp" ? "mcp" : "user";
    await pool.query(
      `INSERT INTO script_versions (id, user_id, episode_id, version_no, content_markdown, change_note, source, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        id,
        userId,
        episodeId,
        versionNo,
        contentMarkdown,
        String(input.changeNote || ""),
        source,
        tsNow,
      ],
    );
    await pool.query(
      `UPDATE episodes SET active_script_version_id = $1, updated_at = $2 WHERE user_id = $3 AND id = $4`,
      [id, tsNow, userId, episodeId],
    );
    const r = await pool.query(`SELECT * FROM script_versions WHERE id = $1`, [id]);
    return mapScriptVersion(r.rows[0]);
  }

  async function saveStoryboardVersion(userId, episodeId, input = {}) {
    const epRes = await pool.query(
      `SELECT id FROM episodes WHERE user_id = $1 AND id = $2 LIMIT 1`,
      [userId, episodeId],
    );
    if (!epRes.rows[0]) throw new Error("分集不存在");
    const contentMarkdown = String(input.contentMarkdown ?? "");
    if (!contentMarkdown.trim()) throw new Error("分镜表正文不能为空");
    const stage = STORYBOARD_STAGES.has(input.stage) ? input.stage : "rough";
    const last = await pool.query(
      `SELECT COALESCE(MAX(version_no), 0)::int AS max_ver FROM storyboard_versions WHERE episode_id = $1`,
      [episodeId],
    );
    const versionNo = Number(last.rows[0]?.max_ver || 0) + 1;
    const id = crypto.randomUUID();
    const tsNow = nowIso();
    const source = input.source === "mcp" ? "mcp" : "user";
    const audioDurationSeconds = Number.isFinite(Number(input.audioDurationSeconds))
      ? Number(input.audioDurationSeconds)
      : null;
    await pool.query(
      `INSERT INTO storyboard_versions (id, user_id, episode_id, version_no, stage, content_markdown, audio_duration_seconds, change_note, source, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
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
      ],
    );
    await pool.query(
      `UPDATE episodes SET active_storyboard_version_id = $1, updated_at = $2 WHERE user_id = $3 AND id = $4`,
      [id, tsNow, userId, episodeId],
    );
    const r = await pool.query(`SELECT * FROM storyboard_versions WHERE id = $1`, [id]);
    return mapStoryboardVersion(r.rows[0]);
  }

  async function upsertEpisode(userId, projectIdOrSlug, input = {}) {
    const project = await resolveProjectRow(userId, projectIdOrSlug);
    if (!project) throw new Error("项目不存在");
    const tsNow = nowIso();
    let existing = null;
    if (input.id) {
      const r = await pool.query(
        `SELECT * FROM episodes WHERE user_id = $1 AND project_id = $2 AND id = $3 LIMIT 1`,
        [userId, project.id, input.id],
      );
      existing = r.rows[0] || null;
    }
    if (!existing && Number.isInteger(Number(input.episodeNo))) {
      const r = await pool.query(
        `SELECT * FROM episodes WHERE user_id = $1 AND project_id = $2 AND episode_no = $3 LIMIT 1`,
        [userId, project.id, Number(input.episodeNo)],
      );
      existing = r.rows[0] || null;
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
          : JSON.stringify(toJsonObj(existing.platform_overrides, {}));
      await pool.query(
        `UPDATE episodes SET title = $1, summary = $2, status = $3, platform_overrides = $4::jsonb, updated_at = $5
         WHERE user_id = $6 AND id = $7`,
        [title, summary, status, overrides, tsNow, userId, episodeId],
      );
    } else {
      const title = String(input.title || "").trim();
      if (!title) throw new Error("分集标题不能为空");
      let episodeNo = Number(input.episodeNo);
      if (!Number.isInteger(episodeNo) || episodeNo < 1) {
        const last = await pool.query(
          `SELECT COALESCE(MAX(episode_no), 0)::int AS max_no FROM episodes WHERE project_id = $1`,
          [project.id],
        );
        episodeNo = Number(last.rows[0]?.max_no || 0) + 1;
      }
      episodeId = crypto.randomUUID();
      const status = EPISODE_STATUSES.has(input.status)
        ? input.status
        : "scripting";
      await pool.query(
        `INSERT INTO episodes
         (id, user_id, project_id, episode_no, title, summary, status, platform_overrides, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10)`,
        [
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
        ],
      );
    }
    if (input.scriptMarkdown && String(input.scriptMarkdown).trim()) {
      await saveScriptVersion(userId, episodeId, {
        contentMarkdown: input.scriptMarkdown,
        changeNote: input.changeNote || "同步口播稿",
        source: input.source || "mcp",
      });
    }
    if (input.storyboardMarkdown && String(input.storyboardMarkdown).trim()) {
      await saveStoryboardVersion(userId, episodeId, {
        contentMarkdown: input.storyboardMarkdown,
        stage: input.storyboardStage || "rough",
        audioDurationSeconds: input.audioDurationSeconds,
        changeNote: input.changeNote || "同步分镜表",
        source: input.source || "mcp",
      });
    }
    return getEpisode(userId, episodeId);
  }

  async function syncEpisodes(userId, projectIdOrSlug, items = [], source = "mcp") {
    if (!Array.isArray(items) || !items.length) {
      throw new Error("请提供至少一条分集数据");
    }
    const results = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      results.push(
        await upsertEpisode(userId, projectIdOrSlug, {
          ...item,
          episodeNo: item.episodeNo ?? i + 1,
          source: item.source || source,
        }),
      );
    }
    return results;
  }

  async function updateEpisode(userId, episodeId, patch = {}) {
    const r = await pool.query(
      `SELECT * FROM episodes WHERE user_id = $1 AND id = $2 LIMIT 1`,
      [userId, episodeId],
    );
    const existing = r.rows[0];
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
    const activeStoryboardVersionId =
      patch.activeStoryboardVersionId !== undefined
        ? patch.activeStoryboardVersionId || null
        : existing.active_storyboard_version_id;
    const activeVideoVersionId =
      patch.activeVideoVersionId !== undefined
        ? patch.activeVideoVersionId || null
        : existing.active_video_version_id;
    const platformOverrides =
      patch.platformOverrides !== undefined
        ? JSON.stringify(patch.platformOverrides || {})
        : JSON.stringify(toJsonObj(existing.platform_overrides, {}));
    await pool.query(
      `UPDATE episodes
       SET title = $1, summary = $2, status = $3,
           active_script_version_id = $4, active_storyboard_version_id = $5, active_video_version_id = $6,
           platform_overrides = $7::jsonb, updated_at = $8
       WHERE user_id = $9 AND id = $10`,
      [
        title,
        summary,
        status,
        activeScriptVersionId,
        activeStoryboardVersionId,
        activeVideoVersionId,
        platformOverrides,
        nowIso(),
        userId,
        episodeId,
      ],
    );
    return getEpisode(userId, episodeId);
  }

  async function deleteEpisode(userId, episodeId) {
    const r = await pool.query(
      `DELETE FROM episodes WHERE user_id = $1 AND id = $2`,
      [userId, episodeId],
    );
    if (!r.rowCount) throw new Error("分集不存在");
    return { ok: true, id: episodeId };
  }

  async function registerVideoVersion(userId, episodeId, input = {}) {
    const epRes = await pool.query(
      `SELECT * FROM episodes WHERE user_id = $1 AND id = $2 LIMIT 1`,
      [userId, episodeId],
    );
    const episodeRow = epRes.rows[0];
    if (!episodeRow) throw new Error("分集不存在");

    const last = await pool.query(
      `SELECT COALESCE(MAX(version_no), 0)::int AS max_ver FROM video_versions WHERE episode_id = $1`,
      [episodeId],
    );
    const versionNo = Number(last.rows[0]?.max_ver || 0) + 1;

    let storageDriver = input.storageDriver || "local_fs";
    let storageKey = String(input.filePath || input.storageKey || "").trim();
    let contentHash = String(input.contentHash || "");
    let byteSize = Number(input.byteSize || 0);
    let mimeType = input.mimeType || guessMime(storageKey);

    if (storageDriver !== "oss") {
      const meta = await inspectLocalFile(storageKey, true);
      if (!meta.mimeType.startsWith("video/")) {
        throw new Error("仅支持 mp4 / mov / webm 视频文件");
      }
      contentHash = meta.contentHash;
      byteSize = meta.byteSize;
      mimeType = meta.mimeType;
      if (input.uploadToOss !== false && storage.isOssEnabled()) {
        const objectKey = storage.buildVideoKey(
          userId,
          episodeId,
          versionNo,
          contentHash.slice(0, 8),
          path.extname(storageKey) || ".mp4",
        );
        const up = await storage.uploadLocalFile({
          filePath: storageKey,
          objectKey,
          mimeType,
        });
        storageDriver = up.storageDriver;
        storageKey = up.storageKey;
      }
    }

    let coverLandscapeKey = String(
      input.coverLandscape || input.coverLandscapeKey || "",
    ).trim();
    let coverPortraitKey = String(
      input.coverPortrait || input.coverPortraitKey || "",
    ).trim();

    if (coverLandscapeKey && path.isAbsolute(coverLandscapeKey)) {
      const cMeta = await inspectLocalFile(coverLandscapeKey, false);
      if (input.uploadToOss !== false && storage.isOssEnabled()) {
        const objKey = storage.buildCoverKey(
          userId,
          episodeId,
          versionNo,
          "landscape",
          path.extname(coverLandscapeKey) || ".jpg",
        );
        const up = await storage.uploadLocalFile({
          filePath: coverLandscapeKey,
          objectKey: objKey,
          mimeType: cMeta.mimeType,
        });
        coverLandscapeKey = up.storageKey;
      }
    }
    if (coverPortraitKey && path.isAbsolute(coverPortraitKey)) {
      const cMeta = await inspectLocalFile(coverPortraitKey, false);
      if (input.uploadToOss !== false && storage.isOssEnabled()) {
        const objKey = storage.buildCoverKey(
          userId,
          episodeId,
          versionNo,
          "portrait",
          path.extname(coverPortraitKey) || ".jpg",
        );
        const up = await storage.uploadLocalFile({
          filePath: coverPortraitKey,
          objectKey: objKey,
          mimeType: cMeta.mimeType,
        });
        coverPortraitKey = up.storageKey;
      }
    }

    const id = crypto.randomUUID();
    const tsNow = nowIso();
    const label = String(input.label || `v${versionNo}`).trim();
    await pool.query(
      `INSERT INTO video_versions
       (id, user_id, episode_id, version_no, label, storage_driver, storage_key, content_hash, byte_size, duration_seconds, mime_type, cover_landscape_key, cover_portrait_key, note, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      [
        id,
        userId,
        episodeId,
        versionNo,
        label,
        storageDriver,
        storageKey,
        contentHash,
        byteSize,
        Number.isFinite(Number(input.durationSeconds))
          ? Number(input.durationSeconds)
          : null,
        mimeType,
        coverLandscapeKey,
        coverPortraitKey,
        String(input.note || ""),
        tsNow,
      ],
    );
    const nextStatus =
      episodeRow.status === "scripting" || episodeRow.status === "producing"
        ? "ready"
        : episodeRow.status;
    await pool.query(
      `UPDATE episodes SET active_video_version_id = $1, status = $2, updated_at = $3 WHERE user_id = $4 AND id = $5`,
      [id, nextStatus, tsNow, userId, episodeId],
    );
    const r = await pool.query(`SELECT * FROM video_versions WHERE id = $1`, [id]);
    return mapVideoVersion(r.rows[0]);
  }

  async function getVideoVersion(userId, versionId) {
    const r = await pool.query(
      `SELECT * FROM video_versions WHERE user_id = $1 AND id = $2 LIMIT 1`,
      [userId, versionId],
    );
    return mapVideoVersion(r.rows[0]);
  }

  async function linkPublishJob(userId, input) {
    const id = crypto.randomUUID();
    const tsNow = nowIso();
    await pool.query(
      `INSERT INTO episode_publishes (id, user_id, episode_id, video_version_id, job_id, platforms, mode, schedule_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9)`,
      [
        id,
        userId,
        input.episodeId,
        input.videoVersionId || null,
        input.jobId,
        JSON.stringify(input.platforms || []),
        input.mode || "draft",
        input.scheduleAt || null,
        tsNow,
      ],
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

  async function resolveLexiconScope(userId, scope, scopeId) {
    const cleanScope = scope === "project" ? "project" : "persona";
    if (cleanScope === "persona") {
      const p = await resolvePersonaRow(userId, scopeId);
      if (!p) throw new Error("人设不存在");
      return { scope: "persona", scopeId: p.id };
    }
    const proj = await resolveProjectRow(userId, scopeId);
    if (!proj) throw new Error("项目不存在");
    return { scope: "project", scopeId: proj.id };
  }

  async function listLexiconEntries(userId, scope, scopeId) {
    let res;
    if (scope && scopeId) {
      const resolved = await resolveLexiconScope(userId, scope, scopeId);
      res = await pool.query(
        `SELECT * FROM pronunciation_entries WHERE user_id = $1 AND scope = $2 AND scope_id = $3 ORDER BY char_length(word) DESC, updated_at DESC`,
        [userId, resolved.scope, resolved.scopeId],
      );
    } else if (scope) {
      res = await pool.query(
        `SELECT * FROM pronunciation_entries WHERE user_id = $1 AND scope = $2 ORDER BY char_length(word) DESC, updated_at DESC`,
        [userId, scope === "project" ? "project" : "persona"],
      );
    } else {
      res = await pool.query(
        `SELECT * FROM pronunciation_entries WHERE user_id = $1 ORDER BY scope ASC, char_length(word) DESC, updated_at DESC`,
        [userId],
      );
    }
    return res.rows.map(mapLexiconEntry);
  }

  async function upsertLexiconEntries(userId, input = {}) {
    const resolved = await resolveLexiconScope(userId, input.scope, input.scopeId);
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
        ? (
            await pool.query(
              `SELECT * FROM pronunciation_entries WHERE user_id = $1 AND id = $2`,
              [userId, item.id],
            )
          ).rows[0]
        : (
            await pool.query(
              `SELECT * FROM pronunciation_entries WHERE user_id = $1 AND scope = $2 AND scope_id = $3 AND word = $4`,
              [userId, resolved.scope, resolved.scopeId, word],
            )
          ).rows[0];
      if (existing) {
        const updated = await pool.query(
          `UPDATE pronunciation_entries
           SET word = $1, indextts = $2, edge = $3, align_hint = $4, category = $5, note = $6, updated_at = $7
           WHERE user_id = $8 AND id = $9 RETURNING *`,
          [
            word,
            indextts,
            edge,
            alignHint,
            category,
            note,
            tsNow,
            userId,
            existing.id,
          ],
        );
        out.push(mapLexiconEntry(updated.rows[0]));
      } else {
        const id = crypto.randomUUID();
        const inserted = await pool.query(
          `INSERT INTO pronunciation_entries
           (id, user_id, scope, scope_id, word, indextts, edge, align_hint, category, note, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *`,
          [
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
          ],
        );
        out.push(mapLexiconEntry(inserted.rows[0]));
      }
    }
    return { ok: true, count: out.length, entries: out };
  }

  async function deleteLexiconEntry(userId, id) {
    const res = await pool.query(
      `DELETE FROM pronunciation_entries WHERE user_id = $1 AND id = $2`,
      [userId, id],
    );
    if (!res.rowCount) throw new Error("词条不存在");
    return { ok: true, id };
  }

  async function getMergedLexicon(userId, projectIdOrSlug) {
    const project = await resolveProjectRow(userId, projectIdOrSlug);
    if (!project) throw new Error("项目不存在");
    const personaEntries = await listLexiconEntries(
      userId,
      "persona",
      project.persona_id,
    );
    const projectEntries = await listLexiconEntries(
      userId,
      "project",
      project.id,
    );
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
      assets: toJsonObj(row.assets, []),
      status: row.status || "drafting",
      wechatPublishedAt: row.wechat_published_at || null,
      source: row.source || "user",
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async function resolveArticleRow(userId, idOrSlug) {
    if (!idOrSlug) return null;
    const r = await pool.query(
      `SELECT * FROM articles WHERE user_id = $1 AND (id = $2 OR slug = $2) LIMIT 1`,
      [userId, idOrSlug],
    );
    return r.rows[0] || null;
  }

  async function listArticles(userId, opts = {}) {
    const persona = await resolvePersonaRow(userId, opts.personaId);
    if (!persona) return [];
    const clauses = ["a.user_id = $1", "a.persona_id = $2"];
    const params = [userId, persona.id];
    if (opts.projectId) {
      const proj = await resolveProjectRow(userId, opts.projectId);
      if (proj) {
        params.push(proj.id);
        clauses.push(`a.project_id = $${params.length}`);
      }
    }
    if (opts.status && ARTICLE_STATUSES.has(opts.status)) {
      params.push(opts.status);
      clauses.push(`a.status = $${params.length}`);
    }
    const r = await pool.query(
      `SELECT a.*,
              (SELECT COUNT(*)::int FROM article_publishes p WHERE p.article_id = a.id) AS publish_count,
              (SELECT job_id FROM article_publishes p WHERE p.article_id = a.id ORDER BY p.created_at DESC LIMIT 1) AS latest_job_id
       FROM articles a
       WHERE ${clauses.join(" AND ")}
       ORDER BY a.updated_at DESC, a.created_at DESC`,
      params,
    );
    return r.rows.map((row) => ({
      ...mapArticle(row),
      publishCount: Number(row.publish_count || 0),
      latestJobId: row.latest_job_id || null,
    }));
  }

  async function getArticle(userId, idOrSlug) {
    const row = await resolveArticleRow(userId, idOrSlug);
    if (!row) throw new Error("文章不存在");
    const article = mapArticle(row);
    const pubRes = await pool.query(
      `SELECT * FROM article_publishes WHERE user_id = $1 AND article_id = $2 ORDER BY created_at DESC`,
      [userId, article.id],
    );
    return {
      ...article,
      publishes: pubRes.rows.map((p) => ({
        id: p.id,
        articleId: p.article_id,
        jobId: p.job_id,
        platform: p.platform || "wechat",
        mode: p.mode || "draft",
        createdAt: p.created_at,
      })),
    };
  }

  async function upsertArticle(userId, input = {}) {
    const persona = await resolvePersonaRow(userId, input.personaId);
    if (!persona) throw new Error("人设不存在");
    const existing = input.id
      ? await resolveArticleRow(userId, input.id)
      : input.slug
        ? await resolveArticleRow(userId, input.slug)
        : null;
    let projectId = existing?.project_id || null;
    if (input.projectId !== undefined) {
      if (!input.projectId) {
        projectId = null;
      } else {
        const proj = await resolveProjectRow(userId, input.projectId);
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
          : JSON.stringify(toJsonObj(existing.assets, []));
      const status =
        input.status && ARTICLE_STATUSES.has(input.status)
          ? input.status
          : existing.status;
      const wechatPublishedAt =
        input.wechatPublishedAt !== undefined
          ? input.wechatPublishedAt || null
          : existing.wechat_published_at;
      await pool.query(
        `UPDATE articles
         SET project_id = $1, slug = $2, title = $3, summary = $4, content_markdown = $5, cover_image_key = $6, assets = $7::jsonb, status = $8, wechat_published_at = $9, updated_at = $10
         WHERE user_id = $11 AND id = $12`,
        [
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
        ],
      );
      return getArticle(userId, existing.id);
    }
    const title = String(input.title || "").trim();
    if (!title) throw new Error("文章标题不能为空");
    const id = crypto.randomUUID();
    const baseSlug = slugify(input.slug || title);
    const slugExists = await resolveArticleRow(userId, baseSlug);
    const slug = slugExists
      ? `${baseSlug}-${crypto.randomBytes(2).toString("hex")}`
      : baseSlug;
    const status = ARTICLE_STATUSES.has(input.status) ? input.status : "drafting";
    const source = input.source === "mcp" ? "mcp" : "user";
    await pool.query(
      `INSERT INTO articles
       (id, user_id, persona_id, project_id, slug, title, summary, content_markdown, cover_image_key, assets, status, wechat_published_at, source, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13, $14, $15)`,
      [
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
      ],
    );
    return getArticle(userId, id);
  }

  async function deleteArticle(userId, id) {
    const r = await pool.query(
      `DELETE FROM articles WHERE user_id = $1 AND id = $2`,
      [userId, id],
    );
    if (!r.rowCount) throw new Error("文章不存在");
    return { ok: true, id };
  }

  async function linkArticlePublishJob(userId, input) {
    const id = crypto.randomUUID();
    const tsNow = nowIso();
    await pool.query(
      `INSERT INTO article_publishes (id, user_id, article_id, job_id, platform, mode, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        id,
        userId,
        input.articleId,
        input.jobId,
        "wechat",
        input.mode || "draft",
        tsNow,
      ],
    );
    return { id, ...input, platform: "wechat", createdAt: tsNow };
  }

  async function getArticleContext(userId, personaId) {
    const persona = await getPersona(userId, personaId);
    const [articles, projects] = await Promise.all([
      listArticles(userId, { personaId: persona.id }),
      listProjects(userId, persona.id),
    ]);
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
    driver: "postgres",
    storage,
    pool,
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
    async close() {
      await pool.end();
    },
  };
}
