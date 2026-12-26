import { useCallback, useRef, useState } from "react";
import { errorMessage } from "../api/client";

// Runs a save/delete/... started by a button, keeping track of whether it is
// still going and of why it failed, so the page can show both. A second
// click while the first request is running is ignored.
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);

  const run = useCallback(async (action: () => Promise<unknown>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, []);

  return { busy, error, run };
}
