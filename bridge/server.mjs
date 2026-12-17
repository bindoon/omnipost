import http from "node:http";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { WebSocketServer, WebSocket } from "ws";
import {
  validateTask,
  initialResults,
  validateResult,
  retryable,
  TERMINAL,
  safeUrl,
  validSha256,
  sanitizePlatformOverrides,
} from "../extension/shared/model.js";
import { DOMParser } from "linkedom";
import { renderArticle } from "../extension/shared/content.js";
import {
  NATIVE_SCHEDULE_CAPABILITY,
  PLATFORMS,
} from "../extension/shared/platforms/index.js";
import {
  VIDEO_REPLACEMENT_CAPABILITY,
  replacementAsset,
  validReplacementWorkId,
} from "../extension/shared/video-replacement.js";
import { importTask, summarizeJob } from "../src/task-import.mjs";
import { loadEnvFile } from "./env.mjs";
import { createStudioStore, DEFAULT_USER_ID } from "./db.mjs";
import { createPgStudioStore } from "./pg-store.mjs";
import { handleStudioRoute, serveWebAsset } from "./studio-routes.mjs";
import { createMcpHandler } from "./mcp.mjs";
import {
  COSYVOICE_MODELS,
  applyPronunciationLexicon,
  countSpokenChars,
  createCosyVoiceClient,
  decodeAudioUpload,
  encodeAudioFileToDataUri,
  sanitizePrefix,
} from "./cosyvoice.mjs";

const CHUNK = 1024 ** 2;
const DEFAULT_DATA_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  ".local",
);
const equal = (a, b) => {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const left = Buffer.from(a),
    right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
};

function httpError(status, message) {
  return Object.assign(new Error(message), { httpStatus: status });
}

export async function startBridge({
  port = 4318,
  dataDir = DEFAULT_DATA_DIR,
  token,
  databaseUrl,
  ttsClient,
} = {}) {
  loadEnvFile();
  await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
  const tts = ttsClient || createCosyVoiceClient();
  const ttsDir = path.join(dataDir, "tts-output");
  await fs.mkdir(ttsDir, { recursive: true });
  const pgUrl =
    databaseUrl !== undefined
      ? databaseUrl
      : path.resolve(dataDir) === DEFAULT_DATA_DIR
        ? process.env.DATABASE_URL
        : "";
  let studio;
  if (pgUrl) {
    try {
      studio = await createPgStudioStore(pgUrl);
    } catch (err) {
      console.warn(`[studio] PostgreSQL unavailable (${err.message}), falling back to local SQLite`);
      studio = await createStudioStore(dataDir);
    }
  } else {
    studio = await createStudioStore(dataDir);
  }
  const configFile = path.join(dataDir, "config.json");
  let config;
  try {
    config = JSON.parse(await fs.readFile(configFile, "utf8"));
  } catch {
    config = { port };
  }
  const activeToken =
    typeof token === "string"
      ? token
      : process.env.OMNIPOST_TOKEN || "";
  if (activeToken) config.token = activeToken;
  else delete config.token;
  await fs.writeFile(configFile, JSON.stringify(config), { mode: 0o600 });
  await fs.chmod(configFile, 0o600);
  const authRequired = Boolean(activeToken);
  const jobsDir = path.join(dataDir, "jobs");
  await fs.mkdir(jobsDir, { recursive: true });
  const jobs = new Map();
  const fingerprints = new Map();
  const pendingAssetUploads = new Map();

  async function assetFingerprint(asset) {
    if (validSha256(asset.sha256)) return asset.sha256;
    if (!asset.filePath || !Number.isFinite(asset.mtimeMs)) return null;
    const stat = await fs.stat(asset.filePath).catch(() => null);
    if (
      !stat?.isFile() ||
      stat.size !== asset.size ||
      stat.mtimeMs !== asset.mtimeMs
    )
      return null;
    const sourceStamp = (st) => [
      st.size,
      st.mtimeMs,
      st.ctimeMs,
      st.dev,
      st.ino,
    ];
    const key = JSON.stringify([asset.filePath, ...sourceStamp(stat)]);
    const cached = fingerprints.get(key);
    if (cached) return cached;
    const result = (async () => {
      const hash = crypto.createHash("sha256");
      for await (const chunk of createReadStream(asset.filePath))
        hash.update(chunk);
      const after = await fs.stat(asset.filePath);
      return JSON.stringify([asset.filePath, ...sourceStamp(after)]) === key
        ? hash.digest("hex")
        : null;
    })().catch(() => null);
    fingerprints.set(key, result);
    result.then((sha) => {
      if (!sha) fingerprints.delete(key);
    });
    return result;
  }

  function videoRequestKey(job) {
    return JSON.stringify([
      job.title,
      job.description ?? "",
      job.delivery === "manual" ? "manual" : "auto",
      Boolean(job.aiGenerated),
      job.schedule ?? null,
      [...job.platforms].sort().map((id) => {
        const o = job.overrides?.[id];
        return [
          id,
          o?.title ?? job.title,
          o?.description ?? job.description,
          o?.tags ?? "",
          o?.collection ?? job.schedule?.collection ?? "",
          o?.category ?? "",
        ];
      }),
      job.assets.map(({ role, type, size }) => [role, type, size]),
    ]);
  }

  async function identicalVideoTask(task) {
    const key = videoRequestKey(task);
    for (const existing of jobs.values()) {
      if (existing.kind !== "video" || videoRequestKey(existing) !== key)
        continue;
      const hashes = await Promise.all(existing.assets.map(assetFingerprint));
      if (
        hashes.every((sha, index) => sha && sha === task.assets[index].sha256)
      )
        return existing;
    }
    return null;
  }

  function recover(r) {
    if (TERMINAL.has(r.state) || r.state === "queued") return;
    const uncertain = r.state === "submitting";
    Object.assign(r, {
      state: uncertain ? "schedule_unconfirmed" : "needs_attention",
      message: uncertain
        ? "定时提交结果不明，请先核对平台作品列表"
        : "服务曾中断，请检查平台现有草稿后再重试",
    });
  }

  let workerCapabilities = [];
  let worker = null,
    active = null,
    replacing = null,
    checkingPublished = null,
    closing = false,
    seenAt = 0,
    persistence = Promise.resolve();
  const staleMs = 25000;
  let gate = Promise.resolve();
  const lock = (fn) => {
    const run = gate.then(() => fn());
    gate = run.then(
      () => {},
      () => {},
    );
    return run;
  };
  const responded = (target) => {
    if (!target || target.readyState !== WebSocket.OPEN)
      return Promise.resolve(false);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), 800);
      target.once("pong", () => {
        clearTimeout(timer);
        resolve(true);
      });
      try {
        target.ping();
      } catch {
        clearTimeout(timer);
        resolve(false);
      }
    });
  };
  const heartbeat = setInterval(() => {
    if (!worker || !seenAt || Date.now() - seenAt < staleMs) return;
    const stale = worker;
    seenAt = 0;
    stale.terminate();
  }, 5000);
  heartbeat.unref?.();

  for (const name of await fs.readdir(jobsDir)) {
    if (!name.endsWith(".json")) continue;
    try {
      const j = JSON.parse(await fs.readFile(path.join(jobsDir, name), "utf8"));
      for (const r of Object.values(j.results)) recover(r);
      jobs.set(j.id, j);
    } catch {}
  }

  async function save(j) {
    const snapshot = JSON.stringify(j);
    const file = path.join(jobsDir, j.id + ".json");
    persistence = persistence.then(async () => {
      const temp = file + "." + crypto.randomUUID() + ".tmp";
      await fs.writeFile(temp, snapshot, { mode: 0o600 });
      await fs.rename(temp, file);
    });
    await persistence;
  }

  function view(j) {
    const copy = structuredClone(j);
    for (const a of copy.assets) delete a.filePath;
    for (const r of Object.values(copy.results)) {
      if (r.draftUrl) r.draftUrl = safeUrl(r.draftUrl);
      if (r.editorUrl) r.editorUrl = safeUrl(r.editorUrl);
    }
    return copy;
  }

  function done(j) {
    return Object.values(j.results).every((r) => TERMINAL.has(r.state));
  }

  function supportsSchedule(job) {
    if (!job.schedule) return true;
    return (
      workerCapabilities.includes(NATIVE_SCHEDULE_CAPABILITY) &&
      job.platforms.every((id) => {
        const capability = PLATFORMS[id]?.schedule?.capability;
        return !capability || workerCapabilities.includes(capability);
      })
    );
  }

  async function requestVideoReplacement(job, platform, workId) {
    const assigned = worker;
    const requestId = crypto.randomUUID();
    return new Promise((resolve) => {
      const finish = (result) => {
        if (replacing?.requestId !== requestId) return;
        clearTimeout(timeout);
        replacing = null;
        resolve(result);
      };
      const timeout = setTimeout(
        () =>
          finish({
            ok: false,
            error: "换源回执等待超时，请先核对原稿",
            uncertain: true,
          }),
        120000,
      );
      replacing = { assigned, requestId, jobId: job.id, finish };
      assigned.send(
        JSON.stringify({
          type: "replace-video",
          requestId,
          id: job.id,
          platform,
          workId,
          at: job.schedule.at,
        }),
        (error) => {
          if (error)
            finish({
              ok: false,
              error: "未能联系扩展，请先核对原稿",
              uncertain: true,
            });
        },
      );
    });
  }

  async function requestCheckPublished(jobId, platform) {
    const assigned = worker;
    const requestId = crypto.randomUUID();
    return new Promise((resolve) => {
      const finish = (result) => {
        if (checkingPublished?.requestId !== requestId) return;
        clearTimeout(timeout);
        checkingPublished = null;
        resolve(result);
      };
      const timeout = setTimeout(
        () => finish({ ok: false, error: "核对超时，请稍后重试" }),
        45000,
      );
      checkingPublished = { assigned, requestId, jobId, finish };
      assigned.send(
        JSON.stringify({
          type: "check-published",
          requestId,
          id: jobId,
          platform,
        }),
        (error) => {
          if (error) finish({ ok: false, error: "未能联系 Chrome 扩展" });
        },
      );
    });
  }

  async function dispatch() {
    if (
      !worker ||
      worker.readyState !== WebSocket.OPEN ||
      active ||
      replacing ||
      closing
    )
      return;
    const j = [...jobs.values()].find(
      (j) =>
        supportsSchedule(j) &&
        (j.delivery !== "manual" ||
          workerCapabilities.includes("manual-stage")) &&
        Object.values(j.results).some((r) => r.state === "queued"),
    );
    if (!j) return;
    active = j.id;
    const assigned = worker,
      platforms = j.platforms.filter((p) => j.results[p].state === "queued");
    for (const p of platforms)
      j.results[p] = {
        state: "opening",
        message: "任务已交给浏览器扩展",
        updatedAt: new Date().toISOString(),
      };
    await save(j);
    console.log(
      `[bridge] ${new Date().toISOString()} dispatch ${j.id} -> worker, platforms=${platforms.join(",")}`,
    );
    if (worker === assigned && worker.readyState === WebSocket.OPEN)
      worker.send(
        JSON.stringify({
          type: "task",
          task: { ...view(j), platforms },
          bridgeJob: true,
        }),
      );
  }

  const service = {
    studio,
    getHealth() {
      return {
        ok: true,
        connected: Boolean(worker),
        authRequired,
        mcp: true,
        studio: true,
        dbDriver: studio.driver || "sqlite",
        ossEnabled: Boolean(studio.storage?.isOssEnabled?.()),
        ossBucket: studio.storage?.bucket || "",
        ttsConfigured: Boolean(tts.isConfigured()),
        ttsModel: tts.getConfig().defaultModel,
        ttsRegion: tts.getConfig().region,
        nativeVideoSchedule:
          Boolean(worker) &&
          workerCapabilities.includes(NATIVE_SCHEDULE_CAPABILITY),
        nativeBilibiliSchedule:
          Boolean(worker) &&
          workerCapabilities.includes(PLATFORMS.bilibili.schedule.capability),
        nativeTikTokSchedulePreparation:
          Boolean(worker) &&
          workerCapabilities.includes(PLATFORMS.tiktok.schedule.capability),
        scheduledVideoReplacement:
          Boolean(worker) &&
          workerCapabilities.includes(VIDEO_REPLACEMENT_CAPABILITY),
        openReadyPlatform:
          Boolean(worker) &&
          workerCapabilities.includes("open-ready-platform"),
        pending: [...jobs.values()].filter((j) => !done(j)).length,
      };
    },
    listJobs() {
      return [...jobs.values()].map(view);
    },
    getJob(id) {
      const j = jobs.get(id);
      if (!j) throw httpError(404, "Job not found");
      return view(j);
    },
    getTtsAudioPath(filename) {
      const clean = path.basename(String(filename || ""));
      if (!clean || clean !== filename || clean.includes("..")) {
        throw httpError(400, "无效的音频文件名");
      }
      return path.join(ttsDir, clean);
    },
    async createAssetUploadIntent(userId, opts = {}) {
      const scope = opts.scope === "project" ? "project" : "persona";
      let scopeId = opts.scopeId;
      if (scope === "persona") {
        const persona = await Promise.resolve().then(() => studio.getPersona(userId, scopeId));
        scopeId = persona.id;
      } else {
        const project = await Promise.resolve().then(() => studio.getProject(userId, scopeId));
        scopeId = project.id;
      }
      const kind = String(opts.kind || "voice").trim() || "voice";
      const fileName = String(opts.fileName || "").trim();
      if (!fileName) throw httpError(400, "fileName 不能为空");
      const mimeType = String(opts.mimeType || "application/octet-stream").trim();
      const contentHash = String(opts.contentHash || "").trim().toLowerCase();
      const fileSize = Number(opts.fileSize || 0);
      const name = String(opts.name || path.basename(fileName, path.extname(fileName)) || fileName).trim();

      if (contentHash) {
        const existingAssets = await Promise.resolve().then(() => studio.listAssets(userId));
        const hit = (existingAssets || []).find(
          (a) => a.contentHash && a.contentHash.toLowerCase() === contentHash,
        );
        if (hit) {
          return {
            mode: "existing",
            assetId: hit.id,
            asset: hit,
            status: "ready",
            uploadUrl: null,
            uploadHeaders: {},
            expiresAt: null,
          };
        }
      }

      const assetId = crypto.randomUUID();
      const ext = path.extname(fileName) || ".bin";
      const hash8 = (contentHash || crypto.randomBytes(4).toString("hex")).slice(0, 8);
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

      let storageDriver = "local_fs";
      let storageKey = "";
      let uploadUrl = "";
      const uploadHeaders = { "Content-Type": mimeType };

      if (studio.storage?.isOssEnabled?.()) {
        storageDriver = "oss";
        storageKey = studio.storage.buildAssetKey(userId, scope, scopeId, hash8, fileName);
        uploadUrl = studio.storage.getSignedUploadUrl(storageKey, { mimeType, ttl: 600 });
      } else {
        const uploadDir = path.join(dataDir, "uploads", "asset");
        await fs.mkdir(uploadDir, { recursive: true });
        const safeBase =
          path
            .basename(fileName, ext)
            .replace(/[^\p{L}\p{N}._-]+/gu, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 48) || "asset";
        storageKey = path.join(uploadDir, `${Date.now()}-${hash8}-${safeBase}${ext}`);
        uploadUrl = `/api/assets/upload-content/${assetId}`;
      }

      pendingAssetUploads.set(assetId, {
        assetId,
        userId,
        scope,
        scopeId,
        kind,
        name,
        fileName,
        mimeType,
        fileSize,
        contentHash,
        storageDriver,
        storageKey,
        usageNote: String(opts.usageNote || ""),
        expiresAt,
      });

      return {
        mode: "upload",
        assetId,
        status: "uploading",
        storageDriver,
        storageKey,
        uploadUrl,
        uploadHeaders,
        expiresAt,
        confirmMode: "complete",
      };
    },
    async uploadAssetContent(userId, assetId, buffer) {
      const intent = pendingAssetUploads.get(assetId);
      if (!intent || intent.userId !== userId) {
        throw httpError(404, "上传意图不存在或已过期");
      }
      if (intent.storageDriver !== "local_fs") {
        throw httpError(400, "该素材已配置为 OSS 预签名直传，请直接 PUT 到 uploadUrl");
      }
      if (!Buffer.isBuffer(buffer) || !buffer.length) {
        throw httpError(400, "上传文件内容为空");
      }
      await fs.mkdir(path.dirname(intent.storageKey), { recursive: true });
      await fs.writeFile(intent.storageKey, buffer);
      const etag = crypto.createHash("sha256").update(buffer).digest("hex");
      intent.uploadedHash = etag;
      intent.uploadedSize = buffer.length;
      return { ok: true, assetId, etag, byteSize: buffer.length };
    },
    async completeAssetUpload(userId, opts = {}) {
      const assetId = String(opts.assetId || "").trim();
      if (!assetId) throw httpError(400, "assetId 不能为空");
      const intent = pendingAssetUploads.get(assetId);
      if (!intent || intent.userId !== userId) {
        const existing = await Promise.resolve().then(() => studio.getAssetById(userId, assetId)).catch(() => null);
        if (existing) {
          return { ok: true, assetId: existing.id, asset: existing, status: "ready" };
        }
        throw httpError(404, "上传意图不存在或已过期");
      }
      let byteSize = intent.uploadedSize || intent.fileSize || 0;
      let contentHash = intent.uploadedHash || intent.contentHash || "";
      let mimeType = intent.mimeType;
      if (intent.storageDriver === "local_fs") {
        const st = await fs.stat(intent.storageKey).catch(() => null);
        if (!st?.isFile() || st.size === 0) {
          throw httpError(400, "本地上传文件尚未就绪，请先 PUT 上传二进制到 uploadUrl");
        }
        byteSize = st.size;
        if (!contentHash) {
          const buf = await fs.readFile(intent.storageKey);
          contentHash = crypto.createHash("sha256").update(buf).digest("hex");
        }
      } else if (studio.storage?.headObject) {
        const head = await studio.storage.headObject(intent.storageKey);
        byteSize = head.byteSize || byteSize;
        mimeType = head.mimeType || mimeType;
      }

      const asset = await studio.upsertAsset(userId, {
        scope: intent.scope,
        scopeId: intent.scopeId,
        kind: intent.kind,
        name: intent.name,
        storageDriver: intent.storageDriver,
        storageKey: intent.storageKey,
        contentHash,
        byteSize,
        mimeType,
        usageNote: intent.usageNote,
      });
      pendingAssetUploads.delete(assetId);
      return {
        ok: true,
        assetId: asset.id,
        asset,
        status: "ready",
        etag: opts.etag || contentHash || "",
      };
    },
    async getTtsStatus(userId, personaId) {
      const cfg = tts.getConfig();
      const persona = await Promise.resolve().then(() => studio.getPersona(userId, personaId)).catch(() => null);
      const vc = persona?.publishConfig?.voiceConfig || {};
      return {
        configured: cfg.configured,
        region: cfg.region,
        defaultModel: cfg.defaultModel,
        models: COSYVOICE_MODELS,
        activeVoiceId: vc.cosyVoiceId || "",
        activeModel: vc.cosyVoiceModel || cfg.defaultModel,
        cachedVoices: Object.values(vc.cosyVoiceCache || {}),
        ttsOutputDir: ttsDir,
      };
    },
    async cloneTtsVoice(userId, opts = {}) {
      const persona = await studio.getPersona(userId, opts.personaId);
      const currentVc = persona.publishConfig?.voiceConfig || {};
      const targetModel = String(
        opts.targetModel || opts.model || currentVc.cosyVoiceModel || tts.getConfig().defaultModel,
      ).trim();
      let resolvedAudioPath = opts.audioPath ? String(opts.audioPath).trim() : "";
      let resolvedAudioUrl = opts.audioUrl ? String(opts.audioUrl).trim() : "";
      let resolvedAudioBase64 = opts.audioBase64 ? String(opts.audioBase64).trim() : "";
      let resolvedAudioDataUri = opts.audioDataUri ? String(opts.audioDataUri).trim() : "";
      let sourceName = String(opts.sourceName || opts.assetName || opts.audioFileName || "").trim();
      let resolvedAssetId = opts.assetId ? String(opts.assetId).trim() : "";

      if (
        !resolvedAudioPath &&
        !resolvedAudioUrl &&
        !resolvedAudioBase64 &&
        !resolvedAudioDataUri &&
        resolvedAssetId
      ) {
        const asset = await studio.getAssetById(userId, resolvedAssetId);
        if (!asset) throw httpError(404, "参考音色资产不存在");
        sourceName = sourceName || asset.name;
        resolvedAudioPath =
          asset.storageDriver === "oss" && studio.storage
            ? await studio.storage.ensureLocalFile("oss", asset.storageKey, asset.name || "voice.wav")
            : asset.storageKey;
      }
      if (
        !resolvedAudioPath &&
        !resolvedAudioUrl &&
        !resolvedAudioBase64 &&
        !resolvedAudioDataUri
      ) {
        throw httpError(
          400,
          "请提供参考音频（audioPath / audioBase64 / audioDataUri / assetId / audioUrl）",
        );
      }

      let audioSha256 = "";
      let audioBuffer = null;
      let audioMimeType = "";
      let audioFileName = "";
      if (resolvedAudioPath) {
        const enc = await encodeAudioFileToDataUri(resolvedAudioPath);
        audioSha256 = enc.sha256;
        resolvedAudioDataUri = enc.dataUri;
        audioBuffer = enc.buffer;
        audioMimeType = enc.mimeType;
        audioFileName = enc.fileName;
        sourceName = sourceName || enc.fileName;
      } else if (resolvedAudioBase64 || resolvedAudioDataUri) {
        const dec = decodeAudioUpload({
          audioBase64: resolvedAudioBase64,
          audioDataUri: resolvedAudioDataUri,
          audioMimeType: opts.audioMimeType,
          audioFileName: opts.audioFileName || sourceName,
        });
        audioSha256 = dec.sha256;
        resolvedAudioDataUri = dec.dataUri;
        audioBuffer = dec.buffer;
        audioMimeType = dec.mimeType;
        audioFileName = dec.fileName;
        sourceName = sourceName || dec.fileName;
      } else {
        audioSha256 = crypto
          .createHash("sha256")
          .update(resolvedAudioUrl)
          .digest("hex");
        sourceName = sourceName || "remote-audio";
      }

      if (opts.registerAsset && !resolvedAssetId && audioBuffer) {
        const ext = path.extname(audioFileName || "") || ".wav";
        const hash8 = audioSha256.slice(0, 8);
        const safeFileName = audioFileName || `voice-${hash8}${ext}`;
        let storageDriver = "local_fs";
        let storageKey = "";
        if (studio.storage?.isOssEnabled?.()) {
          const objectKey = studio.storage.buildAssetKey(
            userId,
            "persona",
            persona.id,
            hash8,
            safeFileName,
          );
          const uploaded = await studio.storage.uploadBuffer({
            buffer: audioBuffer,
            objectKey,
            mimeType: audioMimeType || "audio/wav",
          });
          storageDriver = uploaded.storageDriver;
          storageKey = uploaded.storageKey;
        } else {
          const uploadDir = path.join(dataDir, "uploads", "asset");
          await fs.mkdir(uploadDir, { recursive: true });
          const safeBase =
            path
              .basename(safeFileName, ext)
              .replace(/[^\p{L}\p{N}._-]+/gu, "-")
              .replace(/^-+|-+$/g, "")
              .slice(0, 48) || "voice";
          storageKey = path.join(uploadDir, `${Date.now()}-${hash8}-${safeBase}${ext}`);
          await fs.writeFile(storageKey, audioBuffer);
        }
        const createdAsset = await studio.upsertAsset(userId, {
          scope: "persona",
          scopeId: persona.id,
          kind: "voice",
          name: String(opts.assetName || sourceName || safeFileName).trim(),
          storageDriver,
          storageKey,
          mimeType: audioMimeType || "audio/wav",
          byteSize: audioBuffer.length,
          usageNote: "通过 MCP 上传的 CosyVoice 参考音色",
        });
        resolvedAssetId = createdAsset.id;
      }

      const cacheKey = `${audioSha256}:${targetModel}`;
      const cache = { ...(currentVc.cosyVoiceCache || {}) };
      const cachedEntry = !opts.forceNew ? cache[cacheKey] : null;

      let voiceId;
      let status = "OK";
      let requestId = "";
      let cached = false;
      const prefix = sanitizePrefix(opts.prefix || sourceName || "omni");

      if (cachedEntry?.voiceId) {
        voiceId = cachedEntry.voiceId;
        cached = true;
        if (resolvedAssetId && !cachedEntry.assetId) {
          cache[cacheKey] = { ...cachedEntry, assetId: resolvedAssetId };
        }
      } else {
        const created = await tts.createVoice({
          audioDataUri: resolvedAudioDataUri || undefined,
          audioUrl: resolvedAudioDataUri ? undefined : resolvedAudioUrl,
          targetModel,
          prefix,
          languageHints: opts.languageHints,
          maxPromptAudioLength: opts.maxPromptAudioLength,
          enablePreprocess: opts.enablePreprocess,
          enableVolumeNormalization: opts.enableVolumeNormalization,
          waitReady: opts.waitReady !== false,
        });
        voiceId = created.voiceId;
        status = created.status;
        requestId = created.requestId;
        cache[cacheKey] = {
          voiceId,
          model: targetModel,
          prefix: created.prefix,
          audioSha256,
          sourceName,
          assetId: resolvedAssetId || "",
          createdAt: new Date().toISOString(),
        };
      }

      const saveToPersona = opts.saveToPersona !== false;
      const nextVoiceConfig = {
        ...currentVc,
        cosyVoiceCache: cache,
        ...(saveToPersona
          ? {
              cosyVoiceId: voiceId,
              cosyVoiceModel: targetModel,
              ...(resolvedAssetId ? { referenceAssetId: resolvedAssetId } : {}),
            }
          : {}),
      };
      await studio.updatePersona(userId, persona.id, {
        publishConfig: {
          ...persona.publishConfig,
          voiceConfig: nextVoiceConfig,
        },
      });

      return {
        ok: true,
        voiceId,
        model: targetModel,
        status,
        prefix,
        cached,
        savedToPersona: saveToPersona,
        sourceName,
        ...(resolvedAssetId ? { assetId: resolvedAssetId } : {}),
        requestId,
      };
    },
    async listTtsVoices(opts = {}) {
      return await tts.listVoices(opts);
    },
    async deleteTtsVoice(userId, voiceId, opts = {}) {
      const result = await tts.deleteVoice(voiceId);
      const persona = await Promise.resolve().then(() => studio.getPersona(userId, opts.personaId)).catch(() => null);
      if (persona) {
        const vc = persona.publishConfig?.voiceConfig || {};
        const nextCache = {};
        for (const [k, v] of Object.entries(vc.cosyVoiceCache || {})) {
          if (v?.voiceId !== voiceId) nextCache[k] = v;
        }
        const nextVc = {
          ...vc,
          cosyVoiceCache: nextCache,
          ...(vc.cosyVoiceId === voiceId ? { cosyVoiceId: "" } : {}),
        };
        await studio.updatePersona(userId, persona.id, {
          publishConfig: {
            ...persona.publishConfig,
            voiceConfig: nextVc,
          },
        });
      }
      return result;
    },
    async synthesizeTts(userId, opts = {}) {
      const persona = await studio.getPersona(userId, opts.personaId);
      let projectCtx = null;
      if (opts.project) {
        projectCtx = await studio.getProjectContext(userId, opts.project);
      }
      const effectiveVc = projectCtx?.voiceConfig || persona.publishConfig?.voiceConfig || {};
      const model = String(
        opts.model || effectiveVc.cosyVoiceModel || tts.getConfig().defaultModel,
      ).trim();

      // 1. Resolve voiceId (explicit -> clone from provided audio -> saved cosyVoiceId -> auto-clone persona reference voice)
      let voiceId = String(opts.voiceId || "").trim();
      let clonedNow = false;
      let voiceSource = voiceId ? "explicit" : "";

      let registeredAssetId = "";
      if (
        !voiceId &&
        (opts.audioPath ||
          opts.audioBase64 ||
          opts.audioDataUri ||
          opts.assetId ||
          opts.audioUrl)
      ) {
        const cloned = await service.cloneTtsVoice(userId, {
          personaId: persona.id,
          audioPath: opts.audioPath,
          audioBase64: opts.audioBase64,
          audioDataUri: opts.audioDataUri,
          audioMimeType: opts.audioMimeType,
          audioFileName: opts.audioFileName,
          assetId: opts.assetId,
          audioUrl: opts.audioUrl,
          registerAsset: opts.registerAsset === true,
          assetName: opts.assetName,
          model,
          prefix: opts.prefix,
          languageHints: opts.languageHints,
          enablePreprocess: opts.enablePreprocess,
          saveToPersona: opts.saveToPersona === true,
        });
        voiceId = cloned.voiceId;
        clonedNow = !cloned.cached;
        voiceSource = cloned.cached ? "audio_cache" : "audio_cloned";
        registeredAssetId = cloned.assetId || "";
      }
      if (!voiceId && effectiveVc.cosyVoiceId) {
        voiceId = effectiveVc.cosyVoiceId;
        voiceSource = "persona_config";
      }
      if (!voiceId) {
        const refAsset =
          effectiveVc.referenceAsset ||
          (persona.assets || []).find((a) => a.kind === "voice") ||
          null;
        if (refAsset?.id) {
          const cloned = await service.cloneTtsVoice(userId, {
            personaId: persona.id,
            assetId: refAsset.id,
            model,
            saveToPersona: true,
          });
          voiceId = cloned.voiceId;
          clonedNow = !cloned.cached;
          voiceSource = cloned.cached ? "reference_asset_cache" : "reference_asset_cloned";
        }
      }
      if (!voiceId) {
        throw httpError(
          400,
          "未找到可用音色：请传入 voiceId、参考音频 audioPath/assetId，或在人设 Brand Kit 中上传参考音色",
        );
      }

      // 2. Load pronunciation lexicon entries
      const lexiconMode = opts.lexiconMode || "ssml";
      let lexiconEntries = [];
      if (lexiconMode !== "none") {
        if (opts.project) {
          const merged = await Promise.resolve().then(() => studio.getMergedLexicon(userId, opts.project)).catch(() => null);
          lexiconEntries = merged?.entries || [];
        } else {
          lexiconEntries = await Promise.resolve()
            .then(() => studio.listLexiconEntries(userId, "persona", persona.id))
            .catch(() => []);
        }
      }

      const format = ["wav", "mp3", "pcm"].includes(String(opts.format || "wav").toLowerCase())
        ? String(opts.format || "wav").toLowerCase()
        : "wav";
      const sampleRate = Number(opts.sampleRate) || 24000;
      const baseRate = Number(opts.rate ?? effectiveVc.speedRate ?? 1.0) || 1.0;
      const basePitch = Number(opts.pitch ?? 1.0) || 1.0;
      const baseVolume = Number(opts.volume ?? 50);
      const targetCps = Number(effectiveVc.targetCharsPerSec) || 3.95;
      const minCps = Number(effectiveVc.minCharsPerSec) || 3.7;
      const maxCps = Number(effectiveVc.maxCharsPerSec) || 4.3;

      const classifyRate = (cps) => {
        if (cps === null || cps === undefined) return "unknown";
        if (cps < minCps) return "too_slow";
        if (cps > maxCps) return "too_fast";
        return "ok";
      };

      const ttsMime =
        format === "mp3"
          ? "audio/mpeg"
          : format === "pcm"
            ? "application/octet-stream"
            : "audio/wav";
      const projectSlug = projectCtx?.project?.slug || "general";
      const ossEnabled = Boolean(studio.storage?.isOssEnabled?.());
      const saveAsProjectAsset = Boolean(opts.saveAsProjectAsset && projectCtx?.project?.id);

      async function publishTtsFile(buffer, { fileName, batchId, mimeType, localPath, segLabel }) {
        let storageDriver = "local_fs";
        let storageKey = localPath;
        let downloadUrl = "";
        let projectAssetId = "";
        if (ossEnabled) {
          const objectKey = `${studio.storage.prefix}/${userId}/tts-output/${projectSlug}/${batchId}/${fileName}`;
          const uploaded = await studio.storage.uploadBuffer({
            buffer,
            objectKey,
            mimeType,
          });
          storageDriver = uploaded.storageDriver;
          storageKey = uploaded.storageKey;
          downloadUrl = studio.storage.getSignedUrl(storageKey, 3600);
        }
        if (saveAsProjectAsset && mimeType.startsWith("audio/")) {
          const createdAsset = await studio.upsertAsset(userId, {
            scope: "project",
            scopeId: projectCtx.project.id,
            kind: "voice",
            name: segLabel || fileName,
            storageDriver,
            storageKey,
            mimeType,
            byteSize: buffer.length,
            contentHash: crypto.createHash("sha256").update(buffer).digest("hex"),
            usageNote: `CosyVoice 合成音频（model=${model}）`,
          });
          projectAssetId = createdAsset.id;
        }
        return { storageDriver, storageKey, downloadUrl, projectAssetId };
      }

      // 3. Batch segments mode (drop-in for videos-cut per-segment WAV pipeline)
      if (Array.isArray(opts.segments) && opts.segments.length > 0) {
        const batchId = `batch-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
        const targetDir = opts.outputDir
          ? path.resolve(opts.outputDir)
          : path.join(ttsDir, batchId);
        await fs.mkdir(targetDir, { recursive: true });
        const outSegments = [];
        let totalDuration = 0;
        let totalChars = 0;

        for (let i = 0; i < opts.segments.length; i++) {
          const seg = typeof opts.segments[i] === "string"
            ? { text: opts.segments[i] }
            : opts.segments[i] || {};
          const rawText = String(seg.text || "").trim();
          if (!rawText) continue;
          const segId = String(seg.id || `seg-${String(i + 1).padStart(3, "0")}`).replace(
            /[^\w.-]+/g,
            "-",
          );
          const lex = applyPronunciationLexicon(rawText, lexiconEntries, {
            mode: lexiconMode,
          });
          const res = await tts.synthesizeSpeech({
            text: lex.text,
            voiceId,
            model,
            format,
            sampleRate,
            rate: Number(seg.rate ?? baseRate) || baseRate,
            pitch: Number(seg.pitch ?? basePitch) || basePitch,
            volume: Number(seg.volume ?? baseVolume),
            enableSsml: lex.usedSsml,
          });
          const segFileName = `${segId}.${format}`;
          const outFile = seg.outputPath
            ? path.resolve(seg.outputPath)
            : path.join(targetDir, segFileName);
          await fs.mkdir(path.dirname(outFile), { recursive: true });
          await fs.writeFile(outFile, res.audioBuffer);

          const pub = await publishTtsFile(res.audioBuffer, {
            fileName: segFileName,
            batchId,
            mimeType: ttsMime,
            localPath: outFile,
            segLabel: `${batchId}-${segId}`,
          });

          const charCount = countSpokenChars(rawText);
          const dur = res.durationSeconds;
          const cps = dur && dur > 0 ? Number((charCount / dur).toFixed(2)) : null;
          if (dur) totalDuration += dur;
          totalChars += charCount;
          outSegments.push({
            id: segId,
            text: rawText,
            filePath: outFile,
            ...(pub.downloadUrl ? { downloadUrl: pub.downloadUrl } : {}),
            ...(pub.storageDriver === "oss" ? { storageKey: pub.storageKey } : {}),
            ...(pub.projectAssetId ? { projectAssetId: pub.projectAssetId } : {}),
            byteSize: res.byteSize,
            durationSeconds: dur,
            charCount,
            charsPerSec: cps,
            usedSsml: lex.usedSsml,
            lexiconApplied: lex.applied,
          });
        }

        const roundedTotal = Number(totalDuration.toFixed(3));
        const avgCps = roundedTotal > 0 ? Number((totalChars / roundedTotal).toFixed(2)) : null;
        const manifest = {
          schema: "omnipost-tts-manifest-v1",
          engine: "cosyvoice",
          model,
          voiceId,
          format,
          sampleRate,
          rate: baseRate,
          totalDurationSeconds: roundedTotal,
          totalCharCount: totalChars,
          avgCharsPerSec: avgCps,
          speechRateBenchmark: {
            target: targetCps,
            min: minCps,
            max: maxCps,
            status: classifyRate(avgCps),
          },
          createdAt: new Date().toISOString(),
          segments: outSegments,
        };
        const manifestJson = JSON.stringify(manifest, null, 2) + "\n";
        const manifestPath = path.join(targetDir, "manifest.json");
        await fs.writeFile(manifestPath, manifestJson, "utf8");
        const manifestPub = await publishTtsFile(Buffer.from(manifestJson, "utf8"), {
          fileName: "manifest.json",
          batchId,
          mimeType: "application/json",
          localPath: manifestPath,
        });

        return {
          ok: true,
          mode: "segments",
          voiceId,
          voiceSource,
          model,
          clonedNow,
          ...(registeredAssetId ? { assetId: registeredAssetId } : {}),
          outputDir: targetDir,
          manifestPath,
          ...(manifestPub.downloadUrl ? { manifestUrl: manifestPub.downloadUrl } : {}),
          ...manifest,
        };
      }

      // 4. Single narration text mode (or resolve from episodeId)
      let rawText = String(opts.text || "").trim();
      let episodeMeta = null;
      if (!rawText && opts.episodeId) {
        const ep = await studio.getEpisode(userId, opts.episodeId);
        const activeScript =
          ep.scriptVersions.find((s) => s.id === ep.activeScriptVersionId) ||
          ep.scriptVersions[0] ||
          null;
        if (!activeScript?.contentMarkdown?.trim()) {
          throw httpError(400, "该分集尚无可用口播稿");
        }
        rawText = activeScript.contentMarkdown.trim();
        episodeMeta = { id: ep.id, title: ep.title, scriptVersionNo: activeScript.versionNo };
      }
      if (!rawText) {
        throw httpError(400, "请提供待合成的文本（text / segments / episodeId）");
      }

      const lex = applyPronunciationLexicon(rawText, lexiconEntries, {
        mode: lexiconMode,
      });
      const synth = await tts.synthesizeSpeech({
        text: lex.text,
        voiceId,
        model,
        format,
        sampleRate,
        rate: baseRate,
        pitch: basePitch,
        volume: baseVolume,
        enableSsml: lex.usedSsml,
      });

      const singleBatchId = `single-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
      let outPath;
      let audioUrl = "";
      let fileName;
      if (opts.outputPath) {
        outPath = path.resolve(opts.outputPath);
        fileName = path.basename(outPath);
        await fs.mkdir(path.dirname(outPath), { recursive: true });
        await fs.writeFile(outPath, synth.audioBuffer);
      } else {
        fileName = `tts-${Date.now()}-${crypto.randomBytes(3).toString("hex")}.${format}`;
        outPath = path.join(ttsDir, fileName);
        await fs.writeFile(outPath, synth.audioBuffer);
        audioUrl = `/api/tts/audio/${encodeURIComponent(fileName)}`;
      }

      const pub = await publishTtsFile(synth.audioBuffer, {
        fileName,
        batchId: singleBatchId,
        mimeType: ttsMime,
        localPath: outPath,
        segLabel: episodeMeta ? `${episodeMeta.title}-${fileName}` : fileName,
      });

      const charCount = countSpokenChars(rawText);
      const dur = synth.durationSeconds;
      const cps = dur && dur > 0 ? Number((charCount / dur).toFixed(2)) : null;

      return {
        ok: true,
        mode: "single",
        voiceId,
        voiceSource,
        model,
        clonedNow,
        ...(registeredAssetId ? { assetId: registeredAssetId } : {}),
        format,
        sampleRate,
        rate: baseRate,
        filePath: outPath,
        ...(audioUrl ? { audioUrl } : {}),
        ...(pub.downloadUrl ? { downloadUrl: pub.downloadUrl } : {}),
        ...(pub.storageDriver === "oss" ? { storageKey: pub.storageKey } : {}),
        ...(pub.projectAssetId ? { projectAssetId: pub.projectAssetId } : {}),
        byteSize: synth.byteSize,
        durationSeconds: dur,
        charCount,
        charsPerSec: cps,
        speechRateBenchmark: {
          target: targetCps,
          min: minCps,
          max: maxCps,
          status: classifyRate(cps),
        },
        usedSsml: lex.usedSsml,
        lexiconApplied: lex.applied,
        ...(episodeMeta ? { episode: episodeMeta } : {}),
      };
    },
    async getEpisodeWithJobs(userId, episodeId) {
      const episode = await studio.getEpisode(userId, episodeId);
      return {
        ...episode,
        publishes: episode.publishes.map((item) => {
          const job = jobs.get(item.jobId);
          return { ...item, job: job ? summarizeJob(view(job)) : null };
        }),
      };
    },
    async getArticleWithJobs(userId, articleId) {
      const article = await studio.getArticle(userId, articleId);
      return {
        ...article,
        publishes: (article.publishes || []).map((item) => {
          const job = jobs.get(item.jobId);
          return { ...item, job: job ? summarizeJob(view(job)) : null };
        }),
      };
    },
    async publishArticle(userId, articleId, opts = {}) {
      const article = await studio.getArticle(userId, articleId);
      const markdown = String(
        opts.contentMarkdown !== undefined
          ? opts.contentMarkdown
          : article.contentMarkdown || "",
      );
      if (!markdown.trim()) throw httpError(400, "文章正文不能为空");
      const title = String(opts.title || article.title || "").trim();
      if (!title) throw httpError(400, "请填写文章标题");
      const summary =
        opts.summary !== undefined
          ? String(opts.summary)
          : String(article.summary || "");
      const resolvedAssets = [];
      for (const a of article.assets || []) {
        const storageKey = String(a.storageKey || a.filePath || "").trim();
        if (!storageKey) continue;
        const localPath =
          a.storageDriver === "oss" && studio.storage
            ? await studio.storage.ensureLocalFile(
                "oss",
                storageKey,
                a.name || "image.png",
              )
            : storageKey;
        const st = await fs.stat(localPath).catch(() => null);
        if (!st?.isFile()) {
          throw httpError(400, "文章配图不存在或无法读取：" + (a.name || localPath));
        }
        resolvedAssets.push({
          id: a.id || crypto.randomUUID(),
          name: a.name || path.basename(localPath),
          path: a.source || a.path || a.name || path.basename(localPath),
          source: a.source || a.path || a.name || path.basename(localPath),
          role: "image",
          type: a.mimeType || a.type || "image/png",
          size: st.size,
          filePath: localPath,
        });
      }
      const task = validateTask({
        id: opts.id || crypto.randomUUID(),
        kind: "article",
        title,
        markdown,
        description: summary,
        overrides: summary ? { wechat: { description: summary } } : {},
        assets: resolvedAssets,
        delivery: opts.stage ? "manual" : "auto",
        aiGenerated: Boolean(opts.aiGenerated),
        platforms: ["wechat"],
        mode: "draft",
        prepared: renderArticle(markdown, resolvedAssets, DOMParser),
      });
      const created = await service.createJob(task);
      const jobValue = created.value;
      const mode = opts.stage ? "stage" : "draft";
      const link = await studio.linkArticlePublishJob(userId, {
        articleId: article.id,
        jobId: jobValue.id,
        platform: "wechat",
        mode,
      });
      if (article.status === "drafting") {
        await studio.upsertArticle(userId, {
          id: article.id,
          status: "ready",
        });
      }
      const updatedArticle = await service.getArticleWithJobs(userId, article.id);
      return {
        ok: true,
        article: updatedArticle,
        link,
        job: summarizeJob(jobValue),
      };
    },
    async pullProjectAssets(userId, opts = {}) {
      if (!opts.project) throw httpError(400, "project 参数不能为空");
      const ctx = await studio.getProjectContext(userId, opts.project);
      const rootDir = path.resolve(
        opts.targetDir ||
          process.env.OMNIPOST_ASSETS_DIR ||
          path.join(os.homedir(), ".omnipost", "assets"),
      );
      const kindFilter =
        Array.isArray(opts.kinds) && opts.kinds.length
          ? new Set(opts.kinds.map((k) => String(k).trim()).filter(Boolean))
          : null;
      const safeName = (raw, fallback) =>
        String(raw || fallback || "file")
          .replace(/[/\\:*?"<>|\0]+/g, "-")
          .replace(/\.{2,}/g, ".")
          .trim()
          .slice(0, 120) || "file";
      const resolveAssetFilename = (asset) => {
        const keyExt = path.extname(asset.storageKey || "");
        let base = safeName(asset.name, path.basename(asset.storageKey || asset.id));
        if (keyExt && !base.toLowerCase().endsWith(keyExt.toLowerCase())) {
          base += keyExt;
        }
        return base;
      };
      const personaId = safeName(ctx.persona?.id || "default", "default");
      const projectSlug = safeName(ctx.project?.slug || ctx.project?.id || "project", "project");
      const allAssets = [
        ...(ctx.assets?.persona || []),
        ...(ctx.assets?.project || []),
      ].filter((a) => !kindFilter || kindFilter.has(a.kind));

      const results = [];
      const summary = { total: allAssets.length, cached: 0, downloaded: 0, local: 0, missing: 0 };
      const usedPaths = new Set();

      for (const asset of allAssets) {
        const scopeDir =
          asset.scope === "persona"
            ? path.join(rootDir, "persona", personaId, safeName(asset.kind, "other"))
            : path.join(rootDir, "projects", projectSlug, safeName(asset.kind, "other"));
        let fileName = resolveAssetFilename(asset);
        let targetPath = path.join(scopeDir, fileName);
        if (usedPaths.has(targetPath)) {
          const ext = path.extname(fileName);
          const stem = path.basename(fileName, ext);
          targetPath = path.join(scopeDir, `${stem}-${asset.id.slice(0, 6)}${ext}`);
        }
        usedPaths.add(targetPath);

        const dl = studio.storage
          ? await studio.storage.downloadToPath(
              asset.storageDriver,
              asset.storageKey,
              targetPath,
              { byteSize: asset.byteSize },
            )
          : { status: "local", localPath: asset.storageKey, byteSize: asset.byteSize || 0 };

        if (summary[dl.status] !== undefined) summary[dl.status] += 1;
        results.push({
          id: asset.id,
          scope: asset.scope,
          kind: asset.kind,
          name: asset.name,
          usageNote: asset.usageNote || "",
          status: dl.status,
          localPath: dl.localPath,
          byteSize: dl.byteSize,
        });
      }

      let lexicon = null;
      if (opts.includeLexicon !== false) {
        const merged = await studio.getMergedLexicon(userId, ctx.project.id);
        const lexPath = path.join(rootDir, "projects", projectSlug, "pronunciation-lexicon.json");
        const nextJson = JSON.stringify(merged, null, 2) + "\n";
        const prevJson = await fs.readFile(lexPath, "utf8").catch(() => null);
        if (prevJson === nextJson) {
          lexicon = { status: "cached", localPath: lexPath, count: merged.entries?.length || 0 };
        } else {
          await fs.mkdir(path.dirname(lexPath), { recursive: true });
          await fs.writeFile(lexPath, nextJson, "utf8");
          lexicon = { status: "updated", localPath: lexPath, count: merged.entries?.length || 0 };
        }
      }

      let templateVideo = null;
      if (opts.includeTemplateVideo && ctx.templateEpisode?.activeVideo) {
        const tv = ctx.templateEpisode.activeVideo;
        const ext = path.extname(tv.storageKey || "") || ".mp4";
        const tvPath = path.join(
          rootDir,
          "projects",
          projectSlug,
          "template",
          `ep${ctx.templateEpisode.episodeNo || 0}-v${tv.versionNo || 1}${ext}`,
        );
        const dl = studio.storage
          ? await studio.storage.downloadToPath(tv.storageDriver, tv.storageKey, tvPath, {
              byteSize: tv.byteSize,
            })
          : { status: "local", localPath: tv.storageKey, byteSize: tv.byteSize || 0 };
        templateVideo = {
          episodeId: ctx.templateEpisode.id,
          title: ctx.templateEpisode.title,
          versionId: tv.id,
          versionNo: tv.versionNo,
          ...dl,
        };
      }

      return {
        rootDir,
        project: ctx.project,
        summary,
        lexicon,
        assets: results,
        ...(templateVideo ? { templateVideo } : {}),
      };
    },
    async publishEpisode(userId, episodeId, opts = {}) {
      const episode = await studio.getEpisode(userId, episodeId);
      const project = await Promise.resolve()
        .then(() => studio.getProject(userId, episode.projectId))
        .catch(() => null);
      const persona = await Promise.resolve()
        .then(() => studio.getPersona(userId, project?.personaId))
        .catch(() => null);
      const targetVersionId = opts.videoVersionId || episode.activeVideoVersionId;
      const version = episode.videoVersions.find((v) => v.id === targetVersionId);
      if (!version) throw httpError(400, "该分集尚未登记可发布的视频版本");
      const platforms = Array.isArray(opts.platforms)
        ? opts.platforms
        : String(opts.platforms || "")
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
      if (!platforms.length) throw httpError(400, "请至少选择一个发布平台");
      const localVideoPath = studio.storage
        ? await studio.storage.ensureLocalFile(version.storageDriver, version.storageKey, `v${version.versionNo}.mp4`)
        : version.storageKey;
      const localCoverLandscape = version.coverLandscapeKey
        ? (studio.storage && !path.isAbsolute(version.coverLandscapeKey)
            ? await studio.storage.ensureLocalFile("oss", version.coverLandscapeKey, "cover-landscape.jpg")
            : version.coverLandscapeKey)
        : undefined;
      const localCoverPortrait = version.coverPortraitKey
        ? (studio.storage && !path.isAbsolute(version.coverPortraitKey)
            ? await studio.storage.ensureLocalFile("oss", version.coverPortraitKey, "cover-portrait.jpg")
            : version.coverPortraitKey)
        : undefined;
      const epOverrides =
        episode.platformOverrides && typeof episode.platformOverrides === "object"
          ? episode.platformOverrides
          : {};
      const baseTitle = String(
        opts.title || epOverrides.defaultTitle || episode.title || "",
      ).trim();
      const baseDescription =
        opts.description !== undefined
          ? String(opts.description)
          : epOverrides.defaultDescription !== undefined
            ? String(epOverrides.defaultDescription)
            : String(episode.summary || "");
      const scheduleAt = opts.scheduleAt || undefined;
      const mergedRawOverrides = {};
      for (const id of platforms) {
        mergedRawOverrides[id] = {
          ...(typeof epOverrides[id] === "object" && epOverrides[id]
            ? epOverrides[id]
            : {}),
          ...(typeof opts.overrides?.[id] === "object" && opts.overrides[id]
            ? opts.overrides[id]
            : {}),
        };
      }
      const cleanOverrides = sanitizePlatformOverrides(mergedRawOverrides, {
        platforms,
        baseTitle,
        hasSchedule: Boolean(scheduleAt),
        personaChannels: persona?.publishConfig?.channels || {},
        autoFitTitle: opts.autoFitTitle !== false,
      });
      const task = await importTask("video", localVideoPath, {
        title: baseTitle,
        description: baseDescription,
        coverLandscape: localCoverLandscape,
        coverPortrait: localCoverPortrait,
        overrides: cleanOverrides,
        platforms,
        stage: Boolean(opts.stage),
        scheduleAt,
        collection: scheduleAt ? opts.collection || undefined : undefined,
        submitScheduled: scheduleAt ? Boolean(opts.submitScheduled) : false,
        aiGenerated: Boolean(opts.aiGenerated),
      });
      const created = await service.createJob({
        ...task,
        deduplicate: !opts.forceNew,
      });
      let jobValue = created.value;
      if (created.status === 200) {
        for (const plat of platforms) {
          if (retryable(jobValue.results?.[plat])) {
            try {
              jobValue = await service.retryPlatform(jobValue.id, plat);
            } catch {}
          }
        }
      }
      const mode = scheduleAt ? "schedule" : opts.stage ? "stage" : "draft";
      const existingLink = (episode.publishes || []).find(
        (p) => p.jobId === jobValue.id,
      );
      const link =
        existingLink ||
        (await studio.linkPublishJob(userId, {
          episodeId: episode.id,
          videoVersionId: version.id,
          jobId: jobValue.id,
          platforms,
          mode,
          scheduleAt: scheduleAt || null,
        }));
      return {
        ok: true,
        reused: created.status === 200,
        link,
        job: summarizeJob(jobValue),
      };
    },
    async createJob(incoming) {
      const task = validateTask(incoming);
      if (!/^[\w-]{1,100}$/.test(task.id)) throw httpError(400, "任务 ID 无效");
      if (jobs.has(task.id)) {
        const existing = jobs.get(task.id);
        if (
          (existing.schedule || task.schedule) &&
          JSON.stringify(existing.schedule) !== JSON.stringify(task.schedule)
        )
          throw httpError(409, "任务 ID 已绑定不同的定时参数");
        if (
          (existing.kind === "x_reply" || task.kind === "x_reply") &&
          (existing.kind !== task.kind ||
            existing.targetUrl !== task.targetUrl ||
            existing.description !== task.description)
        )
          throw httpError(409, "任务 ID 已绑定另一份内容");
        return { status: 200, value: view(existing) };
      }
      for (const a of task.assets) {
        if (!a.filePath || !path.isAbsolute(a.filePath))
          throw httpError(400, "素材必须提供本地绝对路径");
        const st = await fs.stat(a.filePath);
        if (!st.isFile() || st.size !== a.size)
          throw httpError(400, "素材已变化或不是文件：" + a.name);
        a.mtimeMs = st.mtimeMs;
        // Only the bridge may attach a verified hash to a local source.
        delete a.sha256;
        if (task.kind === "video") {
          a.sha256 = await assetFingerprint(a);
          if (!a.sha256) throw httpError(400, "素材读取时发生变化：" + a.name);
        }
      }
      if (task.kind === "article")
        task.prepared = renderArticle(task.markdown, task.assets, DOMParser);
      return lock(async () => {
        // Recheck after reading the files to make concurrent submissions idempotent.
        const existing = jobs.get(task.id);
        if (existing) {
          if (
            JSON.stringify(existing.schedule) !==
              JSON.stringify(task.schedule) ||
            existing.kind !== task.kind ||
            (task.kind === "x_reply" &&
              (existing.targetUrl !== task.targetUrl ||
                existing.description !== task.description))
          )
            throw httpError(409, "任务 ID 已绑定另一份内容或定时参数");
          return { status: 200, value: view(existing) };
        }
        const duplicate =
          task.kind === "video" && incoming.deduplicate === true
            ? await identicalVideoTask(task)
            : null;
        if (duplicate) return { status: 200, value: view(duplicate) };
        const j = { ...task, results: initialResults(task) };
        await save(j);
        jobs.set(j.id, j);
        dispatch().catch(() => {});
        return { status: 201, value: view(j) };
      });
    },
    async deleteJob(id) {
      const j = jobs.get(id);
      if (!j) throw httpError(404, "Job not found");
      if (active === j.id || replacing?.jobId === j.id)
        throw httpError(409, "这条草稿正在交接，完成后再删除");
      jobs.delete(id);
      await fs.unlink(path.join(jobsDir, id + ".json")).catch(() => {});
      return { ok: true };
    },
    async retryPlatform(id, key) {
      const j = jobs.get(id);
      if (!j) throw httpError(404, "Job not found");
      if (!j.platforms.includes(key)) throw httpError(400, "任务不包含该平台");
      if (!retryable(j.results[key]))
        throw httpError(409, "已成功或正在执行的平台不能重复创建草稿");
      if (active === j.id)
        throw httpError(409, "当前任务仍在执行，请完成后重试");
      j.results[key] = {
        state: "queued",
        message: "等待重试",
        updatedAt: new Date().toISOString(),
      };
      await save(j);
      dispatch().catch(() => {});
      return view(j);
    },
    openDraft(id, key) {
      const j = jobs.get(id);
      if (!j) throw httpError(404, "Job not found");
      if (!j.platforms.includes(key)) throw httpError(400, "任务不包含该平台");
      if (!worker) throw httpError(409, "Chrome 扩展未连接");
      worker.send(JSON.stringify({ type: "open", id, platform: key }));
      return { ok: true };
    },
    async checkPublished({ jobId, platforms } = {}) {
      if (!worker || worker.readyState !== WebSocket.OPEN) {
        throw httpError(409, "Chrome 扩展未连接，无法自动核对各平台发布状态");
      }
      if (!workerCapabilities.includes("check-published")) {
        throw httpError(409, "请先在 chrome://extensions 刷新 Omnipost 扩展以启用自动核对");
      }
      const targetJobs = jobId
        ? [jobs.get(jobId)].filter(Boolean)
        : [...jobs.values()].filter((j) => j.kind !== "x_reply");
      if (!targetJobs.length) {
        return { ok: true, checked: [], matchedCount: 0, jobs: service.listJobs() };
      }
      // One check per distinct platform checks ALL jobs on that platform inside the extension
      const byPlatform = new Map();
      for (const j of targetJobs) {
        const plats =
          Array.isArray(platforms) && platforms.length
            ? platforms.filter((p) => j.platforms.includes(p))
            : j.platforms;
        for (const p of plats) {
          if (!byPlatform.has(p)) byPlatform.set(p, j.id);
        }
      }
      const checked = [];
      let matchedCount = 0;
      for (const [platform, sampleJobId] of byPlatform.entries()) {
        const res = await requestCheckPublished(sampleJobId, platform);
        checked.push({ platform, jobId: sampleJobId, ...res });
        if (res.matchedCount) matchedCount += res.matchedCount;
        else if (res.found) matchedCount += 1;
      }
      return {
        ok: true,
        checked,
        matchedCount,
        jobs: service.listJobs(),
      };
    },
    async replaceVideo(id, key, workId) {
      const j = jobs.get(id);
      if (!j) throw httpError(404, "Job not found");
      if (!validReplacementWorkId(key, workId))
        throw httpError(400, "请提供该平台的有效原作品 ID");
      if (!replacementAsset(j, key) || j.results[key]?.state !== "ready")
        throw httpError(409, "请先交接仍在定时时段内的同平台替换视频");
      if (
        !worker ||
        worker.readyState !== WebSocket.OPEN ||
        !workerCapabilities.includes(VIDEO_REPLACEMENT_CAPABILITY)
      )
        throw httpError(409, "请连接支持原预约换源的新版 Chrome 扩展");
      if (active || replacing) throw httpError(409, "已有任务在运行");
      const result = await requestVideoReplacement(j, key, workId);
      dispatch().catch(() => {});
      if (!result.ok) {
        throw Object.assign(new Error(result.error || "换源失败"), {
          httpStatus: result.uncertain ? 504 : 409,
          payload: result,
        });
      }
      return {
        ok: true,
        state: "video_selected",
        persisted: false,
        id: j.id,
        platform: key,
        workId,
        scheduledAt: j.schedule.at,
      };
    },
  };

  const handleMcp = createMcpHandler(service);

  function reply(res, status, value) {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(value));
  }

  function allowExtension(req, res) {
    const origin = req.headers.origin;
    if (!origin || !publicOrigin(origin)) return;
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Private-Network", "true");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Authorization, Content-Type, Accept, Mcp-Session-Id",
    );
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
    res.setHeader("Access-Control-Max-Age", "600");
    res.setHeader("Vary", "Origin");
  }

  async function body(req) {
    let text = "";
    for await (const chunk of req) {
      text += chunk;
      if (Buffer.byteLength(text) > 4 * 1024 ** 2)
        throw httpError(400, "请求超过4MB");
    }
    return JSON.parse(text || "{}");
  }

  const extraOrigins = new Set(
    String(process.env.OMNIPOST_ALLOWED_ORIGINS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
  const extraHosts = new Set(
    String(process.env.OMNIPOST_ALLOWED_HOSTS || "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );

  function allowedHost(host) {
    if (!host) return false;
    if (/^(127\.0\.0\.1|localhost):\d+$/.test(host)) return true;
    return extraHosts.has(host.toLowerCase());
  }

  function publicOrigin(origin) {
    return (
      !origin ||
      /^chrome-extension:\/\/[a-p]{32}$/.test(origin) ||
      /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin) ||
      extraOrigins.has(origin)
    );
  }

  function isAuthorized(req) {
    if (!authRequired) return true;
    return equal(req.headers.authorization || "", "Bearer " + activeToken);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const host = req.headers.host || "";
      if (!allowedHost(host))
        return reply(res, 403, { error: "Host rejected" });
      const url = new URL(req.url, "http://127.0.0.1");
      if (!publicOrigin(req.headers.origin))
        return reply(res, 403, { error: "Origin rejected" });
      allowExtension(req, res);
      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }
      if (
        req.method === "GET" &&
        (url.pathname === "/" ||
          url.pathname === "/index.html" ||
          url.pathname === "/app.js" ||
          url.pathname === "/style.css" ||
          url.pathname.startsWith("/assets/"))
      ) {
        if (await serveWebAsset(res, url.pathname)) return;
      }
      if (
        req.method === "GET" &&
        (url.pathname === "/projects" ||
          url.pathname.startsWith("/projects/") ||
          url.pathname === "/articles" ||
          url.pathname.startsWith("/articles/") ||
          url.pathname === "/persona" ||
          url.pathname.startsWith("/persona/") ||
          url.pathname === "/queue")
      ) {
        if (await serveWebAsset(res, "/index.html")) return;
      }
      if (req.method === "GET" && url.pathname === "/health")
        return reply(res, 200, service.getHealth());
      if (!isAuthorized(req))
        return reply(res, 401, { error: "Unauthorized" });

      const userId = DEFAULT_USER_ID;
      if (url.pathname.startsWith("/api/")) {
        await handleStudioRoute(req, res, url, {
          userId,
          service,
          studio,
          body,
          reply,
        });
        return;
      }

      if (url.pathname === "/mcp") {
        if (req.method === "POST") {
          let payload;
          try {
            payload = await body(req);
          } catch {
            return reply(res, 400, {
              jsonrpc: "2.0",
              id: null,
              error: { code: -32700, message: "Parse error" },
            });
          }
          const out = await handleMcp(payload, { userId });
          if (out.status === 202) {
            res.writeHead(202, { "Cache-Control": "no-store" });
            res.end();
            return;
          }
          return reply(res, out.status, out.body);
        }
        if (req.method === "DELETE") {
          res.writeHead(204, { "Cache-Control": "no-store" });
          res.end();
          return;
        }
        res.writeHead(405, {
          Allow: "POST, DELETE, OPTIONS",
          "Content-Type": "application/json; charset=utf-8",
        });
        res.end(JSON.stringify({ error: "Method not allowed" }));
        return;
      }

      if (req.method === "GET" && url.pathname === "/jobs")
        return reply(res, 200, { jobs: service.listJobs() });
      if (req.method === "GET" && url.pathname === "/video-fingerprints") {
        const entries = [];
        for (const j of jobs.values()) {
          if (j.kind !== "video") continue;
          const asset = j.assets.find((a) => a.role === "video");
          if (!asset) continue;
          const sha256 = await assetFingerprint(asset);
          if (sha256) entries.push([j.id, asset.id, sha256]);
        }
        return reply(res, 200, { fingerprints: entries });
      }
      if (req.method === "POST" && url.pathname === "/jobs") {
        const incoming = await body(req);
        const created = await service.createJob(incoming);
        return reply(res, created.status, created.value);
      }
      if (req.method === "POST" && url.pathname === "/jobs/check-published") {
        const payload = await body(req).catch(() => ({}));
        return reply(
          res,
          200,
          await service.checkPublished({
            jobId: payload.jobId,
            platforms: payload.platforms,
          }),
        );
      }
      const match =
        /^\/jobs\/([\w-]+)(?:\/(assets|retry|open|replace-video|check-published)(?:\/([\w-]+))?)?$/.exec(
          url.pathname,
        );
      if (!match) return reply(res, 404, { error: "Not found" });
      const [, id, action, key] = match,
        j = jobs.get(id);
      if (!j) return reply(res, 404, { error: "Job not found" });
      if (!action && req.method === "GET") return reply(res, 200, view(j));
      if (!action && req.method === "DELETE")
        return reply(res, 200, await service.deleteJob(id));
      if (action === "assets" && req.method === "GET") {
        const a = j.assets.find((a) => a.id === key);
        if (!a) return reply(res, 404, { error: "Asset not found" });
        const index = Number(url.searchParams.get("chunk") || 0);
        if (
          !Number.isSafeInteger(index) ||
          index < 0 ||
          index >= Math.max(1, Math.ceil(a.size / CHUNK))
        )
          return reply(res, 400, { error: "Invalid chunk" });
        const st = await fs.stat(a.filePath);
        if (st.size !== a.size || st.mtimeMs !== a.mtimeMs)
          throw httpError(400, "源文件已修改，请重新创建任务");
        const file = await fs.open(a.filePath, "r");
        try {
          const buffer = Buffer.alloc(
            Math.min(CHUNK, Math.max(0, a.size - index * CHUNK)),
          );
          const { bytesRead } = await file.read(
            buffer,
            0,
            buffer.length,
            index * CHUNK,
          );
          return reply(res, 200, {
            chunk: buffer.subarray(0, bytesRead).toString("base64"),
          });
        } finally {
          await file.close();
        }
      }
      if (action === "retry" && req.method === "POST")
        return reply(res, 200, await service.retryPlatform(id, key));
      if (action === "open" && req.method === "POST")
        return reply(res, 200, service.openDraft(id, key));
      if (action === "replace-video" && req.method === "POST") {
        const { workId } = await body(req);
        return reply(res, 200, await service.replaceVideo(id, key, workId));
      }
      if (action === "check-published" && req.method === "POST") {
        const payload = await body(req).catch(() => ({}));
        return reply(
          res,
          200,
          await service.checkPublished({
            jobId: id,
            platforms: key ? [key] : payload.platforms,
          }),
        );
      }
      reply(res, 404, { error: "Not found" });
    } catch (e) {
      reply(res, e.httpStatus || 400, e.payload || { error: e.message });
    }
  });

  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 1024 ** 2,
  });
  server.on("upgrade", (req, socket, head) => {
    if (
      req.url !== "/worker" ||
      !publicOrigin(req.headers.origin) ||
      !allowedHost(req.headers.host || "")
    ) {
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) =>
      sockets.emit("connection", ws, req),
    );
  });
  sockets.on("connection", (ws) => {
    let authenticated = false;
    const timer = setTimeout(() => ws.close(1008, "Authenticate first"), 5000);
    let chain = Promise.resolve();
    ws.on("message", (raw) => {
      chain = chain
        .then(async () => {
          let m;
          try {
            m = JSON.parse(raw);
          } catch {
            ws.close(1008, "Invalid message");
            return;
          }
          if (!authenticated) {
            await lock(async () => {
              if (
                m.type !== "hello" ||
                (authRequired && !equal(m.token, activeToken))
              ) {
                ws.close(1008, "Unauthorized or worker already connected");
                return;
              }
              if (worker && worker !== ws) {
                const previous = worker;
                if (await responded(previous)) {
                  ws.close(1008, "Unauthorized or worker already connected");
                  return;
                }
                previous.terminate();
                if (worker === previous) worker = null;
              }
              if (ws.readyState !== WebSocket.OPEN) return;
              authenticated = true;
              clearTimeout(timer);
              seenAt = Date.now();
              worker = ws;
              workerCapabilities = Array.isArray(m.capabilities)
                ? m.capabilities
                : [];
              ws.send(JSON.stringify({ type: "hello", ok: true }));
              console.log(
                `[bridge] ${new Date().toISOString()} worker hello, id=${m.worker || "?"}, capabilities=${(m.capabilities || []).join(",")}`,
              );
              await dispatch();
            });
            return;
          }
          seenAt = Date.now();
          if (m.type !== "ping" && m.type !== "pong")
            console.log(
              `[bridge] ${new Date().toISOString()} worker message type=${m.type} id=${m.id || ""} platform=${m.platform || ""} state=${m.result?.state || ""}`,
            );
          if (m.type === "ping") {
            ws.send(JSON.stringify({ type: "pong" }));
            return;
          }
          if (m.type === "published-sync") {
            const j = jobs.get(m.id);
            if (j) {
              if (m.published && typeof m.published === "object") {
                j.published = { ...(j.published || {}), ...m.published };
              }
              if (m.checks && typeof m.checks === "object") {
                j.checks = { ...(j.checks || {}), ...m.checks };
              }
              await save(j);
            }
            return;
          }
          if (m.type === "check-published-result") {
            if (
              checkingPublished?.assigned === ws &&
              checkingPublished.requestId === m.requestId
            ) {
              checkingPublished.finish(
                m.result || { ok: false, error: "核对未返回结果" },
              );
            }
            return;
          }
          if (m.type === "replace-video-result") {
            if (
              replacing?.assigned === ws &&
              replacing.requestId === m.requestId
            ) {
              replacing.finish(
                m.result?.ok === true
                  ? { ok: true }
                  : {
                      ok: false,
                      error: String(
                        m.result?.error || "原稿未接收替换视频",
                      ).slice(0, 200),
                    },
              );
            }
            return;
          }
          if (m.type === "result") {
            const j = jobs.get(m.id);
            const canResumeFromPanel =
              j &&
              j.platforms.includes(m.platform) &&
              ["ready", "failed", "needs_attention"].includes(
                j.results[m.platform]?.state,
              ) &&
              (j.delivery === "manual" ||
                PLATFORMS[m.platform]?.automation === "assist" ||
                m.platform === "wechat");
            if (canResumeFromPanel && m.result?.state === "opening") {
              if (active && active !== j.id)
                throw new Error("另一个桥接任务正在执行");
              active = j.id;
            }
            if (!j || active !== j.id || !j.platforms.includes(m.platform))
              throw new Error("Unexpected task result");
            if (
              TERMINAL.has(j.results[m.platform].state) &&
              !(canResumeFromPanel && m.result?.state === "opening")
            )
              return;
            if (
              (m.result?.state === "review_ready" && j.kind !== "x_reply") ||
              (j.kind === "x_reply" && m.result?.state === "draft_ready")
            )
              throw new Error("任务类型与结果不匹配");
            if (
              ["schedule_ready", "scheduled"].includes(m.result?.state) &&
              (!j.schedule ||
                m.result.scheduledAt !== j.schedule.at ||
                (m.result.state === "scheduled" && !j.schedule.submit))
            )
              throw new Error("定时结果与任务授权不匹配");
            if (TERMINAL.has(m.result?.state)) validateResult(m.result);
            else if (
              ![
                "opening",
                "uploading",
                "filling",
                "saving",
                "submitting",
              ].includes(m.result?.state)
            )
              throw new Error("Unexpected state");
            j.results[m.platform] = {
              ...m.result,
              updatedAt: new Date().toISOString(),
            };
            await save(j);
            ws.send(
              JSON.stringify({ type: "ack", id: j.id, platform: m.platform }),
            );
            if (done(j)) {
              active = null;
              await dispatch();
            }
          }
        })
        .catch((e) =>
          ws.send(JSON.stringify({ type: "error", message: e.message })),
        );
    });
    ws.on("close", () => {
      clearTimeout(timer);
      if (replacing?.assigned === ws)
        replacing.finish({
          ok: false,
          error: "扩展连接中断，请先核对原稿",
          uncertain: true,
        });
      if (worker !== ws) return;
      worker = null;
      const id = active;
      active = null;
      if (id) {
        const j = jobs.get(id);
        for (const r of Object.values(j.results)) recover(r);
        for (const r of Object.values(j.results))
          if (r.state === "queued")
            Object.assign(r, {
              state: "needs_attention",
              message: "连接中断，尚未执行；可单独重试",
            });
        save(j).catch(() => {});
      }
    });
  });

  const listenHost = process.env.OMNIPOST_HOST || "127.0.0.1";
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, listenHost, resolve);
  });
  const actual = server.address().port;
  config.port = actual;
  await fs.writeFile(configFile, JSON.stringify(config), { mode: 0o600 });
  return {
    server,
    studio,
    port: actual,
    token: activeToken || null,
    mcpUrl: `http://127.0.0.1:${actual}/mcp`,
    webUrl: `http://127.0.0.1:${actual}/`,
    configFile,
    jobs,
    async close() {
      closing = true;
      clearInterval(heartbeat);
      for (const ws of sockets.clients) ws.terminate();
      await new Promise((resolve) => server.close(resolve));
      await new Promise((resolve) => sockets.close(resolve));
      await persistence;
      await studio.close();
    },
  };
}
