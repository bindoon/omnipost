import fs from "node:fs/promises";
import { createWriteStream } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import OSS from "ali-oss";
import { loadEnvFile } from "./env.mjs";

function sanitizeSegment(str) {
  return String(str || "file")
    .replace(/[^\p{L}\p{N}._-]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "file";
}

export function createStorageProvider(options = {}) {
  loadEnvFile();
  const bucket = options.bucket ?? process.env.OSS_BUCKET ?? "";
  const region = options.region ?? process.env.OSS_REGION ?? "oss-cn-beijing";
  const accessKeyId =
    options.accessKeyId ?? process.env.OSS_ACCESS_KEY_ID ?? "";
  const accessKeySecret =
    options.accessKeySecret ?? process.env.OSS_ACCESS_KEY_SECRET ?? "";
  const prefix = String(options.prefix ?? process.env.OSS_PREFIX ?? "omnipost")
    .replace(/^\/+|\/+$/g, "");
  const signedUrlTtl = Number(
    options.signedUrlTtl ?? process.env.OSS_SIGNED_URL_TTL ?? 3600,
  );
  const cacheDir =
    options.cacheDir || path.resolve(".local", "oss-cache");

  const enabled = Boolean(bucket && accessKeyId && accessKeySecret);
  const client = enabled
    ? new OSS({
        region,
        bucket,
        accessKeyId,
        accessKeySecret,
        secure: true,
        timeout: 300000,
      })
    : null;

  function buildVideoKey(userId, episodeId, versionNo, hash8, ext) {
    const cleanExt = ext.startsWith(".") ? ext : `.${ext || "mp4"}`;
    return `${prefix}/${sanitizeSegment(userId)}/videos/${sanitizeSegment(episodeId)}/v${versionNo}-${hash8 || crypto.randomBytes(4).toString("hex")}${cleanExt}`;
  }

  function buildCoverKey(userId, episodeId, versionNo, slot, ext) {
    const cleanExt = ext.startsWith(".") ? ext : `.${ext || "jpg"}`;
    return `${prefix}/${sanitizeSegment(userId)}/covers/${sanitizeSegment(episodeId)}/v${versionNo}-${sanitizeSegment(slot)}${cleanExt}`;
  }

  function buildAssetKey(userId, scope, scopeId, assetId, fileName) {
    return `${prefix}/${sanitizeSegment(userId)}/assets/${sanitizeSegment(scope)}/${sanitizeSegment(scopeId)}/${sanitizeSegment(assetId)}-${sanitizeSegment(fileName)}`;
  }

  async function uploadLocalFile({ filePath, objectKey, mimeType }) {
    if (!client) throw new Error("阿里云 OSS 未配置");
    const st = await fs.stat(filePath);
    const headers = mimeType ? { "Content-Type": mimeType } : undefined;
    if (st.size > 5 * 1024 * 1024) {
      await client.multipartUpload(objectKey, filePath, {
        parallel: 4,
        partSize: 2 * 1024 * 1024,
        headers,
      });
    } else {
      await client.put(objectKey, filePath, { headers });
    }
    return {
      storageDriver: "oss",
      storageKey: objectKey,
      byteSize: st.size,
    };
  }

  async function uploadBuffer({ buffer, objectKey, mimeType }) {
    if (!client) throw new Error("阿里云 OSS 未配置");
    const headers = mimeType ? { "Content-Type": mimeType } : undefined;
    await client.put(objectKey, buffer, { headers });
    const contentHash = crypto.createHash("sha256").update(buffer).digest("hex");
    return {
      storageDriver: "oss",
      storageKey: objectKey,
      byteSize: buffer.length,
      contentHash,
    };
  }

  function getSignedUrl(objectKey, ttl = signedUrlTtl) {
    if (!client) throw new Error("阿里云 OSS 未配置");
    return client.signatureUrl(objectKey, { expires: ttl });
  }

  function getSignedUploadUrl(objectKey, { mimeType, ttl = 600 } = {}) {
    if (!client) throw new Error("阿里云 OSS 未配置");
    const opts = { method: "PUT", expires: ttl };
    if (mimeType) opts["Content-Type"] = mimeType;
    return client.signatureUrl(objectKey, opts);
  }

  async function headObject(objectKey) {
    if (!client) throw new Error("阿里云 OSS 未配置");
    const res = await client.head(objectKey);
    const headers = res?.res?.headers || {};
    return {
      etag: String(headers.etag || "").replace(/^"|"$/g, ""),
      byteSize: Number(headers["content-length"] || 0),
      mimeType: String(headers["content-type"] || ""),
    };
  }

  async function ensureLocalFile(storageDriver, storageKey, preferredName = "media.bin") {
    if (storageDriver !== "oss") {
      return storageKey;
    }
    if (!client) throw new Error("阿里云 OSS 未配置，无法拉取云端文件");
    await fs.mkdir(cacheDir, { recursive: true });
    const ext = path.extname(storageKey) || path.extname(preferredName) || ".bin";
    const hash = crypto.createHash("sha256").update(storageKey).digest("hex").slice(0, 16);
    const cached = path.join(cacheDir, `${hash}${ext}`);
    const st = await fs.stat(cached).catch(() => null);
    if (st?.isFile() && st.size > 0) return cached;
    const url = getSignedUrl(storageKey, 600);
    const res = await fetch(url);
    if (!res.ok || !res.body) {
      throw new Error(`从 OSS 下载文件失败 (${res.status}): ${storageKey}`);
    }
    const tmp = `${cached}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    await pipeline(Readable.fromWeb(res.body), createWriteStream(tmp));
    await fs.rename(tmp, cached);
    return cached;
  }

  async function downloadToPath(storageDriver, storageKey, targetPath, opts = {}) {
    const expectedSize = Number(opts.byteSize || 0);
    if (storageDriver !== "oss") {
      const st = await fs.stat(storageKey).catch(() => null);
      return {
        status: st?.isFile() ? "local" : "missing",
        localPath: storageKey,
        byteSize: st?.size || 0,
      };
    }
    const existing = await fs.stat(targetPath).catch(() => null);
    if (
      existing?.isFile() &&
      existing.size > 0 &&
      (!expectedSize || existing.size === expectedSize)
    ) {
      return {
        status: "cached",
        localPath: targetPath,
        byteSize: existing.size,
      };
    }
    if (!client) throw new Error("阿里云 OSS 未配置，无法拉取云端文件");
    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    const url = getSignedUrl(storageKey, 600);
    const res = await fetch(url);
    if (!res.ok || !res.body) {
      throw new Error(`从 OSS 下载文件失败 (${res.status}): ${storageKey}`);
    }
    const tmp = `${targetPath}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    try {
      await pipeline(Readable.fromWeb(res.body), createWriteStream(tmp));
      await fs.rename(tmp, targetPath);
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
    const st = await fs.stat(targetPath);
    return {
      status: "downloaded",
      localPath: targetPath,
      byteSize: st.size,
    };
  }

  return {
    isOssEnabled: () => enabled,
    bucket,
    region,
    prefix,
    buildVideoKey,
    buildCoverKey,
    buildAssetKey,
    uploadLocalFile,
    uploadBuffer,
    getSignedUrl,
    getSignedUploadUrl,
    headObject,
    ensureLocalFile,
    downloadToPath,
  };
}
