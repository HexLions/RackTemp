import { Status, fit } from "./format";

export type Style = "bold" | "dim" | "reverse" | "alarm" | "ok" | "offline" | "trace" | "series0" | "series1" | "series2" | "series3" | "series4";

// The 16 basic colours, so the terminal's own theme decides how they look. No
// yellow and no bright ones: they disappear on a light background.
const CODES: Record<Style, string> = {
  bold: "1",
  dim: "2",
  reverse: "7",
  alarm: "1;31",
  ok: "32",
  offline: "35",
  trace: "36",
  series0: "1;34",
  series1: "36",
  series2: "32",
  series3: "35",
  series4: "1",
};
const WITHOUT_COLOR: Style[] = ["bold", "reverse"];

export const SERIES_STYLES: Style[] = ["series0", "series1", "series2", "series3", "series4"];
export const STATUS_STYLE: Record<Status, Style> = { ok: "ok", alarm: "alarm", offline: "offline", waiting: "dim" };

export interface Span {
  text: string;
  style?: Style;
}
export type Line = Span[];

export const plain = (line: Line) => line.map((s) => s.text).join("");
export const line = (text: string, style?: Style): Line => [{ text, style }];

// Exactly `width` characters, whatever is in the line.
export function fitLine(spans: Line, width: number): Line {
  const result: Line = [];
  let left = width;
  for (const span of spans) {
    const length = [...span.text].length;
    if (length > left) {
      result.push({ ...span, text: fit(span.text, left) });
      return result;
    }
    result.push(span);
    left -= length;
  }
  if (left > 0) result.push({ text: " ".repeat(left) });
  return result;
}

// One character at a time in, runs of the same style out.
export function joinCells(cells: Span[]): Line {
  const result: Line = [];
  for (const cell of cells) {
    const last = result.at(-1);
    if (last && last.style === cell.style) last.text += cell.text;
    else result.push({ ...cell });
  }
  return result;
}

export function paint(spans: Line, color: boolean): string {
  return spans
    .map(({ text, style }) => (style && (color || WITHOUT_COLOR.includes(style)) ? `\x1b[${CODES[style]}m${text}\x1b[0m` : text))
    .join("");
}
