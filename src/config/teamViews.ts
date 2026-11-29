import type { Patient } from "../services/dischargeService";
import { EGYPT_BUSINESS_UNITS, type Scope } from "../scope/scope";

/**
 * Team "Pendings" views, mirroring the model-driven views of the same name: open discharges
 * (Pending or In Progress) whose owner name contains the team name. Billing leaves out cases
 * waiting on Outpatient Pharmacy, and Outpatient Pharmacy adds them.
 */
export interface TeamViewDefinition {
  key: string;
  label: string;
  match: string;
  outpatientPharmacyFlag?: "include" | "exclude";
}

export const TEAM_VIEWS: readonly TeamViewDefinition[] = [
  { key: "nursing", label: "Nursing", match: "Nursing" },
  { key: "billing", label: "Billing", match: "Billing", outpatientPharmacyFlag: "exclude" },
  { key: "front-office", label: "Front Office", match: "Front Office" },
  { key: "house-keeping", label: "House Keeping", match: "House Keeping" },
  { key: "px", label: "PX", match: "PX" },
  { key: "duty-manager", label: "Duty Manager", match: "Duty Manager" },
  { key: "inpatient-pharmacy", label: "Inpatient Pharmacy", match: "Inpatient Pharmacy" },
  { key: "pricing", label: "Pricing", match: "Pricing" },
  { key: "insurance", label: "Insurance", match: "Insurance" },
  {
    key: "outpatient-pharmacy",
    label: "Outpatient Pharmacy",
    match: "Outpatient Pharmacy",
    outpatientPharmacyFlag: "include",
  },
];

/** Hospitals per country: team names start with the code ("AMH-Nursing"); records carry new_entityid. */
export const HOSPITALS: Record<Scope, readonly { code: string; entityId: string }[]> = {
  "Saudi Arabia": [{ code: "AHJ", entityId: "102" }],
  Egypt: EGYPT_BUSINESS_UNITS.map((unit) => ({ code: unit.label, entityId: unit.entityId })),
};

/** `team` "" = every team (All Pending Requests); `hospital` "" = every hospital in the country. */
export interface TeamSelection {
  team: string;
  hospital: string;
}

export const OPEN_DISCHARGE_STATUSES = [408520000, 408520001] as const;

const FORMATTED = "@OData.Community.Display.V1.FormattedValue";
const lower = (value: unknown) => String(value ?? "").toLowerCase();

function ownerName(row: Patient) {
  const r = row as unknown as Record<string, unknown>;
  return lower(r[`_ownerid_value${FORMATTED}`] ?? r.owneridname);
}

function waitsOnOutpatientPharmacy(row: Patient) {
  return lower(row.new_outpatientpharmacypending).includes("outpatient pharmacy");
}

export function teamView(key: string) {
  return TEAM_VIEWS.find((view) => view.key === key);
}

export function matchesTeamView(row: Patient, view: TeamViewDefinition) {
  const owned = ownerName(row).includes(view.match.toLowerCase());
  if (view.outpatientPharmacyFlag === "exclude")
    return owned && !waitsOnOutpatientPharmacy(row);
  if (view.outpatientPharmacyFlag === "include")
    return owned || waitsOnOutpatientPharmacy(row);
  return owned;
}

export function inHospital(row: Patient, hospital: string) {
  return !hospital || String(row.new_entityid ?? "").trim() === hospital;
}

export function filterTeamView(rows: Patient[], selection: TeamSelection) {
  const view = teamView(selection.team);
  return rows.filter(
    (row) =>
      OPEN_DISCHARGE_STATUSES.includes(row.crad2_status as never) &&
      inHospital(row, selection.hospital) &&
      (!view || matchesTeamView(row, view)),
  );
}

/** Views to offer: only teams that exist for the chosen country/hospital. All views if unknown. */
export function availableTeamViews(
  teamNames: string[] | undefined,
  scope: Scope,
  hospital: string,
) {
  if (!teamNames?.length) return [...TEAM_VIEWS];
  const prefixes = HOSPITALS[scope]
    .filter((h) => !hospital || h.entityId === hospital)
    .map((h) => `${h.code.toLowerCase()}-`);
  const names = teamNames
    .map(lower)
    .filter((name) => prefixes.some((prefix) => name.startsWith(prefix)));
  return TEAM_VIEWS.filter((view) =>
    names.some((name) => name.includes(view.match.toLowerCase())),
  );
}

/** The view a single team belongs to, e.g. "AMH-Nursing Discharge First Step" → Nursing at AMH. */
export function selectionForTeamName(name: string, scope: Scope): TeamSelection | null {
  const value = lower(name);
  const hospital = HOSPITALS[scope].find((h) => value.startsWith(`${h.code.toLowerCase()}-`));
  const view = TEAM_VIEWS.find((v) => value.includes(v.match.toLowerCase()));
  if (!hospital || !view) return null;
  return { team: view.key, hospital: HOSPITALS[scope].length > 1 ? hospital.entityId : "" };
}

/** One clear team for this user in this country, from their team memberships; otherwise null. */
export function selectionFromMemberships(teamNames: string[], scope: Scope) {
  const found = new Map<string, TeamSelection>();
  for (const name of teamNames) {
    const selection = selectionForTeamName(name, scope);
    if (selection) found.set(`${selection.team}|${selection.hospital}`, selection);
  }
  return found.size === 1 ? [...found.values()][0] : null;
}

// ---- Remembered Team filter (per country, this browser) ----
// Saved per country in this browser: the team (and hospital) the Team filter opens with.
const storageKey = (scope: Scope) => `patient-discharge.team-filter.${scope}`;

export function readTeamViewPreference(scope: Scope | null): TeamSelection | null {
  if (!scope) return null;
  try {
    const raw = JSON.parse(window.localStorage.getItem(storageKey(scope)) || "null");
    if (!raw || typeof raw !== "object") return null;
    return {
      team: typeof raw.team === "string" && (raw.team === "" || teamView(raw.team)) ? raw.team : "",
      hospital:
        typeof raw.hospital === "string" &&
        (raw.hospital === "" || HOSPITALS[scope].some((h) => h.entityId === raw.hospital))
          ? raw.hospital
          : "",
    };
  } catch {
    return null;
  }
}

export function writeTeamViewPreference(scope: Scope | null, preference: TeamSelection) {
  if (!scope) return;
  try {
    window.localStorage.setItem(storageKey(scope), JSON.stringify(preference));
  } catch {
    // Storage can be unavailable (private mode); the choice then lasts for this session only.
  }
}
