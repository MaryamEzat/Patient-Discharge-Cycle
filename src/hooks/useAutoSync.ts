import { useEffect, useRef } from "react";
import { dischargeService, type Patient } from "../services/dischargeService";
import { listStepChangesSince } from "../services/activityService";
import type { Scope } from "../scope/scope";

export const AUTO_SYNC_INTERVAL_MS = 30_000;

/**
 * Light auto-refresh for the worklist: every 30s (and when the tab becomes visible again) ask
 * Dataverse only for discharges and steps changed since the last check, instead of reloading
 * the whole list. Paused while the tab is hidden or `enabled` is false.
 */
export function useAutoSync({
  enabled,
  scope,
  onChanges,
  intervalMs = AUTO_SYNC_INTERVAL_MS,
}: {
  enabled: boolean;
  scope: Scope | null;
  /** Changed discharges, and the ids of discharges whose steps changed. */
  onChanges: (patients: Patient[], stepDischargeIds: string[]) => void;
  intervalMs?: number;
}) {
  const onChangesRef = useRef(onChanges);
  onChangesRef.current = onChanges;
  // Watermarks in server time (latest modifiedon seen). Start a little in the past so changes
  // made while the list was first loading are not missed; overlap is harmless (rows merge).
  const patientsAfter = useRef("");
  const stepsAfter = useRef("");

  useEffect(() => {
    const start = new Date(Date.now() - 2 * 60_000).toISOString();
    patientsAfter.current = start;
    stepsAfter.current = start;
  }, [scope]);

  useEffect(() => {
    if (!enabled || !scope) return;
    let running = false;
    let disposed = false;
    const controller = new AbortController();

    const tick = async () => {
      if (running || disposed || document.visibilityState === "hidden") return;
      running = true;
      try {
        const [patients, steps] = await Promise.all([
          dischargeService.listChangedSince(patientsAfter.current, scope, controller.signal),
          listStepChangesSince(stepsAfter.current, controller.signal),
        ]);
        if (disposed) return;
        const latestPatient = patients.reduce(
          (max, p) => (String(p.modifiedon || "") > max ? String(p.modifiedon) : max),
          "",
        );
        if (latestPatient) patientsAfter.current = latestPatient;
        if (steps.latest) stepsAfter.current = steps.latest;
        onChangesRef.current(patients, steps.dischargeIds);
      } catch (error) {
        if (!disposed) console.error("Auto-refresh failed", error);
      } finally {
        running = false;
      }
    };

    const timer = window.setInterval(tick, intervalMs);
    const onVisible = () => {
      if (document.visibilityState === "visible") void tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      disposed = true;
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, scope, intervalMs]);
}
