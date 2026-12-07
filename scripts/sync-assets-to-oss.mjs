import fs from "node:fs/promises";
import path from "node:path";
import { loadEnvFile } from "../bridge/env.mjs";
import { createStudioStore, DEFAULT_USER_ID } from "../bridge/db.mjs";
import { createPgStudioStore } from "../bridge/pg-store.mjs";
import { createStorageProvider } from "../bridge/storage.mjs";

loadEnvFile();

async function syncStoreAssetsToOss(store, storage, label) {
  const assets = await store.listAssets(DEFAULT_USER_ID);
  const uploaded = [];
  const skipped = [];

  for (const asset of assets) {
    if (asset.storageDriver === "oss") {
      skipped.push({ name: asset.name, key: asset.storageKey, reason: "already oss" });
      continue;
    }
    const localPath = asset.storageKey;
    const st = await fs.stat(localPath).catch(() => null);
    if (!st?.isFile()) {
      skipped.push({ name: asset.name, key: localPath, reason: "local file missing" });
      continue;
    }
    const objectKey = storage.buildAssetKey(
      DEFAULT_USER_ID,
      asset.scope,
      asset.scopeId,
      asset.id,
      path.basename(localPath),
    );
    await storage.uploadLocalFile({
      filePath: localPath,
      objectKey,
      mimeType: asset.mimeType,
    });
    await store.upsertAsset(DEFAULT_USER_ID, {
      id: asset.id,
      scope: asset.scope,
      scopeId: asset.scopeId,
      kind: asset.kind,
      name: asset.name,
      usageNote: asset.usageNote,
      storageDriver: "oss",
      storageKey: objectKey,
      byteSize: st.size,
      contentHash: asset.contentHash,
      mimeType: asset.mimeType,
      uploadToOss: false,
    });
    uploaded.push({ name: asset.name, objectKey, byteSize: st.size });
  }
  console.log(`[${label}] OSS Brand Kit sync:`, { uploadedCount: uploaded.length, skippedCount: skipped.length, uploaded });
}

async function main() {
  const storage = createStorageProvider();
  if (!storage.isOssEnabled()) {
    throw new Error("阿里云 OSS 未配置，请检查 .env 中的 OSS_BUCKET / OSS_ACCESS_KEY_ID / OSS_ACCESS_KEY_SECRET");
  }

  const sqliteStore = await createStudioStore(path.resolve(".local"));
  try {
    await syncStoreAssetsToOss(sqliteStore, storage, "SQLite");
  } finally {
    sqliteStore.close();
  }

  if (process.env.DATABASE_URL) {
    try {
      const pgStore = await createPgStudioStore(process.env.DATABASE_URL, { storage });
      try {
        await syncStoreAssetsToOss(pgStore, storage, "PostgreSQL");
      } finally {
        await pgStore.close();
      }
    } catch (err) {
      console.log("[PostgreSQL] 暂未连接，已跳过（启动 PG 后执行 npm run db:migrate 会自动同步 OSS 记录）:", err.message);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
