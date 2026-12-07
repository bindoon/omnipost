import fs from "node:fs/promises";
import path from "node:path";
import { createStudioStore, DEFAULT_USER_ID } from "../bridge/db.mjs";
import { createPgStudioStore } from "../bridge/pg-store.mjs";
import { loadEnvFile } from "../bridge/env.mjs";

loadEnvFile();

const DEFAULT_LEXICON_PATH =
  "/Volumes/VideosCutWorkspace/videos-cut/films/diamond-sutra/tools/pronunciation-lexicon.json";

const PERSONA_WORDS = new Set([
  "一死百了",
  "老子",
  "《论语》",
  "和稀泥",
  "多待",
  "打转",
  "信佛得先",
  "还得想",
  "刹车",
  "还能凑合",
  "为代表",
  "比重",
  "还高",
]);

function classifyEntry(entry) {
  const w = String(entry.word || "");
  if (/^[A-Za-zāīūṛṇṃśṣṭḍñĀĪŪ]+$/.test(w)) return "foreign";
  if (w === "老子" || w === "还能凑合") return "sandhi";
  if (PERSONA_WORDS.has(w)) return "polyphone";
  return "terminology";
}

async function syncIntoStore(store, entries, projectSlug) {
  const personaEntries = [];
  const projectEntries = [];
  for (const e of entries) {
    const item = {
      word: e.word,
      indextts: e.indextts || "",
      edge: e.edge || "",
      alignHint:
        /^[A-Za-zāīūṛṇṃśṣṭḍñĀĪŪ]+$/.test(String(e.word || ""))
          ? e.indextts || ""
          : e.alignHint || "",
      category: classifyEntry(e),
      note: e.note || "",
    };
    if (PERSONA_WORDS.has(e.word)) personaEntries.push(item);
    else projectEntries.push(item);
  }
  const resPersona = await store.upsertLexiconEntries(DEFAULT_USER_ID, {
    scope: "persona",
    scopeId: "default",
    entries: personaEntries,
  });
  const resProject = await store.upsertLexiconEntries(DEFAULT_USER_ID, {
    scope: "project",
    scopeId: projectSlug,
    entries: projectEntries,
  });
  return {
    driver: store.driver,
    personaCount: resPersona.count,
    projectCount: resProject.count,
  };
}

async function main() {
  const srcPath = process.argv[2] || DEFAULT_LEXICON_PATH;
  const projectSlug = process.argv[3] || "diamond-sutra";
  const raw = JSON.parse(await fs.readFile(srcPath, "utf8"));
  const entries = Array.isArray(raw) ? raw : raw.entries || [];
  if (!entries.length) throw new Error(`No entries found in ${srcPath}`);

  const results = [];
  const sqlite = await createStudioStore(path.resolve(".local"));
  try {
    results.push(await syncIntoStore(sqlite, entries, projectSlug));
  } finally {
    sqlite.close();
  }

  if (process.env.DATABASE_URL) {
    try {
      const pgStore = await createPgStudioStore(process.env.DATABASE_URL);
      try {
        results.push(await syncIntoStore(pgStore, entries, projectSlug));
      } finally {
        await pgStore.close();
      }
    } catch (err) {
      results.push({
        driver: "postgres",
        skipped: true,
        reason: err.message,
      });
    }
  }
  console.log(JSON.stringify({ source: srcPath, total: entries.length, results }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
