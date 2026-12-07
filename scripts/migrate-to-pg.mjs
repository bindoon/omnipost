import fs from "node:fs/promises";
import path from "node:path";
import { loadEnvFile } from "../bridge/env.mjs";
import { createStudioStore, DEFAULT_USER_ID } from "../bridge/db.mjs";
import { createPgStudioStore } from "../bridge/pg-store.mjs";

loadEnvFile();

const OMNIPOST_DATA_DIR = path.resolve(".local");
const MYSKILLS_DIR = "/Users/frankqian/works/myskills";

function extractStoryboardMarkdown(md) {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const keepSections = /(镜头|画面节拍|朗读语气|出处与边界|真实图片)/;
  let keeping = false;
  const out = [];
  for (const line of lines) {
    if (/^##\s+/.test(line)) {
      keeping = keepSections.test(line);
      if (keeping) {
        if (out.length) out.push("");
        out.push(line);
      }
      continue;
    }
    if (keeping) out.push(line);
  }
  return out.join("\n").trim();
}

async function importStoryboardsFromMyskills(store) {
  const dirs = [
    { slug: "meridian-rivers", dir: path.join(MYSKILLS_DIR, "中医/科普视频") },
    { slug: "diamond-sutra", dir: path.join(MYSKILLS_DIR, "金刚经/科普视频") },
  ];
  let added = 0;
  let skipped = 0;
  for (const { slug, dir } of dirs) {
    let proj;
    try {
      proj = await store.getProject(DEFAULT_USER_ID, slug);
    } catch {
      continue;
    }
    const files = (await fs.readdir(dir).catch(() => []))
      .filter((f) => /^\d{2}-.*\.md$/.test(f) && !f.includes("待确认"))
      .sort();
    for (const f of files) {
      const epNo = Number(f.slice(0, 2));
      const epMeta = proj.episodes.find((e) => e.episodeNo === epNo);
      if (!epMeta) continue;
      const raw = await fs.readFile(path.join(dir, f), "utf8");
      const sbMd = extractStoryboardMarkdown(raw);
      if (!sbMd) continue;
      const ep = await store.getEpisode(DEFAULT_USER_ID, epMeta.id);
      const exists = (ep.storyboardVersions || []).some(
        (s) => s.contentMarkdown.trim() === sbMd,
      );
      if (exists) {
        skipped++;
        continue;
      }
      await store.saveStoryboardVersion(DEFAULT_USER_ID, ep.id, {
        contentMarkdown: sbMd,
        stage: "rough",
        changeNote: `从 myskills/${path.basename(path.dirname(dir))}/科普视频/${f} 导入粗分镜`,
        source: "mcp",
      });
      added++;
    }
  }
  return { added, skipped };
}

async function migrateSqliteToPostgres(sqliteStore, pgStore) {
  const persona = await sqliteStore.getPersona(DEFAULT_USER_ID, "default");
  await pgStore.updatePersona(DEFAULT_USER_ID, "default", {
    name: persona.name,
    tagline: persona.tagline,
    soulMarkdown: persona.soulMarkdown,
    avatarUrl: persona.avatarUrl,
    publishConfig: persona.publishConfig,
  });

  for (const doc of persona.docs || []) {
    await pgStore.upsertPersonaDoc(DEFAULT_USER_ID, "default", {
      slug: doc.slug,
      title: doc.title,
      category: doc.category,
      contentMarkdown: doc.contentMarkdown,
      sortOrder: doc.sortOrder,
    });
  }

  for (const asset of persona.assets || []) {
    await pgStore.upsertAsset(DEFAULT_USER_ID, {
      scope: "persona",
      scopeId: "default",
      kind: asset.kind,
      name: asset.name,
      filePath: asset.storageKey,
      storageDriver: asset.storageDriver,
      storageKey: asset.storageKey,
      byteSize: asset.byteSize,
      contentHash: asset.contentHash,
      mimeType: asset.mimeType,
      usageNote: asset.usageNote,
      uploadToOss: false,
    });
  }

  const projects = await sqliteStore.listProjects(DEFAULT_USER_ID);
  const stats = { projects: 0, episodes: 0, scripts: 0, storyboards: 0, videos: 0, assets: 0 };

  for (const pMeta of projects) {
    const p = await sqliteStore.getProject(DEFAULT_USER_ID, pMeta.id);
    const pgProj = await pgStore.upsertProject(DEFAULT_USER_ID, {
      slug: p.slug,
      title: p.title,
      description: p.description,
      styleRecipe: p.styleRecipe,
      status: p.status,
      sortOrder: p.sortOrder,
    });
    stats.projects++;

    for (const asset of p.assets || []) {
      await pgStore.upsertAsset(DEFAULT_USER_ID, {
        scope: "project",
        scopeId: pgProj.id,
        kind: asset.kind,
        name: asset.name,
        filePath: asset.storageKey,
        storageDriver: asset.storageDriver,
        storageKey: asset.storageKey,
        byteSize: asset.byteSize,
        contentHash: asset.contentHash,
        mimeType: asset.mimeType,
        usageNote: asset.usageNote,
        uploadToOss: false,
      });
      stats.assets++;
    }

    let pgTemplateEpId = null;
    for (const epMeta of p.episodes || []) {
      const ep = await sqliteStore.getEpisode(DEFAULT_USER_ID, epMeta.id);
      const pgEp = await pgStore.upsertEpisode(DEFAULT_USER_ID, pgProj.id, {
        episodeNo: ep.episodeNo,
        title: ep.title,
        summary: ep.summary,
        status: ep.status,
        platformOverrides: ep.platformOverrides,
      });
      stats.episodes++;
      if (p.templateEpisodeId === ep.id) pgTemplateEpId = pgEp.id;

      // Scripts (oldest to newest)
      const existingScripts = new Set((pgEp.scriptVersions || []).map((s) => s.contentMarkdown.trim()));
      for (const sv of [...(ep.scriptVersions || [])].reverse()) {
        if (existingScripts.has(sv.contentMarkdown.trim())) continue;
        await pgStore.saveScriptVersion(DEFAULT_USER_ID, pgEp.id, {
          contentMarkdown: sv.contentMarkdown,
          changeNote: sv.changeNote,
          source: sv.source,
        });
        existingScripts.add(sv.contentMarkdown.trim());
        stats.scripts++;
      }

      // Storyboards (oldest to newest)
      const existingSbs = new Set((pgEp.storyboardVersions || []).map((s) => s.contentMarkdown.trim()));
      for (const sb of [...(ep.storyboardVersions || [])].reverse()) {
        if (existingSbs.has(sb.contentMarkdown.trim())) continue;
        await pgStore.saveStoryboardVersion(DEFAULT_USER_ID, pgEp.id, {
          contentMarkdown: sb.contentMarkdown,
          stage: sb.stage,
          audioDurationSeconds: sb.audioDurationSeconds,
          changeNote: sb.changeNote,
          source: sb.source,
        });
        existingSbs.add(sb.contentMarkdown.trim());
        stats.storyboards++;
      }

      // Video versions (oldest to newest, keep local_fs keys during bulk migration; new uploads go to OSS)
      const existingVidKeys = new Set((pgEp.videoVersions || []).map((v) => v.storageKey));
      const existingVidHashes = new Set((pgEp.videoVersions || []).map((v) => v.contentHash).filter(Boolean));
      const existingVidVersions = new Set((pgEp.videoVersions || []).map((v) => v.versionNo));
      for (const vv of [...(ep.videoVersions || [])].reverse()) {
        if (
          existingVidKeys.has(vv.storageKey) ||
          (vv.contentHash && existingVidHashes.has(vv.contentHash)) ||
          existingVidVersions.has(vv.versionNo)
        ) {
          continue;
        }
        await pgStore.registerVideoVersion(DEFAULT_USER_ID, pgEp.id, {
          filePath: vv.storageKey,
          storageDriver: vv.storageDriver,
          storageKey: vv.storageKey,
          contentHash: vv.contentHash,
          byteSize: vv.byteSize,
          durationSeconds: vv.durationSeconds,
          mimeType: vv.mimeType,
          label: vv.label,
          coverLandscape: vv.coverLandscapeKey,
          coverPortrait: vv.coverPortraitKey,
          note: vv.note,
          uploadToOss: false,
        });
        existingVidKeys.add(vv.storageKey);
        if (vv.contentHash) existingVidHashes.add(vv.contentHash);
        existingVidVersions.add(vv.versionNo);
        stats.videos++;
      }
    }

    if (pgTemplateEpId) {
      await pgStore.upsertProject(DEFAULT_USER_ID, {
        id: pgProj.id,
        templateEpisodeId: pgTemplateEpId,
      });
    }
  }
  return stats;
}

async function main() {
  const sqliteStore = await createStudioStore(OMNIPOST_DATA_DIR);
  try {
    const sbResult = await importStoryboardsFromMyskills(sqliteStore);
    console.log("1) myskills 分镜导入 SQLite:", sbResult);

    const dbUrl = process.env.DATABASE_URL;
    if (!dbUrl) {
      console.log("2) 未配置 DATABASE_URL，跳过 PostgreSQL 迁移。");
      return;
    }
    try {
      const pgStore = await createPgStudioStore(dbUrl);
      try {
        const pgStats = await migrateSqliteToPostgres(sqliteStore, pgStore);
        console.log("2) SQLite -> PostgreSQL 迁移完成:", pgStats);
      } finally {
        await pgStore.close();
      }
    } catch (err) {
      console.log("2) PostgreSQL 暂未启动（请先启动 Docker Desktop 并执行 npm run db:up，再运行 npm run db:migrate）:", err.message);
    }
  } finally {
    sqliteStore.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
