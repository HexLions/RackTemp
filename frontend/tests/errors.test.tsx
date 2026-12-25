import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import App from "../src/App";
import { AuthProvider } from "../src/api/AuthContext";
import ErrorBoundary from "../src/components/ErrorBoundary";
import { fakeApi } from "./fakeApi";

type Routes = Parameters<typeof fakeApi>[0];

const admin = { status: 200, body: { username: "admin1", role: "admin", mustChangePassword: false } };
const noSession = { status: 401, body: { error: "not authenticated" } };
const broken = { status: 500, body: { error: "internal error" } };

const sensor = {
  id: "s1",
  name: "Rack A",
  location: null,
  staticIp: null,
  apiKey: "k",
  chipId: null,
  lastSeenAt: null,
  readings: [],
  threshold: null,
};

function open(path: string, routes: Routes) {
  // The handlers read this object on every call, so a test can change an
  // answer while the page is open.
  const live: Routes = { "GET /api/auth/me": admin, "GET /api/discovery": { status: 200, body: [] }, ...routes };
  fakeApi(live);
  render(
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider>
        <App />
      </AuthProvider>
    </MemoryRouter>,
  );
  return live;
}

describe("unknown pages and crashes", () => {
  it.each(["/nope", "/settings/nope"])("shows a not found page at %s", async (path) => {
    open(path, {});
    expect(await screen.findByText("Page not found")).toBeTruthy();
  });

  it("shows a way out when a page crashes while rendering", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    function Crash(): never {
      throw new Error("boom");
    }
    render(
      <ErrorBoundary>
        <Crash />
      </ErrorBoundary>,
    );
    expect(screen.getByText("Something went wrong")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reload the page" })).toBeTruthy();
  });
});

describe("session", () => {
  it("offers a retry, not the login page, when the first check fails", async () => {
    const live = open("/", { "GET /api/auth/me": broken, "GET /api/sensors": { status: 200, body: [] } });
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByLabelText("Username")).toBeNull();

    live["GET /api/auth/me"] = admin;
    await userEvent.click(retry);
    expect(await screen.findByText("No sensors yet")).toBeTruthy();
  });

  it("goes back to the login page when the session has ended", async () => {
    const live = open("/settings/integrations", { "GET /api/integrations": broken });
    const retry = await screen.findByRole("button", { name: "Try again" });

    live["GET /api/auth/me"] = noSession;
    live["GET /api/integrations"] = noSession;
    await userEvent.click(retry);
    expect(await screen.findByText(/Your session has ended/)).toBeTruthy();
    expect(screen.getByLabelText("Username")).toBeTruthy();
  });

  it("stays logged in when a 401 is about something else", async () => {
    open("/settings/integrations", { "GET /api/integrations": { status: 401, body: { error: "admins only" } } });
    expect(await screen.findByText(/admins only/)).toBeTruthy();
    expect(screen.queryByText(/Your session has ended/)).toBeNull();
    expect(screen.getByRole("button", { name: "Log out" })).toBeTruthy();
  });

  it("says so when logging out fails", async () => {
    open("/nope", { "POST /api/auth/logout": broken });
    await userEvent.click(await screen.findByRole("button", { name: "Log out" }));
    expect(await screen.findByText(/You are still logged in/)).toBeTruthy();
  });
});

describe("loading and saving", () => {
  it("replaces an endless Loading with the error and a retry", async () => {
    const live = open("/", { "GET /api/sensors": broken });
    const retry = await screen.findByRole("button", { name: "Try again" });
    live["GET /api/sensors"] = { status: 200, body: [sensor] };
    await userEvent.click(retry);
    expect(await screen.findByText("Rack A")).toBeTruthy();
  });

  it("keeps the readings on screen but warns when a refresh fails", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const live = open("/", { "GET /api/sensors": { status: 200, body: [sensor] } });
      expect(await screen.findByText("Rack A")).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();

      live["GET /api/sensors"] = broken;
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await screen.findByText(/may be out of date/)).toBeTruthy();
      expect(screen.getByText("Rack A")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows why a sensor could not be created", async () => {
    open("/", {
      "GET /api/sensors": { status: 200, body: [] },
      "POST /api/sensors": { status: 400, body: { error: "invalid static IP" } },
    });
    await userEvent.click(await screen.findByRole("button", { name: "+ New sensor" }));
    await userEvent.type(screen.getByLabelText("Name"), "Rack B");
    await userEvent.click(screen.getByRole("button", { name: "Create sensor" }));
    expect(await screen.findByText("invalid static IP")).toBeTruthy();
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Rack B");
  });

  it("tells a deleted sensor from a failed load", async () => {
    open("/sensors/gone", {});
    expect(await screen.findByText("Sensor not found")).toBeTruthy();
  });

  it("shows a sensor that has no thresholds yet", async () => {
    open("/sensors/s1", {
      "GET /api/sensors/s1": { status: 200, body: sensor },
      "GET /api/sensors/s1/readings?hours=24": { status: 200, body: [] },
    });
    expect(await screen.findByRole("heading", { name: "Rack A" })).toBeTruthy();
  });

  it("names the sensors that bulk thresholds were not applied to", async () => {
    open("/bulk-thresholds", {
      "GET /api/sensors": { status: 200, body: [sensor, { ...sensor, id: "s2", name: "Rack B" }] },
      "PUT /api/sensors/s1/threshold": { status: 200, body: {} },
      "PUT /api/sensors/s2/threshold": broken,
    });
    await userEvent.type(await screen.findByLabelText("Max temp. (°C)"), "30");
    await userEvent.click(screen.getByRole("button", { name: "Apply to 2 sensors" }));
    await waitFor(() => expect(screen.getByText(/Applied to 1 of 2 sensors\. Not applied to: Rack B/)).toBeTruthy());
  });
});
