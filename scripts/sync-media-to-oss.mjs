import fs from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import { loadEnvFile } from "../bridge/env.mjs";
import { createStorageProvider } from "../bridge/storage.mjs";

loadEnvFile();

const { Pool } = pg;

async function fileExists(p) {
  if (!p || !path.isAbsolute(p)) return false;
  const st = await fs.stat(p).catch(() => null);
  return Boolean(st?.isFile());
}

async function runPool(items, concurrency, worker) {
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const i = idx++;
      await worker(items[i], i);
    }
  });
  await Promise.all(workers);
}

async function main() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) throw new Error("DATABASE_URL is required");
  const storage = createStorageProvider();
  if (!storage.isOssEnabled()) throw new Error("OSS is not configured in .env");

  const pool = new Pool({ connectionString: dbUrl });
  try {
    const assetStats = { uploaded: 0, missing: 0, skipped: 0 };
    const { rows: assetRows } = await pool.query(
      `SELECT id, user_id, scope, scope_id, name, storage_driver, storage_key, mime_type
       FROM assets
       WHERE storage_driver = 'local_fs'`,
    );
    await runPool(assetRows, 4, async (row) => {
      if (!(await fileExists(row.storage_key))) {
        assetStats.missing++;
        console.warn(`[asset] missing file: ${row.storage_key}`);
        return;
      }
      const key = storage.buildAssetKey(
        row.user_id,
        row.scope,
        row.scope_id,
        row.id,
        row.name || path.basename(row.storage_key),
      );
      await storage.uploadLocalFile({
        filePath: row.storage_key,
        objectKey: key,
        mimeType: row.mime_type,
      });
      await pool.query(
        `UPDATE assets SET storage_driver = 'oss', storage_key = $1, updated_at = $2 WHERE id = $3`,
        [key, new Date().toISOString(), row.id],
      );
      assetStats.uploaded++;
    });
    console.log("Assets OSS sync:", assetStats);

    const videoStats = { videos: 0, covers: 0, missing: 0 };
    const { rows: videoRows } = await pool.query(
      `SELECT id, user_id, episode_id, version_no, storage_driver, storage_key, content_hash, mime_type, cover_landscape_key, cover_portrait_key
       FROM video_versions
       WHERE storage_driver = 'local_fs'
          OR cover_landscape_key LIKE '/%'
          OR cover_portrait_key LIKE '/%'
       ORDER BY created_at ASC`,
    );
    console.log(`Found ${videoRows.length} video_versions needing OSS sync...`);

    let done = 0;
    await runPool(videoRows, 4, async (row) => {
      let nextDriver = row.storage_driver;
      let nextKey = row.storage_key;
      let nextCoverL = row.cover_landscape_key || "";
      let nextCoverP = row.cover_portrait_key || "";
      let changed = false;

      if (row.storage_driver === "local_fs") {
        if (await fileExists(row.storage_key)) {
          const ext = path.extname(row.storage_key) || ".mp4";
          const hash8 = (row.content_hash || "").slice(0, 8);
          const objKey = storage.buildVideoKey(row.user_id, row.episode_id, row.version_no, hash8, ext);
          await storage.uploadLocalFile({
            filePath: row.storage_key,
            objectKey: objKey,
            mimeType: row.mime_type,
          });
          nextDriver = "oss";
          nextKey = objKey;
          changed = true;
          videoStats.videos++;
        } else {
          videoStats.missing++;
          console.warn(`[video] missing file: ${row.storage_key}`);
        }
      }

      if (nextCoverL && path.isAbsolute(nextCoverL)) {
        if (await fileExists(nextCoverL)) {
          const ext = path.extname(nextCoverL) || ".jpg";
          const objKey = storage.buildCoverKey(row.user_id, row.episode_id, row.version_no, "landscape", ext);
          await storage.uploadLocalFile({
            filePath: nextCoverL,
            objectKey: objKey,
            mimeType: ext === ".png" ? "image/png" : "image/jpeg",
          });
          nextCoverL = objKey;
          changed = true;
          videoStats.covers++;
        } else {
          console.warn(`[cover-landscape] missing file: ${nextCoverL}`);
        }
      }

      if (nextCoverP && path.isAbsolute(nextCoverP)) {
        if (await fileExists(nextCoverP)) {
          const ext = path.extname(nextCoverP) || ".jpg";
          const objKey = storage.buildCoverKey(row.user_id, row.episode_id, row.version_no, "portrait", ext);
          await storage.uploadLocalFile({
            filePath: nextCoverP,
            objectKey: objKey,
            mimeType: ext === ".png" ? "image/png" : "image/jpeg",
          });
          nextCoverP = objKey;
          changed = true;
          videoStats.covers++;
        } else {
          console.warn(`[cover-portrait] missing file: ${nextCoverP}`);
        }
      }

      if (changed) {
        await pool.query(
          `UPDATE video_versions
           SET storage_driver = $1, storage_key = $2, cover_landscape_key = $3, cover_portrait_key = $4
           WHERE id = $5`,
          [nextDriver, nextKey, nextCoverL, nextCoverP, row.id],
        );
      }
      done++;
      if (done % 10 === 0 || done === videoRows.length) {
        console.log(`Progress: ${done}/${videoRows.length} (videos=${videoStats.videos}, covers=${videoStats.covers}, missing=${videoStats.missing})`);
      }
    });
    console.log("Videos & covers OSS sync:", videoStats);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
