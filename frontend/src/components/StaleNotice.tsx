// Shown above data that is on screen but could not be refreshed. Without it
// a monitoring page with old readings looks exactly like a healthy one.
export default function StaleNotice({ error, lastUpdate }: { error: string | null; lastUpdate: Date | null }) {
  if (!error) return null;
  return (
    <p className="notice notice-error" role="alert">
      These data may be out of date. The last refresh failed: {error}.
      {lastUpdate && <> Last complete update: {lastUpdate.toLocaleTimeString("it-IT")}.</>}
    </p>
  );
}
