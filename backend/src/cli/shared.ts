import type { Threshold } from "./api";
import { clean } from "./format";

// The command was typed wrong: the message is followed by a hint to the help.
export class UsageError extends Error {}

export function number(text: string, name: string) {
  const value = Number(text.replace(",", "."));
  if (!text.trim() || !Number.isFinite(value)) throw new UsageError(`${name}: "${clean(text)}" is not a number`);
  return value;
}

export function print(lines: string[]) {
  console.log(lines.join("\n"));
}

// The other way round every reading would be an alarm.
export function checkLimits(t: Partial<Threshold>) {
  const wrong = (min?: number | null, max?: number | null) => min != null && max != null && min >= max;
  if (wrong(t.minTemp, t.maxTemp) || wrong(t.minHumidity, t.maxHumidity)) throw new UsageError("the lower limit must be below the upper one");
}
