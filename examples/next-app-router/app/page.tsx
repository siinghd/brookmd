import { chatDefaults, initBrook } from "brookmd/server";
import { BrookMarkdownStatic } from "brookmd/server/react";
import { Answer } from "./answer";
import { Chat } from "./chat";
import { loadHistory } from "./history";

export default async function Page() {
  await initBrook(); // loads the parser once per server process
  const history = await loadHistory();

  return (
    <main>
      {history.map((m) => (
        // The server sends the finished HTML. The browser swaps in the live renderer,
        // which adds the Copy buttons.
        <Answer key={m.id} text={m.text} fallback={<BrookMarkdownStatic content={m.text} config={chatDefaults} />} />
      ))}
      <Chat />
    </main>
  );
}
