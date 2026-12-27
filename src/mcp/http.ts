/**
 * Streamable HTTP endpoint for the MCP server, mounted at /mcp.
 *
 * Stateless mode: each POST is authenticated on its own with the bearer token, gets a fresh
 * server bound to that user, and is answered in the same response. Nothing is kept between
 * requests, so there is no session to hijack and the service scales horizontally.
 */
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Request, Response } from "express";
import { authenticate, bearerFrom } from "../services/users.js";
import { buildMcpServer } from "./tools.js";

const rpcError = (res: Response, status: number, code: number, message: string) => res.status(status).json({ jsonrpc: "2.0", error: { code, message }, id: null });

export async function handleMcpPost(req: Request, res: Response): Promise<void> {
  const user = await authenticate(bearerFrom(req.headers.authorization));
  if (!user) {
    res.setHeader("WWW-Authenticate", 'Bearer realm="twiggy", error="invalid_token"');
    rpcError(res, 401, -32001, "Unauthorized: send 'Authorization: Bearer <token>'. Get a token from POST /api/eval/token or by logging in.");
    return;
  }
  const server = buildMcpServer(user.id);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => {
    transport.close().catch(() => {});
    server.close().catch(() => {});
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    console.error("[mcp] request failed", e);
    if (!res.headersSent) rpcError(res, 500, -32603, "Internal server error");
  }
}

/** Stateless servers have no SSE stream to open and no session to delete. */
export function handleMcpOther(_req: Request, res: Response): void {
  res.setHeader("Allow", "POST");
  rpcError(res, 405, -32000, "Method not allowed. This MCP server is stateless: use POST.");
}
