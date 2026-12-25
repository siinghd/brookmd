const ANSWER = `## Live answer

This one was **streamed** from \`/api/chat\`.

| Message | Rendered by |
| :--- | :--- |
| saved | the server, then the browser |
| live | the browser |

\`\`\`ts
const response = await fetch("/api/chat", { method: "POST" });
\`\`\`
`;

/** Answers the way a chat completions endpoint does, with no model behind it. */
export function POST(): Response {
  const encoder = new TextEncoder();
  const words = ANSWER.match(/\s*\S+|\s+$/g) ?? [];
  let next = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const word = words[next++];
      if (word === undefined) {
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: word } }] })}\n\n`));
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
}
