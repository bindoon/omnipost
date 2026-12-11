import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { DOMParser } from "linkedom";
import { validateTask } from "../extension/shared/model.js";
import { extractTitle, renderArticle } from "../extension/shared/content.js";
import { collectMedia, resolveLocalImage } from "./media.mjs";

const types = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
};

export async function importTask(kind, source, opts = {}) {
  const file = path.resolve(source || "");
  const stat = await fs.stat(file);
  if (!stat.isFile()) throw new Error("请选择文件");
  const assets = [];
  let markdown = "",
    title = opts.title || "";
  async function asset(filePath, role, relative) {
    const st = await fs.stat(filePath);
    const type = types[path.extname(filePath).toLowerCase()];
    if (!type) throw new Error("不支持素材格式：" + filePath);
    const a = {
      id: crypto.randomUUID(),
      name: path.basename(filePath),
      path: relative || path.basename(filePath),
      source: relative,
      role,
      type,
      size: st.size,
      filePath,
    };
    assets.push(a);
    return a;
  }
  if (kind === "article") {
    if (!/\.m(arkdown|d)$/i.test(file) || stat.size > 2 * 1024 ** 2)
      throw new Error("文章需要2MB以内的 Markdown 文件");
    markdown = await fs.readFile(file, "utf8");
    title ||= extractTitle(markdown) || path.basename(file, path.extname(file));
    for (const m of collectMedia(markdown, path.dirname(file))) {
      if (!m.local || !m.available)
        throw new Error("请先下载或补齐本地图片：" + m.source);
      if (assets.some((a) => a.source === m.source)) continue;
      await asset(
        resolveLocalImage(m.source, path.dirname(file)),
        "image",
        m.source,
      );
    }
    renderArticle(markdown, assets, DOMParser);
  } else {
    await asset(file, "video");
    if (opts.cover) await asset(path.resolve(opts.cover), "cover");
    const coverLandscape = opts["cover-landscape"] || opts.coverLandscape;
    const coverPortrait = opts["cover-portrait"] || opts.coverPortrait;
    for (const [role, value] of [
      ["cover-landscape", coverLandscape],
      ["cover-portrait", coverPortrait],
    ]) {
      if (value) {
        const a = await asset(path.resolve(value), role);
        if (!a.type.startsWith("image/")) throw new Error("封面必须是图片");
      }
    }
  }
  const descriptionFile = opts["description-file"] || opts.descriptionFile;
  const description = descriptionFile
    ? await fs.readFile(path.resolve(descriptionFile), "utf8")
    : opts.description || "";
  const overrides =
    typeof opts.overrides === "string"
      ? JSON.parse(await fs.readFile(path.resolve(opts.overrides), "utf8"))
      : opts.overrides && typeof opts.overrides === "object"
        ? opts.overrides
        : {};
  const scheduleAt = opts["schedule-at"] || opts.scheduleAt;
  const submitScheduled = Boolean(
    opts["submit-scheduled"] ?? opts.submitScheduled,
  );
  if (!scheduleAt && (opts.collection || submitScheduled))
    throw new Error("请先提供 scheduleAt / --schedule-at");
  const platforms = Array.isArray(opts.platforms)
    ? opts.platforms
    : (
        opts.platforms ||
        (kind === "article"
          ? "wechat,xiaohongshu,x"
          : "xiaohongshu,x,channels,douyin")
      ).split(",");
  return validateTask({
    id: opts.id || crypto.randomUUID(),
    kind,
    title,
    markdown,
    description,
    overrides,
    assets,
    delivery: opts.stage ? "manual" : "auto",
    aiGenerated: Boolean(opts["ai-generated"] ?? opts.aiGenerated),
    ...(scheduleAt
      ? {
          schedule: {
            at: scheduleAt,
            collection: opts.collection,
            submit: submitScheduled,
          },
        }
      : {}),
    platforms,
    mode: "draft",
    prepared:
      kind === "article"
        ? renderArticle(markdown, assets, DOMParser)
        : undefined,
  });
}

export function summarizeJob(job) {
  if (!job?.id || !job?.results) return job;
  const {
    id,
    kind,
    title,
    platforms,
    mode,
    createdAt,
    results,
    targetUrl,
    published,
    checks,
  } = job;
  return {
    id,
    kind,
    title,
    platforms,
    mode,
    createdAt,
    assetCount: job.assets?.length || 0,
    results,
    ...(job.schedule ? { schedule: job.schedule } : {}),
    ...(targetUrl ? { targetUrl } : {}),
    ...(published ? { published } : {}),
    ...(checks ? { checks } : {}),
  };
}
