import type {
  Crad2_dischargeactivities,
  Crad2_dischargeactivitiesBase,
} from "../generated/models/Crad2_dischargeactivitiesModel";
import {
  attribute,
  binding,
  choiceOptions,
  guid,
  metadata,
  physicalQuestions,
  primaryId,
  primaryName,
  selectFields,
  tables,
} from "../config/schema";
import { allPages, escapeOData, OperationalError, unwrap } from "./data";
import {
  downloadFileOrg,
  listRecordsOrg,
  updateRecordOrg,
  uploadFileOrg,
} from "./dataverseAdapter";
import { displayValue, normalizeSubject } from "../presentation/format";

const WITH_DUES_FIELD = "cr301_withdues";
const HOME_MEDICATION_DISPENSING_FIELD =
  "cr301_homemedicationdispensingrequired";
export const HOME_MEDICATION_DISPENSING_YES = 293170000;
const CLEARED_ACTIVITY = 408520000;
/** Dataverse's default limit for a file column (32 MB). */
const MAX_ATTACHMENT_BYTES = 32 * 1024 * 1024;
const FORWARDED_ACTIVITY = 2;

export type Activity = Crad2_dischargeactivities;
export interface LookupOption {
  id: string;
  name: string;
}
export interface ActivityInput {
  action: string;
  instructions: string;
  pharmacyReturn: string;
  withDues: string;
  homeMedicationDispensingRequired: string;
  followUp: string;
  delayReason?: LookupOption;
  team?: LookupOption;
  comment: string;
  physical: Record<string, string>;
}
export interface ActivityValidationContext {
  physicalDelayReasonRequired?: boolean;
  isEgyptPatient?: boolean;
}
function isSubject(activity: Activity, subject: string) {
  return normalizeSubject(activity.crad2_subject).includes(subject);
}

export function hasHomeMedicationsActivity(rows: Activity[]) {
  return rows.some((activity) =>
    isSubject(activity, "home medications preparation"),
  );
}

export function activitySequence(
  rows: Activity[],
  expectHomeMedications = false,
  enableHomeMedicationSequence = true,
  now = Date.now(),
): {
  current: Activity | undefined;
  waitingForHomeMedications: boolean;
  /** Forwarded step whose "Forward from" step has not been created yet. */
  waitingForForward?: Activity;
  /**
   * Forwarded step whose team step never appeared (the workflow did not create it). It is the
   * current step again, so it can be forwarded to another team instead of waiting forever.
   */
  forwardStuck?: Activity;
} {
  const initiation = rows.find((activity) =>
    isSubject(activity, "request initiation"),
  );
  const homeMedicationActivities = rows.filter((activity) =>
    isSubject(activity, "home medications preparation"),
  );
  const homeMedicationsRequired =
    expectHomeMedications ||
    (enableHomeMedicationSequence &&
      initiation?.crad2_status === CLEARED_ACTIVITY &&
      Number(initiation.cr301_homemedicationdispensingrequired) ===
        HOME_MEDICATION_DISPENSING_YES);

  if (homeMedicationsRequired) {
    const pendingHomeMedications = homeMedicationActivities.find(isOpenActivity);
    if (pendingHomeMedications)
      return {
        current: pendingHomeMedications,
        waitingForHomeMedications: false,
      };
    if (homeMedicationActivities.length === 0)
      return { current: undefined, waitingForHomeMedications: true };
  }

  const open = rows.find(isOpenActivity);
  if (open) return { current: open, waitingForHomeMedications: false };
  const awaitingForwardStep = forwardedActivityAwaitingStep(rows);
  if (awaitingForwardStep && isForwardStuck(awaitingForwardStep, now))
    return {
      current: awaitingForwardStep,
      waitingForHomeMedications: false,
      forwardStuck: awaitingForwardStep,
    };
  if (awaitingForwardStep)
    return {
      current: undefined,
      waitingForHomeMedications: false,
      waitingForForward: awaitingForwardStep,
    };
  return { current: lastSettledActivity(rows), waitingForHomeMedications: false };
}

/**
 * A step saved as "Forward To Team" is handed off: the workflow creates a "Forward from X to Y"
 * step (whose Previous Activity is the forwarded step) and the work continues there, as in the
 * model-driven app. Treating the forwarded step as still open let it be cleared a second time,
 * which made the workflow create the following steps twice.
 */
export function isForwardedActivity(activity: Activity) {
  return activity.crad2_status === FORWARDED_ACTIVITY;
}

export function isClearedActivity(activity: Activity) {
  return activity.crad2_status === CLEARED_ACTIVITY;
}

export function isOpenActivity(activity: Activity) {
  return (
    activity.crad2_status !== CLEARED_ACTIVITY && !isForwardedActivity(activity)
  );
}

/** A forwarded step whose "Forward from" step the workflow has not created yet. */
export function forwardedActivityAwaitingStep(rows: Activity[]) {
  const continued = new Set(
    rows.map((activity) => activity._crad2_previousactivity_value).filter(Boolean),
  );
  // Several steps can be waiting (forwarded more than once): follow the latest forward.
  return rows
    .filter(
      (activity) =>
        isForwardedActivity(activity) &&
        !continued.has(activity.crad2_dischargeactivityid),
    )
    .reduce<Activity | undefined>(
      (latest, activity) =>
        !latest || String(activity.modifiedon || "") > String(latest.modifiedon || "")
          ? activity
          : latest,
      undefined,
    );
}

/** The workflow normally creates the forwarded team's step within seconds. */
export const FORWARD_STEP_WAIT_MS = 3 * 60_000;

/** Forwarded longer ago than FORWARD_STEP_WAIT_MS and still no step for the team. */
export function isForwardStuck(activity: Activity, now = Date.now()) {
  const forwardedAt = Date.parse(String(activity.modifiedon || ""));
  return Number.isFinite(forwardedAt) && now - forwardedAt > FORWARD_STEP_WAIT_MS;
}

/** The workflow names a forwarded team's step "Forward from X to Y ➡️". */
const FORWARD_STEP_SUBJECT = /^\s*forward\s+from\s/i;

export function isForwardStep(activity: Activity) {
  return FORWARD_STEP_SUBJECT.test(String(activity.crad2_subject || ""));
}

/**
 * For a "Forward from X to Y" step: the name of the step that was forwarded (its Previous
 * Activity). A step forwarded more than once points at the earlier forward step, so follow the
 * chain back to the original step. Undefined for other steps or when it cannot be worked out.
 */
export function forwardedStepName(activity: Activity, rows: Activity[] = []) {
  if (!isForwardStep(activity)) return undefined;
  const byId = new Map(
    rows.map((row) => [String(row.crad2_dischargeactivityid).toLowerCase(), row]),
  );
  const seen = new Set<string>();
  let step = activity;
  while (isForwardStep(step)) {
    const previousId = String(step._crad2_previousactivity_value || "").toLowerCase();
    if (!previousId || seen.has(previousId)) return undefined;
    seen.add(previousId);
    const previous = byId.get(previousId);
    if (!previous) {
      // Not among the loaded steps: fall back to the lookup's own name.
      const name = displayValue(step, "_crad2_previousactivity_value", null, "").trim();
      return name && !FORWARD_STEP_SUBJECT.test(name) && name !== previousId
        ? name
        : undefined;
    }
    step = previous;
  }
  return String(step.crad2_subject || "").trim() || undefined;
}

/**
 * Name shown for a step in the code app only (the record's subject is not changed): forward
 * steps lead with the step being forwarded, e.g.
 * "Room Cleaning 🧼 — Forward from AHJ-House Keeping to AHJ-Outpatient Pharmacy ➡️".
 */
export function activityDisplayName(activity: Activity, rows: Activity[] = []) {
  const subject = String(activity.crad2_subject || "");
  const forwarded = forwardedStepName(activity, rows);
  return forwarded ? `${forwarded} — ${subject}` : subject;
}

/**
 * Previous Activity as recorded, or when the workflow left it empty (e.g. Home Medications
 * Preparation), the step created just before this one. Undefined for the first step.
 */
export function previousActivityLabel(activity: Activity, rows: Activity[]) {
  if (activity._crad2_previousactivity_value) return undefined;
  // Home Medications Preparation is created from Request Initiation (Home Medication Dispensing
  // = Yes), whatever steps were created in between.
  if (isSubject(activity, "home medications preparation")) {
    const initiation = rows.find((other) => isSubject(other, "request initiation"));
    if (initiation) return initiation.crad2_subject;
  }
  const started = (a: Activity) => String(a.and_startdate || a.modifiedon || "");
  const before = rows
    .filter(
      (other) =>
        other.crad2_dischargeactivityid !== activity.crad2_dischargeactivityid &&
        started(other) !== "" &&
        started(other) < started(activity),
    )
    .sort((a, b) => started(b).localeCompare(started(a)))[0];
  return before?.crad2_subject;
}

function lastSettledActivity(rows: Activity[]) {
  return (
    [...rows].reverse().find((activity) => !isForwardedActivity(activity)) ||
    rows.at(-1)
  );
}

export const currentActivity = (rows: Activity[]) =>
  rows.find(isOpenActivity) ||
  forwardedActivityAwaitingStep(rows) ||
  lastSettledActivity(rows);
export function activityRules(activity: Activity) {
  const name = normalizeSubject(activity.crad2_subject);
  return {
    initiation: name.includes("request initiation"),
    physical: name.includes("physical discharge"),
    delay:
      name.includes("request initiation") ||
      name.includes("home medications preparation"),
  };
}
/**
 * Egypt-only activity fields. `isEgyptPatient` (from the patient's new_entityid) overrides the
 * owner/team naming when known, so an AHJ patient never receives Egypt rules.
 */
export function activityBusinessRules(
  activity: Activity,
  action: string,
  isEgyptPatient?: boolean,
) {
  if (isEgyptPatient === false)
    return { withDues: false, homeMedicationDispensing: false };
  const subject = normalizeSubject(activity.crad2_subject);
  const normalizeLookupName = (value: string) =>
    value.trim().toLowerCase().replace(/\s+/g, " ");
  const owner = normalizeLookupName(
    displayValue(activity, "_ownerid_value", null, ""),
  );
  const team = displayValue(
    activity,
    "_and_teamlookup_value",
    null,
    "",
  );
  const normalizedTeam = normalizeLookupName(team);
  const nursingFirstStep = "nursing discharge first step";
  return {
    withDues:
      subject.includes("financial") &&
      !owner.includes("ahj") &&
      action === "408520000",
    homeMedicationDispensing:
      normalizedTeam.includes(nursingFirstStep) &&
      normalizedTeam !== `ahj-${nursingFirstStep}`,
  };
}
// Original activity field references, filtered against generated schema. No guessed columns in queries.
const desired = [
  "crad2_dischargeactivityid",
  "crad2_subject",
  "crad2_statge",
  "crad2_status",
  "and_startdate",
  "crad2_actiondate",
  "crda1_pendingdate",
  "_crad2_previousactivity_value",
  "_ownerid_value",
  "owneridname",
  "owneridtype",
  "_crad2_owner_value",
  "new_comment",
  "new_attachment",
  "new_attachment_name",
  "and_isdelayed",
  "_and_delayreason_value",
  "and_tat",
  "and_activityclearancetatmins",
  "crad2_wasforwarded",
  "_crad2_forwardtoteam_value",
  "_new_from_value",
  "and_teamlookup",
  HOME_MEDICATION_DISPENSING_FIELD,
  WITH_DUES_FIELD,
  "new_forwardtoteam",
  "crda1_forwardtoteamdate",
  "and_modifiedby",
  "crad2_escalation",
  "new_billingaction",
  "crad2_billingcomment",
  "crad2_billingstatus",
  "crad2_completechargingitems",
  "crda1_hidefinancialdischarge",
  "new_homemedications",
  "crad2_homemedications",
  "crad2_pharmacycomments",
  "new_pharmacyreturn",
  "crad2_pharmacyreturn",
  "crad2_pharmacystatus",
  "new_dischargeinstructionsss",
  "new_dischargeinstructions",
  "new_followupdate",
  ...physicalQuestions.map((q) => q[0]),
  "modifiedon",
  "statecode",
  "statuscode",
];
const select = selectFields(tables.activity, desired);
/**
 * Required fields still empty for this save, as form keys ("action", "team", "physical:<field>"...),
 * so the form can highlight all of them at once. Same rules as buildActivityPayload's checks.
 */
export function missingActivityFields(
  activity: Activity,
  input: ActivityInput,
  context: ActivityValidationContext = {},
): string[] {
  const rules = activityRules(activity);
  const businessRules = activityBusinessRules(
    activity,
    input.action,
    context.isEgyptPatient,
  );
  const missing: string[] = [];
  if (rules.initiation && input.instructions === "") missing.push("instructions");
  if (rules.initiation && input.pharmacyReturn === "") missing.push("pharmacyReturn");
  if (input.action === "") missing.push("action");
  if (businessRules.withDues && input.withDues === "") missing.push("withDues");
  if (
    businessRules.homeMedicationDispensing &&
    input.homeMedicationDispensingRequired === ""
  )
    missing.push("homeMedicationDispensingRequired");
  if (
    !input.delayReason &&
    (rules.delay ||
      (context.physicalDelayReasonRequired &&
        rules.physical &&
        input.action === String(CLEARED_ACTIVITY)))
  )
    missing.push("delayReason");
  if (rules.physical && input.action !== "")
    for (const [field] of physicalQuestions)
      if (!input.physical[field]) missing.push(`physical:${field}`);
  if (input.action === "2" && !input.team) missing.push("team");
  return missing;
}

export function buildActivityPayload(
  activity: Activity,
  input: ActivityInput,
  context: ActivityValidationContext = {},
): Partial<Crad2_dischargeactivitiesBase> {
  const rules = activityRules(activity);
  const businessRules = activityBusinessRules(
    activity,
    input.action,
    context.isEgyptPatient,
  );
  if (
    input.action === "" ||
    !Object.hasOwn(choiceOptions(tables.activity, "crad2_status"), input.action)
  )
    throw new OperationalError("Select an activity action before saving.");
  if (rules.delay && !input.delayReason)
    throw new OperationalError(
      "Select a Delay Reason before saving this activity.",
    );
  if (
    context.physicalDelayReasonRequired &&
    rules.physical &&
    input.action === String(CLEARED_ACTIVITY) &&
    !input.delayReason
  )
    throw new OperationalError(
      "Physical Discharge Delay Reason is required for delayed discharges.",
    );
  if (
    rules.initiation &&
    (input.instructions === "" || input.pharmacyReturn === "")
  )
    throw new OperationalError(
      "Discharge Instructions and Pharmacy Return are required.",
    );
  if (input.action === "2" && !input.team)
    throw new OperationalError("Select a team to forward this activity to.");
  if (businessRules.withDues && input.withDues === "")
    throw new OperationalError("With dues is required before saving.");
  if (
    businessRules.withDues &&
    !Object.hasOwn(
      choiceOptions(tables.activity, WITH_DUES_FIELD),
      input.withDues,
    )
  )
    throw new OperationalError("Select a valid With dues value.");
  if (
    businessRules.homeMedicationDispensing &&
    input.homeMedicationDispensingRequired === ""
  )
    throw new OperationalError(
      "Home Medication Dispensing is required before saving.",
    );
  if (
    businessRules.homeMedicationDispensing &&
    !Object.hasOwn(
      choiceOptions(tables.activity, HOME_MEDICATION_DISPENSING_FIELD),
      input.homeMedicationDispensingRequired,
    )
  )
    throw new OperationalError(
      "Select a valid Home Medication Dispensing value.",
    );
  const payload: Record<string, unknown> = {
    crad2_status: Number(input.action),
  };
  if (businessRules.withDues)
    payload[WITH_DUES_FIELD] = Number(input.withDues);
  if (businessRules.homeMedicationDispensing)
    payload[HOME_MEDICATION_DISPENSING_FIELD] =
      Number(input.homeMedicationDispensingRequired);
  // As in HTML, blank comment is not a request to clear an existing comment.
  if (input.comment !== "") payload.new_comment = input.comment;
  if (input.action === "408520000")
    payload.crad2_actiondate = new Date().toISOString();
  if (rules.initiation) {
    for (const [fields, value] of [
      [
        ["new_dischargeinstructions", "new_dischargeinstructionsss"],
        input.instructions,
      ],
      [["new_pharmacyreturn", "crad2_pharmacyreturn"], input.pharmacyReturn],
    ] as const) {
      let wrote = false;
      for (const field of fields) {
        const a = attribute(tables.activity, field);
        if (!a) continue;
        payload[field] =
          a["x-ms-dataverse-type"] === "BooleanType"
            ? value === "true"
            : value === "true"
              ? 1
              : 2;
        wrote = true;
      }
      if (!wrote)
        throw new OperationalError(
          "Required activity fields are unavailable. Contact the app administrator.",
        );
    }
    if (input.followUp) payload.new_followupdate = input.followUp;
  }
  // Model-driven business rule "Physical Discharge Qs visibility": on a Physical Discharge step the
  // three confirmations are shown and required as soon as any Action is chosen (Pending, Cleared or
  // Forward To Team).
  if (rules.physical)
    for (const [field] of physicalQuestions) {
      const value = input.physical[field];
      if (
        value === undefined ||
        value === "" ||
        !Object.hasOwn(choiceOptions(tables.activity, field), value)
      )
        throw new OperationalError(
          "All Physical Discharge confirmations are required before saving.",
        );
      payload[field] = Number(value);
    }
  if ((rules.delay || context.physicalDelayReasonRequired) && input.delayReason)
    Object.assign(
      payload,
      binding(
        tables.activity,
        "and_delayreason",
        tables.delay,
        input.delayReason.id,
      ),
    );
  if (input.action === "2" && input.team)
    Object.assign(
      payload,
      binding(
        tables.activity,
        "crad2_forwardtoteam",
        tables.team,
        input.team.id,
      ),
    );
  return payload as Partial<Crad2_dischargeactivitiesBase>;
}
export const activityService = {
  list(id: string, signal?: AbortSignal) {
    return allPages(
      (opts) => listRecordsOrg<Activity>(tables.activity, opts),
      {
        select,
        filter: `_crad2_discharge_value eq ${guid(id)}`,
        orderBy: ["and_startdate asc", "crad2_dischargeactivityid asc"],
      },
      signal,
    );
  },
  async save(
    activity: Activity,
    input: ActivityInput,
    context: ActivityValidationContext = {},
  ) {
    unwrap(
      await updateRecordOrg(
        tables.activity,
        guid(activity.crad2_dischargeactivityid),
        buildActivityPayload(activity, input, context),
      ),
      "Saving activity",
    );
  },
  async upload(id: string, file: File) {
    if (file.size === 0) throw new OperationalError("The selected file is empty.");
    if (file.size > MAX_ATTACHMENT_BYTES)
      throw new OperationalError(
        `The file is ${(file.size / 1024 / 1024).toFixed(1)} MB. Attachments can be up to 32 MB.`,
      );
    const result = await uploadFileOrg(tables.activity, guid(id), "new_attachment", file);
    if (!result.success) {
      console.error("Uploading attachment", result.error);
      // Show Dataverse's own reason (permissions, file size, blocked type...) instead of a generic retry.
      const reason = readableDataverseError(result.error?.message);
      throw new OperationalError(
        reason ? `Upload failed: ${reason}` : "Uploading the attachment failed. Please retry.",
      );
    }
  },
  async download(id: string) {
    return downloadFileOrg(tables.activity, guid(id), "new_attachment");
  },
};
/**
 * Dataverse errors can arrive as a JSON body with a full .NET stack trace. Keep the one sentence a
 * person can act on: the inner exception's message if there is one, else the top message.
 */
export function readableDataverseError(raw: unknown): string {
  let text = String(raw ?? "").trim();
  try {
    const parsed = JSON.parse(text) as { error?: { message?: string } };
    if (parsed?.error?.message) text = parsed.error.message;
  } catch {
    // Not JSON: use the text as it is.
  }
  const inner = /InnerException\s*:\s*([^\r\n]+)/.exec(text)?.[1];
  let message = (inner || text.split(/\r?\n/)[0] || "").trim();
  // "Microsoft.OData.ODataContentTypeException: The specified..." -> "The specified..."
  message = message.replace(/^[\w.]+Exception:\s*/, "");
  if (!inner) message = message.replace(/,?\s*For more information on this error.*$/i, "");
  return message.length > 280 ? message.slice(0, 277) + "..." : message;
}

export async function searchTeams(query: string): Promise<LookupOption[]> {
  const rows = unwrap(
    await listRecordsOrg<Record<string, unknown>>(tables.team, {
      select: ["teamid", "name"],
      filter: query ? `contains(name,'${escapeOData(query)}')` : undefined,
      top: 20,
      orderBy: ["name asc"],
    }),
    "Searching teams",
  );
  return rows.map((r) => ({ id: String(r.teamid), name: String(r.name) }));
}
/**
 * Steps changed after `afterISO` (server time): which discharges they belong to, and the newest
 * change time seen, for the next check. New steps count too (their modifiedon is set on create).
 */
export async function listStepChangesSince(afterISO: string, signal?: AbortSignal) {
  const rows = await allPages(
    (opts) => listRecordsOrg<Record<string, unknown>>(tables.activity, opts),
    {
      select: ["_crad2_discharge_value", "modifiedon"],
      filter: `modifiedon gt ${afterISO}`,
    },
    signal,
  );
  return {
    dischargeIds: [
      ...new Set(
        rows.map((r) => String(r._crad2_discharge_value || "")).filter(Boolean),
      ),
    ],
    latest: rows.reduce<string>(
      (max, r) => (String(r.modifiedon || "") > max ? String(r.modifiedon) : max),
      "",
    ),
  };
}

/** Names of the discharge teams for these hospital codes ("AMH-Nursing", ...). */
export async function listHospitalTeamNames(codes: string[]): Promise<string[]> {
  const rows = unwrap(
    await listRecordsOrg<Record<string, unknown>>(tables.team, {
      select: ["name"],
      filter: codes
        .map((code) => `startswith(name,'${escapeOData(code)}-')`)
        .join(" or "),
      orderBy: ["name asc"],
    }),
    "Loading teams",
  );
  return rows.map((r) => String(r.name || "")).filter(Boolean);
}

/** Names of the owner teams the signed-in user (Entra object id) is a member of. */
export async function listMyTeamNames(objectId: string): Promise<string[]> {
  if (!/^[0-9a-f-]{36}$/i.test(objectId)) return [];
  const rows = unwrap(
    await listRecordsOrg<Record<string, unknown>>(tables.team, {
      select: ["name"],
      filter: `teamtype eq 0 and teammembership_association/any(u:u/azureactivedirectoryobjectid eq ${objectId})`,
    }),
    "Loading your teams",
  );
  return rows.map((r) => String(r.name || "")).filter(Boolean);
}

export async function searchDelayReasons(
  query: string,
): Promise<LookupOption[]> {
  const name = primaryName(tables.delay),
    id = primaryId(tables.delay);
  const rows = unwrap(
    await listRecordsOrg<Record<string, unknown>>(tables.delay, {
      select: [id, name],
      filter: query ? `contains(${name},'${escapeOData(query)}')` : undefined,
      top: 20,
      orderBy: [`${name} asc`],
    }),
    "Searching delay reasons",
  );
  return rows.map((r) => ({
    id: String((r as unknown as Record<string, unknown>)[id]),
    name: String(
      (r as unknown as Record<string, unknown>)[name] || "Unnamed delay reason",
    ),
  }));
}
export { select as activitySelect };
