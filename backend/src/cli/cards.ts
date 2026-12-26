import type { Reading, Sensor } from "./api";
import { Metric, Status, ago, clean, columns, degrees, fit, isMuted, percent, statusOf } from "./format";
import { Line, STATUS_STYLE, Span, Style, fitLine, joinCells, line } from "./style";

const MIN_WIDTH = 26;
const DAY = 24 * 3600_000;

// Each status has its own border, word and marker, so it can be told without
// colours too.
const BORDERS: Record<Status, { corner: string; across: string; side: string }> = {
  ok: { corner: "+", across: "-", side: "|" },
  alarm: { corner: "#", across: "=", side: "#" },
  offline: { corner: "+", across: "~", side: ":" },
  waiting: { corner: "+", across: ".", side: "." },
};
const MARKERS: Record<Status, string> = { ok: "O", alarm: "!", offline: "?", waiting: "." };

export function limitsOf(sensor: Sensor, metric: Metric): [number | null, number | null] {
  const t = sensor.threshold;
  return metric === "temperature" ? [t?.minTemp ?? null, t?.maxTemp ?? null] : [t?.minHumidity ?? null, t?.maxHumidity ?? null];
}

const statusWord = (sensor: Sensor, status: Status, now: number) => status.toUpperCase() + (isMuted(sensor, now) ? " muted" : "");

export interface CardLayout {
  compact: boolean;
  perRow: number;
  width: number;
  traceRows: number;
  height: number;
  visibleRows: number;
}

export function cardLayout(count: number, cols: number, room: number): CardLayout {
  const most = Math.max(1, Math.floor((cols + 1) / (MIN_WIDTH + 1)));
  const smallest = 5 + 2;
  // One narrow column, or not even one card high: two lines for each sensor.
  if (room < smallest || cols < MIN_WIDTH || (most === 1 && count > Math.floor(room / smallest)))
    return { compact: true, perRow: 1, width: cols, traceRows: 0, height: 2, visibleRows: Math.max(1, Math.floor(room / 2)) };
  // Balanced rows: six sensors make 3 + 3, not 5 + 1.
  const rows = Math.max(1, Math.ceil(count / Math.min(most, Math.max(1, count))));
  const perRow = Math.max(1, Math.ceil(count / rows));
  const traceRows = Math.max(2, Math.min(4, Math.floor(room / rows) - 5));
  const height = 5 + traceRows;
  // A lone sensor doesn't need the whole width of a big screen.
  const width = Math.min(60, Math.floor((cols + 1) / perRow) - 1);
  return { compact: false, perRow, width, traceRows, height, visibleRows: Math.max(1, Math.floor(room / height)) };
}

// The sensors on screen: whole rows, with the selected one among them.
export function visibleCards(sensors: Sensor[], selected: number, layout: CardLayout) {
  const rows = Math.ceil(sensors.length / layout.perRow);
  const row = Math.floor(Math.max(0, selected) / layout.perRow);
  const first = Math.max(0, Math.min(row - Math.floor(layout.visibleRows / 2), rows - layout.visibleRows));
  const start = first * layout.perRow;
  return { start, shown: sensors.slice(start, start + layout.visibleRows * layout.perRow) };
}

// "18 <<<|....O....|>>> 28": where the value is between the limits, and how
// far outside them.
export function gauge(value: number, min: number | null, max: number | null, status: Status, width: number): Line {
  const left = min === null ? "" : `${min} `;
  const right = max === null ? "" : ` ${max}`;
  const size = Math.max(5, width - left.length - right.length);
  const margin = min !== null && max !== null ? Math.max(1, (max - min) / 4) : 2;
  const low = min === null ? Math.min(value, max!) - 4 : min - margin;
  const high = max === null ? Math.max(value, min!) + 4 : max + margin;
  const at = (v: number) => Math.max(0, Math.min(size - 1, Math.round(((v - low) / (high - low)) * (size - 1))));
  const cells = Array.from({ length: size }, (_, x): Span => {
    if (min !== null && x < at(min)) return { text: "<", style: "dim" };
    if (max !== null && x > at(max)) return { text: ">", style: "dim" };
    if ((min !== null && x === at(min)) || (max !== null && x === at(max))) return { text: "|", style: "dim" };
    return { text: ".", style: "dim" };
  });
  cells[at(value)] = { text: MARKERS[status], style: status === "ok" ? "bold" : STATUS_STYLE[status] };
  return [{ text: left }, ...joinCells(cells), { text: right }];
}

// The last day in a few rows, three heights for each: _ - '
export function sparkline(readings: Reading[], metric: Metric, min: number | null, max: number | null, width: number, rows: number, now: number): Line[] {
  const isOutside = (v: number) => (max !== null && v > max) || (min !== null && v < min);
  // A short peak outside the limits must not vanish in the average.
  const values = columns(readings, metric, now - DAY, now, width, (bucket) => {
    const outside = bucket.filter(isOutside);
    if (outside.length) return max !== null && outside.some((v) => v > max) ? Math.max(...outside) : Math.min(...outside);
    return bucket.reduce((a, b) => a + b, 0) / bucket.length;
  });
  const known = values.filter((v) => v !== null);
  const cells = Array.from({ length: rows }, () => Array.from({ length: width }, (): Span => ({ text: " " })));
  if (known.length) {
    const all = [...known, ...[min, max].filter((v) => v !== null)];
    let low = Math.min(...all);
    let high = Math.max(...all);
    const extra = Math.max(0, 2 - (high - low)) / 2;
    low -= extra;
    high += extra;
    const levels = rows * 3;
    const place = (v: number) => {
      const level = Math.min(levels - 1, Math.floor(((v - low) / (high - low)) * levels));
      return { row: rows - 1 - Math.floor(level / 3), text: "_-'"[level % 3] };
    };
    for (const limit of [min, max]) {
      if (limit !== null) cells[place(limit).row] = cells[place(limit).row].map(() => ({ text: ".", style: "dim" }));
    }
    values.forEach((v, x) => {
      if (v === null) return;
      const { row, text } = place(v);
      cells[row][x] = { text, style: isOutside(v) ? "alarm" : "trace" };
    });
  }
  return cells.map(joinCells);
}

function valueLine(sensor: Sensor, metric: Metric, readings: Reading[], width: number, status: Status, now: number): Line {
  const reading = sensor.readings?.[0];
  const value = reading?.[metric];
  const [min, max] = limitsOf(sensor, metric);
  if (value == null) return line("");
  if (min !== null || max !== null) return gauge(value, min, max, status, width);
  const day = readings.filter((r) => now - Date.parse(r.createdAt) <= DAY).map((r) => r[metric]).filter((v) => v !== null);
  if (!day.length) return line("no limits", "dim");
  const low = day.reduce((a, b) => Math.min(a, b));
  const high = day.reduce((a, b) => Math.max(a, b));
  const span = `24h ${low.toFixed(1)}..${high.toFixed(1)}`;
  return line(span.length + 11 <= width ? `${span}, no limits` : span, "dim");
}

function numbers(sensor: Sensor, metric: Metric, status: Status, width: number): Line {
  const r = sensor.readings?.[0];
  const style: Style = status === "ok" ? "bold" : STATUS_STYLE[status];
  const temperature = { text: degrees(r?.temperature), style: metric === "temperature" ? style : undefined };
  const humidity = { text: percent(r?.humidity), style: metric === "humidity" ? style : undefined };
  const signal = r?.rssi == null ? "" : `  ${r.rssi} dBm`;
  const used = temperature.text.length + 2 + humidity.text.length;
  return [temperature, { text: "  " }, humidity, { text: used + signal.length <= width ? signal : "", style: "dim" }];
}

export function card(sensor: Sensor, readings: Reading[], metric: Metric, layout: CardLayout, selected: boolean, now: number): Line[] {
  const { width, traceRows } = layout;
  const inner = width - 4;
  const status = statusOf(sensor, now);
  const { corner, across, side } = BORDERS[status];
  const style = status === "ok" ? undefined : STATUS_STYLE[status];

  const word = statusWord(sensor, status, now);
  const name = fit(clean(sensor.name), Math.min([...clean(sensor.name)].length, Math.max(1, width - word.length - 8)));
  const filler = across.repeat(Math.max(1, width - [...name].length - word.length - 7));
  const top: Line = selected
    ? line(`${corner}> ${name} ${filler} ${word} ${corner}`, "reverse")
    : [{ text: `${corner}${across} `, style }, { text: name, style: "bold" }, { text: ` ${filler} `, style }, { text: word, style: STATUS_STYLE[status] }, { text: ` ${corner}`, style }];

  const seen = ago(sensor.lastSeenAt, now);
  const place = fit(clean(sensor.location) || "-", Math.max(1, inner - seen.length - 1));
  const body: Line[] =
    status === "waiting"
      ? [line("no readings yet", "dim"), ...Array.from({ length: traceRows + 1 }, () => line(""))]
      : [
          numbers(sensor, metric, status, inner),
          valueLine(sensor, metric, readings, inner, status, now),
          ...sparkline(readings, metric, ...limitsOf(sensor, metric), inner, traceRows, now),
        ];
  const lines: Line[] = [
    top,
    ...[...body, line(`${place} ${seen}`, "dim")].map((l): Line => [{ text: `${side} `, style }, ...fitLine(l, inner), { text: ` ${side}`, style }]),
    line(`${corner}${across.repeat(width - 2)}${corner}`, style),
  ];
  return lines.map((l) => fitLine(l, width));
}

function compact(sensor: Sensor, readings: Reading[], metric: Metric, width: number, selected: boolean, now: number): Line[] {
  const status = statusOf(sensor, now);
  const word = statusWord(sensor, status, now);
  const mark = status === "ok" || status === "waiting" ? " " : MARKERS[status];
  const name = fit(clean(sensor.name), Math.max(1, width - word.length - 3));
  const values = `  ${degrees(sensor.readings?.[0]?.temperature)} ${percent(sensor.readings?.[0]?.humidity)}  `;
  const lines: Line[] = [
    selected ? line(`>${mark}${name} ${word}`, "reverse") : [{ text: ` ${mark}`, style: STATUS_STYLE[status] }, { text: name, style: "bold" }, { text: " " }, { text: word, style: STATUS_STYLE[status] }],
    status === "waiting" ? line("  no readings yet", "dim") : [{ text: values }, ...valueLine(sensor, metric, readings, Math.max(5, width - values.length), status, now)],
  ];
  return lines.map((l) => fitLine(l, width));
}

export function cardLines(sensors: Sensor[], selected: number, history: (id: string) => Reading[], metric: Metric, cols: number, room: number, now: number): Line[] {
  const layout = cardLayout(sensors.length, cols, room);
  const { start, shown } = visibleCards(sensors, selected, layout);
  const lines: Line[] = [];
  for (let i = 0; i < shown.length; i += layout.perRow) {
    const row = shown.slice(i, i + layout.perRow).map((s, x): Line[] => {
      const isSelected = start + i + x === selected;
      return layout.compact ? compact(s, history(s.id), metric, cols, isSelected, now) : card(s, history(s.id), metric, layout, isSelected, now);
    });
    for (let y = 0; y < layout.height; y++) lines.push(row.flatMap((c, x): Line => (x ? [{ text: " " }, ...c[y]] : c[y])));
  }
  return lines;
}
