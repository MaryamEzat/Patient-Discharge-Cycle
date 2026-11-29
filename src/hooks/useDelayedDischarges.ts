import { useCallback, useEffect, useRef, useState } from "react";
import { dischargeService, type Patient } from "../services/dischargeService";

export interface DelayedDischargesResult {
  rows: Patient[];
  loading: boolean;
  refreshing: boolean;
  statusMessage: string;
  error: unknown;
  refresh: () => void;
}

type Loader = (
  signal: AbortSignal,
  onProgress: (loaded: number) => void,
) => Promise<Patient[]>;

/**
 * Loads a server-side discharge view while it is shown, re-querying each time it is shown again
 * (so time-based state stays current) and keeping the old rows visible during a refresh.
 */
function useServerDischargeView(
  enabled: boolean,
  cacheKey: string | null,
  loader: Loader,
  label: string,
): DelayedDischargesResult {
  const [rows, setRows] = useState<Patient[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [error, setError] = useState<unknown>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const loadedCacheKeyRef = useRef<string | null>(null);
  const hasRowsRef = useRef(false);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;

  const load = useCallback(
    (force = false) => {
      if (!enabled) return;
      if (!force && loadedCacheKeyRef.current === cacheKey) return;
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      const preserveRows = force && hasRowsRef.current;
      setLoading(!preserveRows);
      setRefreshing(preserveRows);
      setError(null);
      setStatusMessage(`Loading ${label}...`);
      loaderRef
        .current(controller.signal, (loaded) =>
          setStatusMessage(
            `Loading ${label}... ${loaded.toLocaleString()} records retrieved.`,
          ),
        )
        .then((result) => {
          if (!controller.signal.aborted) {
            setRows(result);
            hasRowsRef.current = true;
            loadedCacheKeyRef.current = cacheKey;
          }
        })
        .catch((reason) => {
          if (!controller.signal.aborted) {
            console.error(`Failed loading ${label}`, reason);
            if (!preserveRows) setError(reason);
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setLoading(false);
            setRefreshing(false);
            setStatusMessage("");
          }
        });
    },
    [cacheKey, enabled, label],
  );

  useEffect(() => {
    load(loadedCacheKeyRef.current === cacheKey);
    return () => controllerRef.current?.abort();
  }, [load]);

  const refresh = useCallback(() => load(true), [load]);

  return { rows, loading, refreshing, statusMessage, error, refresh };
}

export function useDelayedDischarges(
  enabled: boolean,
  cacheKey: string | null,
): DelayedDischargesResult {
  return useServerDischargeView(
    enabled,
    cacheKey,
    (signal, onProgress) => dischargeService.listDelayedEgypt(signal, onProgress),
    "clinical discharge delays",
  );
}
