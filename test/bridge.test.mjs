import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { WebSocket } from "ws";
import { startBridge } from "../bridge/server.mjs";
import { X_REPLY_ENABLED } from "../extension/shared/model.js";
const token = "a".repeat(64);
const task = (id = "job-1", platforms = ["x"]) => ({
  id,
  kind: "article",
  title: "测试标题",
  markdown: "# 测试标题\n\n完整正文。",
  assets: [],
  platforms,
  mode: "draft",
});
async function fixture(t, prepare) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "publisher-bridge-"));
  await prepare?.(dir);
  const b = await startBridge({ port: 0, dataDir: dir, token });
  t.after(async () => {
    await b.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const root = "http://127.0.0.1:" + b.port;
  async function req(route, method = "GET", body, headers = {}) {
    const r = await fetch(root + route, {
      method,
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, value: await r.json() };
  }
  return { b, dir, root, req };
}
function videoTask(id, filePath, size, extra = {}) {
  return {
    id,
    kind: "video",
    title: "人体的河流",
    description: "完整版",
    assets: [
      {
        id: id + "-asset",
        role: "video",
        type: "video/mp4",
        name: "video.mp4",
        size,
        filePath,
      },
    ],
    platforms: ["douyin"],
    ...extra,
  };
}
function inbox(ws) {
  const values = [],
    waiters = [];
  ws.on("message", (raw) => {
    const m = JSON.parse(raw);
    const w = waiters.shift();
    if (w) w(m);
    else values.push(m);
  });
  return () =>
    values.length
      ? Promise.resolve(values.shift())
      : new Promise((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error("WS message timeout")),
            3000,
          );
          waiters.push((v) => {
            clearTimeout(timer);
            resolve(v);
          });
        });
}
async function worker(t, b, capabilities = ["manual-stage"]) {
  const ws = new WebSocket("ws://127.0.0.1:" + b.port + "/worker");
  const next = inbox(ws);
  t.after(() => ws.terminate());
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  ws.send(JSON.stringify({ type: "hello", token, capabilities }));
  assert.equal((await next()).type, "hello");
  return { ws, next };
}
const saved = {
  state: "draft_ready",
  persisted: true,
  evidence: "平台返回独立草稿ID",
  draftUrl: "https://x.com/compose/articles/edit/123",
  message: "草稿已保存",
};
async function until(check) {
  for (let i = 0; i < 50; i++) {
    const value = await check();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("Condition timeout");
}
test("桥接需要令牌并拒绝普通网页来源，健康检查不会暴露任务正文", async (t) => {
  const { req, root } = await fixture(t);
  assert.equal((await fetch(root + "/jobs")).status, 401);
  assert.equal(
    (await req("/jobs", "GET", undefined, { Origin: "https://evil.example" }))
      .status,
    403,
  );
  const health = await req("/health");
  assert.equal(health.value.connected, false);
  assert.equal("token" in health.value, false);
  const origin = "chrome-extension://" + "a".repeat(32);
  const preflight = await fetch(root + "/health", {
    method: "OPTIONS",
    headers: {
      Origin: origin,
      "Access-Control-Request-Method": "GET",
      "Access-Control-Request-Headers": "authorization",
      "Access-Control-Request-Private-Network": "true",
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(
    preflight.headers.get("access-control-allow-private-network"),
    "true",
  );
  assert.equal(preflight.headers.get("access-control-allow-origin"), origin);
});
test("未指定 ID 的视频重复请求可复用，平台差异、定时和内容改动保留独立任务", async (t) => {
  const { dir, req } = await fixture(t);
  const first = path.join(dir, "first.mp4");
  const copy = path.join(dir, "copy.mp4");
  const different = path.join(dir, "different.mp4");
  await fs.writeFile(first, "video");
  await fs.copyFile(first, copy);
  await fs.writeFile(different, "other");
  const request = (id, source = first, extra = {}) =>
    req(
      "/jobs",
      "POST",
      videoTask(id, source, 5, { deduplicate: true, ...extra }),
    );

  const [a, b] = await Promise.all([request("a"), request("b", copy)]);
  assert.deepEqual([a.status, b.status].sort(), [200, 201]);
  assert.equal(a.value.id, b.value.id);
  assert.equal(
    a.value.assets[0].sha256,
    createHash("sha256").update("video").digest("hex"),
  );
  assert.equal("filePath" in a.value.assets[0], false);
  assert.equal(
    (
      await request("different-copy", first, {
        overrides: { douyin: { description: "独立文案" } },
      })
    ).status,
    201,
  );
  assert.equal(
    (await request("different-platform", first, { platforms: ["xiaohongshu"] }))
      .status,
    201,
  );
  assert.equal(
    (
      await request("different-time", first, {
        schedule: { at: "2026-11-20T07:00:00+08:00" },
      })
    ).status,
    201,
  );
  assert.equal((await request("different-video", different)).status, 201);
  assert.equal(
    (await request("explicit-id", first, { deduplicate: false })).status,
    201,
  );
  const withCover = async (id, contents) => {
    const cover = path.join(dir, id + ".png");
    await fs.writeFile(cover, contents);
    const input = videoTask(id, first, 5, { deduplicate: true });
    input.assets.push({
      id: id + "-cover",
      role: "cover-portrait",
      type: "image/png",
      name: id + ".png",
      size: contents.length,
      filePath: cover,
    });
    return req("/jobs", "POST", input);
  };
  assert.equal((await withCover("portrait-a", "image")).status, 201);
  assert.equal((await withCover("portrait-b", "image")).status, 200);
  assert.equal((await withCover("portrait-c", "other")).status, 201);
});

test("旧桥接任务只为仍匹配原文件大小和时间的来源补算视频指纹", async (t) => {
  const { req } = await fixture(t, async (dir) => {
    const jobsDir = path.join(dir, "jobs");
    await fs.mkdir(jobsDir);
    for (const id of ["legacy-a", "legacy-b", "stale"]) {
      const file = path.join(dir, `${id}.mp4`);
      await fs.writeFile(file, "video");
      const job = videoTask(id, file, 5, {
        results: { douyin: { state: "ready" } },
      });
      job.assets[0].mtimeMs =
        (await fs.stat(file)).mtimeMs - (id === "stale" ? 1 : 0);
      await fs.writeFile(path.join(jobsDir, `${id}.json`), JSON.stringify(job));
    }
  });
  assert.equal(
    (
      await req("/video-fingerprints", "GET", undefined, {
        Authorization: "Bearer wrong",
      })
    ).status,
    401,
  );
  const response = await req("/video-fingerprints");
  const hash = createHash("sha256").update("video").digest("hex");
  assert.deepEqual(response.value.fingerprints.sort(), [
    ["legacy-a", "legacy-a-asset", hash],
    ["legacy-b", "legacy-b-asset", hash],
  ]);
});
test("AI 提交→模拟扩展领取与保存回包→AI 得到草稿链接；同一任务重复提交不重复分发", async (t) => {
  const { b, req } = await fixture(t);
  const w = await worker(t, b);
  assert.equal((await req("/jobs", "POST", task())).status, 201);
  const m = await w.next();
  assert.equal(m.type, "task");
  assert.deepEqual(m.task.platforms, ["x"]);
  assert.match(m.task.prepared.x, /完整正文/);
  w.ws.send(
    JSON.stringify({
      type: "result",
      id: m.task.id,
      platform: "x",
      result: saved,
    }),
  );
  await w.next();
  const result = await req("/jobs/job-1");
  assert.equal(result.value.results.x.state, "draft_ready");
  assert.equal(result.value.results.x.draftUrl, saved.draftUrl);
  assert.equal((await req("/jobs", "POST", task())).status, 200);
  assert.equal((await req("/jobs/job-1/retry/x", "POST", {})).status, 409);
});
test(
  "X 回复暂时关闭时桥接拒绝新的回复任务",
  { skip: X_REPLY_ENABLED },
  async (t) => {
    const { req } = await fixture(t);
    const res = await req("/jobs", "POST", {
      kind: "x_reply",
      platforms: ["x"],
      mode: "review",
      targetUrl: "https://x.com/Author/status/123?s=20",
      description: "给原帖补一个例子。",
    });
    assert.equal(res.status, 400);
    assert.match(res.value.error, /暂时关闭/);
  },
);
test(
  "X 回复通过本地桥接交给扩展审阅，原帖去重且结果独立于平台草稿",
  { skip: !X_REPLY_ENABLED },
  async (t) => {
    const { b, req } = await fixture(t);
    const w = await worker(t, b);
    const reply = {
      kind: "x_reply",
      platforms: ["x"],
      mode: "review",
      targetUrl: "https://x.com/Author/status/123?s=20",
      description: "给原帖补一个例子。",
    };
    assert.equal(
      (await req("/jobs", "POST", { ...reply, mode: "publish" })).status,
      400,
    );
    assert.equal(
      (
        await req("/jobs", "POST", {
          ...reply,
          targetUrl: "https://x.com.evil.example/Author/status/123",
        })
      ).status,
      400,
    );
    assert.equal((await req("/jobs", "POST", reply)).status, 201);
    const { task: received } = await w.next();
    assert.equal(received.id, "x-reply-123");
    assert.equal(received.targetUrl, "https://x.com/author/status/123");
    w.ws.send(
      JSON.stringify({
        type: "result",
        id: received.id,
        platform: "x",
        result: saved,
      }),
    );
    assert.equal((await w.next()).type, "error");
    w.ws.send(
      JSON.stringify({
        type: "result",
        id: received.id,
        platform: "x",
        result: { state: "review_ready" },
      }),
    );
    assert.equal((await w.next()).type, "ack");
    const { value } = await req("/jobs/x-reply-123");
    assert.equal(value.results.x.state, "review_ready");
    assert.equal(value.results.x.draftUrl, undefined);
    assert.equal((await req("/jobs", "POST", reply)).status, 200);
    assert.equal(
      (await req("/jobs", "POST", { ...reply, description: "改稿" })).status,
      409,
    );
  },
);
test("失败平台可单独重试，已经保存的平台不再次创建草稿", async (t) => {
  const { b, req } = await fixture(t);
  const w = await worker(t, b);
  await req("/jobs", "POST", task("split", ["wechat", "x"]));
  await w.next();
  w.ws.send(
    JSON.stringify({
      type: "result",
      id: "split",
      platform: "wechat",
      result: { state: "needs_attention", message: "需要登录" },
    }),
  );
  await w.next();
  w.ws.send(
    JSON.stringify({
      type: "result",
      id: "split",
      platform: "x",
      result: saved,
    }),
  );
  await w.next();
  assert.equal((await req("/jobs/split/retry/wechat", "POST", {})).status, 200);
  const retry = await w.next();
  assert.deepEqual(retry.task.platforms, ["wechat"]);
  assert.equal((await req("/jobs/split")).value.results.x.state, "draft_ready");
});
test("断线后保留不确定状态，重新连接不会自动重复提交；状态落盘可恢复", async (t) => {
  const { b, req, dir } = await fixture(t);
  const w = await worker(t, b);
  await req("/jobs", "POST", task("disconnect"));
  await w.next();
  w.ws.close();
  await until(async () => !(await req("/health")).value.connected);
  const result = await req("/jobs/disconnect");
  assert.equal(result.value.results.x.state, "needs_attention");
  await until(async () => {
    const data = JSON.parse(
      await fs.readFile(path.join(dir, "jobs/disconnect.json"), "utf8"),
    );
    return data.results.x.state === "needs_attention";
  });
  const w2 = await worker(t, b);
  assert.equal((await req("/health")).value.pending, 0);
  w2.ws.send(JSON.stringify({ type: "ping" }));
  assert.equal((await w2.next()).type, "pong");
});
test("不带保存证据的成功回报被拒绝，不能制造草稿成功状态", async (t) => {
  const { b, req } = await fixture(t);
  const w = await worker(t, b);
  await req("/jobs", "POST", task("proof"));
  await w.next();
  w.ws.send(
    JSON.stringify({
      type: "result",
      id: "proof",
      platform: "x",
      result: { state: "draft_ready", persisted: false },
    }),
  );
  assert.equal((await w.next()).type, "error");
  assert.notEqual(
    (await req("/jobs/proof")).value.results.x.state,
    "draft_ready",
  );
});
test("素材按1MB分片传输，内容保持一致；源文件改动会被阻止", async (t) => {
  const { req, dir } = await fixture(t);
  const data = Buffer.alloc(1024 ** 2 + 37, 7),
    file = path.join(dir, "video.mp4");
  await fs.writeFile(file, data);
  await req("/jobs", "POST", {
    id: "video",
    kind: "video",
    title: "视频",
    description: "介绍",
    platforms: ["x"],
    assets: [
      {
        id: "asset",
        name: "video.mp4",
        path: "video.mp4",
        filePath: file,
        type: "video/mp4",
        size: data.length,
        role: "video",
      },
    ],
  });
  const chunks = await Promise.all(
    [0, 1].map((i) => req("/jobs/video/assets/asset?chunk=" + i)),
  );
  assert.deepEqual(
    Buffer.concat(chunks.map((c) => Buffer.from(c.value.chunk, "base64"))),
    data,
  );
  assert.equal((await req("/jobs/video/assets/asset?chunk=2")).status, 400);
  await fs.appendFile(file, "changed");
  assert.equal((await req("/jobs/video/assets/asset?chunk=0")).status, 400);
  const listed = await req("/jobs/video");
  assert.equal(listed.value.assets[0].filePath, undefined);
});
test("草稿打开指令经过已认证扩展，接口不会把会话令牌写入返回链接", async (t) => {
  const { b, req } = await fixture(t);
  const w = await worker(t, b);
  await req("/jobs", "POST", task("open"));
  await w.next();
  w.ws.send(
    JSON.stringify({
      type: "result",
      id: "open",
      platform: "x",
      result: { ...saved, draftUrl: saved.draftUrl + "?token=private-token" },
    }),
  );
  await w.next();
  assert.doesNotMatch(
    JSON.stringify((await req("/jobs/open")).value),
    /private-token/,
  );
  assert.equal((await req("/jobs/open/open/x", "POST", {})).status, 200);
  assert.deepEqual(await w.next(), { type: "open", id: "open", platform: "x" });
});

test("AI CLI 默认输出任务摘要，--full 才返回完整正文", async (t) => {
  const { dir, req } = await fixture(t);
  await req("/jobs", "POST", task("compact"));
  const run = promisify(execFile);
  const cli = new URL("../cli.mjs", import.meta.url).pathname;
  const args = { env: { ...process.env, OMNIPOST_HOME: dir } };
  const compact = JSON.parse(
    (await run(process.execPath, [cli, "status", "compact"], args)).stdout,
  );
  assert.equal(compact.id, "compact");
  assert.equal(compact.assetCount, 0);
  assert.equal(compact.markdown, undefined);
  assert.equal(compact.prepared, undefined);
  const full = JSON.parse(
    (await run(process.execPath, [cli, "status", "compact", "--full"], args))
      .stdout,
  );
  assert.match(full.markdown, /完整正文/);
  assert.match(full.prepared.x, /完整正文/);
});

test("手动交接先 ready，之后原页执行状态能回传而不重新派发", async (t) => {
  const { b, req } = await fixture(t);
  const { ws, next } = await worker(t, b);
  await req("/jobs", "POST", { ...task("manual-job"), delivery: "manual" });
  assert.equal((await next()).task.delivery, "manual");
  const result = async (state) => {
    ws.send(
      JSON.stringify({
        type: "result",
        id: "manual-job",
        platform: "x",
        result: { state, message: state },
      }),
    );
    assert.equal((await next()).type, "ack");
  };
  await result("ready");
  assert.equal((await req("/jobs/manual-job")).value.results.x.state, "ready");
  await result("opening");
  await result("needs_attention");
  assert.equal(
    (await req("/jobs/manual-job")).value.results.x.state,
    "needs_attention",
  );
});

test("CLI 原预约换源传原作品 ID 并等待扩展的实际回执", async (t) => {
  const { b, dir, req } = await fixture(t);
  const { ws, next } = await worker(t, b, [
    "manual-stage", "native-video-schedule", "scheduled-video-replacement",
  ]);
  const source = path.join(dir, "replacement.mp4");
  const at = "2035-11-22T17:00:00+08:00";
  const id = "stage-replacement";
  const workId = "000000000000000000000001";
  await fs.writeFile(source, "video");
  const result = await req("/jobs", "POST", videoTask(id, source, 5, {
    platforms: ["xiaohongshu"], delivery: "manual", schedule: { at },
  }));
  assert.equal(result.status, 201);
  assert.equal((await next()).task.id, id);
  ws.send(JSON.stringify({
    type: "result", id, platform: "xiaohongshu", result: { state: "ready" },
  }));
  assert.equal((await next()).type, "ack");
  assert.equal((await req(`/jobs/${id}/replace-video/xiaohongshu`, "POST", { workId: "unknown" })).status, 400);
  assert.equal((await req(`/jobs/${id}/replace-video/bilibili`, "POST", { workId: "BV1rNs86mEGf" })).status, 409);
  const cli = promisify(execFile)(process.execPath, [
    new URL("../cli.mjs", import.meta.url).pathname,
    "replace-video", id, "xiaohongshu", "--work-id", workId,
  ], { env: { ...process.env, OMNIPOST_HOME: dir } });
  const requested = await next();
  assert.deepEqual(requested, {
    type: "replace-video", id, platform: "xiaohongshu", workId,
    at, requestId: requested.requestId,
  });
  assert.equal(
    (await req(`/jobs/${id}/replace-video/xiaohongshu`, "POST", { workId })).status,
    409,
  );
  ws.send(JSON.stringify({
    type: "replace-video-result", requestId: requested.requestId, result: { ok: true },
  }));
  assert.deepEqual(JSON.parse((await cli).stdout), {
    ok: true, state: "video_selected", persisted: false, id,
    platform: "xiaohongshu", workId, scheduledAt: at,
  });
  assert.equal((await req(`/jobs/${id}`)).value.results.xiaohongshu.state, "ready");
});

test("旧扩展不能领取手动交接任务，但普通任务仍可派发", async (t) => {
  const { b, req } = await fixture(t);
  const { next } = await worker(t, b, []);
  await req("/jobs", "POST", { ...task("new-manual"), delivery: "manual" });
  await req("/jobs", "POST", task("old-auto"));
  assert.equal((await next()).task.id, "old-auto");
  assert.equal((await req("/jobs/new-manual")).value.results.x.state, "queued");
});

test("定时任务只交给新版扩展，提交断线后拒绝盲目重试", async (t) => {
  const { b, dir, req } = await fixture(t);
  const old = await worker(t, b);
  const assets = [];
  for (const [role, name, type] of [
    ["video", "clip.mp4", "video/mp4"],
    ["cover-landscape", "landscape.jpg", "image/jpeg"],
    ["cover-portrait", "portrait.jpg", "image/jpeg"],
  ]) {
    const filePath = path.join(dir, name);
    await fs.writeFile(filePath, role);
    assets.push({ id: role, role, name, type, filePath, size: role.length });
  }
  const schedule = {
    at: "2035-11-20T07:00:00+08:00",
    collection: "人体的河流",
    submit: true,
  };
  const data = {
    id: "schedule",
    kind: "video",
    title: "这是一条视频",
    platforms: ["douyin"],
    assets,
    schedule,
  };
  assert.equal((await req("/jobs", "POST", data)).status, 201);
  assert.equal(
    (await req("/jobs/schedule")).value.results.douyin.state,
    "queued",
  );
  assert.equal(
    (
      await req("/jobs", "POST", {
        ...data,
        schedule: { ...schedule, at: "2035-11-20T12:00:00+08:00" },
      })
    ).status,
    409,
  );
  old.ws.close();
  await until(async () => !(await req("/health")).value.connected);
  const update = await worker(t, b, ["manual-stage", "native-video-schedule"]);
  assert.deepEqual((await update.next()).task.schedule, schedule);
  update.ws.send(
    JSON.stringify({
      type: "result",
      id: data.id,
      platform: "douyin",
      result: { state: "submitting", message: "平台已开始提交" },
    }),
  );
  assert.equal((await update.next()).type, "ack");
  update.ws.close();
  await until(
    async () =>
      (await req("/jobs/schedule")).value.results.douyin.state ===
      "schedule_unconfirmed",
  );
  assert.equal(
    (await req("/jobs/schedule/retry/douyin", "POST", {})).status,
    409,
  );
});

test("B 站无合集的定时填充等待理解该能力的扩展", async (t) => {
  const { b, dir, req } = await fixture(t);
  const capabilities = ["manual-stage", "native-video-schedule"];
  const earlier = await worker(t, b, capabilities);
  const filePath = path.join(dir, "bili.mp4");
  await fs.writeFile(filePath, "video");
  const data = {
    id: "bili-schedule",
    kind: "video",
    title: "这是一条视频",
    platforms: ["bilibili"],
    assets: [
      {
        id: "v",
        role: "video",
        name: "bili.mp4",
        type: "video/mp4",
        filePath,
        size: 5,
      },
    ],
    schedule: { at: "2035-11-20T07:00:00+08:00" },
    overrides: { bilibili: { category: "知识" } },
  };
  assert.equal((await req("/jobs", "POST", data)).status, 201);
  assert.equal(
    (await req("/jobs/bili-schedule")).value.results.bilibili.state,
    "queued",
  );
  assert.equal((await req("/health")).value.nativeBilibiliSchedule, false);
  assert.equal(
    (
      await req("/jobs", "POST", {
        ...data,
        id: "blocked-submit",
        schedule: { ...data.schedule, submit: true },
      })
    ).status,
    400,
  );
  earlier.ws.close();
  await until(async () => !(await req("/health")).value.connected);
  const updated = await worker(t, b, [
    ...capabilities,
    "native-bilibili-schedule",
  ]);
  const { task } = await updated.next();
  assert.deepEqual(task.schedule, {
    ...data.schedule,
    collection: "",
    submit: false,
  });
  assert.deepEqual(task.overrides, data.overrides);
  assert.equal((await req("/health")).value.nativeBilibiliSchedule, true);
});

test("TikTok Studio 定时交接需要对应的扩展预填能力", async (t) => {
  const { b, dir, req } = await fixture(t);
  const capabilities = ["manual-stage", "native-video-schedule"];
  const earlier = await worker(t, b, capabilities);
  const filePath = path.join(dir, "studio.mp4");
  await fs.writeFile(filePath, "video");
  const data = {
    id: "studio-schedule",
    kind: "video",
    title: "这是一条视频",
    platforms: ["tiktok"],
    delivery: "manual",
    assets: [
      {
        id: "v",
        role: "video",
        name: "studio.mp4",
        type: "video/mp4",
        filePath,
        size: 5,
      },
    ],
    schedule: { at: "2035-11-20T07:00:00+08:00" },
  };
  assert.equal((await req("/jobs", "POST", data)).status, 201);
  assert.equal(
    (await req("/jobs/studio-schedule")).value.results.tiktok.state,
    "queued",
  );
  assert.equal(
    (await req("/health")).value.nativeTikTokSchedulePreparation,
    false,
  );
  const denied = await req("/jobs", "POST", {
    ...data,
    id: "studio-forbidden-submit",
    schedule: { ...data.schedule, submit: true },
  });
  assert.equal(denied.status, 400);
  assert.match(denied.value.error, /原页面确认提交/);
  earlier.ws.close();
  await until(async () => !(await req("/health")).value.connected);
  const updated = await worker(t, b, [
    ...capabilities,
    "native-tiktok-schedule-preparation",
  ]);
  const { task } = await updated.next();
  assert.equal(task.delivery, "manual");
  assert.deepEqual(task.schedule, {
    ...data.schedule,
    collection: "",
    submit: false,
  });
  assert.equal(
    (await req("/health")).value.nativeTikTokSchedulePreparation,
    true,
  );
});

test("删除交接记录时保留源文件", async (t) => {
  const { req, dir } = await fixture(t);
  const file = path.join(dir, "video.mp4");
  await fs.writeFile(file, "video-bytes");
  const created = await req("/jobs", "POST", {
    id: "drop",
    kind: "video",
    title: "视频",
    description: "介绍",
    platforms: ["x"],
    assets: [
      {
        id: "asset",
        name: "video.mp4",
        path: "video.mp4",
        filePath: file,
        type: "video/mp4",
        size: Buffer.byteLength("video-bytes"),
        role: "video",
      },
    ],
  });
  assert.equal(created.status, 201);
  assert.equal((await req("/jobs/drop", "DELETE")).status, 200);
  assert.equal((await req("/jobs/drop")).status, 404);
  assert.equal(await fs.readFile(file, "utf8"), "video-bytes");
  await assert.rejects(() => fs.access(path.join(dir, "jobs", "drop.json")));
});

test("已有扩展在线时拒绝第二个连接，断开后新的扩展可以接上", async (t) => {
  const { b, root } = await fixture(t);
  const first = await worker(t, b);
  const intruder = new WebSocket("ws://127.0.0.1:" + b.port + "/worker");
  t.after(() => intruder.terminate());
  await new Promise((resolve, reject) => {
    intruder.once("open", resolve);
    intruder.once("error", reject);
  });
  const closed = new Promise((resolve) => intruder.once("close", resolve));
  intruder.send(
    JSON.stringify({ type: "hello", token, capabilities: ["manual-stage"] }),
  );
  assert.equal(await closed, 1008);
  first.ws.close();
  await until(async () => {
    const health = await fetch(root + "/health");
    return (await health.json()).connected === false;
  });
  await worker(t, b);
  assert.equal((await (await fetch(root + "/health")).json()).connected, true);
});
test("正在交接的任务不能删除", async (t) => {
  const { b, req } = await fixture(t);
  const w = await worker(t, b);
  await req("/jobs", "POST", task("busy"));
  await w.next();
  const denied = await req("/jobs/busy", "DELETE");
  assert.equal(denied.status, 409);
  assert.equal((await req("/jobs/busy")).status, 200);
});

test("本地默认免令牌模式：扩展无需令牌连接，标准 MCP Streamable HTTP 可直接调用", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "publisher-mcp-"));
  const b = await startBridge({ port: 0, dataDir: dir });
  t.after(async () => {
    await b.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  assert.equal(b.token, null);

  const ws = new WebSocket("ws://127.0.0.1:" + b.port + "/worker");
  const next = inbox(ws);
  t.after(() => ws.terminate());
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  ws.send(JSON.stringify({ type: "hello", capabilities: ["manual-stage"] }));
  assert.equal((await next()).type, "hello");

  const mcpPost = async (payload, headers = {}) => {
    const r = await fetch(b.mcpUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify(payload),
    });
    const text = await r.text();
    return { status: r.status, value: text ? JSON.parse(text) : null };
  };

  const init = await mcpPost({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-03-26", capabilities: {} },
  });
  assert.equal(init.status, 200);
  assert.equal(init.value.result.serverInfo.name, "omnipost");

  const notif = await mcpPost({
    jsonrpc: "2.0",
    method: "notifications/initialized",
  });
  assert.equal(notif.status, 202);

  const list = await mcpPost({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  const toolNames = list.value.result.tools.map((item) => item.name);
  assert.ok(toolNames.includes("omnipost_health"));
  assert.ok(toolNames.includes("omnipost_draft_article"));
  assert.ok(toolNames.includes("omnipost_video"));

  const health = await mcpPost({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "omnipost_health", arguments: {} },
  });
  const healthValue = JSON.parse(health.value.result.content[0].text);
  assert.equal(healthValue.connected, true);
  assert.equal(healthValue.authRequired, false);
  assert.equal(healthValue.mcp, true);

  const md = path.join(dir, "article.md");
  await fs.writeFile(md, "# MCP 文章\n\n正文内容。");
  const created = await mcpPost({
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: {
      name: "omnipost_draft_article",
      arguments: { filePath: md, platforms: ["x"], id: "mcp-job-1" },
    },
  });
  assert.equal(created.value.result.isError, undefined);
  assert.equal((await next()).task.id, "mcp-job-1");
  ws.send(
    JSON.stringify({
      type: "result",
      id: "mcp-job-1",
      platform: "x",
      result: saved,
    }),
  );
  assert.equal((await next()).type, "ack");

  const got = await mcpPost({
    jsonrpc: "2.0",
    id: 5,
    method: "tools/call",
    params: { name: "omnipost_get_job", arguments: { id: "mcp-job-1" } },
  });
  assert.equal(
    JSON.parse(got.value.result.content[0].text).results.x.state,
    "draft_ready",
  );
});

test("显式配置 token 时（SaaS 模式），MCP 端点强制校验 Bearer 令牌", async (t) => {
  const { b } = await fixture(t);
  const unauth = await fetch(b.mcpUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
  assert.equal(unauth.status, 401);
  const ok = await fetch(b.mcpUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + token,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }),
  });
  assert.equal(ok.status, 200);
  assert.deepEqual((await ok.json()).result, {});
});

test("Studio Phase 1：人设 Soul、Brand Kit、项目脚本与视频多版本、一站式上下文与分集发布全链路", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "publisher-studio-"));
  const b = await startBridge({ port: 0, dataDir: dir });
  t.after(async () => {
    await b.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const ws = new WebSocket("ws://127.0.0.1:" + b.port + "/worker");
  const next = inbox(ws);
  t.after(() => ws.terminate());
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  ws.send(JSON.stringify({ type: "hello", capabilities: ["manual-stage"] }));
  assert.equal((await next()).type, "hello");

  const callTool = async (name, args = {}) => {
    const r = await fetch(b.mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    const body = await r.json();
    assert.equal(body.result.isError, undefined, JSON.stringify(body));
    return JSON.parse(body.result.content[0].text);
  };

  // 1. 更新默认人设 Soul & 登记账号级 Brand Kit（叮音效）
  const persona = await callTool("omnipost_update_persona", {
    name: "知鱼讲堂",
    tagline: "用克制的视觉与叙事讲清复杂事物",
    soulMarkdown: "# 品味\n- 克制、清晰、留白",
  });
  assert.equal(persona.name, "知鱼讲堂");

  const sfxFile = path.join(dir, "ding.wav");
  await fs.writeFile(sfxFile, "RIFF-ding");
  await callTool("omnipost_upsert_asset", {
    scope: "persona",
    kind: "sfx",
    name: "观点切换-叮",
    filePath: sfxFile,
    usageNote: "每次切核心观点在 0.2s 处叠加",
  });

  // 2. 创建项目《人体的河流》+ 登记项目级 3D 模型资产
  await callTool("omnipost_upsert_project", {
    slug: "body-river",
    title: "人体的河流",
    description: "经络与气血视觉科普",
    styleRecipe: "开场固定3秒片头 -> 三段正文 -> 结尾留白",
  });
  const modelFile = path.join(dir, "human.glb");
  await fs.writeFile(modelFile, "glb-binary");
  await callTool("omnipost_upsert_asset", {
    scope: "project",
    scopeId: "body-river",
    kind: "model_3d",
    name: "人体经络3D模型",
    filePath: modelFile,
    usageNote: "本系列所有器官镜头必须加载此模型",
  });

  // 3. 批量同步分节与初版脚本 -> 迭代脚本 v2
  const synced = await callTool("omnipost_sync_episodes", {
    project: "body-river",
    episodes: [
      {
        episodeNo: 1,
        title: "气血的起点",
        summary: "讲清气血运行的底层逻辑",
        scriptMarkdown: "# 第一集\n初版口播稿。",
      },
      { episodeNo: 2, title: "经络的路径", summary: "第二集大纲" },
    ],
  });
  assert.equal(synced.episodes.length, 2);
  const ep1 = synced.episodes[0];
  const v2Script = await callTool("omnipost_save_script", {
    episodeId: ep1.id,
    contentMarkdown: "# 第一集\n精修版口播稿。",
    changeNote: "压缩开头 15 秒",
  });
  assert.equal(v2Script.versionNo, 2);

  // 4. 登记多版本视频 v1 / v2 并验证标杆样片 + 一站式上下文
  const vid1 = path.join(dir, "ep1-v1.mp4");
  const vid2 = path.join(dir, "ep1-v2.mp4");
  await fs.writeFile(vid1, "video-bytes-v1");
  await fs.writeFile(vid2, "video-bytes-v2-better");
  const vv1 = await callTool("omnipost_register_video_version", {
    episodeId: ep1.id,
    filePath: vid1,
    label: "初剪",
  });
  const vv2 = await callTool("omnipost_register_video_version", {
    episodeId: ep1.id,
    filePath: vid2,
    label: "4K终版",
  });
  assert.equal(vv1.versionNo, 1);
  assert.equal(vv2.versionNo, 2);

  await callTool("omnipost_upsert_project", {
    slug: "body-river",
    templateEpisodeId: ep1.id,
  });

  const ctx = await callTool("omnipost_get_project_context", {
    project: "body-river",
  });
  assert.equal(ctx.persona.name, "知鱼讲堂");
  assert.match(ctx.persona.soulMarkdown, /克制/);
  assert.equal(ctx.assets.persona.length, 1);
  assert.equal(ctx.assets.project.length, 1);
  assert.equal(ctx.templateEpisode.id, ep1.id);
  assert.equal(ctx.templateEpisode.activeScript.versionNo, 2);
  assert.equal(ctx.templateEpisode.activeVideo.versionNo, 2);

  // 5. Web 控制台页面与视频 Range 流式播放
  const html = await fetch(b.webUrl);
  assert.equal(html.status, 200);
  assert.match(await html.text(), /Omnipost Studio/);
  const partial = await fetch(
    `http://127.0.0.1:${b.port}/api/media/video/${vv2.id}`,
    { headers: { Range: "bytes=0-4" } },
  );
  assert.equal(partial.status, 206);
  assert.equal(await partial.text(), "video");

  // 6. 分集发布 -> 派发到扩展 -> 回执挂回分集详情
  const pub = await callTool("omnipost_publish_episode", {
    episodeId: ep1.id,
    platforms: ["x"],
    stage: true,
  });
  assert.equal(pub.ok, true);
  const dispatched = await next();
  assert.equal(dispatched.type, "task");
  assert.equal(dispatched.task.id, pub.job.id);
  const epAfter = await callTool("omnipost_get_episode", { episodeId: ep1.id });
  assert.equal(epAfter.videoVersions.length, 2);
  assert.equal(epAfter.publishes.length, 1);
  assert.equal(epAfter.publishes[0].jobId, pub.job.id);

  // 7. 超长主标题 + defaultDescription + 非平台字段清洗 + 重复推送去重不写重复记录
  ws.send(
    JSON.stringify({
      type: "result",
      id: pub.job.id,
      platform: "x",
      result: { state: "ready", message: "就绪" },
    }),
  );
  assert.equal((await next()).type, "ack");

  const syncedLong = await callTool("omnipost_sync_episodes", {
    project: "body-river",
    episodes: [
      {
        episodeNo: 3,
        title: "佛教到底是怎么来的？为了解决印度人一个天大的焦虑",
        summary: "内部三维镜头制作摘要，不应作为对外简介",
        platformOverrides: {
          defaultDescription: "正式对外发布的科普简介正文 #金刚经 #传统文化",
          channels: { title: "佛教到底是怎么来的？" },
          bilibili: { tags: "金刚经 传统文化" },
        },
      },
    ],
  });
  const ep3 = syncedLong.episodes[0];
  await callTool("omnipost_register_video_version", {
    episodeId: ep3.id,
    filePath: vid2,
    label: "终版",
  });
  const pubRes = await fetch(
    `http://127.0.0.1:${b.port}/api/episodes/${ep3.id}/publish`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        platforms: ["xiaohongshu", "douyin"],
        collection: "立即发布时带了合集也不应报错",
        stage: true,
      }),
    },
  );
  assert.equal(pubRes.status, 201);
  const pubBody = await pubRes.json();
  assert.equal(pubBody.ok, true);
  const dispatched3 = await next();
  assert.equal(dispatched3.type, "task");
  assert.equal(
    dispatched3.task.description,
    "正式对外发布的科普简介正文 #金刚经 #传统文化",
  );
  assert.equal(
    dispatched3.task.overrides.xiaohongshu.title,
    "佛教到底是怎么来的？",
  );
  assert.equal("defaultDescription" in dispatched3.task.overrides, false);

  // Mark manual stage task ready so queue is free, then re-submit identical publish
  for (const plat of ["xiaohongshu", "douyin"]) {
    ws.send(
      JSON.stringify({
        type: "result",
        id: pubBody.job.id,
        platform: plat,
        result: { state: "ready", message: "就绪" },
      }),
    );
    assert.equal((await next()).type, "ack");
  }
  const pubResDup = await fetch(
    `http://127.0.0.1:${b.port}/api/episodes/${ep3.id}/publish`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        platforms: ["xiaohongshu", "douyin"],
        stage: true,
      }),
    },
  );
  assert.equal(pubResDup.status, 201);
  const pubBodyDup = await pubResDup.json();
  assert.equal(pubBodyDup.reused, true);
  assert.equal(pubBodyDup.job.id, pubBody.job.id);
  const ep3After = await callTool("omnipost_get_episode", { episodeId: ep3.id });
  assert.equal(ep3After.publishes.length, 1);
});
