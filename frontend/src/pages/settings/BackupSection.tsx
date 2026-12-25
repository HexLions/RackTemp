import { FormEvent, useState } from "react";
import { api, errorMessage, BackupFileInfo, BackupSettings, send } from "../../api/client";
import LoadStatus from "../../components/LoadStatus";
import { useAction } from "../../hooks/useAction";
import { useApi } from "../../hooks/useApi";

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export default function BackupSection() {
  const { data: cfg, setData: setCfg, error: cfgError, reload: reloadCfg } = useApi<BackupSettings>("/system/backup-settings");
  const { data: files, error: filesError, reload: loadFiles } = useApi<BackupFileInfo[]>("/system/backups");
  const saving = useAction();
  const [saved, setSaved] = useState(false);
  const [runBusy, setRunBusy] = useState(false);
  const [runMsg, setRunMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  // Now a POST (downloads the whole database — shouldn't be reachable by a
  // plain GET/navigation), so it can't be a plain <a href> anymore: fetch
  // the blob ourselves and trigger the save manually.
  async function downloadNow() {
    setDownloadBusy(true);
    setDownloadError(null);
    try {
      const res = await send("/system/backup", { method: "POST" });
      const disposition = res.headers.get("Content-Disposition") ?? "";
      const match = disposition.match(/filename="([^"]+)"/);
      const filename = match?.[1] ?? "racktemp-backup.sqlite";
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setDownloadError(errorMessage(err));
    } finally {
      setDownloadBusy(false);
    }
  }

  async function save() {
    if (!cfg) return;
    const updated = await api.put<BackupSettings>("/system/backup-settings", cfg);
    setCfg(updated);
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  }

  async function runNow(email: boolean) {
    setRunBusy(true);
    setRunMsg(null);
    try {
      const { emailed } = await api.post<{ name: string; emailed: boolean }>("/system/backups/run", { email });
      setRunMsg(
        email && !emailed
          ? { ok: false, text: "Backup created, but not emailed: email is off or incomplete in Notifications." }
          : { ok: true, text: emailed ? "Backup created and sent via email." : "Backup created." }
      );
      loadFiles();
    } catch (err) {
      setRunMsg({ ok: false, text: errorMessage(err) });
    } finally {
      setRunBusy(false);
    }
  }

  return (
    <>
      <div className="card">
        <h2>On-demand backup</h2>
        <p className="hint" style={{ marginTop: -4, marginBottom: 12 }}>
          The data automatically survives a container/service update (it lives in a separate volume/data
          folder, not in the image or the program folder). This downloads a full backup (sensors, thresholds,
          readings, notifications, login) on the spot.
        </p>
        <p className="hint">
          Keep a copy of the <code>field-encryption-key</code> file from the server's data folder too, in a
          separate place. It isn't in the backup, and on another server two-factor login and the saved
          notification passwords don't work without it.
        </p>
        <button className="btn-primary" type="button" onClick={downloadNow} disabled={downloadBusy}>
          {downloadBusy ? "Preparing…" : "Download backup now"}
        </button>
        {downloadError && <div className="error">{downloadError}</div>}
      </div>

      {!cfg ? (
        <div className="card">
          <h2>Scheduled automatic backup</h2>
          <LoadStatus inline error={cfgError} onRetry={reloadCfg} />
        </div>
      ) : (
        <form
          className="card"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            saving.run(save);
          }}
        >
          <h2>Scheduled automatic backup</h2>
          <p className="hint" style={{ marginTop: -4 }}>
            Creates periodic copies in the server's data folder. You can also have them sent via email (uses
            the SMTP configuration in Notifications).
          </p>
          <label className="checkbox-row">
            <input type="checkbox" checked={cfg.enabled} onChange={(e) => setCfg({ ...cfg, enabled: e.target.checked })} />
            Enable automatic backup
          </label>
          <div className="form-row">
            <label>
              Every how many hours
              <input
                type="number"
                min={1}
                max={720}
                value={cfg.intervalHours}
                onChange={(e) => setCfg({ ...cfg, intervalHours: Number(e.target.value) })}
              />
            </label>
            <label>
              How many to keep (oldest ones get deleted)
              <input
                type="number"
                min={1}
                max={365}
                value={cfg.retentionCount}
                onChange={(e) => setCfg({ ...cfg, retentionCount: Number(e.target.value) })}
              />
            </label>
          </div>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={cfg.emailOnBackup}
              onChange={(e) => setCfg({ ...cfg, emailOnBackup: e.target.checked })}
            />
            Also send every automatic backup via email
          </label>
          {cfg.emailOnBackup && (
            <p className="hint" style={{ marginTop: -4 }}>
              ⚠️ The backup file is <strong>not encrypted</strong>: it contains every sensor's API key and the
              PRTG token in plain form, plus the admin password hash. Only the MFA secret and the
              SMTP/Telegram/Graph credentials inside it are encrypted. It's leaving this server for a
              third-party mailbox: only enable this if you trust that mailbox and its own security as much as
              you trust this server.
            </p>
          )}
          {cfg.lastBackupAt && (
            <p className="hint">Last automatic backup: {new Date(cfg.lastBackupAt).toLocaleString("it-IT")}</p>
          )}
          <div className="row-actions">
            <button className="btn-primary" type="submit" disabled={saving.busy}>
              Save
            </button>
            <button type="button" className="btn-ghost" onClick={() => runNow(cfg.emailOnBackup)} disabled={runBusy}>
              {runBusy ? "Creating…" : "Backup now"}
            </button>
            {saved && <span className="success-text">✓ saved</span>}
            {saving.error && <span className="error" role="alert">Not saved: {saving.error}</span>}
            {runMsg && <span className={runMsg.ok ? "success-text" : "error"}>{runMsg.text}</span>}
          </div>
        </form>
      )}

      <div className="card">
        <h2>Saved backups</h2>
        {!files || filesError ? (
          <LoadStatus inline error={filesError} onRetry={loadFiles} />
        ) : files.length === 0 ? (
          <p className="muted">No backups yet — enable the automatic one above or download a manual one.</p>
        ) : (
          <div className="stack-tight">
            {files.map((f) => (
              <div key={f.name} className="row-actions" style={{ justifyContent: "space-between" }}>
                <span className="mono small break-anywhere">{f.name}</span>
                <span className="muted small" style={{ whiteSpace: "nowrap" }}>
                  {formatSize(f.size)} — {new Date(f.createdAt).toLocaleString("it-IT")}
                </span>
                <a href={`/api/system/backups/${encodeURIComponent(f.name)}/download`} className="btn-link">
                  Download
                </a>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
