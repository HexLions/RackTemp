import readline from "readline";
import type { Api, Device, Reading, Sensor } from "./api";
import { clean, isMuted } from "./format";
import { checkLimits } from "./shared";
import { paint } from "./style";
import { LAYOUTS, MAX_SERIES, comparedIds, historyKey, initialState, ordered, screen, selectedSensor, step, wantedHistory } from "./view";

const REFRESH_MS = 5_000;
// A day of readings is a lot of data for each sensor: in between, the latest
// one is added to what is already here.
const HISTORY_MS = 5 * 60_000;
const HISTORY_AT_ONCE = 3;
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"] as const;
const PERIODS = [1, 6, 24, 168, 720];

export async function runTui(api: Api): Promise<void> {
  const { stdin, stdout } = process;
  if (!stdin.isTTY || !stdout.isTTY) throw new Error('the full-screen view needs a terminal. See "racktemp help"');
  const color = !process.env.NO_COLOR;
  const state = initialState();
  // Before touching the screen, so "not logged in" shows as a normal message.
  state.sensors = await api.get<Sensor[]>("/api/sensors");
  state.sensorId = ordered(state)[0]?.id ?? null;
  state.updatedAt = Date.now();
  const size = () => [stdout.columns || 80, stdout.rows || 24] as const;

  let submit: ((value: string) => Promise<void>) | null = null;
  let finish: (error?: Error) => void = () => {};
  const done = new Promise<void>((resolve, reject) => {
    finish = (error) => (error ? reject(error) : resolve());
  });

  let closed = false;
  const draw = () => {
    // An answer that arrives after leaving must not write on the normal screen.
    if (closed) return;
    stdout.write(`\x1b[H${screen(state, ...size()).map((l) => paint(l, color)).join("\r\n")}`);
  };

  // In the background and a few at a time, so the keys never wait for it.
  const loadedAt = new Map<string, number>();
  let loading = false;
  const loadHistory = async () => {
    if (loading) return;
    loading = true;
    try {
      while (!closed) {
        const due = wantedHistory(state, ...size()).filter(([id, hours]) => Date.now() - (loadedAt.get(historyKey(id, hours)) ?? 0) > HISTORY_MS);
        if (!due.length) return;
        await Promise.all(
          due.slice(0, HISTORY_AT_ONCE).map(async ([id, hours]) => {
            const key = historyKey(id, hours);
            // If it fails, the next try is in half a minute.
            loadedAt.set(key, Date.now() - HISTORY_MS + 30_000);
            state.history.set(key, await api.get<Reading[]>(`/api/sensors/${id}/readings?hours=${hours}`));
            loadedAt.set(key, Date.now());
          }),
        );
        draw();
      }
    } catch (err) {
      state.problem = clean((err as Error).message);
      draw();
    } finally {
      loading = false;
    }
  };

  const addLatest = () => {
    for (const [key, readings] of state.history) {
      const latest = state.sensors.find((s) => key.endsWith(`:${s.id}`))?.readings?.[0];
      if (latest && (!readings.length || latest.createdAt > readings[readings.length - 1].createdAt)) readings.push(latest);
    }
  };

  const refresh = async () => {
    state.sensors = await api.get<Sensor[]>("/api/sensors");
    if (!selectedSensor(state) && state.view !== "detail") state.sensorId = ordered(state)[0]?.id ?? null;
    if (state.isAdmin) state.devices = await api.get<Device[]>("/api/discovery");
    state.deviceIndex = Math.max(0, Math.min(state.deviceIndex, state.devices.length - 1));
    addLatest();
    state.updatedAt = Date.now();
    state.problem = "";
  };

  const attempt = async (action: () => Promise<void>) => {
    try {
      try {
        await action();
      } catch (err) {
        state.problem = clean((err as Error).message);
        if (state.problem === "session expired" || state.problem === "not authenticated") finish(err as Error);
      }
      draw();
      void loadHistory();
    } catch (err) {
      // Drawing itself failed: leave, so the terminal is put back in order.
      finish(err as Error);
    }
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
      state.view = "main";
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
      state.view = "main";
      return;
    }
    if (text === "t") state.metric = state.metric === "temperature" ? "humidity" : "temperature";
    const comparing = state.view === "main" && state.layout === "compare";
    if ((text === "+" || text === "-") && (comparing || state.view === "detail"))
      state.hours = PERIODS[PERIODS.indexOf(state.hours) + (text === "+" ? 1 : -1)] ?? state.hours;

    if (state.view === "main") {
      const sensors = ordered(state);
      const index = sensors.findIndex((s) => s.id === state.sensorId);
      const move = step(state, name ?? "", ...size());
      if (move && sensors[index + move]) state.sensorId = sensors[index + move].id;
      if (text === "v") state.layout = LAYOUTS[(LAYOUTS.indexOf(state.layout) + 1) % LAYOUTS.length];
      if (text && LAYOUTS[Number(text) - 1]) state.layout = LAYOUTS[Number(text) - 1];
      if (text === "o") {
        state.byName = !state.byName;
        state.message = state.byName ? "Ordered by name." : "What needs attention comes first.";
      }
      if (text === " " && comparing && state.sensorId) {
        const ids = comparedIds(state);
        const { sensorId } = state;
        if (ids.includes(sensorId)) state.compared = ids.filter((id) => id !== sensorId);
        else if (ids.length < MAX_SERIES) state.compared = [...ids, sensorId];
        else state.message = `No more than ${MAX_SERIES} together: hide another one first.`;
      }
      if (name === "return" && selectedSensor(state)) state.view = "detail";
      if (text === "a" && state.isAdmin) addSensor();
      if (text === "d" && state.isAdmin) state.view = "devices";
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
    if (!state.isAdmin) return;
    const url = `/api/sensors/${sensor.id}`;
    if (text === "m") {
      const muted = isMuted(sensor);
      await api.put(`${url}/threshold`, { mutedUntil: muted ? null : new Date(Date.now() + 3600_000).toISOString() });
      state.message = muted ? "Alerts are active again." : "No alerts for one hour.";
      await refresh();
    }
    if (text === "n") {
      question("New name: ", clean(sensor.name), async (value) => {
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
          const maxTemp = limit(high);
          checkLimits({ minTemp, maxTemp });
          await api.put(`${url}/threshold`, { minTemp, maxTemp });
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
  for (const signal of SIGNALS) process.on(signal, onSignal);
  // Second screen, no line wrapping, no cursor: all undone below.
  stdout.write("\x1b[?1049h\x1b[?7l\x1b[?25l");
  try {
    draw();
    queue = queue.then(() =>
      attempt(async () => {
        state.isAdmin = (await api.get<{ role: string }>("/api/auth/me")).role === "admin";
        await refresh();
      }),
    );
    await done;
  } finally {
    closed = true;
    clearInterval(timer);
    stdin.off("keypress", onKeypress);
    stdout.off("resize", draw);
    for (const signal of SIGNALS) process.off(signal, onSignal);
    stdin.setRawMode(false);
    stdin.pause();
    stdout.write("\x1b[?25h\x1b[?7h\x1b[?1049l");
  }
}
