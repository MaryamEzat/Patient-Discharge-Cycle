import { useEffect, useRef, useState, useCallback } from "react";
import {
  dischargeService,
  mergeAndSortPatients,
  getLocalDateRangeISO,
  type Patient,
  type Filters,
} from "../services/dischargeService";
import type { Scope } from "../scope/scope";

export interface ProgressiveDischargesResult {
  rows: Patient[];
  initialTodayLoading: boolean;
  backgroundHistoryLoading: boolean;
  statusMessage: string;
  error: unknown;
  refresh: () => void;
  /** Merge rows changed in Dataverse (auto-refresh) without reloading the list. */
  applyChanges: (changed: Patient[]) => void;
}

/**
 * Today's discharges first (the list is usable as soon as they arrive), then every open case,
 * then each of the last 7 days, then older history newest-first, added page by page.
 * Every query is limited to the selected country on the server.
 */
export function useProgressiveDischarges(
  filters: Filters,
  scope: Scope | null,
): ProgressiveDischargesResult {
  const [rows, setRows] = useState<Patient[]>([]);
  const [initialTodayLoading, setInitialTodayLoading] = useState(true);
  const [backgroundHistoryLoading, setBackgroundHistoryLoading] =
    useState(false);
  const [statusMessage, setStatusMessage] = useState(
    "Loading today's discharges...",
  );
  const [error, setError] = useState<unknown>(null);

  const activeControllerRef = useRef<AbortController | null>(null);
  const currentSearchRef = useRef<string>("");
  const currentDateFilterRef = useRef<string>("");

  const loadData = useCallback(
    (preserveRows = false) => {
      if (activeControllerRef.current) {
        activeControllerRef.current.abort();
      }
      const controller = new AbortController();
      activeControllerRef.current = controller;
      const signal = controller.signal;
      currentSearchRef.current = "";
      currentDateFilterRef.current = "";

      if (!scope) {
        setRows([]);
        setInitialTodayLoading(false);
        setBackgroundHistoryLoading(false);
        setStatusMessage("");
        return;
      }

      if (preserveRows) {
        setInitialTodayLoading(false);
        setBackgroundHistoryLoading(true);
        setStatusMessage("Refreshing discharges in the background...");
      } else {
        setRows([]);
        setInitialTodayLoading(true);
        setBackgroundHistoryLoading(false);
        setStatusMessage("Loading today's discharges...");
      }
      setError(null);

      // Merge rather than replace, so rows found by a server search while history is still
      // streaming are not wiped by the next chunk.
      const show = (incoming: Patient[]) => {
        if (incoming.length > 0)
          setRows((previous) => mergeAndSortPatients(previous, incoming));
      };

      (async () => {
        try {
          // Step 1: today
          const todayRows = await dischargeService.listToday(scope, signal);
          if (signal.aborted) return;
          show(todayRows);
          if (!preserveRows) setInitialTodayLoading(false);
          const countToday = todayRows.length;
          setBackgroundHistoryLoading(true);
          setStatusMessage(
            preserveRows
              ? "Refreshing earlier discharges in the background..."
              : `${countToday} discharges today • Loading earlier records in background...`,
          );

          let cumulativeRows = todayRows;
          let refreshComplete = true;

          // Step 1b: every open case, whatever its date (~1s), so the Team filter and its counts
          // are complete without waiting for the older history below.
          try {
            const openRows = await dischargeService.listOpen(scope, signal);
            if (signal.aborted) return;
            cumulativeRows = mergeAndSortPatients(cumulativeRows, openRows);
            show(openRows);
          } catch {
            if (signal.aborted) return;
            refreshComplete = false;
          }

          // Step 2: each of the last 7 days
          for (let daysAgo = 1; daysAgo <= 7; daysAgo++) {
            if (signal.aborted) return;
            try {
              const dayRows = await dischargeService.listForDay(
                daysAgo,
                scope,
                signal,
              );
              if (signal.aborted) return;
              cumulativeRows = mergeAndSortPatients(cumulativeRows, dayRows);
              show(dayRows);
            } catch {
              // A single day failing does not stop the rest of the history.
              if (signal.aborted) return;
              refreshComplete = false;
            }
          }

          // Step 3: older history, newest first, shown page by page as it arrives
          if (!signal.aborted) {
            const { startISO: day7StartISO } = getLocalDateRangeISO(7);
            try {
              await dischargeService.listOlderThan(
                day7StartISO,
                scope,
                signal,
                (loaded) => {
                  if (!signal.aborted && !preserveRows)
                    setStatusMessage(
                      `${countToday} discharges today • ${loaded.toLocaleString()} earlier records loaded, loading more...`,
                    );
                },
                (page) => {
                  if (signal.aborted) return;
                  cumulativeRows = mergeAndSortPatients(cumulativeRows, page);
                  show(page);
                },
              );
            } catch {
              if (signal.aborted) return;
              refreshComplete = false;
            }
          }

          if (!signal.aborted) {
            // A complete refresh replaces the list, so records removed in Dataverse disappear.
            if (preserveRows && refreshComplete) setRows(cumulativeRows);
            setBackgroundHistoryLoading(false);
            setStatusMessage("");
          }
        } catch (err) {
          if (!signal.aborted) {
            console.error("Failed loading patient discharges", err);
            if (!preserveRows) setError(err);
            setInitialTodayLoading(false);
            setBackgroundHistoryLoading(false);
            setStatusMessage("");
          }
        }
      })();
    },
    [scope],
  );

  // Initial load on mount
  useEffect(() => {
    loadData();
    return () => {
      if (activeControllerRef.current) {
        activeControllerRef.current.abort();
      }
    };
  }, [loadData]);

  // Server-side Date Filter query trigger (the date may be older than what has loaded so far)
  useEffect(() => {
    const selectedDate = filters.dischargeDate;
    if (
      scope &&
      selectedDate &&
      selectedDate !== currentDateFilterRef.current
    ) {
      currentDateFilterRef.current = selectedDate;
      const controller = new AbortController();
      dischargeService
        .listForDateStr(selectedDate, scope, controller.signal)
        .then((dateRows) => {
          if (dateRows.length > 0) {
            setRows((prev) => mergeAndSortPatients(prev, dateRows));
          }
        })
        .catch((e) => console.error("Server date query failed", e));
      return () => controller.abort();
    }
  }, [filters.dischargeDate, scope]);

  // Server-side Search query trigger for terms not in client dataset
  useEffect(() => {
    const term = filters.search.trim();
    if (scope && term.length >= 2 && term !== currentSearchRef.current) {
      currentSearchRef.current = term;
      const timer = setTimeout(() => {
        const controller = new AbortController();
        dischargeService
          .searchServer(term, scope, controller.signal)
          .then((searchRows) => {
            if (searchRows.length > 0) {
              setRows((prev) => mergeAndSortPatients(prev, searchRows));
            }
          })
          .catch((e) => console.error("Server search query failed", e));
      }, 400);
      return () => clearTimeout(timer);
    }
  }, [filters.search, scope]);

  const refresh = useCallback(() => {
    loadData(true);
  }, [loadData]);

  const applyChanges = useCallback((changed: Patient[]) => {
    if (changed.length > 0)
      setRows((previous) => mergeAndSortPatients(previous, changed));
  }, []);

  return {
    rows,
    initialTodayLoading,
    backgroundHistoryLoading,
    statusMessage,
    error,
    refresh,
    applyChanges,
  };
}
