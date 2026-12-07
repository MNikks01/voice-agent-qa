"use client";

import { useActionState, useEffect, useState } from "react";
import { LANGUAGES } from "@/lib/languages";
import { createAgent, startRun, type FormState } from "./actions";

export const input = "rounded-md border border-zinc-300 bg-transparent px-2 py-1 text-sm dark:border-zinc-700";
export const button = "rounded-md bg-zinc-900 px-4 py-2 text-sm text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900";
const initial: FormState = { error: null, created: 0 };

export function Alert({ children }: { children: string | null }) {
  return children ? (
    <p role="alert" className="text-sm text-red-700 dark:text-red-400">
      {children}
    </p>
  ) : null;
}

export function AgentForm() {
  const [state, action, pending] = useActionState(createAgent, initial);
  // Controlled, so a failed submit keeps what was typed (React resets uncontrolled fields after a form action).
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (state.created) {
      setName("");
      setUrl("");
    }
  }, [state.created]);
  return (
    <form action={action} aria-label="New agent" className="space-y-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <h2 className="text-lg font-semibold">New agent</h2>
      <div className="flex flex-wrap gap-3">
        <label className="flex flex-col gap-1 text-sm">
          Name
          <input name="name" className={input} required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="flex grow flex-col gap-1 text-sm">
          Turn endpoint URL
          <input
            name="url"
            className={input}
            required
            placeholder="https://bot.example.com/qa/turn"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Mode
          <select name="mode" className={input} defaultValue="text">
            <option value="text">Text</option>
            <option value="audio">Audio (Sarvam TTS/STT)</option>
          </select>
        </label>
      </div>
      <Alert>{state.error}</Alert>
      {state.secret && (
        <p className="rounded-md bg-amber-50 p-3 text-sm dark:bg-amber-950">
          Signing secret, shown once: <code className="break-all font-mono">{state.secret}</code>. Verify the <code>x-vqa-signature</code>{" "}
          header with it.
        </p>
      )}
      <button type="submit" disabled={pending} className={button}>
        {pending ? "Saving…" : "Create agent"}
      </button>
    </form>
  );
}

export function RunForm({
  agents,
  runs,
}: {
  agents: { id: number; name: string }[];
  runs: { id: number; label: string; agentName: string }[];
}) {
  const [state, action, pending] = useActionState(startRun, initial);
  return (
    <form action={action} aria-label="Start a run" className="space-y-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <h2 className="text-lg font-semibold">Start a regression run</h2>
      <div className="flex flex-wrap gap-3">
        <label className="flex flex-col gap-1 text-sm">
          Agent
          <select name="agentId" className={input} required>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Label
          <input name="label" className={input} maxLength={200} placeholder="v2 or a git SHA" />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Language
          <select name="language" className={input} defaultValue="">
            <option value="">All scenarios</option>
            {LANGUAGES.map((l) => (
              <option key={l}>{l}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Baseline run
          <select name="baselineRunId" className={input} defaultValue="0">
            <option value="0">None</option>
            {runs.map((r) => (
              <option key={r.id} value={r.id}>
                #{r.id} {r.agentName} {r.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <Alert>{state.error}</Alert>
      <button type="submit" disabled={pending || !agents.length} className={button}>
        {pending ? "Starting…" : "Start run"}
      </button>
    </form>
  );
}
