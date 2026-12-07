"use client";

import { useActionState, useEffect, useState } from "react";
import { lines } from "@/lib/format";
import { LANGUAGES } from "@/lib/languages";
import { createScenario, type FormState } from "../actions";
import { Alert, button, input } from "../forms";

type Row = { say: string; expectAny: string; expectNone: string };
const blank = (): Row => ({ say: "", expectAny: "", expectNone: "" });

/** Builds a scripted caller turn by turn; the API validates it and its field errors show on the form. */
export function ScenarioBuilder() {
  const [state, action, pending] = useActionState<FormState, FormData>(createScenario, { error: null, created: 0 });
  const [name, setName] = useState("");
  const [language, setLanguage] = useState<string>("hi-IN");
  const [persona, setPersona] = useState("");
  const [goal, setGoal] = useState("");
  const [budget, setBudget] = useState(2_500);
  const [rows, setRows] = useState<Row[]>([blank()]);
  const update = (i: number, patch: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  useEffect(() => {
    if (state.created) {
      setName("");
      setGoal("");
      setPersona("");
      setRows([blank()]);
    }
  }, [state.created]);

  const scenario = {
    name,
    language,
    persona,
    goal,
    maxLatencyMs: budget,
    turns: rows.map((r) => ({ say: r.say, expectAny: lines(r.expectAny), expectNone: lines(r.expectNone) })),
  };

  return (
    <form action={action} aria-label="New scenario" className="space-y-4 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <h2 className="text-lg font-semibold">New scenario</h2>
      <div className="flex flex-wrap gap-4">
        <label className="flex flex-col gap-1 text-sm">
          Name
          <input className={input} value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Language
          <select className={input} value={language} onChange={(e) => setLanguage(e.target.value)}>
            {LANGUAGES.map((l) => (
              <option key={l}>{l}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Latency budget (ms per turn)
          <input className={input} type="number" min={50} max={60_000} value={budget} onChange={(e) => setBudget(Number(e.target.value))} />
        </label>
      </div>
      <label className="flex flex-col gap-1 text-sm">
        Persona
        <input
          className={input}
          value={persona}
          onChange={(e) => setPersona(e.target.value)}
          placeholder="Elderly caller from Madurai, speaks slowly"
        />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Goal (checked by the LLM judge; leave empty for rule checks only)
        <input
          className={input}
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          placeholder="The agent blocks the card and confirms it"
        />
      </label>
      <fieldset className="space-y-3">
        <legend className="text-sm font-medium">Caller turns</legend>
        {rows.map((r, i) => (
          <div key={i} className="grid gap-2 rounded-md bg-zinc-50 p-3 sm:grid-cols-[2fr_1fr_1fr_auto] dark:bg-zinc-900">
            <textarea
              className={input}
              rows={2}
              aria-label={`Turn ${i + 1} caller says`}
              placeholder="मेरा कार्ड ब्लॉक कर दीजिए"
              value={r.say}
              onChange={(e) => update(i, { say: e.target.value })}
            />
            <textarea
              className={input}
              rows={2}
              aria-label={`Turn ${i + 1} reply must include one of`}
              placeholder={"Reply includes one of\n(one per line)"}
              value={r.expectAny}
              onChange={(e) => update(i, { expectAny: e.target.value })}
            />
            <textarea
              className={input}
              rows={2}
              aria-label={`Turn ${i + 1} reply must not include`}
              placeholder={"Reply must not include\n(one per line)"}
              value={r.expectNone}
              onChange={(e) => update(i, { expectNone: e.target.value })}
            />
            <button type="button" className="text-sm text-zinc-500 hover:underline" onClick={() => setRows(rows.filter((_, j) => j !== i))}>
              Remove
            </button>
          </div>
        ))}
        <button type="button" className="text-sm underline" onClick={() => setRows([...rows, blank()])}>
          Add turn
        </button>
      </fieldset>
      <input type="hidden" name="scenario" value={JSON.stringify(scenario)} />
      <Alert>{state.error}</Alert>
      <button type="submit" disabled={pending} className={button}>
        {pending ? "Saving…" : "Create scenario"}
      </button>
    </form>
  );
}
