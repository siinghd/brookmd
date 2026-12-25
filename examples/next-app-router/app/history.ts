/** Stands in for a database of finished messages. */
export async function loadHistory(): Promise<{ id: string; text: string }[]> {
  return [
    {
      id: "m1",
      text: `## Saved answer

This came from the server as **HTML**, so it is readable before any script runs.

- one
- two

\`\`\`ts
const answer: number = 42;
\`\`\`
`,
    },
  ];
}
