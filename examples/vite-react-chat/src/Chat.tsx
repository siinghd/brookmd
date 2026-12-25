import { useEffect, useRef, useState, type FormEvent } from "react";
import { chatDefaults, createUrlPolicy } from "brookmd/client";
import { BrookMarkdown } from "brookmd/react";
import { textDeltas } from "brookmd/stream";

interface Message {
  id: number;
  role: "user" | "assistant";
  text: string;
  streaming: boolean;
}

// Outside the component: a new function on every render would render every block again.
const urlTransform = createUrlPolicy(); // images from this origin only

export function Chat() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [dark, setDark] = useState(false);
  const request = useRef<AbortController | null>(null);
  const nextId = useRef(0);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);

  const busy = messages.some((m) => m.streaming);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const prompt = String(new FormData(form).get("prompt") ?? "").trim();
    if (!prompt || busy) return;
    form.reset();

    const id = nextId.current;
    nextId.current += 2;
    setMessages((all) => [
      ...all,
      { id, role: "user", text: prompt, streaming: false },
      { id: id + 1, role: "assistant", text: "", streaming: true },
    ]);
    const update = (change: (m: Message) => Message) =>
      setMessages((all) => all.map((m) => (m.id === id + 1 ? change(m) : m)));

    const { signal } = (request.current = new AbortController());
    try {
      const response = await fetch("/api/chat", { method: "POST", body: JSON.stringify({ prompt }), signal });
      for await (const delta of textDeltas(response, { signal })) {
        update((m) => ({ ...m, text: m.text + delta }));
      }
    } catch (error) {
      if (!signal.aborted) update((m) => ({ ...m, text: `${m.text}\n\n**Request failed.** ${String(error)}` }));
    } finally {
      update((m) => ({ ...m, streaming: false })); // closes the last block
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-4 bg-white p-4 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <button type="button" className="self-end text-sm underline" onClick={() => setDark(!dark)}>
        {dark ? "Light" : "Dark"} mode
      </button>

      <div className="flex flex-1 flex-col gap-4">
        {messages.map((m) =>
          m.role === "user" ? (
            <p key={m.id} className="self-end rounded-lg bg-slate-200 px-3 py-2 dark:bg-slate-800">
              {m.text}
            </p>
          ) : (
            <BrookMarkdown
              key={m.id}
              content={m.text}
              streaming={m.streaming}
              config={chatDefaults}
              urlTransform={urlTransform}
              className="brook-caret"
            />
          ),
        )}
      </div>

      <form onSubmit={send} className="flex gap-2">
        <input name="prompt" aria-label="Message" placeholder="Ask anything" className="flex-1 rounded border px-3 py-2" />
        {busy ? (
          <button type="button" className="rounded border px-3" onClick={() => request.current?.abort()}>
            Stop
          </button>
        ) : (
          <button className="rounded border px-3">Send</button>
        )}
      </form>
    </main>
  );
}
