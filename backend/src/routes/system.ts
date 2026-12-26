import { Router } from "express";
import { ah } from "../middleware/asyncHandler";
import fs from "fs";
import path from "path";
import { z } from "zod";
import { requireAuth } from "../middleware/auth";
import { prisma } from "../db";
import { resolveDbPath } from "../services/dbPath";
import { BACKUPS_DIR, getBackupSettings, listBackups, performBackup } from "../services/backupScheduler";
import { createDbSnapshot } from "../services/dbSnapshot";
import { HAS_WEB_UI } from "../services/webUi";
import { tlsCertInfo, regenerateTlsCert, lanIps } from "../services/tls";
import pkg from "../../package.json";

export const systemRouter = Router();
systemRouter.use(ah(requireAuth));

const GITHUB_REPO = "HexLions/RackTemp";
const UPDATE_CHECK_TTL_MS = 6 * 60 * 60 * 1000;

// Set by the Windows installer / Linux install.sh in their generated .env
// (DEPLOY_TARGET=windows / DEPLOY_TARGET=linux). Absent under Docker, where
// there's no single file to hand back — Watchtower/the Portainer webhook
// cover that case instead.
type DeployTarget = "windows" | "linux" | "docker";
function getDeployTarget(): DeployTarget {
  const t = process.env.DEPLOY_TARGET;
  if (t === "windows" || t === "linux") return t;
  return "docker";
}

interface GithubAsset {
  name: string;
  browser_download_url: string;
}
interface ReleaseCache {
  checkedAt: number;
  latestVersion: string;
  releaseUrl: string;
  assets: GithubAsset[];
}
let updateCheckCache: ReleaseCache | null = null;

async function fetchLatestRelease(): Promise<ReleaseCache> {
  if (updateCheckCache && Date.now() - updateCheckCache.checkedAt < UPDATE_CHECK_TTL_MS) {
    return updateCheckCache;
  }
  const res = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "rack-temp-monitor" },
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status}`);
  const body = (await res.json()) as { tag_name: string; html_url: string; assets: GithubAsset[] };
  const latestVersion = body.tag_name.replace(/^v/, "");
  updateCheckCache = { checkedAt: Date.now(), latestVersion, releaseUrl: body.html_url, assets: body.assets };
  return updateCheckCache;
}

function pickDownloadUrl(assets: GithubAsset[], target: DeployTarget): string | null {
  // The headless package is a .tgz because versions up to 1.0.9 offer the first
  // .tar.gz of a release, and would have offered that one.
  const linuxPackage = HAS_WEB_UI ? /^racktemp-linux-x64\.tar\.gz$/ : /^racktemp-headless-linux-x64\.tgz$/;
  const matcher = target === "windows" ? /\.exe$/ : target === "linux" ? linuxPackage : null;
  if (!matcher) return null;
  return assets.find((a) => matcher.test(a.name))?.browser_download_url ?? null;
}

systemRouter.get("/update-check", ah(async (_req, res) => {
  try {
    const latest = await fetchLatestRelease();
    const platform = getDeployTarget();
    res.json({
      currentVersion: pkg.version,
      latestVersion: latest.latestVersion,
      updateAvailable: latest.latestVersion !== pkg.version,
      releaseUrl: latest.releaseUrl,
      platform,
      downloadUrl: pickDownloadUrl(latest.assets, platform),
    });
  } catch {
    res.status(502).json({ error: "unable to check releases on GitHub" });
  }
}));

systemRouter.post("/trigger-update", ah(async (_req, res) => {
  const settings = await prisma.integrationSettings.findUnique({ where: { id: 1 } });
  if (!settings?.portainerWebhookUrl) {
    return res.status(400).json({ error: "no Portainer webhook configured in Integrations" });
  }
  try {
    const hookRes = await fetch(settings.portainerWebhookUrl, { method: "POST" });
    if (!hookRes.ok) throw new Error(`webhook responded ${hookRes.status}`);
    res.json({ ok: true });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : "webhook failed" });
  }
}));

// POST, not GET: this downloads the entire database (admin password hash,
// sensor API keys, notification credentials) — a GET could be triggered by
// mere navigation or an embedded resource, not just a deliberate click.
systemRouter.post("/backup", ah(async (_req, res) => {
  const dbPath = resolveDbPath();
  if (!dbPath || !fs.existsSync(dbPath)) {
    return res.status(404).json({ error: "database not found" });
  }
  const snapshot = await createDbSnapshot(dbPath);
  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader("Content-Type", "application/octet-stream");
  res.setHeader("Content-Disposition", `attachment; filename="racktemp-backup-${stamp}.sqlite"`);
  // The callback also runs when the client goes away mid-download.
  res.sendFile(snapshot, (err) => {
    fs.rm(snapshot, { force: true }, () => {});
    if (err && !res.headersSent) res.status(500).json({ error: "backup failed" });
  });
}));

const backupSettingsSchema = z.object({
  enabled: z.boolean(),
  intervalHours: z.number().int().min(1).max(24 * 30),
  retentionCount: z.number().int().min(1).max(365),
  emailOnBackup: z.boolean(),
});

systemRouter.get("/backup-settings", ah(async (_req, res) => {
  res.json(await getBackupSettings());
}));

systemRouter.put("/backup-settings", ah(async (req, res) => {
  const parsed = backupSettingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.message });
  await getBackupSettings();
  const updated = await prisma.backupSettings.update({ where: { id: 1 }, data: parsed.data });
  res.json(updated);
}));

systemRouter.get("/backups", (_req, res) => {
  res.json(listBackups());
});

systemRouter.post("/backups/run", ah(async (req, res) => {
  const emailIt = req.body?.email === true;
  try {
    const result = await performBackup(emailIt);
    if (!result) return res.status(404).json({ error: "database not found" });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "backup failed" });
  }
}));

systemRouter.get("/backups/:name/download", (req, res) => {
  const name = req.params.name;
  if (!/^racktemp-backup-[\w-]+\.sqlite$/.test(name)) return res.status(400).end();
  const filePath = path.join(BACKUPS_DIR, name);
  if (!fs.existsSync(filePath)) return res.status(404).end();
  res.download(filePath, name);
});

// The app is HTTPS-only (see index.ts) - no more enabled/disabled toggle
// here, just the current cert's info. httpsEnabled stays in the response,
// hardcoded true, so the frontend doesn't need its own migration for a
// field that used to be meaningful and now never varies.
systemRouter.get("/https-settings", ah(async (_req, res) => {
  res.json({ httpsEnabled: true, cert: tlsCertInfo() });
}));

// Forces a fresh self-signed cert — e.g. the machine's LAN IP changed since
// the current one was generated (its Subject Alternative Names no longer
// match, so browsers reject it as invalid for this address on top of the
// usual self-signed warning).
systemRouter.post("/https-settings/regenerate-cert", ah(async (_req, res) => {
  await regenerateTlsCert();
  // tlsCertInfo() re-reads the file we just wrote rather than trusting
  // regenerateTlsCert()'s own return value, so the fingerprint here is
  // computed the same way (Node's X509Certificate) as the GET endpoint's —
  // selfsigned's own .fingerprint field uses a different format.
  res.json(tlsCertInfo());
}));

// Mirrors index.ts's own PORT constant — can't import it directly (index.ts
// imports this router, so importing back would be circular).
const PORT = Number(process.env.PORT) || 7431;

// The admin-facing "what address do I actually use" answer. window.location
// on its own isn't enough: the Windows tray's embedded WebView2 always
// navigates to https://localhost:<port> regardless of the server's real LAN
// IP (see windows-tray/RackTempTray/MainForm.cs), so any integration URL or
// the sensor's ingest endpoint built from window.location.origin in there
// would show "localhost" - meaningless to a remote ESP32 sensor or a
// monitoring tool running elsewhere on the LAN. The frontend falls back to
// this whenever window.location's hostname is a loopback address, and
// Settings > Network shows it plainly for anyone typing the address by hand.
systemRouter.get("/network-info", ah(async (_req, res) => {
  res.json({ ips: lanIps(), port: PORT });
}));

// Security-relevant events only (auth attempts, credential/config changes) —
// see services/auditLog.ts for what gets logged and why.
systemRouter.get("/audit-log", ah(async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 100, 500);
  const logs = await prisma.auditLog.findMany({
    orderBy: { createdAt: "desc" },
    take: limit,
  });
  res.json(logs);
}));
