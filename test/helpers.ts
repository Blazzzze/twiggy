import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { bootstrap } from "../src/bootstrap.js";
import { closeDb } from "../src/db/index.js";
import { createApp } from "../src/http/app.js";

export interface Ctx {
  base: string;
  server: Server;
}

export async function startTestServer(): Promise<Ctx> {
  await bootstrap();
  const server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

export async function stopTestServer(ctx: Ctx) {
  await new Promise((r) => ctx.server.close(r));
  await closeDb();
}

export async function api(ctx: Ctx, method: string, path: string, body?: unknown, token?: string) {
  const res = await fetch(ctx.base + path, {
    method,
    headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, json, text, headers: res.headers };
}

export async function evalToken(ctx: Ctx, profile: Record<string, unknown>): Promise<string> {
  const r = await api(ctx, "POST", "/api/eval/token", profile);
  if (r.status !== 200) throw new Error(`eval token failed: ${r.text}`);
  return r.json.token;
}

/** A real MCP client over Streamable HTTP, exactly what an external assistant would use. */
export async function mcp(ctx: Ctx, token: string) {
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(ctx.base + "/mcp"), { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
  await client.connect(transport);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res: any = await client.callTool({ name, arguments: args });
    const text = (res.content ?? []).map((c: any) => c.text ?? "").join("");
    let data: any = res.structuredContent;
    if (!data) {
      try {
        data = JSON.parse(text || "{}");
      } catch {
        // Schema validation errors raised by the SDK itself are plain text.
        data = { error: { code: "INVALID_ARGUMENTS", message: text } };
      }
    }
    return { ok: !res.isError, data, code: data?.error?.code as string | undefined, text };
  };
  return { client, call, close: () => client.close() };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
