import { useState } from "react";
import { api, errorMessage, HttpsSettings, NetworkInfo } from "../../api/client";
import CopyField from "../../components/CopyField";
import LoadStatus from "../../components/LoadStatus";
import { useApi } from "../../hooks/useApi";

export default function NetworkSection() {
  const https = useApi<HttpsSettings>("/system/https-settings");
  const net = useApi<NetworkInfo>("/system/network-info");
  const settings = https.data;
  const network = net.data;
  const [regenerating, setRegenerating] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function regenerateCert() {
    setRegenerating(true);
    setMsg(null);
    try {
      await api.post("/system/https-settings/regenerate-cert");
      https.reload();
      setMsg({ ok: true, text: "New certificate generated. Restart the app to start serving it." });
    } catch (err) {
      setMsg({ ok: false, text: errorMessage(err) });
    } finally {
      setRegenerating(false);
    }
  }

  if (!settings) return <LoadStatus inline error={https.error} onRetry={https.reload} />;

  return (
    <>
      <div className="card">
        <h2>Dashboard address</h2>
        <p className="hint" style={{ marginTop: -4, marginBottom: 12 }}>
          Use one of these to reach the dashboard from another device on the LAN, and to fill in the
          IP field on a sensor's setup portal — not "localhost", which only ever means the machine
          you're browsing from itself (the Windows tray app in particular always shows "localhost"
          in its own window, regardless of which machine the server actually runs on).
        </p>
        {!network ? (
          <LoadStatus inline error={net.error} onRetry={net.reload} />
        ) : network.ips.length > 0 ? (
          network.ips.map((ip) => <CopyField key={ip} label="Address" value={`https://${ip}:${network.port}`} />)
        ) : (
          <p className="hint">No LAN address detected on this machine.</p>
        )}
      </div>

      <div className="card">
        <h2>HTTPS</h2>
        <p className="hint" style={{ marginTop: -4, marginBottom: 12 }}>
          The app is always served over HTTPS, using a self-signed certificate it generates and
          manages on its own — no domain or external certificate authority needed, no toggle to set.
          Browsers show a "not secure" / self-signed warning the first time you connect (expected:
          accept/continue past it, or import the certificate as trusted if you'd rather not see it
          again). This also applies to sensors, PRTG/Prometheus/Zabbix integrations, and anything
          else pointed at this server — see the README if you're updating an existing setup that
          was on plain HTTP before.
        </p>

        {settings.cert.exists && (
          <p className="hint" style={{ marginTop: 12 }}>
            Certificate generated {new Date(settings.cert.generatedAt!).toLocaleString("it-IT")}.
            <br />
            <span className="mono small break-anywhere">{settings.cert.fingerprint}</span>
          </p>
        )}

        <div className="row-actions" style={{ marginTop: 12 }}>
          <button type="button" className="btn-ghost" onClick={regenerateCert} disabled={regenerating}>
            {regenerating ? "Generating…" : "Regenerate certificate"}
          </button>
          {msg && <span className={msg.ok ? "success-text" : "error"}>{msg.text}</span>}
        </div>
        <p className="hint" style={{ marginTop: 8 }}>
          Regenerate if the device's LAN IP changed since the certificate was created (its address list
          won't match anymore) — needs a restart to actually be served, and any sensor with a pinned
          fingerprint (setup portal) needs it updated too, or it'll refuse to send data.
        </p>
      </div>
    </>
  );
}
