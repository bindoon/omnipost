import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WebSocketServer } from "ws";

import {
  applyPronunciationLexicon,
  countSpokenChars,
  createCosyVoiceClient,
  fixWavHeader,
  parseWavDurationSeconds,
  sanitizePrefix,
} from "../bridge/cosyvoice.mjs";
import { startBridge } from "../bridge/server.mjs";

const LOCAL_HTTP_PREFIX = ["http", "://127.0.0.1:"].join("");
const LOCAL_WS_PREFIX = ["ws", "://127.0.0.1:"].join("");

function makeSilentWav(durationSec = 2, sampleRate = 24000) {
  const numChannels = 1;
  const bitsPerSample = 16;
  const numSamples = Math.round(durationSec * sampleRate);
  const dataSize = numSamples * numChannels * (bitsPerSample / 8);
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * numChannels * (bitsPerSample / 8), 28);
  buf.writeUInt16LE(numChannels * (bitsPerSample / 8), 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

test("parseWavDurationSeconds, fixWavHeader, countSpokenChars, and sanitizePrefix", () => {
  const wav = makeSilentWav(2.5, 24000);
  assert.equal(parseWavDurationSeconds(wav), 2.5);
  assert.equal(parseWavDurationSeconds(Buffer.from("not-wav")), null);

  // Simulate DashScope streaming placeholder sizes (e.g. 0x7FFFFFFF)
  const brokenWav = Buffer.from(wav);
  brokenWav.writeUInt32LE(0x7fffffff, 4);
  brokenWav.writeUInt32LE(0x7fffffff, 40);
  fixWavHeader(brokenWav);
  assert.equal(brokenWav.readUInt32LE(4), brokenWav.length - 8);
  assert.equal(brokenWav.readUInt32LE(40), brokenWav.length - 44);
  assert.equal(parseWavDurationSeconds(brokenWav), 2.5);

  assert.equal(countSpokenChars("金刚经：破幻见真！EP07"), 8);
  assert.equal(
    countSpokenChars('<speak><phoneme alphabet="py" ph="bo1 re3">般若</phoneme>智慧</speak>'),
    4,
  );

  assert.equal(sanitizePrefix("Qian-Chen_Voice_01"), "qianchenvo");
  assert.equal(sanitizePrefix("中文测试"), "omni");
});

test("applyPronunciationLexicon supports ssml, xml escaping, and homophone mode", () => {
  const lexicon = [
    { word: "般若", indextts: "<般若|BO1 RE3>", edge: "波惹" },
    { word: "执着", indextts: "<执着|ZHI2 ZHUO2>", edge: "执浊" },
    { word: "如是", indextts: "", edge: "如士" },
  ];

  const ssmlRes = applyPronunciationLexicon("放下执着，得般若 & 如是。", lexicon, {
    mode: "ssml",
  });
  assert.equal(ssmlRes.usedSsml, true);
  assert.equal(
    ssmlRes.text,
    '<speak>放下<phoneme alphabet="py" ph="zhi2 zhuo2">执着</phoneme>，得<phoneme alphabet="py" ph="bo1 re3">般若</phoneme> &amp; 如士。</speak>',
  );
  assert.equal(ssmlRes.applied.length, 3);

  const homophoneRes = applyPronunciationLexicon("放下执着，得般若。", lexicon, {
    mode: "homophone",
  });
  assert.equal(homophoneRes.usedSsml, false);
  assert.equal(homophoneRes.text, "放下执浊，得波惹。");

  const noneRes = applyPronunciationLexicon("放下执着", lexicon, { mode: "none" });
  assert.equal(noneRes.usedSsml, false);
  assert.equal(noneRes.text, "放下执着");
});

test("createCosyVoiceClient enrollment polling and WebSocket synthesis", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "omnipost-cosyvoice-unit-"));
  const refWavPath = path.join(tmpDir, "ref.wav");
  await fs.writeFile(refWavPath, makeSilentWav(1.5));

  const synthWav = makeSilentWav(2.0, 24000);
  const wsServer = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((resolve) => wsServer.once("listening", resolve));
  const wsPort = wsServer.address().port;

  const receivedWsPayloads = [];
  wsServer.on("connection", (socket) => {
    let taskId = "";
    socket.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf8"));
      receivedWsPayloads.push(msg);
      const action = msg?.header?.action;
      if (action === "run-task") {
        taskId = msg.header.task_id;
        socket.send(
          JSON.stringify({
            header: { event: "task-started", task_id: taskId },
            payload: {},
          }),
        );
      } else if (action === "finish-task") {
        socket.send(synthWav.subarray(0, 100));
        socket.send(synthWav.subarray(100));
        socket.send(
          JSON.stringify({
            header: { event: "task-finished", task_id: taskId },
            payload: {},
          }),
        );
      }
    });
  });

  let queryCount = 0;
  const calls = [];
  const mockFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body.input);
    const action = body.input.action;
    if (action === "create_voice") {
      return new Response(
        JSON.stringify({
          request_id: "req-create-1",
          output: { voice_id: "cosyvoice-v3.5-plus-omni-123" },
        }),
        { status: 200 },
      );
    }
    if (action === "query_voice") {
      queryCount += 1;
      return new Response(
        JSON.stringify({
          request_id: "req-query-" + queryCount,
          output: {
            status: queryCount >= 2 ? "OK" : "DEPLOYING",
            target_model: "cosyvoice-v3.5-plus",
          },
        }),
        { status: 200 },
      );
    }
    if (action === "list_voice") {
      return new Response(
        JSON.stringify({
          request_id: "req-list-1",
          output: {
            voice_list: [
              {
                voice_id: "cosyvoice-v3.5-plus-omni-123",
                target_model: "cosyvoice-v3.5-plus",
                status: "OK",
              },
            ],
          },
        }),
        { status: 200 },
      );
    }
    if (action === "delete_voice") {
      return new Response(
        JSON.stringify({ request_id: "req-del-1", output: {} }),
        { status: 200 },
      );
    }
    return new Response("unexpected", { status: 400 });
  };

  try {
    const client = createCosyVoiceClient({
      apiKey: "sk-test-key",
      httpEndpoint: "mock-enrollment",
      wsEndpoint: `${LOCAL_WS_PREFIX}${wsPort}/api-ws/v1/inference`,
      fetchImpl: mockFetch,
    });

    const cloned = await client.createVoice({
      audioPath: refWavPath,
      prefix: "QianChen",
      pollIntervalMs: 10,
      timeoutMs: 2000,
    });
    assert.equal(cloned.voiceId, "cosyvoice-v3.5-plus-omni-123");
    assert.equal(cloned.status, "OK");
    assert.equal(queryCount, 2);
    assert.ok(calls[0].audio.startsWith("data:audio/wav;base64,"));

    const listed = await client.listVoices({ prefix: "QianChen" });
    assert.equal(listed.voices.length, 1);

    const synth = await client.synthesizeSpeech({
      text: '<speak><phoneme alphabet="py" ph="bo1 re3">般若</phoneme>智慧</speak>',
      voiceId: cloned.voiceId,
      enableSsml: true,
      format: "wav",
      sampleRate: 24000,
    });
    assert.equal(synth.durationSeconds, 2.0);
    assert.equal(synth.audioBuffer.length, synthWav.length);
    assert.equal(receivedWsPayloads[0].payload.parameters.enable_ssml, true);

    const deleted = await client.deleteVoice(cloned.voiceId);
    assert.equal(deleted.ok, true);
  } finally {
    await new Promise((resolve) => wsServer.close(resolve));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("bridge service + REST API auto-clones, caches voiceId, applies lexicon, and supports batch segments", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "omnipost-cosyvoice-e2e-"));
  const refWavPath = path.join(tmpDir, "qianchen-ref.wav");
  const outBatchDir = path.join(tmpDir, "ep07-audio");
  await fs.writeFile(refWavPath, makeSilentWav(1.0));

  let cloneCalls = 0;
  const synthCalls = [];
  const mockTtsClient = {
    getConfig: () => ({
      apiKey: "sk-mock",
      configured: true,
      region: "beijing",
      workspaceId: "",
      defaultModel: "cosyvoice-v3.5-plus",
    }),
    isConfigured: () => true,
    createVoice: async (opts) => {
      cloneCalls += 1;
      return {
        voiceId: `cosyvoice-mock-${cloneCalls}`,
        targetModel: opts.targetModel || "cosyvoice-v3.5-plus",
        prefix: opts.prefix || "omni",
        status: "OK",
        audioSha256: "deadbeef",
        requestId: `req-clone-${cloneCalls}`,
      };
    },
    listVoices: async () => ({
      voices: [{ voiceId: "cosyvoice-mock-1", targetModel: "cosyvoice-v3.5-plus", status: "OK" }],
      requestId: "req-list",
    }),
    deleteVoice: async (voiceId) => ({ ok: true, voiceId, requestId: "req-del" }),
    synthesizeSpeech: async (opts) => {
      synthCalls.push(opts);
      const buf = makeSilentWav(2.0, opts.sampleRate || 24000);
      return {
        audioBuffer: buf,
        format: opts.format || "wav",
        sampleRate: opts.sampleRate || 24000,
        durationSeconds: 2.0,
        byteSize: buf.length,
        taskId: `task-${synthCalls.length}`,
        model: opts.model || "cosyvoice-v3.5-plus",
        voiceId: opts.voiceId,
      };
    },
  };

  const savedOssEnv = {
    OSS_BUCKET: process.env.OSS_BUCKET,
    OSS_ACCESS_KEY_ID: process.env.OSS_ACCESS_KEY_ID,
    OSS_ACCESS_KEY_SECRET: process.env.OSS_ACCESS_KEY_SECRET,
  };
  process.env.OSS_BUCKET = "";
  process.env.OSS_ACCESS_KEY_ID = "";
  process.env.OSS_ACCESS_KEY_SECRET = "";

  const bridge = await startBridge({
    port: 0,
    dataDir: tmpDir,
    ttsClient: mockTtsClient,
  });

  try {
    const baseUrl = `${LOCAL_HTTP_PREFIX}${bridge.port}`;
    const callMcp = async (method, params = {}) => {
      const r = await fetch(bridge.mcpUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      assert.equal(r.status, 200);
      return await r.json();
    };

    // 0. Verify all 4 CosyVoice MCP tools are registered
    const listedTools = await callMcp("tools/list");
    const toolNames = listedTools.result.tools.map((t) => t.name);
    for (const name of [
      "omnipost_tts_clone_voice",
      "omnipost_tts_list_voices",
      "omnipost_tts_delete_voice",
      "omnipost_tts_synthesize",
    ]) {
      assert.ok(toolNames.includes(name), `missing MCP tool: ${name}`);
    }

    // 1. Configure default persona lexicon + voiceConfig via MCP
    const personaCall = await callMcp("tools/call", {
      name: "omnipost_update_persona",
      arguments: {
        name: "钱陈讲经典",
        voiceConfig: {
          targetCharsPerSec: 4.0,
          minCharsPerSec: 3.5,
          maxCharsPerSec: 4.5,
        },
      },
    });
    assert.equal(personaCall.result.isError, undefined);
    const persona = JSON.parse(personaCall.result.content[0].text);

    const lexCall = await callMcp("tools/call", {
      name: "omnipost_upsert_lexicon_entries",
      arguments: {
        scope: "persona",
        scopeId: persona.id,
        entries: [
          { word: "执着", indextts: "<执着|ZHI2 ZHUO2>", edge: "执浊" },
        ],
      },
    });
    assert.equal(lexCall.result.isError, undefined, JSON.stringify(lexCall));

    // 2. Check /api/tts/status
    const statusRes = await fetch(`${baseUrl}/api/tts/status`);
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.configured, true);
    assert.equal(statusJson.defaultModel, "cosyvoice-v3.5-plus");

    // 3. First synthesis via REST with audioPath auto-clones & persists voiceId on Persona
    const synth1Res = await fetch(`${baseUrl}/api/tts/synthesize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        personaId: persona.id,
        audioPath: refWavPath,
        saveToPersona: true,
        text: "放下执着，回归当下。",
      }),
    });
    assert.equal(synth1Res.status, 200);
    const synth1 = await synth1Res.json();
    assert.equal(cloneCalls, 1);
    assert.equal(synth1.voiceId, "cosyvoice-mock-1");
    assert.equal(synth1.usedSsml, true);
    assert.equal(synth1.durationSeconds, 2.0);
    assert.equal(synth1.charCount, 8);
    assert.equal(synth1.charsPerSec, 4);
    assert.equal(synth1.speechRateBenchmark.status, "ok");
    assert.ok(
      synthCalls[0].text.includes(
        '<phoneme alphabet="py" ph="zhi2 zhuo2">执着</phoneme>',
      ),
    );
    assert.ok(synth1.audioUrl.startsWith("/api/tts/audio/"));

    // 4. Stream generated audio back via /api/tts/audio/:filename
    const audioRes = await fetch(`${baseUrl}${synth1.audioUrl}`);
    assert.equal(audioRes.status, 200);
    const audioBuf = Buffer.from(await audioRes.arrayBuffer());
    assert.equal(parseWavDurationSeconds(audioBuf), 2.0);

    // 5. Second synthesis via MCP with same audioPath reuses cached voiceId (cloneCalls stays 1)
    const synth2Call = await callMcp("tools/call", {
      name: "omnipost_tts_synthesize",
      arguments: {
        personaId: persona.id,
        audioPath: refWavPath,
        segments: [
          { id: "seg-01", text: "第一段，放下执着。" },
          { id: "seg-02", text: "第二段，见性明心。" },
        ],
        outputDir: outBatchDir,
      },
    });
    assert.equal(synth2Call.result.isError, undefined, JSON.stringify(synth2Call));
    const synth2 = JSON.parse(synth2Call.result.content[0].text);
    assert.equal(cloneCalls, 1);
    assert.equal(synth2.mode, "segments");
    assert.equal(synth2.voiceSource, "audio_cache");
    assert.equal(synth2.segments.length, 2);
    assert.equal(synth2.totalDurationSeconds, 4.0);
    const manifestRaw = await fs.readFile(synth2.manifestPath, "utf8");
    const manifest = JSON.parse(manifestRaw);
    assert.equal(manifest.segments.length, 2);
    assert.equal(manifest.segments[0].id, "seg-01");

    // 6. Two-step asset sync (like ruyi/Lingce): upload-intent -> PUT binary -> complete -> use assetId
    const crypto = await import("node:crypto");
    const guestBuf = makeSilentWav(1.2, 24000);
    const guestHash = crypto.createHash("sha256").update(guestBuf).digest("hex");

    const intent1Call = await callMcp("tools/call", {
      name: "omnipost_create_asset_upload_intent",
      arguments: {
        fileName: "guest-voice.wav",
        mimeType: "audio/wav",
        fileSize: guestBuf.length,
        contentHash: guestHash,
        kind: "voice",
        scope: "persona",
        scopeId: persona.id,
        name: "嘉宾参考音色",
      },
    });
    assert.equal(intent1Call.result.isError, undefined, JSON.stringify(intent1Call));
    const intent1 = JSON.parse(intent1Call.result.content[0].text);
    assert.equal(intent1.mode, "upload");
    assert.equal(intent1.storageDriver, "local_fs");
    assert.ok(intent1.uploadUrl.startsWith("/api/assets/upload-content/"));

    const putRes = await fetch(`${baseUrl}${intent1.uploadUrl}`, {
      method: "PUT",
      headers: intent1.uploadHeaders,
      body: guestBuf,
    });
    assert.equal(putRes.status, 200);
    const putJson = await putRes.json();
    assert.equal(putJson.ok, true);
    assert.equal(putJson.etag, guestHash);

    const completeCall = await callMcp("tools/call", {
      name: "omnipost_complete_asset_upload",
      arguments: { assetId: intent1.assetId, etag: putJson.etag },
    });
    assert.equal(completeCall.result.isError, undefined, JSON.stringify(completeCall));
    const completed = JSON.parse(completeCall.result.content[0].text);
    assert.equal(completed.status, "ready");
    assert.ok(completed.assetId);

    // 7. Re-submitting upload intent with same SHA-256 hits instant dedup (mode: "existing")
    const intentDupCall = await callMcp("tools/call", {
      name: "omnipost_create_asset_upload_intent",
      arguments: {
        fileName: "guest-voice-copy.wav",
        mimeType: "audio/wav",
        fileSize: guestBuf.length,
        contentHash: guestHash,
        kind: "voice",
        scope: "persona",
        scopeId: persona.id,
      },
    });
    assert.equal(intentDupCall.result.isError, undefined);
    const intentDup = JSON.parse(intentDupCall.result.content[0].text);
    assert.equal(intentDup.mode, "existing");
    assert.equal(intentDup.assetId, completed.assetId);
    assert.equal(intentDup.uploadUrl, null);

    // 8. Synthesize using the synced assetId (clean interface, triggers new clone)
    const synth3Call = await callMcp("tools/call", {
      name: "omnipost_tts_synthesize",
      arguments: {
        personaId: persona.id,
        assetId: completed.assetId,
        text: "先同步素材，再调用云端配音。",
      },
    });
    assert.equal(synth3Call.result.isError, undefined, JSON.stringify(synth3Call));
    const synth3 = JSON.parse(synth3Call.result.content[0].text);
    assert.equal(cloneCalls, 2);
    assert.equal(synth3.voiceId, "cosyvoice-mock-2");
    assert.equal(synth3.voiceSource, "audio_cloned");
  } finally {
    await bridge.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
    for (const [k, v] of Object.entries(savedOssEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
