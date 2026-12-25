import { api, IntegrationSettings } from "../../api/client";
import CopyField from "../../components/CopyField";
import LoadStatus from "../../components/LoadStatus";
import { useAction } from "../../hooks/useAction";
import { useApi } from "../../hooks/useApi";
import { useDashboardOrigin } from "../../hooks/useDashboardOrigin";

export default function IntegrationsSection() {
  const { data: settings, setData: setSettings, error: loadError, reload } = useApi<IntegrationSettings>("/integrations");
  const { busy, error, run } = useAction();
  const dashboardOrigin = useDashboardOrigin();

  async function regenerate() {
    if (!confirm("Regenerate the PRTG token? The existing aggregated PRTG sensor will stop working until you update the URL.")) return;
    setSettings(await api.post<IntegrationSettings>("/integrations/regenerate-prtg-token"));
  }

  if (!settings) return <LoadStatus error={loadError} onRetry={reload} />;

  const prtgUrl = `${dashboardOrigin}/api/prtg/all?key=${settings.prtgToken}`;
  const metricsUrl = `${dashboardOrigin}/metrics`;
  const dashboardHost = dashboardOrigin.replace(/^https?:\/\//, "");

  return (
    <>
      <div className="card">
        <h2>PRTG</h2>
        <p className="hint" style={{ marginTop: -4 }}>
          Create a single <strong>"HTTP Data Advanced"</strong> sensor (or "REST Custom") in PRTG pointed at
          this URL: every configured rack sensor shows up as a Temperature/Humidity/Age channel pair, with no
          need to create one per device.
        </p>
        <CopyField label="Aggregated PRTG sensor URL" value={prtgUrl} />
        <div className="row-actions">
          <button type="button" className="btn-ghost" onClick={() => run(regenerate)} disabled={busy}>
            Regenerate token
          </button>
          {error && <span className="error" role="alert">{error}</span>}
        </div>
      </div>

      <div className="card">
        <h2>Prometheus, Grafana, Zabbix, Uptime Kuma</h2>
        <p className="hint" style={{ marginTop: -4 }}>
          Standard Prometheus-format endpoint: add it as a scrape target and every sensor shows up on its own
          at the first data point, with no per-sensor configuration in the monitoring tool.
        </p>
        <CopyField label="Metrics endpoint" value={metricsUrl} />
        <p className="hint" style={{ marginBottom: 6 }}>
          Example <code>prometheus.yml</code>:
        </p>
        <pre className="code-block">
          <code>{`scrape_configs:\n  - job_name: rack-temp-monitor\n    static_configs:\n      - targets: ["${dashboardHost}"]`}</code>
        </pre>
      </div>
    </>
  );
}
