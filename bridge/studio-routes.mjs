import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const WEB_DIST_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../web/dist",
);
const WEB_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../web",
);

const STATIC_MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".json": "application/json; charset=utf-8",
};

export async function serveWebAsset(res, pathname) {
  const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  if (rel.includes("..") || rel.includes("\0")) return false;
  let target = path.join(WEB_DIST_DIR, rel);
  let st = await fs.stat(target).catch(() => null);
  if (!st?.isFile()) {
    target = path.join(WEB_DIR, rel);
    st = await fs.stat(target).catch(() => null);
  }
  if (!st?.isFile()) return false;
  const ext = path.extname(target).toLowerCase();
  const content = await fs.readFile(target);
  res.writeHead(200, {
    "Content-Type": STATIC_MIME[ext] || "application/octet-stream",
    "Cache-Control": rel.startsWith("assets/")
      ? "public, max-age=31536000, immutable"
      : "no-store",
  });
  res.end(content);
  return true;
}

export async function streamLocalFile(req, res, filePath, contentType) {
  const st = await fs.stat(filePath).catch(() => null);
  if (!st?.isFile()) {
    res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "Media file not found" }));
    return;
  }
  const total = st.size;
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!m) {
      res.writeHead(416, { "Content-Range": `bytes */${total}` });
      res.end();
      return;
    }
    const start = m[1] ? Number(m[1]) : 0;
    const end = m[2] ? Math.min(Number(m[2]), total - 1) : total - 1;
    if (start >= total || end < start) {
      res.writeHead(416, { "Content-Range": `bytes */${total}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      "Content-Range": `bytes ${start}-${end}/${total}`,
      "Accept-Ranges": "bytes",
      "Content-Length": end - start + 1,
      "Content-Type": contentType || "application/octet-stream",
      "Cache-Control": "no-store",
    });
    createReadStream(filePath, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, {
    "Content-Length": total,
    "Accept-Ranges": "bytes",
    "Content-Type": contentType || "application/octet-stream",
    "Cache-Control": "no-store",
  });
  createReadStream(filePath).pipe(res);
}

function redirectOss(res, studio, objectKey) {
  const signed = studio.storage.getSignedUrl(objectKey);
  res.writeHead(302, {
    Location: signed,
    "Cache-Control": "no-store",
  });
  res.end();
}

async function readBinaryBody(req, maxBytes = 512 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new Error("上传文件超过 512MB 限制");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function handleStudioRoute(
  req,
  res,
  url,
  { userId, service, studio, body, reply },
) {
  let m;

  // ---- Direct binary upload (OSS when enabled, otherwise local .local/uploads/) ----
  if (url.pathname === "/api/upload" && req.method === "POST") {
    const kind = url.searchParams.get("kind") || "asset";
    const fileName = decodeURIComponent(
      req.headers["x-file-name"] || url.searchParams.get("filename") || "upload.bin",
    );
    const mimeType = req.headers["content-type"] || "application/octet-stream";
    const buffer = await readBinaryBody(req);
    const ext = path.extname(fileName) || ".bin";
    const hash = crypto.createHash("sha256").update(buffer).digest("hex");
    const hash8 = hash.slice(0, 8);

    if (studio.storage?.isOssEnabled()) {
      let objectKey;
      if (kind === "video") {
        objectKey = studio.storage.buildVideoKey(
          userId,
          url.searchParams.get("episodeId") || "draft",
          Date.now(),
          hash8,
          ext,
        );
      } else if (kind === "cover") {
        objectKey = studio.storage.buildCoverKey(
          userId,
          url.searchParams.get("episodeId") || "draft",
          Date.now(),
          url.searchParams.get("slot") || "landscape",
          ext,
        );
      } else {
        objectKey = studio.storage.buildAssetKey(
          userId,
          url.searchParams.get("scope") || "persona",
          url.searchParams.get("scopeId") || "default",
          hash8,
          fileName,
        );
      }
      const uploaded = await studio.storage.uploadBuffer({
        buffer,
        objectKey,
        mimeType,
      });
      reply(res, 201, { ...uploaded, mimeType, fileName });
      return true;
    }

    // Local filesystem storage mode (.local/uploads/<kind>/)
    const safeKind = ["video", "cover", "asset", "article"].includes(kind)
      ? kind
      : "asset";
    const safeBase = path
      .basename(fileName, ext)
      .replace(/[^\p{L}\p{N}._-]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "file";
    const uploadDir = path.resolve(".local", "uploads", safeKind);
    await fs.mkdir(uploadDir, { recursive: true });
    const absPath = path.join(uploadDir, `${Date.now()}-${hash8}-${safeBase}${ext}`);
    await fs.writeFile(absPath, buffer);
    reply(res, 201, {
      storageDriver: "local_fs",
      storageKey: absPath,
      byteSize: buffer.length,
      contentHash: hash,
      mimeType,
      fileName,
    });
    return true;
  }

  // ---- Media streaming (OSS 302 signed URL or local HTTP 206 Range) ----
  if (
    req.method === "GET" &&
    (m = /^\/api\/media\/video\/([\w-]+)$/.exec(url.pathname))
  ) {
    const v = await studio.getVideoVersion(userId, m[1]);
    if (!v) return reply(res, 404, { error: "Video version not found" });
    if (v.storageDriver === "oss" && studio.storage?.isOssEnabled()) {
      redirectOss(res, studio, v.storageKey);
      return true;
    }
    await streamLocalFile(req, res, v.storageKey, v.mimeType);
    return true;
  }
  if (
    req.method === "GET" &&
    (m = /^\/api\/media\/cover\/([\w-]+)\/(landscape|portrait)$/.exec(
      url.pathname,
    ))
  ) {
    const v = await studio.getVideoVersion(userId, m[1]);
    const key =
      m[2] === "landscape" ? v?.coverLandscapeKey : v?.coverPortraitKey;
    if (!key) return reply(res, 404, { error: "Cover not found" });
    if (!path.isAbsolute(key) && studio.storage?.isOssEnabled()) {
      redirectOss(res, studio, key);
      return true;
    }
    const ext = path.extname(key).toLowerCase();
    await streamLocalFile(req, res, key, STATIC_MIME[ext] || "image/jpeg");
    return true;
  }
  if (
    req.method === "GET" &&
    (m = /^\/api\/media\/asset\/([\w-]+)$/.exec(url.pathname))
  ) {
    const a = await studio.getAssetById(userId, m[1]);
    if (!a) return reply(res, 404, { error: "Asset not found" });
    if (a.storageDriver === "oss" && studio.storage?.isOssEnabled()) {
      redirectOss(res, studio, a.storageKey);
      return true;
    }
    await streamLocalFile(req, res, a.storageKey, a.mimeType);
    return true;
  }
  if (
    req.method === "GET" &&
    (m = /^\/api\/media\/article\/([\w-]+)\/([\w-]+)$/.exec(url.pathname))
  ) {
    const article = await studio.getArticle(userId, m[1]).catch(() => null);
    const a = (article?.assets || []).find((item) => item.id === m[2]);
    if (!a) return reply(res, 404, { error: "Article image not found" });
    if (a.storageDriver === "oss" && studio.storage?.isOssEnabled()) {
      redirectOss(res, studio, a.storageKey);
      return true;
    }
    await streamLocalFile(req, res, a.storageKey, a.mimeType || "image/png");
    return true;
  }

  // ---- Personas ----
  if (url.pathname === "/api/personas" && req.method === "GET") {
    reply(res, 200, { personas: await studio.listPersonas(userId) });
    return true;
  }
  if (url.pathname === "/api/personas" && req.method === "POST") {
    reply(res, 201, await studio.createPersona(userId, await body(req)));
    return true;
  }
  if ((m = /^\/api\/personas\/([\w-]+)\/docs\/([\w-]+)$/.exec(url.pathname))) {
    if (req.method === "PATCH") {
      reply(
        res,
        200,
        await studio.upsertPersonaDoc(userId, m[1], {
          ...(await body(req)),
          id: m[2],
        }),
      );
      return true;
    }
    if (req.method === "DELETE") {
      reply(res, 200, await studio.deletePersonaDoc(userId, m[1], m[2]));
      return true;
    }
  }
  if ((m = /^\/api\/personas\/([\w-]+)\/docs$/.exec(url.pathname))) {
    if (req.method === "GET") {
      reply(res, 200, { docs: await studio.listPersonaDocs(userId, m[1]) });
      return true;
    }
    if (req.method === "POST") {
      reply(
        res,
        201,
        await studio.upsertPersonaDoc(userId, m[1], await body(req)),
      );
      return true;
    }
  }
  if ((m = /^\/api\/personas\/([\w-]+)$/.exec(url.pathname))) {
    if (req.method === "GET") {
      reply(res, 200, await studio.getPersona(userId, m[1]));
      return true;
    }
    if (req.method === "PATCH") {
      reply(
        res,
        200,
        await studio.updatePersona(userId, m[1], await body(req)),
      );
      return true;
    }
  }

  // ---- Brand Kit Assets ----
  if (url.pathname === "/api/assets/upload-intents" && req.method === "POST") {
    reply(res, 200, await service.createAssetUploadIntent(userId, await body(req)));
    return true;
  }
  if (
    (m = /^\/api\/assets\/upload-content\/([\w-]+)$/.exec(url.pathname)) &&
    req.method === "PUT"
  ) {
    const buffer = await readBinaryBody(req);
    reply(res, 200, await service.uploadAssetContent(userId, m[1], buffer));
    return true;
  }
  if (url.pathname === "/api/assets/upload-complete" && req.method === "POST") {
    reply(res, 200, await service.completeAssetUpload(userId, await body(req)));
    return true;
  }
  if (url.pathname === "/api/assets" && req.method === "GET") {
    const scope = url.searchParams.get("scope") || undefined;
    const scopeId = url.searchParams.get("scopeId") || undefined;
    reply(res, 200, { assets: await studio.listAssets(userId, scope, scopeId) });
    return true;
  }
  if (url.pathname === "/api/assets" && req.method === "POST") {
    reply(res, 201, await studio.upsertAsset(userId, await body(req)));
    return true;
  }
  if (
    (m = /^\/api\/assets\/([\w-]+)$/.exec(url.pathname)) &&
    req.method === "DELETE"
  ) {
    reply(res, 200, await studio.deleteAsset(userId, m[1]));
    return true;
  }

  // ---- Pronunciation Lexicon ----
  if (url.pathname === "/api/lexicon" && req.method === "GET") {
    const scope = url.searchParams.get("scope") || undefined;
    const scopeId = url.searchParams.get("scopeId") || undefined;
    reply(res, 200, {
      entries: await studio.listLexiconEntries(userId, scope, scopeId),
    });
    return true;
  }
  if (url.pathname === "/api/lexicon" && req.method === "POST") {
    reply(res, 201, await studio.upsertLexiconEntries(userId, await body(req)));
    return true;
  }
  if (
    (m = /^\/api\/lexicon\/([\w-]+)$/.exec(url.pathname)) &&
    req.method === "DELETE"
  ) {
    reply(res, 200, await studio.deleteLexiconEntry(userId, m[1]));
    return true;
  }

  // ---- Projects ----
  if (url.pathname === "/api/projects" && req.method === "GET") {
    const personaId = url.searchParams.get("personaId") || undefined;
    reply(res, 200, { projects: await studio.listProjects(userId, personaId) });
    return true;
  }
  if (url.pathname === "/api/projects" && req.method === "POST") {
    reply(res, 201, await studio.upsertProject(userId, await body(req)));
    return true;
  }
  if (
    (m = /^\/api\/projects\/([^/]+)\/pull-assets$/.exec(url.pathname)) &&
    req.method === "POST"
  ) {
    const payload = await body(req);
    reply(
      res,
      200,
      await service.pullProjectAssets(userId, {
        ...payload,
        project: decodeURIComponent(m[1]),
      }),
    );
    return true;
  }
  if (
    (m = /^\/api\/projects\/([^/]+)\/lexicon$/.exec(url.pathname)) &&
    req.method === "GET"
  ) {
    reply(
      res,
      200,
      await studio.getMergedLexicon(userId, decodeURIComponent(m[1])),
    );
    return true;
  }
  if (
    (m = /^\/api\/projects\/([^/]+)\/context$/.exec(url.pathname)) &&
    req.method === "GET"
  ) {
    reply(
      res,
      200,
      await studio.getProjectContext(userId, decodeURIComponent(m[1])),
    );
    return true;
  }
  if (
    (m = /^\/api\/projects\/([^/]+)\/episodes\/sync$/.exec(url.pathname)) &&
    req.method === "POST"
  ) {
    const payload = await body(req);
    reply(res, 200, {
      episodes: await studio.syncEpisodes(
        userId,
        decodeURIComponent(m[1]),
        payload.episodes || [],
        "user",
      ),
    });
    return true;
  }
  if ((m = /^\/api\/projects\/([^/]+)\/episodes$/.exec(url.pathname))) {
    const projectKey = decodeURIComponent(m[1]);
    if (req.method === "GET") {
      reply(res, 200, {
        episodes: await studio.listEpisodes(userId, projectKey),
      });
      return true;
    }
    if (req.method === "POST") {
      reply(
        res,
        201,
        await studio.upsertEpisode(userId, projectKey, {
          ...(await body(req)),
          source: "user",
        }),
      );
      return true;
    }
  }
  if ((m = /^\/api\/projects\/([^/]+)$/.exec(url.pathname))) {
    const projectKey = decodeURIComponent(m[1]);
    if (req.method === "GET") {
      reply(res, 200, await studio.getProject(userId, projectKey));
      return true;
    }
    if (req.method === "PATCH") {
      reply(
        res,
        200,
        await studio.upsertProject(userId, {
          ...(await body(req)),
          id: projectKey,
        }),
      );
      return true;
    }
    if (req.method === "DELETE") {
      reply(res, 200, await studio.deleteProject(userId, projectKey));
      return true;
    }
  }

  // ---- Episodes, Scripts, Storyboards, Video Versions & Publishing ----
  if (
    (m = /^\/api\/episodes\/([\w-]+)\/scripts$/.exec(url.pathname)) &&
    req.method === "POST"
  ) {
    reply(
      res,
      201,
      await studio.saveScriptVersion(userId, m[1], {
        ...(await body(req)),
        source: "user",
      }),
    );
    return true;
  }
  if (
    (m = /^\/api\/episodes\/([\w-]+)\/storyboards$/.exec(url.pathname)) &&
    req.method === "POST"
  ) {
    reply(
      res,
      201,
      await studio.saveStoryboardVersion(userId, m[1], {
        ...(await body(req)),
        source: "user",
      }),
    );
    return true;
  }
  if (
    (m = /^\/api\/episodes\/([\w-]+)\/videos$/.exec(url.pathname)) &&
    req.method === "POST"
  ) {
    reply(
      res,
      201,
      await studio.registerVideoVersion(userId, m[1], await body(req)),
    );
    return true;
  }
  if (
    (m = /^\/api\/episodes\/([\w-]+)\/publish$/.exec(url.pathname)) &&
    req.method === "POST"
  ) {
    reply(
      res,
      201,
      await service.publishEpisode(userId, m[1], await body(req)),
    );
    return true;
  }
  if ((m = /^\/api\/episodes\/([\w-]+)$/.exec(url.pathname))) {
    if (req.method === "GET") {
      reply(res, 200, await service.getEpisodeWithJobs(userId, m[1]));
      return true;
    }
    if (req.method === "PATCH") {
      reply(res, 200, await studio.updateEpisode(userId, m[1], await body(req)));
      return true;
    }
    if (req.method === "DELETE") {
      reply(res, 200, await studio.deleteEpisode(userId, m[1]));
      return true;
    }
  }

  // ---- Articles (WeChat Official Account) ----
  if (url.pathname === "/api/articles/context" && req.method === "GET") {
    const personaId = url.searchParams.get("personaId") || undefined;
    reply(res, 200, await studio.getArticleContext(userId, personaId));
    return true;
  }
  if (url.pathname === "/api/articles") {
    if (req.method === "GET") {
      reply(res, 200, {
        articles: await studio.listArticles(userId, {
          personaId: url.searchParams.get("personaId") || undefined,
          projectId: url.searchParams.get("projectId") || undefined,
          status: url.searchParams.get("status") || undefined,
        }),
      });
      return true;
    }
    if (req.method === "POST") {
      reply(
        res,
        201,
        await studio.upsertArticle(userId, {
          ...(await body(req)),
          source: "user",
        }),
      );
      return true;
    }
  }
  if (
    (m = /^\/api\/articles\/([\w-]+)\/publish$/.exec(url.pathname)) &&
    req.method === "POST"
  ) {
    reply(
      res,
      201,
      await service.publishArticle(userId, m[1], await body(req)),
    );
    return true;
  }
  if ((m = /^\/api\/articles\/([\w-]+)$/.exec(url.pathname))) {
    if (req.method === "GET") {
      reply(res, 200, await service.getArticleWithJobs(userId, m[1]));
      return true;
    }
    if (req.method === "PATCH") {
      reply(
        res,
        200,
        await studio.upsertArticle(userId, {
          ...(await body(req)),
          id: m[1],
        }),
      );
      return true;
    }
    if (req.method === "DELETE") {
      reply(res, 200, await studio.deleteArticle(userId, m[1]));
      return true;
    }
  }

  // ---- Cloud TTS (Alibaba Cloud Bailian CosyVoice) ----
  if (url.pathname === "/api/tts/status" && req.method === "GET") {
    const personaId = url.searchParams.get("personaId") || undefined;
    reply(res, 200, await service.getTtsStatus(userId, personaId));
    return true;
  }
  if (url.pathname === "/api/tts/voices" && req.method === "GET") {
    const prefix = url.searchParams.get("prefix") || undefined;
    const pageIndex = url.searchParams.has("pageIndex")
      ? Number(url.searchParams.get("pageIndex"))
      : undefined;
    const pageSize = url.searchParams.has("pageSize")
      ? Number(url.searchParams.get("pageSize"))
      : undefined;
    reply(res, 200, await service.listTtsVoices({ prefix, pageIndex, pageSize }));
    return true;
  }
  if (url.pathname === "/api/tts/voices/clone" && req.method === "POST") {
    reply(res, 201, await service.cloneTtsVoice(userId, await body(req)));
    return true;
  }
  if (
    (m = /^\/api\/tts\/voices\/([^/]+)$/.exec(url.pathname)) &&
    req.method === "DELETE"
  ) {
    reply(
      res,
      200,
      await service.deleteTtsVoice(userId, decodeURIComponent(m[1])),
    );
    return true;
  }
  if (url.pathname === "/api/tts/synthesize" && req.method === "POST") {
    reply(res, 200, await service.synthesizeTts(userId, await body(req)));
    return true;
  }
  if (
    (m = /^\/api\/tts\/audio\/([^/]+)$/.exec(url.pathname)) &&
    req.method === "GET"
  ) {
    const filename = decodeURIComponent(m[1]);
    const filePath = service.getTtsAudioPath(filename);
    const ext = path.extname(filename).toLowerCase();
    const mime =
      ext === ".mp3"
        ? "audio/mpeg"
        : ext === ".pcm"
          ? "application/octet-stream"
          : "audio/wav";
    await streamLocalFile(req, res, filePath, mime);
    return true;
  }

  reply(res, 404, { error: "API route not found" });
  return true;
}
