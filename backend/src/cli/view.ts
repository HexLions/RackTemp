import type { Device, Reading, Sensor } from "./api";
import { cardLayout, cardLines, limitsOf, visibleCards } from "./cards";
import { Metric, NO_READINGS, Plot, Series, ago, clean, degrees, fit, isMuted, percent, plot, range, statusOf } from "./format";
import { Line, SERIES_STYLES, STATUS_STYLE, Style, fitLine, joinCells, line } from "./style";

export type Layout = "cards" | "table" | "compare";
export const LAYOUTS: Layout[] = ["cards", "table", "compare"];
export const MAX_SERIES = 8;
const LEGEND_WIDTH = 26;

export interface State {
  isAdmin: boolean;
  view: "main" | "detail" | "devices" | "help";
  layout: Layout;
  sensors: Sensor[];
  devices: Device[];
  byName: boolean;
  // By id, so the selection stays on the same sensor when the list changes.
  sensorId: string | null;
  deviceIndex: number;
  // Readings by historyKey(), filled as they are needed.
  history: Map<string, Reading[]>;
  // null: the first ones, those that need attention included.
  compared: string[] | null;
  hours: number;
  metric: Metric;
  input: { label: string; value: string } | null;
  message: string;
  problem: string;
  updatedAt: number | null;
}

export const initialState = (): State => ({
  isAdmin: true,
  view: "main",
  layout: "cards",
  sensors: [],
  devices: [],
  byName: false,
  sensorId: null,
  deviceIndex: 0,
  history: new Map(),
  compared: null,
  hours: 24,
  metric: "temperature",
  input: null,
  message: "",
  problem: "",
  updatedAt: null,
});

export const historyKey = (id: string, hours: number) => `${hours}:${id}`;
export const selectedSensor = (state: State) => state.sensors.find((s) => s.id === state.sensorId);

// Header, message and keys take three lines, and an empty one except for the cards.
export const roomFor = (state: State, rows: number) => Math.max(1, rows - (state.view === "main" && state.layout === "cards" ? 3 : 4));

const RANK = { alarm: 0, offline: 2, ok: 4, waiting: 6 };

// What needs attention first, or it could be off the screen.
export function ordered(state: State, now = Date.now()): Sensor[] {
  const rank = (s: Sensor) => (state.byName ? 0 : RANK[statusOf(s, now)] + (isMuted(s, now) ? 1 : 0));
  return [...state.sensors].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, "en", { numeric: true }) || a.id.localeCompare(b.id));
}

export function comparedIds(state: State, now = Date.now()): string[] {
  if (state.compared) return state.compared.filter((id) => state.sensors.some((s) => s.id === id));
  return ordered(state, now).filter((s) => statusOf(s, now) !== "waiting").slice(0, MAX_SERIES).map((s) => s.id);
}

// The readings the current screen needs, as [sensor, hours].
export function wantedHistory(state: State, cols: number, rows: number, now = Date.now()): [string, number][] {
  if (state.view === "detail") return state.sensorId ? [[state.sensorId, state.hours]] : [];
  if (state.view !== "main") return [];
  if (state.layout === "compare") return comparedIds(state, now).map((id) => [id, state.hours]);
  if (state.layout === "table") return [];
  const sensors = ordered(state, now);
  const layout = cardLayout(sensors.length, cols, roomFor(state, rows));
  const { shown } = visibleCards(sensors, sensors.findIndex((s) => s.id === state.sensorId), layout);
  return shown.filter((s) => statusOf(s, now) !== "waiting").map((s) => [s.id, 24]);
}

// How many sensors an arrow key moves by.
export function step(state: State, key: string, cols: number, rows: number): number {
  const perRow =
    state.layout === "cards" ? cardLayout(state.sensors.length, cols, roomFor(state, rows)).perRow
    : state.layout === "compare" ? legendColumns(cols)
    : 1;
  return ({ up: -perRow, down: perRow, left: -1, right: 1, k: -1, j: 1 } as Record<string, number>)[key] ?? 0;
}

const HELP_LINES = [
  "All the sensors",
  "  v, or 1 2 3   cards, table, comparison",
  "  arrows        choose a sensor; enter opens it",
  "  t             temperature or humidity",
  "  o             order: what needs attention first, or by name",
  "  a, d          add a sensor; sensors found on the network",
  "  space, + -    in the comparison: show or hide the chosen one, period",
  "One sensor",
  "  t, + -        temperature or humidity; longer or shorter period",
  "  l             change the temperature limits",
  "  m             mute the alerts for one hour, or unmute",
  "  n, r          rename; restart the sensor",
  "",
  "Borders: --- ok, === alarm, ~~~ offline, ... no readings yet",
  "In a card: < > outside the limits, O the value now, below the last 24 hours",
  "",
  "esc goes back, q quits. For everything else: racktemp help",
];

const period = (hours: number) => (hours < 48 ? `${hours} h` : `${hours / 24} days`);

// The part of a long list that keeps the selected row visible.
function visible<T>(items: T[], selected: number, room: number) {
  const start = Math.max(0, Math.min(selected - Math.floor(room / 2), items.length - room));
  return items.slice(start, start + room).map((item, i) => ({ item, index: start + i }));
}

function tableLines(sensors: Sensor[], state: State, cols: number, room: number, now: number): Line[] {
  // Narrow terminals lose the location first.
  const wide = cols >= 76;
  const nameWidth = Math.max(10, Math.min(30, cols - (wide ? 62 : 45)));
  const start = (name: string, location: string, temp: string, humidity: string) =>
    ` ${fit(name, nameWidth)} ${wide ? `${fit(location, 16)} ` : ""}${temp.padStart(8)} ${humidity.padStart(6)}  `;
  const end = (status: string, seen: string) => [fit(status, 14), ` ${fit(seen, 9)}`];
  const selected = sensors.findIndex((s) => s.id === state.sensorId);
  return [
    line(start("SENSOR", "LOCATION", "TEMP", "HUM") + end("STATUS", "SEEN").join(""), "bold"),
    ...visible(sensors, selected, room - 1).map(({ item: s, index }): Line => {
      const status = statusOf(s, now);
      const r = s.readings?.[0];
      const first = start(clean(s.name), clean(s.location) || "-", degrees(r?.temperature), percent(r?.humidity));
      const [word, seen] = end(status + (isMuted(s, now) ? ", muted" : ""), ago(s.lastSeenAt, now));
      if (index === selected) return line(first + word + seen, "reverse");
      return [{ text: first, style: status === "alarm" ? "alarm" : undefined }, { text: word, style: STATUS_STYLE[status] }, { text: seen }];
    }),
  ];
}

function attentionLines(sensors: Sensor[], room: number, now: number): Line[] {
  const lines = sensors.flatMap((s): Line[] => {
    const status = statusOf(s, now);
    if (status !== "alarm" && status !== "offline") return [];
    const why = status === "offline" ? `no data, last seen ${ago(s.lastSeenAt, now)}` : reasons(s);
    return [[{ text: ` ${fit(status.toUpperCase(), 8)}`, style: STATUS_STYLE[status] }, { text: `${fit(clean(s.name), 24)} ${why}` }]];
  });
  return lines.length && room >= 3 ? [line(""), line(" Needs attention", "bold"), ...lines.slice(0, room - 2)] : [];
}

function reasons(s: Sensor): string {
  const r = s.readings?.[0];
  const say = (value: number | null | undefined, [min, max]: [number | null, number | null], text: string, unit: string) =>
    value == null ? [] : max !== null && value > max ? [`${text} is above ${max} ${unit}`] : min !== null && value < min ? [`${text} is below ${min} ${unit}`] : [];
  return [
    ...say(r?.temperature, limitsOf(s, "temperature"), degrees(r?.temperature), "C"),
    ...say(r?.humidity, limitsOf(s, "humidity"), `humidity ${percent(r?.humidity)}`, "%"),
  ].join(", ");
}

function plotLines(result: Plot | null, styleOf: (series: number, outside: boolean) => Style): Line[] {
  if (!result) return [line(NO_READINGS)];
  return [
    ...result.rows.map(({ label, cells }): Line => [
      { text: label },
      ...joinCells(cells.map((c) => ({ text: c.text, style: c.series < 0 ? "dim" : styleOf(c.series, c.outside) }))),
    ]),
    ...result.axis.map((text) => line(text)),
  ];
}

const legendColumns = (cols: number) => Math.max(1, Math.floor(cols / LEGEND_WIDTH));

function compareLines(sensors: Sensor[], state: State, cols: number, room: number, now: number): Line[] {
  const ids = comparedIds(state, now);
  const perRow = legendColumns(cols);
  const legendRows = Math.max(1, Math.min(Math.ceil(sensors.length / perRow), Math.max(1, Math.floor((room - 4) / 4))));
  const selected = selectedSensor(state);

  // The chosen one is drawn last, over the others.
  const letter = (id: string) => String.fromCharCode(65 + ids.indexOf(id));
  const drawn = [...ids.filter((id) => id !== state.sensorId), ...ids.filter((id) => id === state.sensorId)];
  const series: Series[] = drawn.map((id) => ({ symbol: letter(id), readings: state.history.get(historyKey(id, state.hours)) ?? [] }));
  const styleFor = (id: string): Style => SERIES_STYLES[ids.indexOf(id) % SERIES_STYLES.length];
  const loading = ids.some((id) => !state.history.has(historyKey(id, state.hours)));
  const shownLimits = selected && ids.includes(selected.id) ? limitsOf(selected, state.metric) : [];
  const result = plot(series, {
    metric: state.metric,
    from: now - state.hours * 3600_000,
    to: now,
    width: cols,
    height: Math.max(5, room - legendRows - 2),
    limits: shownLimits,
  });

  const entries = sensors.map((s): Line => {
    const status = statusOf(s, now);
    const mark = `${s.id === state.sensorId ? ">" : " "}${ids.includes(s.id) ? letter(s.id) : "-"} `;
    const r = s.readings?.[0];
    const value = status === "ok" ? (state.metric === "temperature" ? degrees(r?.temperature) : percent(r?.humidity)) : status.toUpperCase();
    const text = `${mark}${fit(clean(s.name), LEGEND_WIDTH - 13)} `;
    if (s.id === state.sensorId) return line(fit(text + value, LEGEND_WIDTH - 1), "reverse");
    return fitLine([{ text, style: ids.includes(s.id) ? styleFor(s.id) : "dim" }, { text: value, style: status === "ok" ? undefined : STATUS_STYLE[status] }], LEGEND_WIDTH - 1);
  });
  const rows = Array.from({ length: Math.ceil(entries.length / perRow) }, (_, y) =>
    entries.slice(y * perRow, (y + 1) * perRow).flatMap((e) => [...e, { text: " " }]));
  const selectedRow = Math.floor(sensors.findIndex((s) => s.id === state.sensorId) / perRow);

  return [
    line(`${state.metric === "temperature" ? "Temperature" : "Humidity"}, last ${period(state.hours)}${shownLimits.some((l) => l !== null) ? "   (---- limits of the chosen one)" : ""}`),
    ...(result || !loading ? plotLines(result, (index) => styleFor(drawn[index])) : [line("Loading...")]),
    ...(room < 8 ? [] : [line("")]),
    ...visible(rows, selectedRow, legendRows).map(({ item }) => item),
  ];
}

function mainLines(state: State, cols: number, room: number, now: number): Line[] {
  if (!state.sensors.length)
    return [line(state.updatedAt ? `No sensors yet.${state.isAdmin ? " Press d for the ones found on the network, a to add one." : ""}` : "Loading...")];
  const sensors = ordered(state, now);
  if (state.layout === "table") return tableLines(sensors, state, cols, room, now);
  if (state.layout === "compare") return compareLines(sensors, state, cols, room, now);
  const selected = sensors.findIndex((s) => s.id === state.sensorId);
  const cards = cardLines(sensors, selected, (id) => state.history.get(historyKey(id, 24)) ?? [], state.metric, cols, room, now);
  return [...cards, ...attentionLines(sensors, room - cards.length, now)];
}

function detailLines(state: State, cols: number, room: number, now: number): Line[] {
  const s = selectedSensor(state);
  if (!s) return [line("This sensor isn't there any more.")];
  const r = s.readings?.[0];
  const t = s.threshold;
  const status = statusOf(s, now);
  const lines: Line[] = [
    line(`${clean(s.name)}${s.location ? ` - ${clean(s.location)}` : ""}`, "bold"),
    [{ text: status.toUpperCase(), style: STATUS_STYLE[status] }, { text: `${isMuted(s, now) ? ", muted" : ""}, seen ${ago(s.lastSeenAt, now)}` }],
    line(`${degrees(r?.temperature)}   ${percent(r?.humidity)}   WiFi ${r?.rssi == null ? "-" : `${r.rssi} dBm`}   firmware ${clean(s.firmwareVersion) || "-"}`),
    line(`Limits: ${range(t?.minTemp, t?.maxTemp, "C")}, humidity ${range(t?.minHumidity, t?.maxHumidity, "%")}${t?.enabled === false ? ", alerts off" : ""}`, "dim"),
    line(""),
    line(`${state.metric === "temperature" ? "Temperature" : "Humidity"}, last ${period(state.hours)}`),
  ];
  const readings = state.history.get(historyKey(s.id, state.hours));
  if (!readings) return [...lines, line("Loading...")];
  const result = plot([{ symbol: "*", readings }], {
    metric: state.metric,
    from: now - state.hours * 3600_000,
    to: now,
    width: Math.min(cols, 140),
    height: Math.min(room - lines.length, 24),
    limits: limitsOf(s, state.metric),
  });
  return [...lines, ...plotLines(result, (_series, outside) => (outside ? "alarm" : "trace"))];
}

function deviceLines(state: State, room: number, now: number): Line[] {
  if (!state.devices.length) return [line("No new sensors on the network in the last 10 minutes.")];
  const row = (chip: string, ip: string, firmware: string, seen: string) => ` ${fit(chip, 17)} ${fit(ip, 16)} ${fit(firmware, 14)} ${seen}`;
  return [
    line(row("CHIP", "ADDRESS", "FIRMWARE", "SEEN"), "bold"),
    ...visible(state.devices, state.deviceIndex, room - 1).map(({ item: d, index }) =>
      line(row(clean(d.chipId), clean(d.ip) || "-", clean(d.firmware) || "-", ago(d.lastSeenAt, now)), index === state.deviceIndex ? "reverse" : undefined)),
  ];
}

function keys(state: State, cols: number): string {
  if (state.view === "help") return "esc back";
  if (state.view === "devices") return "esc back  enter add this one";
  if (state.view === "detail") return `esc back  t temp/hum  +/- period  ${state.isAdmin ? "l limits  m mute  " : ""}? help`;
  if (cols < 70) return "enter open  v view  ? help  q quit";
  if (state.layout === "compare") return "arrows choose  space show/hide  t temp/hum  +/- period  v view  ? help  q quit";
  return `arrows move  enter open  t temp/hum  o order  v view  ${state.isAdmin ? "a add  " : ""}? help  q quit`;
}

function footnote(state: State): string {
  const s = selectedSensor(state);
  if (state.view !== "main" || state.layout !== "cards" || !s) return "";
  const [min, max] = limitsOf(s, state.metric);
  return `${clean(s.name)} - ${clean(s.location) || "no location"} | limits: ${range(min, max, state.metric === "temperature" ? "C" : "%")}`;
}

// The whole screen, exactly `rows` lines of `cols` characters. It knows
// nothing about the terminal, so it can be tested.
export function screen(state: State, cols: number, rows: number, now = Date.now()): Line[] {
  const room = roomFor(state, rows);
  const attention = state.sensors.filter((s) => ["alarm", "offline"].includes(statusOf(s, now))).length;
  const summary = [
    `${state.sensors.length} sensor${state.sensors.length === 1 ? "" : "s"}`,
    attention ? `${attention} need${attention === 1 ? "s" : ""} attention` : "",
    state.devices.length ? `${state.devices.length} new on the network` : "",
  ].filter(Boolean).join(", ");
  const title = ` RackTemp   ${summary}`;
  const tabs = state.view === "main" ? LAYOUTS.map((l, i) => (l === state.layout ? `[${i + 1} ${l}]` : ` ${i + 1} ${l} `)).join("") : "";
  const header = title.length + tabs.length + 2 <= cols ? title.padEnd(cols - tabs.length) + tabs : title;

  const body =
    state.view === "main" ? mainLines(state, cols, room, now)
    : state.view === "detail" ? detailLines(state, cols, room, now)
    : state.view === "devices" ? deviceLines(state, room, now)
    : HELP_LINES.map((text) => line(text, text && !text.startsWith(" ") && text.length < 20 ? "bold" : undefined));

  const lines: Line[] = [line(fit(header, cols), "reverse")];
  if (rows - room === 4) lines.push(line(""));
  lines.push(...body.slice(0, room));
  while (lines.length < rows - 2) lines.push(line(""));
  lines.push(state.problem ? line(state.problem, "alarm") : line(state.message || footnote(state)));
  // The end of what is being typed has to stay visible.
  lines.push(state.input ? line(`${state.input.label}${state.input.value}_`.slice(-cols)) : line(keys(state, cols), "dim"));
  return lines.slice(0, rows).map((l) => fitLine(l, cols));
}
