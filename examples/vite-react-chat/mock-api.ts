import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";

const ANSWER = `## Streaming markdown

Each token is added to the text, and only the **last block** is parsed again.

1. The server sends an event stream.
2. \`textDeltas\` reads the text out of it.
3. \`<BrookMarkdown>\` renders the text so far.

- [x] tables, code and task lists
- [ ] an API key

| Part | Runs in |
| :--- | :--- |
| Parser | a Web Worker |
| Renderer | the page |

\`\`\`ts
const response = await fetch("/api/chat", { method: "POST" });
for await (const delta of textDeltas(response)) text += delta;
\`\`\`

> Replace \`mock-api.ts\` with your own endpoint.
`;

/** Answers `/api/chat` the way a chat completions endpoint does, with no model behind it. */
function chat(_req: IncomingMessage, res: ServerResponse): void {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const words = ANSWER.match(/\s*\S+|\s+$/g) ?? [];
  let next = 0;
  const timer = setInterval(() => {
    const word = words[next++];
    if (word !== undefined) {
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: word } }] })}\n\n`);
      return;
    }
    clearInterval(timer);
    res.end("data: [DONE]\n\n");
  }, 25);
  res.on("close", () => clearInterval(timer));
}

export function mockApi(): Plugin {
  return {
    name: "mock-api",
    configureServer: (server) => void server.middlewares.use("/api/chat", chat),
    configurePreviewServer: (server) => void server.middlewares.use("/api/chat", chat),
  };
}
