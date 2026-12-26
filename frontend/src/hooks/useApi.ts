import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "../api/client";

// Loads one resource when the component appears. While `data` is null, show
// <LoadStatus error={error} onRetry={reload} />.
export function useApi<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setError(null);
    try {
      setData(await api.get<T>(path));
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [path]);

  useEffect(() => {
    reload();
  }, [reload]);

  return { data, setData, error, reload };
}
