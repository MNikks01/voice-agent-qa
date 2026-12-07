export const pct = (n: number | null) => (n === null ? "—" : `${Math.round(n * 100)}%`);
export const when = (iso: string) => iso.slice(0, 16).replace("T", " ");
export const ms = (n: number | null) => (n === null ? "—" : `${n.toLocaleString("en-US")} ms`);
/** WER to one decimal place of a percent, e.g. 4.8%. */
export const werPct = (n: number | null) => (n === null ? "—" : `${(n * 100).toFixed(1)}%`);
/** A signed delta for the diff view, e.g. +120 ms or −1.5%. */
export function signed(n: number | null, unit: "ms" | "pct"): string {
  if (n === null) return "—";
  const v = unit === "ms" ? `${Math.abs(Math.round(n))} ms` : `${(Math.abs(n) * 100).toFixed(1)}%`;
  return n > 0 ? `+${v}` : n < 0 ? `−${v}` : `±${v}`;
}

/** Splits a textarea into trimmed, non-empty lines (phrases in the scenario builder). */
export const lines = (s: string) =>
  s
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
