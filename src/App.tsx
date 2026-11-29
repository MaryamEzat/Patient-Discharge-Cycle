import { useCallback, useEffect, useRef, useState } from "react";
import { AppShell } from "./components/AppShell";
import type { Page } from "./components/NavigationRail";
import { useProgressiveDischarges } from "./hooks/useProgressiveDischarges";
import type { DischargeView, Filters } from "./services/dischargeService";
import { useDelayedDischarges } from "./hooks/useDelayedDischarges";
import { useAutoSync } from "./hooks/useAutoSync";
import {
  HOSPITALS,
  readTeamViewPreference,
  selectionFromMemberships,
  writeTeamViewPreference,
} from "./config/teamViews";
import {
  listHospitalTeamNames,
  listMyTeamNames,
} from "./services/activityService";
import { platformService } from "./services/platformService";
import { WorklistPage } from "./pages/WorklistPage";
import { PatientWorkspacePage } from "./pages/PatientWorkspacePage";
import { EarlyDischargePage } from "./pages/EarlyDischargePage";
import { EarlyDraftPage } from "./pages/EarlyDraftPage";
import { useScope } from "./scope/ScopeContext";
import { primeResource } from "./hooks/useResource";
import { earlyDraftKey } from "./services/earlyDischargeService";
import type { EgyptBusinessUnitEntityId, Scope } from "./scope/scope";

const emptyFilters = (): Filters => ({
  search: "",
  status: "",
  dischargeDate: "",
  businessUnit: "",
  team: "",
  unit: "",
  dischargeType: "",
  dateFrom: "",
  dateTo: "",
});

/** Main worklist filters, starting from the team (and hospital) this browser last chose. */
function initialFilters(scope: Scope | null): Filters {
  const team = readTeamViewPreference(scope);
  if (!team?.team) return emptyFilters();
  return {
    ...emptyFilters(),
    team: team.team,
    businessUnit:
      scope === "Egypt" ? (team.hospital as "" | EgyptBusinessUnitEntityId) : "",
  };
}

export default function App() {
  const { value: scope } = useScope();
  const previousScope = useRef<Scope | null>(scope);
  const [page, setPage] = useState<Page>("worklist");
  const [patientId, setPatientId] = useState("");
  const [draftId, setDraftId] = useState("");
  const [revision, setRevision] = useState(0);
  const [updated, setUpdated] = useState<Date>(() => new Date());
  const [worklistDirty, setWorklistDirty] = useState(false);
  const [worklistDataRevision, setWorklistDataRevision] = useState(0);
  const [worklistView, setWorklistView] = useState<DischargeView>("all");
  const [teamNames, setTeamNames] = useState<string[]>();
  const [filters, setFilters] = useState<Filters>(() => initialFilters(scope));
  const [delayedFilters, setDelayedFilters] = useState<Filters>(emptyFilters);
  // Discharges whose steps changed in Dataverse, so the worklist re-reads just those steps.
  const [stepChanges, setStepChanges] = useState<{ ids: string[]; revision: number }>({
    ids: [],
    revision: 0,
  });

  const progressive = useProgressiveDischarges(filters, scope);
  const delayed = useDelayedDischarges(
    page === "worklist" && worklistView === "delayed" && scope === "Egypt",
    scope,
  );

  // Auto-refresh while the worklist is on screen: only what changed since the last check.
  useAutoSync({
    enabled: page === "worklist",
    scope,
    onChanges: (patients, stepDischargeIds) => {
      progressive.applyChanges(patients);
      const ids = new Set([
        ...stepDischargeIds,
        ...patients.map((p) => p.crad2_patientdischargeid),
      ]);
      if (ids.size > 0) {
        if (worklistView === "delayed") delayed.refresh();
        setStepChanges((current) => ({ ids: [...ids], revision: current.revision + 1 }));
      }
      setUpdated(new Date());
    },
  });

  useEffect(() => {
    if (previousScope.current === scope) return;
    previousScope.current = scope;
    setPage("worklist");
    setPatientId("");
    setDraftId("");
    setWorklistView("all");
    setFilters(initialFilters(scope));
    setDelayedFilters(emptyFilters());
    setRevision((value) => value + 1);
    setWorklistDirty(false);
  }, [scope]);

  // Team names for the country, so the Team filter only offers teams that exist there.
  useEffect(() => {
    setTeamNames(undefined);
    if (!scope) return;
    let cancelled = false;
    listHospitalTeamNames(HOSPITALS[scope].map((h) => h.code))
      .then((names) => {
        if (!cancelled) setTeamNames(names);
      })
      .catch((error) => console.error("Loading team names failed", error));
    return () => {
      cancelled = true;
    };
  }, [scope]);

  // First visit with no saved choice: filter to the user's own team if they belong to exactly one.
  useEffect(() => {
    if (!scope || readTeamViewPreference(scope)) return;
    let cancelled = false;
    platformService
      .context()
      .then((context) => listMyTeamNames(context.user.objectId || ""))
      .then((names) => {
        const mine = selectionFromMemberships(names, scope);
        if (cancelled || !mine || readTeamViewPreference(scope)) return;
        writeTeamViewPreference(scope, mine);
        setFilters((current) =>
          current.team
            ? current
            : {
                ...current,
                team: mine.team,
                businessUnit:
                  scope === "Egypt"
                    ? (mine.hospital as "" | EgyptBusinessUnitEntityId)
                    : current.businessUnit,
              },
        );
      })
      .catch((error) => console.error("Loading your teams failed", error));
    return () => {
      cancelled = true;
    };
  }, [scope]);

  // Remember the team (and hospital) whenever the user changes the Team filter.
  const updateFilters = useCallback(
    (next: Filters) => {
      setFilters((current) => {
        if (
          next.team !== current.team ||
          (next.team && next.businessUnit !== current.businessUnit)
        )
          writeTeamViewPreference(scope, {
            team: next.team,
            hospital: next.team ? next.businessUnit : "",
          });
        return next;
      });
    },
    [scope],
  );

  const source =
    worklistView === "delayed"
      ? {
          rows: delayed.rows,
          loading: delayed.loading,
          backgroundLoading: delayed.refreshing,
          statusMessage: delayed.statusMessage,
          error: delayed.error,
          refresh: delayed.refresh,
          filters: delayedFilters,
          setFilters: setDelayedFilters,
        }
      : {
          rows: progressive.rows,
          loading: progressive.initialTodayLoading,
          backgroundLoading: progressive.backgroundHistoryLoading,
          statusMessage: progressive.statusMessage,
          error: progressive.error,
          refresh: progressive.refresh,
          filters,
          setFilters: updateFilters,
        };
  const refreshWorklist = source.refresh;

  useEffect(() => {
    if (page === "worklist" && worklistDirty) {
      setWorklistDirty(false);
      setWorklistDataRevision((value) => value + 1);
      refreshWorklist();
    }
  }, [page, worklistDirty, refreshWorklist]);

  // Also stamp a finished load with no rows, otherwise Refresh never moves the Updated time.
  useEffect(() => {
    if (
      progressive.rows.length > 0 ||
      (!progressive.initialTodayLoading && !progressive.backgroundHistoryLoading)
    )
      setUpdated(new Date());
  }, [
    progressive.rows,
    progressive.initialTodayLoading,
    progressive.backgroundHistoryLoading,
  ]);

  // The Delays view loads separately; stamp "Updated" whenever it finishes a load.
  useEffect(() => {
    setUpdated(new Date());
  }, [delayed.rows]);

  const refresh = () => {
    setRevision((v) => v + 1);
    if (page === "worklist") {
      source.refresh();
      // Also re-runs the column-filter queries (the worklist's only Refresh is this one now).
      setWorklistDataRevision((value) => value + 1);
    } else setWorklistDirty(true);
  };

  return (
    <AppShell
      page={page}
      navigate={setPage}
      refresh={refresh}
      updated={updated}
      pending={
        progressive.rows.filter((p) => p.crad2_status !== 408520002).length
      }
    >
      <div hidden={page !== "worklist"}>
        <WorklistPage
          view={worklistView}
          dataRevision={worklistDataRevision}
          setView={setWorklistView}
          canViewDelayed={scope === "Egypt"}
          rows={source.rows}
          loading={source.loading}
          backgroundLoading={source.backgroundLoading}
          statusMessage={source.statusMessage}
          error={source.error}
          refresh={source.refresh}
          filters={source.filters}
          setFilters={source.setFilters}
          teamNames={teamNames}
          stepChanges={stepChanges}
          open={(id) => {
            setPatientId(id);
            setPage("patient");
          }}
        />
      </div>
      {page === "patient" ? (
        <PatientWorkspacePage
          key={patientId}
          id={patientId}
          back={() => setPage("worklist")}
          revision={revision}
          onChanged={() => {
            setWorklistDirty(true);
            setUpdated(new Date());
          }}
        />
      ) : page === "early" ? (
        <EarlyDischargePage
          revision={revision}
          open={(d) => {
            // The draft opens with the list's row at once; the page re-reads it in the background.
            primeResource(earlyDraftKey(d.and_earlydischargeid), d);
            setDraftId(d.and_earlydischargeid);
            setPage("draft");
          }}
        />
      ) : page === "draft" ? (
        <EarlyDraftPage
          key={draftId}
          id={draftId}
          revision={revision}
          back={() => {
            setRevision((v) => v + 1);
            setPage("early");
          }}
        />
      ) : null}
    </AppShell>
  );
}
