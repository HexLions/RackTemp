// What a page or a card shows while it has no data yet: "Loading…", or why
// the data didn't arrive and a way to ask for it again.
export default function LoadStatus({
  error,
  onRetry,
  inline = false,
}: {
  error: string | null;
  onRetry: () => void;
  inline?: boolean;
}) {
  const content = error ? (
    <div className="load-status" role="alert">
      <p className="error">Couldn't load the data: {error}.</p>
      <button type="button" className="btn-ghost" onClick={onRetry}>
        Try again
      </button>
    </div>
  ) : (
    <p className="muted">Loading…</p>
  );
  return inline ? content : <div className="center-screen">{content}</div>;
}
