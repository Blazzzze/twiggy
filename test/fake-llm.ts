/** A scripted OpenAI-compatible server, so the agent loop can be tested without a real model or key. */
import http from "node:http";
import type { AddressInfo } from "node:net";

export type Step = (body: any) => { content?: string; tool_calls?: Array<{ name: string; args: Record<string, unknown> }> };

export async function startFakeLlm() {
  const queue: Step[] = [];
  const requests: any[] = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw);
      requests.push(body);
      const step = queue.shift();
      const out = step ? step(body) : { content: "(script ran out)" };
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const send = (delta: unknown, extra: Record<string, unknown> = {}) => res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta }], ...extra })}\n\n`);
      // Stream text in two pieces and tool arguments in two pieces, like real providers do.
      if (out.content) {
        const mid = Math.ceil(out.content.length / 2);
        send({ role: "assistant", content: out.content.slice(0, mid) });
        send({ content: out.content.slice(mid) });
      }
      (out.tool_calls ?? []).forEach((tc, index) => {
        const args = JSON.stringify(tc.args);
        send({ tool_calls: [{ index, id: `call_${requests.length}_${index}`, type: "function", function: { name: tc.name, arguments: args.slice(0, 3) } }] });
        send({ tool_calls: [{ index, function: { arguments: args.slice(3) } }] });
      });
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });
  server.listen(0);
  await new Promise((r) => server.once("listening", r));
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    script: (...steps: Step[]) => queue.push(...steps),
    requests,
    pending: () => queue.length,
    close: () => new Promise((r) => server.close(r)),
  };
}

/** Last tool result the model was shown, parsed. */
export function lastToolResult(body: any): any {
  const msgs = body.messages.filter((m: any) => m.role === "tool");
  return JSON.parse(msgs[msgs.length - 1].content);
}
