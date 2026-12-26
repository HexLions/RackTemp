import type { Reading, Sensor } from "./api";

export type Status = "ok" | "alarm" | "offline" | "waiting";

// Same rules as the dashboard's statusOf() (frontend/src/pages/Dashboard.tsx).
export function statusOf(sensor: Sensor, now = Date.now()): Status {
  const reading = sensor.readings?.[0];
  if (!sensor.lastSeenAt || !reading) return "waiting";
  const t = sensor.threshold;
  if (t && now - Date.parse(sensor.lastSeenAt) > t.maxOfflineMin * 60_000) return "offline";
  if (t?.enabled) {
    const outside = (value: number | null, min: number | null, max: number | null) =>
      value != null && ((max !== null && value > max) || (min !== null && value < min));
    if (outside(reading.temperature, t.minTemp, t.maxTemp)) return "alarm";
    if (outside(reading.humidity, t.minHumidity, t.maxHumidity)) return "alarm";
  }
  return "ok";
}

export function isMuted(sensor: Sensor, now = Date.now()) {
  return !!sensor.threshold?.mutedUntil && Date.parse(sensor.threshold.mutedUntil) > now;
}

// Names come from users, and the firmware label and address from any device on
// the network: without control characters they can't send commands to the
// terminal that shows them.
export function clean(value: unknown): string {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, "?");
}

export function ago(iso: string | null, now = Date.now()) {
  if (!iso) return "never";
  const sec = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (sec < 60) return `${Math.floor(sec)}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86_400) return `${Math.floor(sec / 3600)}h ago`;
  return `${Math.floor(sec / 86_400)}d ago`;
}

export const degrees = (v: number | null | undefined) => (v == null ? "-" : `${v.toFixed(1)} C`);
export const percent = (v: number | null | undefined) => (v == null ? "-" : `${v.toFixed(0)} %`);

export function range(min: number | null | undefined, max: number | null | undefined, unit: string) {
  if (min == null && max == null) return "not set";
  if (min == null) return `up to ${max} ${unit}`;
  if (max == null) return `from ${min} ${unit}`;
  return `${min} to ${max} ${unit}`;
}

export function fit(text: string, width: number) {
  const chars = [...text];
  if (chars.length <= width) return text + " ".repeat(width - chars.length);
  return width > 1 ? chars.slice(0, width - 1).join("") + "~" : chars.slice(0, width).join("");
}

export function table(header: string[], rows: string[][]): string[] {
  const all = [header, ...rows];
  const widths = header.map((_, i) => Math.max(...all.map((r) => [...r[i]].length)));
  return all.map((r) => r.map((cell, i) => fit(cell, widths[i])).join("  ").trimEnd());
}

export type Metric = "temperature" | "humidity";

export interface ChartOptions {
  metric: Metric;
  from: number;
  to: number;
  width: number;
  height: number;
  limits?: (number | null | undefined)[];
}

const AXIS = 8;

function timeLabel(time: number, span: number) {
  const d = new Date(time);
  const two = (n: number) => String(n).padStart(2, "0");
  const clock = `${two(d.getHours())}:${two(d.getMinutes())}`;
  return span > 26 * 3600_000 ? `${two(d.getDate())}/${two(d.getMonth() + 1)} ${clock}` : clock;
}

export interface Series {
  symbol: string;
  readings: Reading[];
}

export interface Cell {
  text: string;
  series: number; // -1: background
  outside: boolean; // of the limits
}

export interface Plot {
  rows: { label: string; cells: Cell[] }[];
  axis: string[];
}

// Averages the readings of each column; null where there are none.
export function columns(readings: Reading[], metric: Metric, from: number, to: number, width: number, choose = average) {
  const buckets = Array.from({ length: width }, (): number[] => []);
  for (const r of readings) {
    const value = r[metric];
    const time = Date.parse(r.createdAt);
    if (value == null || time < from || time > to) continue;
    buckets[Math.min(width - 1, Math.floor(((time - from) / (to - from)) * width))].push(value);
  }
  return buckets.map((b) => (b.length ? choose(b) : null));
}

const average = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;

// Plain ASCII, so it looks the same on any terminal. Series that come later
// cover the earlier ones; "-" is a limit. Null without any reading.
export function plot(series: Series[], options: ChartOptions): Plot | null {
  const { metric, from, to } = options;
  const width = Math.max(10, options.width - AXIS);
  const height = Math.max(3, options.height - 2);
  const values = series.map((s) => columns(s.readings, metric, from, to, width));
  const known = values.flat().filter((v) => v !== null);
  if (!known.length) return null;

  let low = Math.min(...known);
  let high = Math.max(...known);
  // At least two units, or sensor noise would fill the whole chart.
  const extra = Math.max(0, 2 - (high - low)) / 2;
  low -= extra;
  high += extra;
  const rowOf = (v: number) => Math.round(((high - v) / (high - low)) * (height - 1));
  const [min, max] = options.limits ?? [];

  const grid = Array.from({ length: height }, () => Array.from({ length: width }, (): Cell => ({ text: " ", series: -1, outside: false })));
  for (const limit of [min, max]) {
    if (limit != null && limit >= low && limit <= high) for (const cell of grid[rowOf(limit)]) cell.text = "-";
  }
  values.forEach((column, index) =>
    column.forEach((v, x) => {
      if (v !== null) grid[rowOf(v)][x] = { text: series[index].symbol, series: index, outside: (max != null && v > max) || (min != null && v < min) };
    }),
  );

  const rows = grid.map((cells, y) => {
    const labelled = y === 0 || y === height - 1 || y === Math.floor((height - 1) / 2);
    const value = high - (y / (height - 1)) * (high - low);
    return { label: `${(labelled ? value.toFixed(1) : "").padStart(AXIS - 2)} |`, cells };
  });
  const start = timeLabel(from, to - from);
  const end = timeLabel(to, to - from);
  return {
    rows,
    axis: [
      `${" ".repeat(AXIS - 1)}+${"-".repeat(width)}`,
      " ".repeat(AXIS) + start + end.padStart(Math.max(end.length + 1, width - start.length)),
    ],
  };
}

export const NO_READINGS = "No readings in this period.";

export function chart(readings: Reading[], options: ChartOptions): string[] {
  const result = plot([{ symbol: "*", readings }], options);
  if (!result) return [NO_READINGS];
  return [...result.rows.map((r) => (r.label + r.cells.map((c) => c.text).join("")).trimEnd()), ...result.axis];
}
