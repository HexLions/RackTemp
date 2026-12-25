// End-to-end check of a running RackTemp, the way an admin and a sensor use
// it. CI runs it against the Docker image and the Linux package.
//
//   node scripts/smoke-test.mjs setup <url> <setup-token>   on a brand new install
//   node scripts/smoke-test.mjs check <url>                 afterwards, also after a restart or upgrade
//
// Never run "setup" on an install you want to keep: it sets the admin login
// to the values below. The app's certificate is self-signed, so the caller
// sets NODE_TLS_REJECT_UNAUTHORIZED=0.

import assert from "node:assert/strict";

const USERNAME = "smoke-admin";
const PASSWORD = "smoke-test-password";
const SENSOR = "Smoke test sensor";
const TEMPERATURE = 21.5;

const [mode, baseUrl, setupToken] = process.argv.slice(2);
if (!baseUrl || !(mode === "check" || (mode === "setup" && setupToken))) {
  console.error("usage: smoke-test.mjs setup <url> <setup-token> | check <url>");
  process.exit(2);
}

let cookie = "";

async function call(method, path, { body, headers = {} } = {}) {
  const res = await fetch(new URL(path, baseUrl), {
    method,
    headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const setCookie = res.headers.getSetCookie();
  if (setCookie.length) cookie = setCookie.map((c) => c.split(";")[0]).join("; ");
  return res;
}

async function step(name, run) {
  try {
    const result = await run();
    console.log(`ok   ${name}`);
    return result;
  } catch (err) {
    console.error(`FAIL ${name}`);
    throw err;
  }
}

async function login(username, password) {
  const res = await call("POST", "/api/auth/login", { body: { username, password } });
  assert.equal(res.status, 200);
}

async function setup() {
  await step("default login", () => login("admin", "admin"));
  await step("first login with the setup token", async () => {
    const res = await call("POST", "/api/auth/first-login", {
      body: { newUsername: USERNAME, newPassword: PASSWORD, bootstrapToken: setupToken },
    });
    assert.equal(res.status, 200);
  });
  const sensor = await step("create a sensor", async () => {
    const res = await call("POST", "/api/sensors", { body: { name: SENSOR } });
    assert.equal(res.status, 201);
    return res.json();
  });
  await step("send a reading as the sensor", async () => {
    const res = await call("POST", "/api/ingest", {
      headers: { "X-Api-Key": sensor.apiKey },
      body: { temperature: TEMPERATURE, humidity: 40, rssi: -60 },
    });
    assert.equal(res.status, 201);
  });
}

async function check() {
  await step("health check", async () => {
    const res = await call("GET", "/health");
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: "ok" });
  });
  await step("the web page and its script load", async () => {
    const page = await call("GET", "/");
    assert.equal(page.status, 200);
    const script = (await page.text()).match(/<script[^>]+src="([^"]+)"/)?.[1];
    assert.ok(script, "no script in the page");
    const res = await call("GET", script);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /javascript/);
  });
  await step("login", () => login(USERNAME, PASSWORD));
  await step("the sensor and its reading are there", async () => {
    const res = await call("GET", "/api/sensors");
    assert.equal(res.status, 200);
    const sensor = (await res.json()).find((s) => s.name === SENSOR);
    assert.ok(sensor, "sensor not found");
    assert.equal(sensor.readings[0]?.temperature, TEMPERATURE);
  });
}

try {
  await (mode === "setup" ? setup() : check());
} catch (err) {
  console.error(err);
  process.exit(1);
}
