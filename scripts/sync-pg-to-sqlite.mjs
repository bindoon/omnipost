import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import pg from "pg";
import { loadEnvFile } from "../bridge/env.mjs";
import { createStudioStore } from "../bridge/db.mjs";

const { Pool } = pg;

const ROOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const DATA_DIR = process.env.OMNIPOST_HOME || path.join(ROOT_DIR, ".local");

loadEnvFile();

const toJsonText = (val, fallback = "{}") => {
  if (val === null || val === undefined) return fallback;
  if (typeof val === "string") return val;
  return JSON.stringify(val);
};

const toNum = (val, fallback = 0) => {
  if (val === null || val === undefined) return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
};

const toNullableNum = (val) => {
  if (val === null || val === undefined) return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
};

const TABLES = [
  {
    name: "users",
    columns: ["id", "email", "name", "credential_digest", "created_at"],
    map: (r) => [r.id, r.email ?? null, r.name ?? "", r.credential_digest ?? null, r.created_at],
  },
  {
    name: "api_tokens",
    columns: ["id", "user_id", "name", "prefix", "digest", "revoked_at", "last_used_at", "created_at"],
    map: (r) => [
      r.id,
      r.user_id,
      r.name,
      r.prefix,
      r.digest,
      r.revoked_at ?? null,
      r.last_used_at ?? null,
      r.created_at,
    ],
  },
  {
    name: "personas",
    columns: [
      "id",
      "user_id",
      "name",
      "tagline",
      "soul_markdown",
      "avatar_url",
      "publish_config",
      "is_default",
      "created_at",
      "updated_at",
    ],
    map: (r) => [
      r.id,
      r.user_id,
      r.name,
      r.tagline ?? "",
      r.soul_markdown ?? "",
      r.avatar_url ?? "",
      toJsonText(r.publish_config, "{}"),
      r.is_default ? 1 : 0,
      r.created_at,
      r.updated_at,
    ],
  },
  {
    name: "persona_docs",
    columns: [
      "id",
      "user_id",
      "persona_id",
      "slug",
      "title",
      "category",
      "content_markdown",
      "sort_order",
      "created_at",
      "updated_at",
    ],
    map: (r) => [
      r.id,
      r.user_id,
      r.persona_id,
      r.slug,
      r.title,
      r.category ?? "guide",
      r.content_markdown ?? "",
      toNum(r.sort_order, 0),
      r.created_at,
      r.updated_at,
    ],
  },
  {
    name: "projects",
    columns: [
      "id",
      "user_id",
      "persona_id",
      "slug",
      "title",
      "description",
      "style_recipe",
      "voice_config",
      "template_episode_id",
      "status",
      "sort_order",
      "created_at",
      "updated_at",
    ],
    map: (r) => [
      r.id,
      r.user_id,
      r.persona_id,
      r.slug,
      r.title,
      r.description ?? "",
      r.style_recipe ?? "",
      toJsonText(r.voice_config, "{}"),
      r.template_episode_id ?? null,
      r.status ?? "active",
      toNum(r.sort_order, 0),
      r.created_at,
      r.updated_at,
    ],
  },
  {
    name: "episodes",
    columns: [
      "id",
      "user_id",
      "project_id",
      "episode_no",
      "title",
      "summary",
      "status",
      "active_script_version_id",
      "active_storyboard_version_id",
      "active_video_version_id",
      "platform_overrides",
      "created_at",
      "updated_at",
    ],
    map: (r) => [
      r.id,
      r.user_id,
      r.project_id,
      toNum(r.episode_no, 0),
      r.title,
      r.summary ?? "",
      r.status ?? "scripting",
      r.active_script_version_id ?? null,
      r.active_storyboard_version_id ?? null,
      r.active_video_version_id ?? null,
      toJsonText(r.platform_overrides, "{}"),
      r.created_at,
      r.updated_at,
    ],
  },
  {
    name: "script_versions",
    columns: [
      "id",
      "user_id",
      "episode_id",
      "version_no",
      "content_markdown",
      "change_note",
      "source",
      "created_at",
    ],
    map: (r) => [
      r.id,
      r.user_id,
      r.episode_id,
      toNum(r.version_no, 1),
      r.content_markdown ?? "",
      r.change_note ?? "",
      r.source ?? "user",
      r.created_at,
    ],
  },
  {
    name: "storyboard_versions",
    columns: [
      "id",
      "user_id",
      "episode_id",
      "version_no",
      "stage",
      "content_markdown",
      "audio_duration_seconds",
      "change_note",
      "source",
      "created_at",
    ],
    map: (r) => [
      r.id,
      r.user_id,
      r.episode_id,
      toNum(r.version_no, 1),
      r.stage ?? "rough",
      r.content_markdown ?? "",
      toNullableNum(r.audio_duration_seconds),
      r.change_note ?? "",
      r.source ?? "user",
      r.created_at,
    ],
  },
  {
    name: "video_versions",
    columns: [
      "id",
      "user_id",
      "episode_id",
      "version_no",
      "label",
      "storage_driver",
      "storage_key",
      "content_hash",
      "byte_size",
      "duration_seconds",
      "mime_type",
      "cover_landscape_key",
      "cover_portrait_key",
      "note",
      "created_at",
    ],
    map: (r) => [
      r.id,
      r.user_id,
      r.episode_id,
      toNum(r.version_no, 1),
      r.label ?? "",
      r.storage_driver ?? "local_fs",
      r.storage_key,
      r.content_hash ?? "",
      toNum(r.byte_size, 0),
      toNullableNum(r.duration_seconds),
      r.mime_type ?? "video/mp4",
      r.cover_landscape_key ?? "",
      r.cover_portrait_key ?? "",
      r.note ?? "",
      r.created_at,
    ],
  },
  {
    name: "assets",
    columns: [
      "id",
      "user_id",
      "scope",
      "scope_id",
      "kind",
      "name",
      "usage_note",
      "storage_driver",
      "storage_key",
      "content_hash",
      "byte_size",
      "mime_type",
      "created_at",
      "updated_at",
    ],
    map: (r) => [
      r.id,
      r.user_id,
      r.scope,
      r.scope_id,
      r.kind,
      r.name,
      r.usage_note ?? "",
      r.storage_driver ?? "local_fs",
      r.storage_key,
      r.content_hash ?? "",
      toNum(r.byte_size, 0),
      r.mime_type ?? "application/octet-stream",
      r.created_at,
      r.updated_at,
    ],
  },
  {
    name: "episode_publishes",
    columns: [
      "id",
      "user_id",
      "episode_id",
      "video_version_id",
      "job_id",
      "platforms",
      "mode",
      "schedule_at",
      "created_at",
    ],
    map: (r) => [
      r.id,
      r.user_id,
      r.episode_id,
      r.video_version_id ?? null,
      r.job_id,
      toJsonText(r.platforms, "[]"),
      r.mode ?? "draft",
      r.schedule_at ?? null,
      r.created_at,
    ],
  },
  {
    name: "pronunciation_entries",
    columns: [
      "id",
      "user_id",
      "scope",
      "scope_id",
      "word",
      "indextts",
      "edge",
      "align_hint",
      "category",
      "note",
      "created_at",
      "updated_at",
    ],
    map: (r) => [
      r.id,
      r.user_id,
      r.scope,
      r.scope_id,
      r.word,
      r.indextts ?? "",
      r.edge ?? "",
      r.align_hint ?? "",
      r.category ?? "polyphone",
      r.note ?? "",
      r.created_at,
      r.updated_at,
    ],
  },
];

async function main() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) {
    throw new Error("未配置 DATABASE_URL（请在 .env 中配置 PostgreSQL 连接串）");
  }

  const pool = new Pool({ connectionString: dbUrl });
  const snapshot = {};

  try {
    for (const t of TABLES) {
      const res = await pool.query(`SELECT * FROM ${t.name}`);
      snapshot[t.name] = res.rows;
    }
  } finally {
    await pool.end();
  }

  if ((snapshot.projects?.length || 0) === 0 && (snapshot.episodes?.length || 0) === 0) {
    throw new Error("PostgreSQL 中未检测到任何项目或分集数据，已中止覆盖 SQLite 以防误清空");
  }

  // Ensure SQLite schema is up-to-date (including newly added columns)
  const store = await createStudioStore(DATA_DIR);
  const dbPath = store.dbPath;
  store.close();

  // Keep a safety backup before replacing rows
  const backupPath = `${dbPath}.bak`;
  await fs.copyFile(dbPath, backupPath).catch(() => {});

  const db = new DatabaseSync(dbPath);
  const counts = {};
  try {
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec("BEGIN IMMEDIATE;");
    try {
      for (const t of [...TABLES].reverse()) {
        db.exec(`DELETE FROM ${t.name};`);
      }
      for (const t of TABLES) {
        const rows = snapshot[t.name] || [];
        const placeholders = t.columns.map(() => "?").join(", ");
        const stmt = db.prepare(
          `INSERT INTO ${t.name} (${t.columns.join(", ")}) VALUES (${placeholders})`,
        );
        for (const row of rows) {
          stmt.run(...t.map(row));
        }
        counts[t.name] = rows.length;
      }
      db.exec("COMMIT;");
    } catch (err) {
      db.exec("ROLLBACK;");
      throw err;
    }
    db.exec("PRAGMA foreign_keys = ON;");
    const fkIssues = db.prepare("PRAGMA foreign_key_check;").all();
    if (fkIssues.length > 0) {
      console.warn("外键检查提示:", fkIssues.slice(0, 5));
    }
  } finally {
    db.close();
  }

  console.log("PostgreSQL -> SQLite 全量镜像同步完成:");
  console.log("  目标文件:", dbPath);
  console.log("  旧库备份:", backupPath);
  console.log("  各表记录:", counts);
}

main().catch((err) => {
  console.error("同步失败:", err.message);
  process.exit(1);
});
