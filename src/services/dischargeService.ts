import type { Crad2_patientdischarges } from "../generated/models/Crad2_patientdischargesModel";
import { CONFIG } from "../config/reference";
import { tables, selectFields, guid } from "../config/schema";
import { allPages, escapeOData, unwrap } from "./data";
import { getItemOrg, listRecordsOrg } from "./dataverseAdapter";
import { getPatientDisplayData } from "../presentation/reference";
import { dateKey } from "../presentation/format";
import type { EgyptBusinessUnitEntityId, Scope } from "../scope/scope";
import {
  OPEN_DISCHARGE_STATUSES,
  matchesTeamView,
  teamView,
} from "../config/teamViews";
import { egyptDischargeDelayState } from "./egyptDischargeDelay";

export type Patient = Crad2_patientdischarges;
export type DischargeView = "all" | "delayed";

// Same criteria as the model-driven "Delayed EGY Cases" view: Egypt hospitals whose current
// discharge TAT is over 120, whatever the status or date.
export const DELAYED_EGYPT_FILTER =
  "cr301_currentdischargetat gt 120 and (new_entityid eq '1' or new_entityid eq '2' or new_entityid eq '4')";
const DELAYED_EGYPT_ORDER = ["new_lastactivity desc", "crad2_patientdischargeid asc"];

export function columnFilterForView(view: DischargeView, columnFilter: string) {
  return view === "delayed"
    ? `(${DELAYED_EGYPT_FILTER}) and (${columnFilter})`
    : columnFilter;
}

const select = selectFields(tables.patient, [
  ...Object.values(CONFIG.fields),
  ...Object.values(CONFIG.patientAliases).flat(),
  ...Object.values(CONFIG.patientFieldAliases).flat(),
  "_ownerid_value",
  "owneridname",
  "owneridtype",
  "modifiedon",
  "versionnumber",
  "statecode",
  "statuscode",
  "new_gender",
  "new_entityid",
]);

// List queries leave out the Patient Code lookup: selecting it makes Dataverse return 250-row
// pages at ~15-20s each (5,000 rows in ~5s without it). The worklist does not show it; the
// patient page loads the full record (dischargeService.get) including it.
const listSelect = select.filter((column) => column !== "_and_patientcode_value");

/** Country on the server: AHJ (102) is Saudi Arabia; every other hospital is Egypt. */
export function scopeFilter(scope: Scope) {
  return scope === "Saudi Arabia"
    ? "new_entityid eq '102'"
    : "(new_entityid ne '102' or new_entityid eq null)";
}
const inScope = (scope: Scope, filter: string) =>
  `(${scopeFilter(scope)}) and (${filter})`;
// Cheap, newest-first order for large result sets (history, column filters).
const NEWEST_FIRST = ["createdon desc", "crad2_patientdischargeid asc"];

const DEFAULT_PATIENT_ORDER = [
  "new_lastactivity desc",
  "modifiedon desc",
  "createdon desc",
  "crad2_patientdischargeid asc",
];

export function getLocalDateRangeISO(daysAgo = 0) {
  const now = new Date();
  const start = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - daysAgo,
    0,
    0,
    0,
    0,
  );
  const end = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - daysAgo + 1,
    0,
    0,
    0,
    0,
  );
  return {
    startISO: start.toISOString(),
    endISO: end.toISOString(),
    start,
    end,
  };
}

export function getDateRangeFromStrISO(dateStr: string) {
  const parts = dateStr.split("-").map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return null;
  const [year, month, day] = parts;
  const start = new Date(year, month - 1, day, 0, 0, 0, 0);
  const end = new Date(year, month - 1, day + 1, 0, 0, 0, 0);
  return {
    startISO: start.toISOString(),
    endISO: end.toISOString(),
  };
}

export function mergeAndSortPatients(
  existing: Patient[],
  incoming: Patient[],
): Patient[] {
  const map = new Map<string, Patient>();
  for (const r of existing) {
    if (r.crad2_patientdischargeid) {
      map.set(r.crad2_patientdischargeid, r);
    }
  }
  for (const r of incoming) {
    if (r.crad2_patientdischargeid) {
      const previous = map.get(r.crad2_patientdischargeid);
      map.set(
        r.crad2_patientdischargeid,
        previous && patientVersion(previous) > patientVersion(r) ? previous : r,
      );
    }
  }
  return sortPatientsByLatestActivity(map.values());
}

function timestamp(value: string | undefined) {
  const parsed = Date.parse(value || "");
  return Number.isFinite(parsed) ? parsed : 0;
}

function patientVersion(row: Patient) {
  return Number(row.versionnumber || 0) || timestamp(row.modifiedon);
}

export function latestPatientActivityTime(row: Patient) {
  return (
    timestamp(row.new_lastactivity) ||
    timestamp(row.modifiedon) ||
    timestamp(row.createdon)
  );
}

export function sortPatientsByLatestActivity(rows: Iterable<Patient>) {
  return Array.from(rows).sort(
    (a, b) =>
      latestPatientActivityTime(b) - latestPatientActivityTime(a) ||
      a.crad2_patientdischargeid.localeCompare(b.crad2_patientdischargeid),
  );
}

export function buildSearchFilter(term: string): string {
  const safe = escapeOData(term.trim());
  // crad2_visitid is the visit column on crad2_patientdischarge (and_visitid belongs to the inpatient
  // list); an unknown column makes Dataverse reject the whole search.
  return `contains(crad2_patientname, '${safe}') or contains(new_patientid, '${safe}') or contains(crad2_visitid, '${safe}') or contains(crad2_phonenumber, '${safe}')`;
}

export const dischargeService = {
  async listToday(
    scope: Scope,
    signal?: AbortSignal,
    onProgress?: (loaded: number) => void,
  ) {
    const { startISO, endISO } = getLocalDateRangeISO(0);
    const filter = inScope(scope, `createdon ge ${startISO} and createdon lt ${endISO}`);
    const rows = await allPages(
      (opts) => listRecordsOrg<Patient>(tables.patient, opts),
      {
        select: listSelect,
        filter,
        orderBy: [
          "new_lastactivity desc",
          "modifiedon desc",
          "createdon desc",
          "crad2_patientdischargeid asc",
        ],
      },
      signal,
      onProgress,
    );
    return mergeAndSortPatients([], rows);
  },

  async listForDay(
    daysAgo: number,
    scope: Scope,
    signal?: AbortSignal,
    onProgress?: (loaded: number) => void,
  ) {
    const { startISO, endISO } = getLocalDateRangeISO(daysAgo);
    const filter = inScope(scope, `createdon ge ${startISO} and createdon lt ${endISO}`);
    const rows = await allPages(
      (opts) => listRecordsOrg<Patient>(tables.patient, opts),
      {
        select: listSelect,
        filter,
        orderBy: [
          "new_lastactivity desc",
          "modifiedon desc",
          "createdon desc",
          "crad2_patientdischargeid asc",
        ],
      },
      signal,
      onProgress,
    );
    return mergeAndSortPatients([], rows);
  },

  /** Older history, newest first; `onPage` receives each page as soon as it arrives. */
  async listOlderThan(
    beforeISO: string,
    scope: Scope,
    signal?: AbortSignal,
    onProgress?: (loaded: number) => void,
    onPage?: (rows: Patient[]) => void,
  ) {
    const filter = inScope(scope, `createdon lt ${beforeISO}`);
    const rows = await allPages(
      (opts) => listRecordsOrg<Patient>(tables.patient, opts),
      { select: listSelect, filter, orderBy: NEWEST_FIRST },
      signal,
      onProgress,
      onPage,
    );
    return mergeAndSortPatients([], rows);
  },

  async listForDateStr(dateStr: string, scope: Scope, signal?: AbortSignal) {
    const range = getDateRangeFromStrISO(dateStr);
    if (!range) return [];
    const filter = inScope(
      scope,
      `createdon ge ${range.startISO} and createdon lt ${range.endISO}`,
    );
    const rows = await allPages(
      (opts) => listRecordsOrg<Patient>(tables.patient, opts),
      {
        select: listSelect,
        filter,
        orderBy: [
          "new_lastactivity desc",
          "modifiedon desc",
          "createdon desc",
          "crad2_patientdischargeid asc",
        ],
      },
      signal,
    );
    return mergeAndSortPatients([], rows);
  },

  async searchServer(term: string, scope: Scope, signal?: AbortSignal) {
    if (!term.trim()) return [];
    const filter = inScope(scope, buildSearchFilter(term));
    const rows = await allPages(
      (opts) => listRecordsOrg<Patient>(tables.patient, opts),
      {
        select: listSelect,
        filter,
        orderBy: [
          "new_lastactivity desc",
          "modifiedon desc",
          "createdon desc",
          "crad2_patientdischargeid asc",
        ],
      },
      signal,
    );
    return mergeAndSortPatients([], rows);
  },

  async listDelayedEgypt(
    signal?: AbortSignal,
    onProgress?: (loaded: number) => void,
  ) {
    const rows = await allPages(
      (opts) => listRecordsOrg<Patient>(tables.patient, opts),
      {
        select: listSelect,
        filter: DELAYED_EGYPT_FILTER,
        orderBy: DELAYED_EGYPT_ORDER,
      },
      signal,
      onProgress,
    );
    return sortDelayedPatients(rows);
  },

  /**
   * Every open (Pending / In Progress) discharge in a country, whatever its date. Loaded right
   * after today's records so the Team filter is complete without waiting for older history.
   */
  async listOpen(
    scope: Scope,
    signal?: AbortSignal,
    onProgress?: (loaded: number) => void,
  ) {
    const statuses = OPEN_DISCHARGE_STATUSES.map((s) => `crad2_status eq ${s}`).join(" or ");
    const rows = await allPages(
      (opts) => listRecordsOrg<Patient>(tables.patient, opts),
      // No server $orderby: the rows are sorted here (latest activity first).
      { select: listSelect, filter: inScope(scope, statuses) },
      signal,
      onProgress,
    );
    return mergeAndSortPatients([], rows);
  },

  async listForColumnFilters(
    view: DischargeView,
    columnFilter: string,
    scope: Scope,
    signal?: AbortSignal,
  ) {
    if (!columnFilter) return [];
    const filter = inScope(scope, columnFilterForView(view, columnFilter));
    const rows = await allPages(
      (opts) => listRecordsOrg<Patient>(tables.patient, opts),
      {
        select: listSelect,
        filter,
        orderBy: view === "delayed" ? DELAYED_EGYPT_ORDER : NEWEST_FIRST,
      },
      signal,
    );
    return view === "delayed"
      ? sortDelayedPatients(rows)
      : mergeAndSortPatients([], rows);
  },

  async list(signal?: AbortSignal, onProgress?: (loaded: number) => void) {
    const rows = await allPages(
      (opts) => listRecordsOrg<Patient>(tables.patient, opts),
      {
        select,
        orderBy: DEFAULT_PATIENT_ORDER,
      },
      signal,
      onProgress,
    );
    return sortPatientsByLatestActivity(rows);
  },

  /** Discharges in the country changed after `afterISO` (server time), for auto-refresh. */
  async listChangedSince(afterISO: string, scope: Scope, signal?: AbortSignal) {
    return allPages(
      (opts) => listRecordsOrg<Patient>(tables.patient, opts),
      { select: listSelect, filter: inScope(scope, `modifiedon gt ${afterISO}`) },
      signal,
    );
  },

  /** One discharge, without Patient Code: that lookup alone takes ~0.9s, the rest ~0.15s. */
  async get(id: string) {
    return unwrap(
      await getItemOrg<Patient>(tables.patient, guid(id), { select: listSelect }),
      "Loading patient",
    );
  },

  /** Patient Code only (slow lookup), loaded beside the patient page instead of blocking it. */
  async getPatientCode(id: string): Promise<Partial<Patient>> {
    const row = unwrap(
      await getItemOrg<Patient>(tables.patient, guid(id), {
        select: ["_and_patientcode_value"],
      }),
      "Loading patient code",
    ) as unknown as Record<string, unknown>;
    // The value plus its annotations (display name, lookup table), which the screens read.
    return Object.fromEntries(
      Object.entries(row).filter(([key]) => key.startsWith("_and_patientcode_value")),
    ) as Partial<Patient>;
  },
};

export interface Filters {
  search: string;
  status: string;
  dischargeDate: string;
  businessUnit: "" | EgyptBusinessUnitEntityId;
  /** Team filter (TEAM_VIEWS key): that team's open cases, as in the model-driven Pendings views. */
  team: string;
  unit: string;
  dischargeType: string;
  dateFrom: string;
  dateTo: string;
}

export function isDelayedEgyptPatient(row: Patient, now = new Date()) {
  return egyptDischargeDelayState(row, now).isClinicalDischargeDelayed;
}

/** Latest activity first, as the model-driven "Delayed EGY Cases" view orders them. */
export function sortDelayedPatients(rows: Patient[]) {
  return [...rows].sort(
    (a, b) =>
      timestamp(b.new_lastactivity) - timestamp(a.new_lastactivity) ||
      a.crad2_patientdischargeid.localeCompare(b.crad2_patientdischargeid),
  );
}

export function filterPatients(rows: Patient[], filters: Filters) {
  const team = teamView(filters.team);
  return rows.filter((r) => {
    if (
      team &&
      (!OPEN_DISCHARGE_STATUSES.includes(r.crad2_status as never) ||
        !matchesTeamView(r, team))
    )
      return false;
    if (
      filters.businessUnit !== "" &&
      String(r.new_entityid ?? "").trim() !== filters.businessUnit
    )
      return false;
    if (filters.status !== "" && String(r.crad2_status) !== filters.status)
      return false;
    if (filters.unit && String(r.new_nursestation || "") !== filters.unit)
      return false;
    if (
      filters.dischargeType &&
      String(r.and_dischargetype || "") !== filters.dischargeType
    )
      return false;
    if (
      filters.dischargeDate &&
      dateKey(r.crad2_dischargedate || r.and_physiciandischargedate) !==
        filters.dischargeDate
    )
      return false;
    const physicianDate = dateKey(
      r.and_physiciandischargedate || r.crad2_dischargedate,
    );
    if (
      filters.dateFrom &&
      (!physicianDate || physicianDate < filters.dateFrom)
    )
      return false;
    if (filters.dateTo && (!physicianDate || physicianDate > filters.dateTo))
      return false;
    return (
      !filters.search.trim() ||
      Object.values(getPatientDisplayData(r))
        .join(" ")
        .toLowerCase()
        .includes(filters.search.trim().toLowerCase())
    );
  });
}

export { select as patientSelect };
