import { ResponsiveSelect } from "./ResponsiveSelect";
import { ResponsiveDatePicker } from "./ResponsiveDatePicker";
import { useState, type ReactNode } from "react";
import {
  activityBusinessRules,
  activityRules,
  activityService,
  missingActivityFields,
  searchDelayReasons,
  searchTeams,
  type Activity,
  type ActivityInput,
} from "../services/activityService";
import { choiceOptions, physicalQuestions, tables } from "../config/schema";
import { displayValue } from "../presentation/format";
import { LookupInput } from "./LookupInput";
import { errorMessage } from "./ErrorState";
import { InlineSpinner, useToast } from "./Toast";
import { downloadActivityAttachment } from "./attachments";
export function Field({
  label,
  children,
  invalid = false,
}: {
  label: string;
  children: ReactNode;
  /** Required and still empty after Save was pressed: shown in red with a hint. */
  invalid?: boolean;
}) {
  return (
    <div
      className={`form-row${invalid ? " is-invalid" : ""}`}
      data-invalid={invalid || undefined}
    >
      <div className="label">{label}</div>
      <div>
        {children}
        {invalid && <div className="field-error">This field is required.</div>}
      </div>
    </div>
  );
}
function Select({
  label,
  value,
  change,
  options,
}: {
  label: string;
  value: string;
  change: (v: string) => void;
  options: Record<string, string>;
}) {
  return (
    <ResponsiveSelect
      aria-label={label}
      value={value}
      onValueChange={change}
    >
      <option value="">---</option>
      {Object.entries(options).map(([v, name]) => (
        <option key={v} value={v}>
          {name}
        </option>
      ))}
    </ResponsiveSelect>
  );
}
export function ActivityPanel({
  activity,
  onSave,
  busy,
  checking = false,
  refresh,
  physicalDelayReasonRequired = false,
  isEgyptPatient,
  previousLabel,
  title,
}: {
  activity: Activity;
  onSave: (input: ActivityInput) => Promise<void>;
  busy: boolean;
  /** The page opened from cached data and is confirming it: typing is fine, saving waits. */
  checking?: boolean;
  refresh: () => void;
  physicalDelayReasonRequired?: boolean;
  isEgyptPatient?: boolean;
  /** Shown when the step has no Previous Activity recorded (the step before it). */
  previousLabel?: string;
  /** Name shown for the step (a forward step leads with the step being forwarded). */
  title?: string;
}) {
  const notify = useToast();
  const rules = activityRules(activity);
  const [input, setInput] = useState<ActivityInput>({
    action: "",
    instructions: "",
    pharmacyReturn: "",
    withDues:
      typeof activity.cr301_withdues === "number"
        ? String(activity.cr301_withdues)
        : "",
    homeMedicationDispensingRequired:
      typeof activity.cr301_homemedicationdispensingrequired === "number"
        ? String(activity.cr301_homemedicationdispensingrequired)
        : "",
    followUp: "",
    delayReason: activity._and_delayreason_value
      ? {
          id: activity._and_delayreason_value,
          name: displayValue(activity, "_and_delayreason_value", null, ""),
        }
      : undefined,
    comment: activity.new_comment || "",
    // Show answers already saved on the step, as the model-driven form does.
    physical: Object.fromEntries(
      physicalQuestions
        .map(([field]) => [field, activity[field]] as const)
        .filter(([, value]) => typeof value === "number")
        .map(([field, value]) => [field, String(value)]),
    ),
  });
  const businessRules = activityBusinessRules(
    activity,
    input.action,
    isEgyptPatient,
  );
  // Required fields are highlighted only after the first Save attempt, then update as they fill.
  const [showErrors, setShowErrors] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  // The file just uploaded, shown at once while the page re-reads the step.
  const [uploadedName, setUploadedName] = useState("");
  const fileBusy = uploading || downloading;
  const set = <K extends keyof ActivityInput>(
    key: K,
    value: ActivityInput[K],
  ) => setInput((i) => ({ ...i, [key]: value }));
  const validation = { physicalDelayReasonRequired, isEgyptPatient };
  const missing = showErrors
    ? missingActivityFields(activity, input, validation)
    : [];
  const invalid = (key: string) => missing.includes(key);
  const attachmentName = uploadedName || activity.new_attachment_name || "";
  async function upload(file?: File) {
    if (!file) return;
    setUploading(true);
    try {
      await activityService.upload(activity.crad2_dischargeactivityid, file);
      setUploadedName(file.name);
      notify({ kind: "success", title: "Attachment uploaded", message: file.name });
      refresh();
    } catch (e) {
      console.error("Attachment upload", e);
      notify({
        kind: "error",
        title: "Attachment not uploaded",
        message: errorMessage(e),
      });
    } finally {
      setUploading(false);
    }
  }
  async function download() {
    setDownloading(true);
    try {
      await downloadActivityAttachment(activity, attachmentName);
    } catch (e) {
      console.error("Attachment download", e);
      notify({
        kind: "error",
        title: "Attachment not downloaded",
        message: errorMessage(e),
      });
    } finally {
      setDownloading(false);
    }
  }
  return (
    <div className="activity-form">
      <form
        className="activity-form-inner"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (busy || checking || fileBusy) return;
          const form = e.currentTarget;
          const empty = missingActivityFields(activity, input, validation);
          if (empty.length) {
            setShowErrors(true);
            notify({
              kind: "error",
              title: "Activity not saved",
              message:
                empty.length === 1
                  ? "Fill in the highlighted field first."
                  : `Fill in the ${empty.length} highlighted fields first.`,
            });
            // Bring the first empty field into view.
            requestAnimationFrame(() =>
              form
                .querySelector("[data-invalid]")
                ?.scrollIntoView({ behavior: "smooth", block: "center" }),
            );
            return;
          }
          void onSave(input);
        }}
      >
        <div>
          <div className="panel-label">Activity Update</div>
          <div className="activity-title">{title || activity.crad2_subject}</div>
        </div>
        {missing.length > 0 && (
          <div className="form-error-summary" role="alert">
            Fill in the required fields highlighted below before saving.
          </div>
        )}
        <fieldset disabled={busy}>
          <Field label="Subject">
            <input
              aria-label="Subject"
              disabled
              value={title || activity.crad2_subject}
            />
          </Field>
          {rules.initiation && (
            <>
              <Field
                label="Discharge Instructions *"
                invalid={invalid("instructions")}
              >
                <Select
                  label="Discharge Instructions"
                  value={input.instructions}
                  change={(v) => set("instructions", v)}
                  options={{ true: "Yes", false: "No" }}
                />
              </Field>
              <Field
                label="Pharmacy Return *"
                invalid={invalid("pharmacyReturn")}
              >
                <Select
                  label="Pharmacy Return"
                  value={input.pharmacyReturn}
                  change={(v) => set("pharmacyReturn", v)}
                  options={{ true: "Yes", false: "No" }}
                />
              </Field>
              <Field label="Follow Up Date">
                <ResponsiveDatePicker
                  label="Follow Up Date"
                  value={input.followUp}
                  onChange={(value) => set("followUp", value)}
                />
              </Field>
            </>
          )}
          <Field label="Action *" invalid={invalid("action")}>
            <Select
              label="Action"
              value={input.action}
              change={(v) => set("action", v)}
              options={choiceOptions(tables.activity, "crad2_status")}
            />
          </Field>
          {rules.physical && physicalDelayReasonRequired && (
            <div role="status" className="section-surface notice">
              Physical discharge is delayed. A delay reason is required before
              completing this activity.
            </div>
          )}
          {businessRules.withDues && (
            <Field label="With dues *" invalid={invalid("withDues")}>
              <Select
                label="With dues"
                value={input.withDues}
                change={(v) => set("withDues", v)}
                options={choiceOptions(tables.activity, "cr301_withdues")}
              />
            </Field>
          )}
          {businessRules.homeMedicationDispensing && (
            <Field
              label="Home Medication Dispensing? *"
              invalid={invalid("homeMedicationDispensingRequired")}
            >
              <Select
                label="Home Medication Dispensing"
                value={input.homeMedicationDispensingRequired}
                change={(v) => set("homeMedicationDispensingRequired", v)}
                options={choiceOptions(
                  tables.activity,
                  "cr301_homemedicationdispensingrequired",
                )}
              />
            </Field>
          )}
          {(rules.delay || (rules.physical && physicalDelayReasonRequired)) && (
            <Field label="Delay Reason *" invalid={invalid("delayReason")}>
              <LookupInput
                label="Look for Delay Reason"
                search={searchDelayReasons}
                value={input.delayReason}
                onChange={(v) => set("delayReason", v)}
              />
            </Field>
          )}
          {rules.physical &&
            input.action !== "" &&
            physicalQuestions.map(([field, label]) => (
              <Field
                label={label + " *"}
                key={field}
                invalid={invalid(`physical:${field}`)}
              >
                <Select
                  label={label}
                  value={input.physical[field] ?? ""}
                  change={(v) =>
                    set("physical", { ...input.physical, [field]: v })
                  }
                  options={choiceOptions(tables.activity, field)}
                />
              </Field>
            ))}
          <Field label="Comment">
            <textarea
              aria-label="Comment"
              rows={3}
              value={input.comment}
              onChange={(e) => set("comment", e.target.value)}
            />
          </Field>
          <Field label="Attachment">
            <div className="attachment-field">
              {attachmentName && (
                <div className="attachment-current">
                  <span aria-hidden="true">📎</span>
                  <span className="attachment-name" title={attachmentName}>
                    {attachmentName}
                  </span>
                  <button
                    type="button"
                    className="link-button"
                    disabled={fileBusy}
                    onClick={() => void download()}
                  >
                    {downloading ? "Downloading..." : "Download"}
                  </button>
                </div>
              )}
              {uploading ? (
                <div className="attachment-status" role="status">
                  <InlineSpinner /> Uploading attachment...
                </div>
              ) : (
                <input
                  aria-label={attachmentName ? "Replace attachment" : "Attachment"}
                  type="file"
                  disabled={fileBusy}
                  onChange={(e) => {
                    void upload(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
              )}
            </div>
          </Field>
          {input.action === "2" && (
            <Field label="Forward To *" invalid={invalid("team")}>
              <LookupInput
                label="Search team to forward..."
                search={searchTeams}
                value={input.team}
                onChange={(v) => set("team", v)}
              />
            </Field>
          )}
          <Field label="Owner">
            <input
              aria-label="Owner"
              disabled
              value={displayValue(activity, "_ownerid_value")}
            />
          </Field>
          <Field label="Previous Activity">
            <input
              aria-label="Previous Activity"
              disabled
              value={
                previousLabel ??
                displayValue(activity, "_crad2_previousactivity_value")
              }
            />
          </Field>
          <div className="form-actions">
            <button
              className="btn-primary btn-working"
              type="submit"
              disabled={checking || fileBusy}
            >
              {(busy || checking) && <InlineSpinner />}
              {busy
                ? "Saving..."
                : checking
                  ? "Checking latest..."
                  : uploading
                    ? "Wait for the upload..."
                    : "Save Activity"}
            </button>
          </div>
        </fieldset>
      </form>
    </div>
  );
}
