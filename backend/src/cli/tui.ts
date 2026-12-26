import readline from "readline";
import type { Api, Device, Reading, Sensor } from "./api";
import { ago, chart, clean, degrees, fit, isMuted, Metric, percent, range, Status, statusOf } from "./format";

const REFRESH_MS = 5_000;
const PERIODS = [1, 6, 24, 168, 720];

type Style = "bold" | "reverse" | "red" | "yellow" | "green" | "dim";
const CODES: Record<Style, number> = { bold: 1, dim: 2, reverse: 7, red: 31, green: 32, yellow: 33 };
const STATUS_STYLE: Record<Status, Style> = { ok: "green", alarm: "red", offline: "yellow", waiting: "dim" };

export interface Line {
  text: string;
  style?: Style;
}

export interface State {
  view: "list" | "detail" | "devices" | "help";
  sensors: Sensor[];
  devices: Device[];
  // By id, so the selection stays on the same sensor when the list changes.
  sensorId: string | null;
  deviceIndex: number;
  readings: Reading[];
  hours: number;
  metric: Metric;
  input: { label: string; value: string } | null;
  message: string;
  problem: string;
  updatedAt: number | null;
}

export const initialState = (): State => ({
  view: "list",
  sensors: [],
  devices: [],
  sensorId: null,
  deviceIndex: 0,
  readings: [],
  hours: 24,
  metric: "temperature",
  input: null,
  message: "",
  problem: "",
  updatedAt: null,
});

export const selectedSensor = (state: State) => state.sensors.find((s) => s.id === state.sensorId);

const HELP_LINES = [
  "List",
  "  up, down      choose a sensor",
  "  enter         open it",
  "  a             add a sensor",
  "  d             sensors found on the network",
  "",
  "One sensor",
  "  t             temperature or humidity",
  "  + -           longer or shorter period",
  "  l             change the temperature limits",
  "  m             mute the alerts for one hour, or unmute",
  "  n             rename",
  "  r             restart the sensor",
  "",
  "esc goes back, q quits. For everything else: racktemp help",
];

const period = (hours: number) => (hours < 48 ? `${hours} h` : `${hours / 24} days`);

// The part of a long list that keeps the selected row visible.
function visible<T>(items: T[], selected: number, room: number) {
  const start = Math.max(0, Math.min(selected - Math.floor(room / 2), items.length - room));
  return items.slice(start, start + room).map((item, i) => ({ item, index: start + i }));
}

function listLines(state: State, cols: number, room: number, now: number): Line[] {
  if (!state.sensors.length) {
    return [{ text: state.updatedAt ? "No sensors yet. Press d for the ones found on the network, a to add one." : "Loading..." }];
  }
  // Narrow terminals lose the location first.
  const wide = cols >= 76;
  const nameWidth = Math.max(10, Math.min(30, cols - (wide ? 62 : 45)));
  const row = (name: string, location: string, temp: string, humidity: string, status: string, seen: string) =>
    ` ${fit(name, nameWidth)} ${wide ? `${fit(location, 16)} ` : ""}${temp.padStart(8)} ${humidity.padStart(6)}  ${fit(status, 14)} ${fit(seen, 9)}`;
  const selected = state.sensors.findIndex((s) => s.id === state.sensorId);
  return [
    { text: row("SENSOR", "LOCATION", "TEMP", "HUM", "STATUS", "SEEN"), style: "bold" },
    ...visible(state.sensors, selected, room - 1).map(({ item: s, index }): Line => {
      const status = statusOf(s, now);
      const r = s.readings?.[0];
      return {
        text: row(clean(s.name), clean(s.location) || "-", degrees(r?.temperature), percent(r?.humidity), status + (isMuted(s, now) ? ", muted" : ""), ago(s.lastSeenAt, now)),
        style: index === selected ? "reverse" : status === "ok" ? undefined : STATUS_STYLE[status],
      };
    }),
  ];
}

function detailLines(state: State, cols: number, room: number, now: number): Line[] {
  const s = selectedSensor(state);
  if (!s) return [{ text: "This sensor isn't there any more." }];
  const r = s.readings?.[0];
  const t = s.threshold;
  const status = statusOf(s, now);
  const lines: Line[] = [
    { text: `${clean(s.name)}${s.location ? ` - ${clean(s.location)}` : ""}`, style: "bold" },
    { text: `${status}${isMuted(s, now) ? ", muted" : ""}, seen ${ago(s.lastSeenAt, now)}`, style: STATUS_STYLE[status] },
    { text: `${degrees(r?.temperature)}   ${percent(r?.humidity)}   WiFi ${r?.rssi == null ? "-" : `${r.rssi} dBm`}   firmware ${clean(s.firmwareVersion) || "-"}` },
    { text: `Limits: ${range(t?.minTemp, t?.maxTemp, "C")}, humidity ${range(t?.minHumidity, t?.maxHumidity, "%")}${t?.enabled === false ? ", alerts off" : ""}`, style: "dim" },
    { text: "" },
    { text: `${state.metric === "temperature" ? "Temperature" : "Humidity"}, last ${period(state.hours)}` },
  ];
  const limits = state.metric === "temperature" ? [t?.minTemp, t?.maxTemp] : [t?.minHumidity, t?.maxHumidity];
  const rows = chart(state.readings, {
    metric: state.metric,
    from: now - state.hours * 3600_000,
    to: now,
    width: Math.min(cols, 140),
    height: Math.min(room - lines.length, 24),
    limits,
  });
  return [...lines, ...rows.map((text) => ({ text }))];
}

function deviceLines(state: State, room: number, now: number): Line[] {
  if (!state.devices.length) return [{ text: "No new sensors on the network in the last 10 minutes." }];
  const row = (chip: string, ip: string, firmware: string, seen: string) => ` ${fit(chip, 17)} ${fit(ip, 16)} ${fit(firmware, 14)} ${seen}`;
  return [
    { text: row("CHIP", "ADDRESS", "FIRMWARE", "SEEN"), style: "bold" },
    ...visible(state.devices, state.deviceIndex, room - 1).map(({ item: d, index }): Line => ({
      text: row(clean(d.chipId), clean(d.ip) || "-", clean(d.firmware) || "-", ago(d.lastSeenAt, now)),
      style: index === state.deviceIndex ? "reverse" : undefined,
    })),
  ];
}

const KEYS: Record<State["view"], string> = {
  list: "enter open  a add  d found on the network  ? help  q quit",
  detail: "esc back  t temp/humidity  +/- period  l limits  m mute  ? help",
  devices: "esc back  enter add this one",
  help: "esc back",
};

// The whole screen, exactly `rows` lines. No terminal here, so it can be tested.
export function screen(state: State, cols: number, rows: number, now = Date.now()): Line[] {
  const room = Math.max(1, rows - 4);
  const attention = state.sensors.filter((s) => ["alarm", "offline"].includes(statusOf(s, now))).length;
  const summary = [
    `${state.sensors.length} sensors`,
    attention ? `${attention} need attention` : "",
    state.devices.length ? `${state.devices.length} new on the network` : "",
  ].filter(Boolean).join(", ");
  const body =
    state.view === "list" ? listLines(state, cols, room, now)
    : state.view === "detail" ? detailLines(state, cols, room, now)
    : state.view === "devices" ? deviceLines(state, room, now)
    : HELP_LINES.map((text) => ({ text }));

  const lines: Line[] = [{ text: fit(` RackTemp   ${summary}`, cols), style: "reverse" }, { text: "" }, ...body.slice(0, room)];
  while (lines.length < rows - 2) lines.push({ text: "" });
  lines.push(state.problem ? { text: state.problem, style: "red" } : { text: state.message });
  // The end of what is being typed has to stay visible.
  const typed = state.input ? `${state.input.label}${state.input.value}_` : "";
  lines.push(state.input ? { text: typed.slice(-cols) } : { text: KEYS[state.view], style: "dim" });
  return lines.slice(0, rows).map((line) => ({ ...line, text: fit(line.text, cols) }));
}

export async function runTui(api: Api): Promise<void> {
  const { stdin, stdout } = process;
  if (!stdin.isTTY || !stdout.isTTY) throw new Error('the full-screen view needs a terminal. See "racktemp help"');
  const color = !process.env.NO_COLOR;
  const state = initialState();
  // Before touching the screen, so "not logged in" shows as a normal message.
  state.sensors = await api.get<Sensor[]>("/api/sensors");
  state.sensorId = state.sensors[0]?.id ?? null;
  state.updatedAt = Date.now();

  let submit: ((value: string) => Promise<void>) | null = null;
  let finish: (error?: Error) => void = () => {};
  const done = new Promise<void>((resolve, reject) => {
    finish = (error) => (error ? reject(error) : resolve());
  });

  let closed = false;
  const draw = () => {
    // An answer that arrives after leaving must not write on the normal screen.
    if (closed) return;
    const lines = screen(state, stdout.columns || 80, stdout.rows || 24);
    const paint = ({ text, style }: Line) =>
      style && (color || style === "reverse" || style === "bold") ? `\x1b[${CODES[style]}m${text}\x1b[0m` : text;
    stdout.write(`\x1b[H${lines.map(paint).join("\r\n")}`);
  };

  const loadReadings = async () => {
    const { sensorId, hours } = state;
    if (state.view !== "detail" || !sensorId) return;
    const readings = await api.get<Reading[]>(`/api/sensors/${sensorId}/readings?hours=${hours}`);
    // The answer for a sensor or period the user has just left.
    if (state.sensorId === sensorId && state.hours === hours) state.readings = readings;
  };

  let isAdmin = true;
  const refresh = async () => {
    state.sensors = await api.get<Sensor[]>("/api/sensors");
    if (!selectedSensor(state) && state.view !== "detail") state.sensorId = state.sensors[0]?.id ?? null;
    if (isAdmin) state.devices = await api.get<Device[]>("/api/discovery");
    state.deviceIndex = Math.max(0, Math.min(state.deviceIndex, state.devices.length - 1));
    await loadReadings();
    state.updatedAt = Date.now();
    state.problem = "";
  };

  const attempt = async (action: () => Promise<void>) => {
    try {
      await action();
    } catch (err) {
      state.problem = clean((err as Error).message);
      if (state.problem === "session expired" || state.problem === "not authenticated") finish(err as Error);
    }
    draw();
  };

  const question = (label: string, value: string, then: (value: string) => Promise<void>) => {
    state.input = { label, value };
    submit = then;
  };

  const limit = (text: string) => {
    if (!text.trim()) return null;
    const value = Number(text.replace(",", "."));
    if (!Number.isFinite(value)) throw new Error(`"${text}" is not a number`);
    return value;
  };

  const addSensor = (chipId?: string) =>
    question(chipId ? `Name for ${clean(chipId)}: ` : "Name of the new sensor: ", "", async (name) => {
      if (!name.trim()) return;
      const sensor = await api.post<Sensor>("/api/sensors", { name: name.trim(), chipId });
      state.view = "list";
      state.sensorId = sensor.id;
      state.message = chipId ? "Added. It gets its key by itself within a minute or so." : `Added. For its API key: racktemp sensors key "${clean(sensor.name)}"`;
      await refresh();
    });

  const onKey = async (text: string | undefined, key: readline.Key) => {
    if (key.ctrl && key.name === "c") return finish();

    if (state.input) {
      if (key.name === "escape") state.input = submit = null;
      else if (key.name === "backspace") state.input.value = [...state.input.value].slice(0, -1).join("");
      else if (key.name === "return") {
        const action = submit!;
        const { value } = state.input;
        state.input = submit = null;
        await action(value);
      } else if (text && !key.ctrl && !key.meta && clean(text) === text) state.input.value += text;
      return;
    }

    state.message = "";
    const name = key.name ?? text;
    if (text === "q") return finish();
    if (text === "?") {
      state.view = "help";
      return;
    }
    if (name === "escape" || name === "backspace") {
      state.view = "list";
      return refresh();
    }

    if (state.view === "list") {
      const move = name === "down" || text === "j" ? 1 : name === "up" || text === "k" ? -1 : 0;
      const index = state.sensors.findIndex((s) => s.id === state.sensorId) + move;
      if (move && state.sensors[index]) state.sensorId = state.sensors[index].id;
      if (name === "return" && selectedSensor(state)) {
        state.view = "detail";
        state.readings = [];
        await loadReadings();
      }
      if (text === "a" && isAdmin) addSensor();
      if (text === "d" && isAdmin) state.view = "devices";
      return;
    }

    if (state.view === "devices") {
      if (name === "down") state.deviceIndex = Math.min(state.deviceIndex + 1, Math.max(0, state.devices.length - 1));
      if (name === "up") state.deviceIndex = Math.max(state.deviceIndex - 1, 0);
      const device = state.devices[state.deviceIndex];
      if (name === "return" && device) addSensor(device.chipId);
      return;
    }

    const sensor = selectedSensor(state);
    if (state.view !== "detail" || !sensor) return;
    if (text === "t") state.metric = state.metric === "temperature" ? "humidity" : "temperature";
    if (text === "+" || text === "-") {
      const index = PERIODS.indexOf(state.hours) + (text === "+" ? 1 : -1);
      if (PERIODS[index]) state.hours = PERIODS[index];
      await loadReadings();
    }
    if (!isAdmin) return;
    const url = `/api/sensors/${sensor.id}`;
    if (text === "m") {
      const muted = isMuted(sensor);
      await api.put(`${url}/threshold`, { mutedUntil: muted ? null : new Date(Date.now() + 3600_000).toISOString() });
      state.message = muted ? "Alerts are active again." : "No alerts for one hour.";
      await refresh();
    }
    if (text === "n") {
      question("New name: ", sensor.name, async (value) => {
        if (value.trim()) await api.put(url, { name: value.trim() });
        await refresh();
      });
    }
    if (text === "r") {
      question(`Restart ${clean(sensor.name)}? y/n: `, "", async (value) => {
        if (!/^y/i.test(value)) return;
        await api.post(`${url}/reboot`);
        state.message = "It restarts the next time it sends a reading, within a minute or so.";
      });
    }
    if (text === "l") {
      const t = sensor.threshold;
      question("Lowest temperature, empty for none: ", String(t?.minTemp ?? ""), async (low) => {
        const minTemp = limit(low);
        question("Highest temperature, empty for none: ", String(t?.maxTemp ?? ""), async (high) => {
          await api.put(`${url}/threshold`, { minTemp, maxTemp: limit(high) });
          state.message = "Limits saved.";
          await refresh();
        });
      });
    }
  };

  // One key at a time, in order, also while an earlier one waits for the server.
  let queue = Promise.resolve();
  const onKeypress = (text: string | undefined, key: readline.Key) => {
    if (key.ctrl && key.name === "c") return finish();
    queue = queue.then(() => attempt(async () => onKey(text, key)));
  };
  const onSignal = () => finish();
  const timer = setInterval(() => {
    queue = queue.then(() => attempt(refresh));
  }, REFRESH_MS);

  readline.emitKeypressEvents(stdin);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.on("keypress", onKeypress);
  stdout.on("resize", draw);
  process.on("SIGTERM", onSignal);
  process.on("SIGHUP", onSignal);
  // Second screen, no line wrapping, no cursor: all undone below.
  stdout.write("\x1b[?1049h\x1b[?7l\x1b[?25l");
  try {
    draw();
    queue = queue.then(() =>
      attempt(async () => {
        isAdmin = (await api.get<{ role: string }>("/api/auth/me")).role === "admin";
        await refresh();
      }),
    );
    await done;
  } finally {
    closed = true;
    clearInterval(timer);
    stdin.off("keypress", onKeypress);
    stdout.off("resize", draw);
    process.off("SIGTERM", onSignal);
    process.off("SIGHUP", onSignal);
    stdin.setRawMode(false);
    stdin.pause();
    stdout.write("\x1b[?25h\x1b[?7h\x1b[?1049l");
  }
}
