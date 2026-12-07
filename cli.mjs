#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { DOMParser } from "linkedom";
import { startBridge } from "./bridge/server.mjs";
import { validateTask, X_REPLY_ENABLED } from "./extension/shared/model.js";
import { extractTitle, renderArticle } from "./extension/shared/content.js";
import { collectMedia, resolveLocalImage } from "./src/media.mjs";
const base = path.dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.OMNIPOST_HOME || path.join(base, ".local");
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
function options(args) {
  const o = { _: [] };
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith("--")) {
      const k = args[i].slice(2);
      if (["ai-generated", "full", "stage", "submit-scheduled"].includes(k))
        o[k] = true;
      else {
        if (!args[i + 1] || args[i + 1].startsWith("--"))
          throw new Error("参数缺少值：" + k);
        o[k] = args[++i];
      }
    } else o._.push(args[i]);
  }
  return o;
}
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
    for (const role of ["cover-landscape", "cover-portrait"]) {
      if (opts[role]) {
        const a = await asset(path.resolve(opts[role]), role);
        if (!a.type.startsWith("image/")) throw new Error("封面必须是图片");
      }
    }
  }
  const description = opts["description-file"]
    ? await fs.readFile(path.resolve(opts["description-file"]), "utf8")
    : opts.description || "";
  const overrides = opts.overrides
    ? JSON.parse(await fs.readFile(path.resolve(opts.overrides), "utf8"))
    : {};
  if (!opts["schedule-at"] && (opts.collection || opts["submit-scheduled"]))
    throw new Error("请先提供 --schedule-at");
  return validateTask({
    id: opts.id || crypto.randomUUID(),
    kind,
    title,
    markdown,
    description,
    overrides,
    assets,
    delivery: opts.stage ? "manual" : "auto",
    aiGenerated: Boolean(opts["ai-generated"]),
    ...(opts["schedule-at"]
      ? {
          schedule: {
            at: opts["schedule-at"],
            collection: opts.collection,
            submit: opts["submit-scheduled"],
          },
        }
      : {}),
    platforms: (
      opts.platforms ||
      (kind === "article"
        ? "wechat,xiaohongshu,x"
        : "xiaohongshu,x,channels,douyin")
    ).split(","),
    mode: "draft",
    prepared:
      kind === "article"
        ? renderArticle(markdown, assets, DOMParser)
        : undefined,
  });
}
export function summarizeJob(job) {
  if (!job?.id || !job?.results) return job;
  const { id, kind, title, platforms, mode, createdAt, results, targetUrl } =
    job;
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
  };
}
async function main() {
  if (process.argv[2] === "iphone") {
    const { iphoneCommand } = await import("./src/iphone-runtime.mjs");
    return iphoneCommand(process.argv.slice(3), dataDir);
  }
  const opts = options(process.argv.slice(2));
  const [command, arg, platform] = opts._;
  if (command === "serve") {
    const b = await startBridge({
      port: Number(opts.port || 4318),
      dataDir,
      ...(opts.token ? { token: opts.token } : {}),
    });
    console.log(
      JSON.stringify({
        ok: true,
        url: "http://127.0.0.1:" + b.port,
        webUrl: b.webUrl,
        mcpUrl: b.mcpUrl,
        authRequired: Boolean(b.token),
        configFile: b.configFile,
        mode: "draft",
      }),
    );
    process.once("SIGINT", async () => {
      await b.close();
      process.exit(0);
    });
    return;
  }
  if (command === "mcp") {
    const { runStdioMcp } = await import("./bridge/mcp-stdio.mjs");
    return runStdioMcp(opts, dataDir);
  }
  if (!command || command === "help") {
    console.log(
      "omnipost serve | mcp | doctor | draft file.md --platforms wechat,xiaohongshu,x | video file.mp4 --title 标题 --platforms xiaohongshu,x,channels,douyin,bilibili,youtube,instagram,tiktok | status ID | list | retry ID PLATFORM | open ID PLATFORM | iphone --help\n本地服务启动后同时提供标准 MCP 接口（/mcp），也可用 omnipost mcp 作为 stdio 入口。本地默认免令牌。--stage 仅交接到插件，等待当前页填充。--cover-landscape / --cover-portrait 保存横竖封面。默认只生成草稿。--overrides JSON 可逐平台调整 title/description/tags。--full 输出完整任务。",
    );
    if (X_REPLY_ENABLED)
      console.log(
        "x-reply X_POST_URL --description-file reply.txt：把回复交给 Chrome 工作台审阅。",
      );
    console.log(
      "视频定时：--schedule-at 2026-11-19T07:00:00+08:00 --collection 人体的河流；--submit-scheduled 明确授权提交平台原生预约。",
    );
    console.log(
      "TikTok Studio：用 --platforms tiktok --stage --schedule-at 交接到上传页预填，在原页面核对并提交。",
    );
    console.log("原预约换源：replace-video ID PLATFORM --work-id 原作品ID（小红书或 B 站）");
    return;
  }
  if (command === "x-reply" && !X_REPLY_ENABLED)
    throw new Error("X 回复暂时关闭");
  let config = { port: 4318 };
  try {
    config = JSON.parse(
      await fs.readFile(path.join(dataDir, "config.json"), "utf8"),
    );
  } catch {}
  const token = process.env.OMNIPOST_TOKEN || config.token || "";
  if (command === "pair") {
    console.log(
      token || "本地模式默认免令牌，直接启动 omnipost serve 即可自动连接。",
    );
    return;
  }
  const root = "http://127.0.0.1:" + (opts.port || config.port || 4318);
  async function request(route, method = "GET", body) {
    const headers = { "Content-Type": "application/json" };
    if (token) headers.Authorization = "Bearer " + token;
    const r = await fetch(root + route, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    const value = await r.json();
    if (!r.ok) throw new Error(value.error || "请求失败");
    return value;
  }
  let result;
  if (command === "doctor") result = await request("/health");
  else if (command === "x-reply") {
    if (!opts["description-file"])
      throw new Error("需要 --description-file 回复正文文件");
    result = await request(
      "/jobs",
      "POST",
      validateTask({
        kind: "x_reply",
        mode: "review",
        platforms: ["x"],
        targetUrl: arg,
        description: await fs.readFile(
          path.resolve(opts["description-file"]),
          "utf8",
        ),
      }),
    );
  } else if (command === "draft" || command === "video") {
    const task = await importTask(
      command === "draft" ? "article" : "video",
      arg,
      opts,
    );
    result = await request(
      "/jobs",
      "POST",
      command === "video" && !opts.id ? { ...task, deduplicate: true } : task,
    );
  } else if (command === "status")
    result = await request("/jobs/" + encodeURIComponent(arg));
  else if (command === "list") result = await request("/jobs");
  else if (command === "replace-video") {
    if (!arg || !platform || !opts["work-id"])
      throw new Error("需要交接任务 ID、平台和 --work-id 原作品 ID");
    result = await request(
      "/jobs/" + encodeURIComponent(arg) + "/replace-video/" + encodeURIComponent(platform),
      "POST",
      { workId: opts["work-id"] },
    );
  }
  else if (command === "retry" || command === "open") {
    if (!arg || !platform) throw new Error("需要任务ID和平台");
    result = await request(
      "/jobs/" +
        encodeURIComponent(arg) +
        "/" +
        command +
        "/" +
        encodeURIComponent(platform),
      "POST",
      {},
    );
  } else throw new Error("未知命令：" + command);
  if (!opts.full)
    result = Array.isArray(result)
      ? result.map(summarizeJob)
      : summarizeJob(result);
  console.log(JSON.stringify(result, null, 2));
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main().catch((e) => {
    console.error(JSON.stringify({ ok: false, error: e.message }));
    process.exitCode = 1;
  });
