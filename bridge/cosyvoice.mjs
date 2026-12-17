import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { WebSocket } from "ws";

export const DEFAULT_COSYVOICE_MODEL = "cosyvoice-v3.5-plus";
export const COSYVOICE_MODELS = [
  "cosyvoice-v3.5-plus",
  "cosyvoice-v3.5-flash",
  "cosyvoice-v3-flash",
  "cosyvoice-v3-plus",
  "cosyvoice-v2",
];

const AUDIO_MIME_BY_EXT = {
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".mp4": "audio/mp4",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".aac": "audio/aac",
};

const MAX_PROMPT_AUDIO_BYTES = 10 * 1024 * 1024; // 10 MB DashScope limit

export function resolveDashScopeConfig(overrides = {}) {
  const apiKey = String(
    overrides.apiKey ?? process.env.DASHSCOPE_API_KEY ?? "",
  ).trim();
  const rawRegion = String(
    overrides.region ?? process.env.DASHSCOPE_REGION ?? "beijing",
  )
    .trim()
    .toLowerCase();
  const isIntl =
    rawRegion === "singapore" ||
    rawRegion === "intl" ||
    rawRegion === "ap-southeast-1";
  const region = isIntl ? "singapore" : "beijing";
  const workspaceId = String(
    overrides.workspaceId ?? process.env.DASHSCOPE_WORKSPACE_ID ?? "",
  ).trim();
  const defaultModel = String(
    overrides.defaultModel ??
      process.env.DASHSCOPE_TTS_MODEL ??
      DEFAULT_COSYVOICE_MODEL,
  ).trim();

  const hostRegion = isIntl ? "ap-southeast-1" : "cn-beijing";
  const defaultHost = isIntl
    ? "dashscope-intl.aliyuncs.com"
    : "dashscope.aliyuncs.com";
  const resolvedHost = workspaceId
    ? `${workspaceId}.${hostRegion}.maas.aliyuncs.com`
    : defaultHost;

  const httpEndpoint =
    String(
      overrides.httpEndpoint ?? process.env.DASHSCOPE_TTS_HTTP_ENDPOINT ?? "",
    ).trim() ||
    `https://${resolvedHost}/api/v1/services/audio/tts/customization`;

  const wsEndpoint =
    String(
      overrides.wsEndpoint ?? process.env.DASHSCOPE_TTS_WS_ENDPOINT ?? "",
    ).trim() || `wss://${resolvedHost}/api-ws/v1/inference`;

  return {
    apiKey,
    configured: Boolean(apiKey),
    region,
    workspaceId,
    defaultModel,
    httpEndpoint,
    wsEndpoint,
  };
}

export function sanitizePrefix(raw = "omni") {
  const clean = String(raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 10);
  return clean || "omni";
}

export function fixWavHeader(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 44) return buffer;
  if (
    buffer.toString("ascii", 0, 4) !== "RIFF" ||
    buffer.toString("ascii", 8, 12) !== "WAVE"
  ) {
    return buffer;
  }
  // DashScope streaming WAV emits placeholder sizes (e.g. 0x7FFFFFFF / ~1B frames).
  buffer.writeUInt32LE(buffer.length - 8, 4);
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString("ascii", offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;
    if (chunkId === "data") {
      buffer.writeUInt32LE(Math.max(0, buffer.length - chunkStart), offset + 4);
      break;
    }
    if (chunkSize === 0 && chunkId !== "LIST") break;
    offset = chunkStart + chunkSize + (chunkSize % 2);
  }
  return buffer;
}

export function parseWavDurationSeconds(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 44) return null;
  if (
    buffer.toString("ascii", 0, 4) !== "RIFF" ||
    buffer.toString("ascii", 8, 12) !== "WAVE"
  ) {
    return null;
  }
  let offset = 12;
  let byteRate = 0;
  let dataSize = 0;
  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString("ascii", offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;
    if (chunkId === "fmt " && chunkStart + 16 <= buffer.length) {
      byteRate = buffer.readUInt32LE(chunkStart + 8);
    } else if (chunkId === "data") {
      dataSize = Math.min(chunkSize, Math.max(0, buffer.length - chunkStart));
      break;
    }
    offset = chunkStart + chunkSize + (chunkSize % 2);
  }
  if (!byteRate || !dataSize) return null;
  return Number((dataSize / byteRate).toFixed(3));
}

export function countSpokenChars(text) {
  const plain = String(text || "")
    .replace(/<[^>]+>/g, "")
    .replace(
      /[#*_`~>\[\]()（）「」『』【】《》“”‘’"'.,!?;:，。！？；：、…—\-\s]+/g,
      " ",
    )
    .trim();
  if (!plain) return 0;
  const cjkMatches = plain.match(/[\u3400-\u9fff\uf900-\ufaff]/g) || [];
  const latinMatches =
    plain
      .replace(/[\u3400-\u9fff\uf900-\ufaff]/g, " ")
      .match(/[A-Za-z0-9]+/g) || [];
  return cjkMatches.length + latinMatches.length;
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function extractPinyinFromIndexTts(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  // Format: "<般若|BO1 RE3>" or "<执着|ZHI2 ZHUO2>"
  const m = /<[^|<>]+\|([^<>]+)>/.exec(s);
  if (m) return m[1].trim().toLowerCase().replace(/\s+/g, " ");
  // Direct pinyin string like "bo1 re3"
  if (/^[a-zA-Z0-9\s]+$/.test(s)) return s.toLowerCase().replace(/\s+/g, " ");
  return "";
}

/**
 * Apply Omnipost pronunciation lexicon entries to narration text.
 * - mode="ssml" (default): converts IndexTTS "<word|PIN1 YIN2>" entries into
 *   CosyVoice SSML <phoneme alphabet="py" ph="pin1 yin2">word</phoneme>,
 *   falling back to entry.edge homophone when no pinyin is available.
 * - mode="homophone": replaces matched words with entry.edge (plain text).
 * - mode="none": returns text unchanged.
 */
export function applyPronunciationLexicon(
  text,
  entries = [],
  { mode = "ssml" } = {},
) {
  const source = String(text || "");
  if (
    !source ||
    !Array.isArray(entries) ||
    !entries.length ||
    mode === "none"
  ) {
    return { text: source, usedSsml: false, applied: [] };
  }

  const validEntries = entries
    .filter((e) => e && String(e.word || "").trim())
    .map((e) => ({
      word: String(e.word).trim(),
      pinyin: extractPinyinFromIndexTts(e.indextts),
      edge: String(e.edge || "").trim(),
    }))
    .filter((e) => (mode === "ssml" ? e.pinyin || e.edge : e.edge))
    .sort((a, b) => b.word.length - a.word.length);

  if (!validEntries.length) {
    return { text: source, usedSsml: false, applied: [] };
  }

  const appliedSet = new Map();
  let usedSsml = false;

  // Single-pass longest-match scanner so replacements never re-match each other
  const escapedWords = validEntries.map((e) =>
    e.word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  );
  const entryByWord = new Map(validEntries.map((e) => [e.word, e]));
  const regex = new RegExp(escapedWords.join("|"), "g");

  const parts = [];
  let lastIndex = 0;
  for (const match of source.matchAll(regex)) {
    const idx = match.index;
    const matchedWord = match[0];
    if (idx > lastIndex) {
      parts.push({ type: "literal", value: source.slice(lastIndex, idx) });
    }
    const entry = entryByWord.get(matchedWord);
    if (mode === "ssml" && entry?.pinyin) {
      usedSsml = true;
      parts.push({
        type: "phoneme",
        word: matchedWord,
        pinyin: entry.pinyin,
      });
      appliedSet.set(matchedWord, {
        word: matchedWord,
        mode: "ssml",
        pinyin: entry.pinyin,
      });
    } else if (entry?.edge) {
      parts.push({ type: "literal", value: entry.edge });
      appliedSet.set(matchedWord, {
        word: matchedWord,
        mode: "homophone",
        replacement: entry.edge,
      });
    } else {
      parts.push({ type: "literal", value: matchedWord });
    }
    lastIndex = idx + matchedWord.length;
  }
  if (lastIndex < source.length) {
    parts.push({ type: "literal", value: source.slice(lastIndex) });
  }

  if (usedSsml) {
    const inner = parts
      .map((p) =>
        p.type === "phoneme"
          ? `<phoneme alphabet="py" ph="${escapeXml(p.pinyin)}">${escapeXml(p.word)}</phoneme>`
          : escapeXml(p.value),
      )
      .join("");
    return {
      text: `<speak>${inner}</speak>`,
      usedSsml: true,
      applied: [...appliedSet.values()],
    };
  }

  return {
    text: parts.map((p) => p.value).join(""),
    usedSsml: false,
    applied: [...appliedSet.values()],
  };
}

const EXT_BY_AUDIO_MIME = {
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/mpeg": ".mp3",
  "audio/mp3": ".mp3",
  "audio/mp4": ".m4a",
  "audio/x-m4a": ".m4a",
  "audio/ogg": ".ogg",
  "audio/flac": ".flac",
  "audio/aac": ".aac",
};

export function inferAudioMimeType(fileNameOrPath = "", explicitMime = "") {
  const cleanMime = String(explicitMime || "").trim().toLowerCase();
  if (cleanMime && cleanMime.startsWith("audio/")) return cleanMime;
  const ext = path.extname(String(fileNameOrPath || "")).toLowerCase();
  return AUDIO_MIME_BY_EXT[ext] || "audio/wav";
}

export function expandLocalPath(rawPath) {
  const trimmed = String(rawPath || "").trim();
  if (!trimmed) return "";
  if (trimmed === "~" || trimmed.startsWith("~/")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

export function decodeAudioUpload({
  audioBase64,
  audioDataUri,
  audioMimeType,
  audioFileName,
} = {}) {
  let rawBase64 = "";
  let mimeType = "";
  const uri = String(audioDataUri || "").trim();
  if (uri) {
    const m = /^data:([^;,]+);base64,([\s\S]+)$/i.exec(uri);
    if (!m) {
      throw new Error("audioDataUri 格式无效，应为 data:audio/<type>;base64,...");
    }
    mimeType = m[1].trim().toLowerCase();
    rawBase64 = m[2].replace(/\s+/g, "");
  } else if (audioBase64) {
    const trimmed = String(audioBase64).trim();
    const m = /^data:([^;,]+);base64,([\s\S]+)$/i.exec(trimmed);
    if (m) {
      mimeType = m[1].trim().toLowerCase();
      rawBase64 = m[2].replace(/\s+/g, "");
    } else {
      mimeType = inferAudioMimeType(audioFileName, audioMimeType);
      rawBase64 = trimmed.replace(/\s+/g, "");
    }
  } else {
    throw new Error("请提供 audioBase64 或 audioDataUri");
  }

  if (!rawBase64) {
    throw new Error("上传的参考音频 Base64 内容为空");
  }
  const buffer = Buffer.from(rawBase64, "base64");
  if (!buffer.length) {
    throw new Error("上传的参考音频解码后为空");
  }
  if (buffer.length > MAX_PROMPT_AUDIO_BYTES) {
    throw new Error(
      `参考音频超过 10MB 限制（当前 ${(buffer.length / (1024 * 1024)).toFixed(2)} MB），请裁剪为 10～20 秒清晰干声`,
    );
  }
  const resolvedMime = inferAudioMimeType(audioFileName, mimeType || audioMimeType);
  const ext = EXT_BY_AUDIO_MIME[resolvedMime] || ".wav";
  const fileName = String(audioFileName || "").trim() || `uploaded-voice${ext}`;
  const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");
  const dataUri = `data:${resolvedMime};base64,${buffer.toString("base64")}`;
  return { buffer, dataUri, sha256, byteSize: buffer.length, mimeType: resolvedMime, fileName };
}

export async function encodeAudioFileToDataUri(filePath) {
  const expanded = expandLocalPath(filePath);
  if (!expanded || !path.isAbsolute(expanded)) {
    throw new Error("参考音频必须提供本地绝对路径（支持 ~/ 开头）");
  }
  const st = await fs.stat(expanded).catch(() => null);
  if (!st?.isFile()) {
    throw new Error("参考音频文件不存在：" + expanded);
  }
  if (st.size === 0) {
    throw new Error("参考音频文件为空：" + expanded);
  }
  if (st.size > MAX_PROMPT_AUDIO_BYTES) {
    throw new Error(
      `参考音频超过 10MB 限制（当前 ${(st.size / (1024 * 1024)).toFixed(2)} MB），请裁剪为 10～20 秒清晰干声`,
    );
  }
  const buffer = await fs.readFile(expanded);
  const mimeType = inferAudioMimeType(expanded);
  const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");
  const dataUri = `data:${mimeType};base64,${buffer.toString("base64")}`;
  return {
    buffer,
    dataUri,
    sha256,
    byteSize: buffer.length,
    mimeType,
    fileName: path.basename(expanded),
    filePath: expanded,
  };
}

function splitPlainTextChunks(text, maxLen = 800) {
  const s = String(text || "").trim();
  if (!s) return [];
  if (s.length <= maxLen) return [s];
  const chunks = [];
  let cursor = 0;
  while (cursor < s.length) {
    if (s.length - cursor <= maxLen) {
      chunks.push(s.slice(cursor));
      break;
    }
    let cut = cursor + maxLen;
    const slice = s.slice(cursor, cut);
    const lastBreak = Math.max(
      slice.lastIndexOf("。"),
      slice.lastIndexOf("！"),
      slice.lastIndexOf("？"),
      slice.lastIndexOf("\n"),
      slice.lastIndexOf("."),
      slice.lastIndexOf("!"),
      slice.lastIndexOf("?"),
    );
    if (lastBreak > maxLen * 0.4) {
      cut = cursor + lastBreak + 1;
    }
    chunks.push(s.slice(cursor, cut));
    cursor = cut;
  }
  return chunks.filter(Boolean);
}

export function createCosyVoiceClient(configOverrides = {}) {
  const fetchImpl = configOverrides.fetchImpl || globalThis.fetch;

  function getConfig() {
    return resolveDashScopeConfig(configOverrides);
  }

  function requireApiKey() {
    const cfg = getConfig();
    if (!cfg.apiKey) {
      throw new Error(
        "未配置阿里云百炼 DASHSCOPE_API_KEY。请在 Omnipost 根目录 .env 中添加 DASHSCOPE_API_KEY=sk-xxx 后重试。",
      );
    }
    return cfg;
  }

  async function callEnrollment(input) {
    const cfg = requireApiKey();
    const res = await fetchImpl(cfg.httpEndpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "voice-enrollment",
        input,
      }),
    });
    const rawText = await res.text();
    let data = null;
    try {
      data = rawText ? JSON.parse(rawText) : {};
    } catch {
      data = { message: rawText };
    }
    if (!res.ok || data?.code) {
      const detail =
        data?.message || data?.error?.message || rawText || `HTTP ${res.status}`;
      throw new Error(
        `百炼音色接口调用失败 (${data?.code || res.status}): ${detail}`,
      );
    }
    return data;
  }

  async function queryVoice(voiceId) {
    if (!voiceId) throw new Error("voiceId 不能为空");
    const data = await callEnrollment({
      action: "query_voice",
      voice_id: String(voiceId),
    });
    return {
      voiceId: String(voiceId),
      status: data?.output?.status || "UNKNOWN",
      targetModel: data?.output?.target_model || "",
      resourceLink: data?.output?.resource_link || "",
      gmtCreate: data?.output?.gmt_create || "",
      gmtModified: data?.output?.gmt_modified || "",
      requestId: data?.request_id || "",
    };
  }

  async function createVoice(opts = {}) {
    const cfg = requireApiKey();
    const targetModel = String(
      opts.targetModel || opts.model || cfg.defaultModel,
    ).trim();
    const prefix = sanitizePrefix(opts.prefix || "omni");
    let audioPayload = "";
    let audioSha256 = "";

    if (opts.audioDataUri) {
      audioPayload = String(opts.audioDataUri).trim();
      audioSha256 = crypto
        .createHash("sha256")
        .update(audioPayload)
        .digest("hex");
    } else if (opts.audioUrl) {
      audioPayload = String(opts.audioUrl).trim();
      audioSha256 = crypto
        .createHash("sha256")
        .update(audioPayload)
        .digest("hex");
    } else if (opts.audioPath) {
      const encoded = await encodeAudioFileToDataUri(opts.audioPath);
      audioPayload = encoded.dataUri;
      audioSha256 = encoded.sha256;
    } else {
      throw new Error("请提供参考音频（audioPath / audioUrl / audioDataUri）");
    }

    const input = {
      action: "create_voice",
      target_model: targetModel,
      prefix,
      audio: audioPayload,
    };
    if (Array.isArray(opts.languageHints) && opts.languageHints.length) {
      input.language_hints = opts.languageHints.slice(0, 1);
    }
    if (Number.isFinite(Number(opts.maxPromptAudioLength))) {
      input.max_prompt_audio_length = Math.min(
        30,
        Math.max(3, Number(opts.maxPromptAudioLength)),
      );
    }
    if (opts.enablePreprocess !== undefined) {
      input.enable_preprocess = Boolean(opts.enablePreprocess);
    }
    if (opts.enableVolumeNormalization !== undefined) {
      input.enable_volume_normalization = opts.enableVolumeNormalization
        ? "true"
        : "false";
    }

    const data = await callEnrollment(input);
    const voiceId = data?.output?.voice_id;
    if (!voiceId) {
      throw new Error("百炼未返回 voice_id");
    }

    let status = "DEPLOYING";
    if (opts.waitReady !== false) {
      const pollIntervalMs = Number(opts.pollIntervalMs || 1500);
      const timeoutMs = Number(opts.timeoutMs || 45000);
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const q = await queryVoice(voiceId);
        status = q.status;
        if (status === "OK") break;
        if (status === "UNDEPLOYED") {
          throw new Error(
            `复刻音色 ${voiceId} 审核/部署失败（UNDEPLOYED），请检查参考音频是否清晰无背景音乐`,
          );
        }
        await new Promise((r) => setTimeout(r, pollIntervalMs));
      }
      if (status !== "OK") {
        throw new Error(
          `复刻音色 ${voiceId} 等待就绪超时（当前状态：${status}），可稍后直接复用该 voiceId`,
        );
      }
    }

    return {
      voiceId,
      targetModel,
      prefix,
      status,
      audioSha256,
      requestId: data?.request_id || "",
    };
  }

  async function listVoices(opts = {}) {
    const input = {
      action: "list_voice",
      page_index: Number.isInteger(opts.pageIndex) ? opts.pageIndex : 0,
      page_size: Number.isInteger(opts.pageSize) ? opts.pageSize : 20,
    };
    if (opts.prefix) input.prefix = sanitizePrefix(opts.prefix);
    const data = await callEnrollment(input);
    const list = Array.isArray(data?.output?.voice_list)
      ? data.output.voice_list
      : [];
    return {
      voices: list.map((v) => ({
        voiceId: v.voice_id,
        targetModel: v.target_model || "",
        status: v.status,
        gmtCreate: v.gmt_create || "",
        gmtModified: v.gmt_modified || "",
      })),
      requestId: data?.request_id || "",
    };
  }

  async function updateVoice(opts = {}) {
    if (!opts.voiceId) throw new Error("voiceId 不能为空");
    let audioPayload = "";
    if (opts.audioDataUri) audioPayload = String(opts.audioDataUri).trim();
    else if (opts.audioUrl) audioPayload = String(opts.audioUrl).trim();
    else if (opts.audioPath) {
      audioPayload = (await encodeAudioFileToDataUri(opts.audioPath)).dataUri;
    } else {
      throw new Error(
        "请提供新的参考音频（audioPath / audioUrl / audioDataUri）",
      );
    }
    const data = await callEnrollment({
      action: "update_voice",
      voice_id: String(opts.voiceId),
      audio: audioPayload,
    });
    return {
      ok: true,
      voiceId: String(opts.voiceId),
      requestId: data?.request_id || "",
    };
  }

  async function deleteVoice(voiceId) {
    if (!voiceId) throw new Error("voiceId 不能为空");
    const data = await callEnrollment({
      action: "delete_voice",
      voice_id: String(voiceId),
    });
    return {
      ok: true,
      voiceId: String(voiceId),
      requestId: data?.request_id || "",
    };
  }

  async function synthesizeSpeech(opts = {}) {
    const cfg = requireApiKey();
    const text = String(opts.text || "").trim();
    if (!text) throw new Error("合成文本不能为空");
    const voiceId = String(opts.voiceId || "").trim();
    if (!voiceId) throw new Error("合成音色 voiceId 不能为空");

    const model = String(opts.model || cfg.defaultModel).trim();
    const format = ["wav", "mp3", "pcm"].includes(
      String(opts.format || "wav").toLowerCase(),
    )
      ? String(opts.format || "wav").toLowerCase()
      : "wav";
    const sampleRate = Number(opts.sampleRate) || 24000;
    const rate = Math.min(2.0, Math.max(0.5, Number(opts.rate) || 1.0));
    const pitch = Math.min(2.0, Math.max(0.5, Number(opts.pitch) || 1.0));
    const volume = Math.min(100, Math.max(0, Number(opts.volume ?? 50)));
    const enableSsml = Boolean(opts.enableSsml);
    const timeoutMs = Number(opts.timeoutMs || 60000);
    const taskId = crypto.randomUUID().replace(/-/g, "");

    const headers = {
      Authorization: `bearer ${cfg.apiKey}`,
    };
    if (cfg.workspaceId) {
      headers["X-DashScope-WorkSpace"] = cfg.workspaceId;
    }

    const audioChunks = [];
    await new Promise((resolve, reject) => {
      let settled = false;
      let taskStarted = false;
      const ws = new WebSocket(cfg.wsEndpoint, { headers });

      const finish = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          if (
            ws.readyState === WebSocket.OPEN ||
            ws.readyState === WebSocket.CONNECTING
          ) {
            ws.close();
          }
        } catch {}
        if (err) reject(err);
        else resolve();
      };

      const timer = setTimeout(() => {
        finish(new Error(`CosyVoice 语音合成超时（>${timeoutMs}ms）`));
      }, timeoutMs);

      ws.on("open", () => {
        const runTaskMsg = {
          header: {
            action: "run-task",
            task_id: taskId,
            streaming: "duplex",
          },
          payload: {
            task_group: "audio",
            task: "tts",
            function: "SpeechSynthesizer",
            model,
            parameters: {
              text_type: "PlainText",
              voice: voiceId,
              format,
              sample_rate: sampleRate,
              volume,
              rate,
              pitch,
              ...(enableSsml ? { enable_ssml: true } : {}),
            },
            input: {},
          },
        };
        ws.send(JSON.stringify(runTaskMsg));
      });

      ws.on("message", (data, isBinary) => {
        if (isBinary) {
          audioChunks.push(Buffer.isBuffer(data) ? data : Buffer.from(data));
          return;
        }
        let msg;
        try {
          msg = JSON.parse(data.toString("utf8"));
        } catch {
          return;
        }
        const event = msg?.header?.event;
        if (event === "task-started") {
          if (taskStarted) return;
          taskStarted = true;
          // DashScope SSML requires a single continue-task message
          const chunks = enableSsml ? [text] : splitPlainTextChunks(text, 800);
          for (const chunk of chunks) {
            ws.send(
              JSON.stringify({
                header: {
                  action: "continue-task",
                  task_id: taskId,
                  streaming: "duplex",
                },
                payload: { input: { text: chunk } },
              }),
            );
          }
          ws.send(
            JSON.stringify({
              header: {
                action: "finish-task",
                task_id: taskId,
                streaming: "duplex",
              },
              payload: { input: {} },
            }),
          );
          return;
        }
        if (event === "task-finished") {
          finish(null);
          return;
        }
        if (event === "task-failed") {
          const code = msg?.header?.error_code || "TASK_FAILED";
          const errMsg =
            msg?.header?.error_message ||
            msg?.payload?.output?.message ||
            "CosyVoice 合成任务失败";
          finish(new Error(`CosyVoice 合成失败 (${code}): ${errMsg}`));
        }
      });

      ws.on("error", (err) => {
        finish(new Error(`CosyVoice WebSocket 连接错误: ${err.message}`));
      });

      ws.on("close", (code, reason) => {
        if (!settled) {
          finish(
            new Error(
              `CosyVoice WebSocket 提前关闭 (code=${code}${reason ? `, reason=${reason.toString()}` : ""})`,
            ),
          );
        }
      });
    });

    const audioBuffer = Buffer.concat(audioChunks);
    if (!audioBuffer.length) {
      throw new Error("CosyVoice 合成完成但未返回音频数据");
    }
    if (format === "wav") {
      fixWavHeader(audioBuffer);
    }
    const durationSeconds =
      format === "wav" ? parseWavDurationSeconds(audioBuffer) : null;

    return {
      audioBuffer,
      format,
      sampleRate,
      durationSeconds,
      byteSize: audioBuffer.length,
      taskId,
      model,
      voiceId,
    };
  }

  return {
    getConfig,
    isConfigured: () => getConfig().configured,
    createVoice,
    queryVoice,
    listVoices,
    updateVoice,
    deleteVoice,
    synthesizeSpeech,
  };
}
