import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";

export async function runStdioMcp(opts = {}, dataDir) {
  let config = { port: 4318 };
  try {
    config = JSON.parse(
      await fs.readFile(path.join(dataDir, "config.json"), "utf8"),
    );
  } catch {}
  const url =
    opts.url ||
    process.env.OMNIPOST_MCP_URL ||
    `http://127.0.0.1:${opts.port || config.port || 4318}/mcp`;
  const token = process.env.OMNIPOST_TOKEN || config.token || "";
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });
  let chain = Promise.resolve();
  const sendLine = (obj) => {
    process.stdout.write(JSON.stringify(obj) + "\n");
  };
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    chain = chain.then(async () => {
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        sendLine({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        });
        return;
      }
      try {
        const headers = {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        };
        if (token) headers.Authorization = "Bearer " + token;
        const response = await fetch(url, {
          method: "POST",
          headers,
          body: JSON.stringify(parsed),
        });
        if (response.status === 202 || response.status === 204) return;
        const text = await response.text();
        if (!text) return;
        let value;
        try {
          value = JSON.parse(text);
        } catch {
          value = {
            jsonrpc: "2.0",
            id: parsed?.id ?? null,
            error: {
              code: -32603,
              message: `Unexpected MCP response (${response.status})`,
            },
          };
        }
        sendLine(value);
      } catch (error) {
        if (parsed?.id !== undefined) {
          sendLine({
            jsonrpc: "2.0",
            id: parsed.id,
            error: {
              code: -32000,
              message: `无法连接本地 Omnipost 服务 (${url})：${error.message}`,
            },
          });
        }
      }
    });
  }
  await chain;
}
