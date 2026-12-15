import { randomUUID } from "node:crypto";

// Wire fixture for the offline protocol tests. This file is never imported by
// the live benchmark, and no inference usage is synthesized.
export function sendChatCompletion(res, request, reply) {
  const tool = typeof reply !== "string";
  const message = tool
    ? {
        role: "assistant",
        tool_calls: [
          {
            index: 0,
            id: "call_" + randomUUID(),
            type: "function",
            function: {
              name: reply.name,
              arguments: JSON.stringify(reply.args),
            },
          },
        ],
      }
    : { role: "assistant", content: reply };
  const meta = {
    id: "chatcmpl-" + randomUUID(),
    model: request.model,
    created: Math.floor(Date.now() / 1000),
  };
  const finish_reason = tool ? "tool_calls" : "stop";
  if (request.stream === false) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        ...meta,
        object: "chat.completion",
        choices: [{ index: 0, message, finish_reason }],
      }),
    );
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const [delta, reason] of [
    [message, null],
    [{}, finish_reason],
  ]) {
    const chunk = {
      ...meta,
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta, finish_reason: reason }],
    };
    res.write("data: " + JSON.stringify(chunk) + "\n\n");
  }
  res.end("data: [DONE]\n\n");
}
