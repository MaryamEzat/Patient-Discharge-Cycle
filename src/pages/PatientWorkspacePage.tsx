import { useEffect, useRef, useState } from "react";
import {
  captureDischargeWorkflowState,
  patientSnapshotKey,
  pollDischargeWorkflow,
  workflowSignal,
} from "../services/workflowPollingService";
import {
  activityService,
  activityRules,
  activitySequence,
  buildActivityPayload,
  hasHomeMedicationsActivity,
  HOME_MEDICATION_DISPENSING_YES,
  isClearedActivity,
  activityDisplayName,
  forwardedStepName,
  previousActivityLabel,
  type ActivityInput,
} from "../services/activityService";
import { choiceOptions, tables } from "../config/schema";
import { useToast } from "../components/Toast";
import { displayDateTime } from "../presentation/format";
import { dischargeService } from "../services/dischargeService";
import { displayValue } from "../presentation/format";
import { useResource } from "../hooks/useResource";
import { AUTO_SYNC_INTERVAL_MS } from "../hooks/useAutoSync";
import { PatientIdentity } from "../components/PatientIdentity";
import { DischargeState } from "../components/DischargeState";
import { ActivityTimeline } from "../components/ActivityTimeline";
import { ActivityPanel } from "../components/ActivityPanel";
import { AlertsPanel } from "../components/AlertsPanel";
import { LoadingState } from "../components/LoadingState";
import { ErrorState, errorMessage } from "../components/ErrorState";
import { RecordLink } from "../components/RecordLink";
import { Modal } from "../components/Modal";
import { egyptBusinessUnitFromEntityId } from "../scope/scope";
import { egyptDischargeDelayState } from "../services/egyptDischargeDelay";
import {
  COMPLETED_PATIENT_STATUS,
  exitPermitService,
  hasClearedPhysicalDischarge,
  isExitPermitCompletionEvent,
  isExitPermitPhysicalClearEvent,
  openExitPermitPreview,
  openPreparingExitPermitWindow,
} from "../services/exitPermitService";
export function PatientWorkspacePage({
  id,
  back,
  revision,
  onChanged,
}: {
  id: string;
  back: () => void;
  revision: number;
  onChanged: () => void;
}) {
  // Opens at once with the worklist's row and steps (or the last visit's data), then confirms
  // against Dataverse in the background; saving waits for that check.
  const resource = useResource(
    () => captureDischargeWorkflowState(id),
    [id, revision],
    { cacheKey: patientSnapshotKey(id) },
  );
  // Patient Code is a slow lookup (~0.9s), so it fills in on its own without holding the page.
  const patientCode = useResource(
    () => dischargeService.getPatientCode(id),
    [id],
    { cacheKey: `patient-code:${id.toLowerCase()}` },
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [formVersion, setFormVersion] = useState(0);
  const [expectHomeMedications, setExpectHomeMedications] = useState(false);
  const [permitBusy, setPermitBusy] = useState(false);
  const [permitError, setPermitError] = useState("");
  const [completionPermitReady, setCompletionPermitReady] = useState(false);
  const [currentTime, setCurrentTime] = useState(() => new Date());
  const cancellation = useRef<AbortController | undefined>(undefined);
  const notify = useToast();

  // Auto-refresh: pick up steps other teams complete while this page is open. The new data is
  // swapped in silently (no loading screen) and only when something actually changed; the form
  // only resets if the active step itself changed. Skipped while a save is in progress.
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const dataRef = useRef(resource.data);
  dataRef.current = resource.data;
  const setResourceData = resource.setData;
  useEffect(() => {
    const key = (s: NonNullable<typeof resource.data>) =>
      JSON.stringify([
        s.parent.crad2_status,
        s.parent.modifiedon,
        s.activities.map((a) => [a.crad2_dischargeactivityid, a.crad2_status, a.modifiedon]),
      ]);
    let running = false;
    const timer = window.setInterval(async () => {
      const current = dataRef.current;
      if (running || busyRef.current || !current || document.visibilityState === "hidden")
        return;
      running = true;
      try {
        const latest = await captureDischargeWorkflowState(id);
        if (!busyRef.current && dataRef.current && key(latest) !== key(dataRef.current))
          setResourceData(latest);
      } catch (error) {
        console.error("Patient auto-refresh failed", error);
      } finally {
        running = false;
      }
    }, AUTO_SYNC_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [id, setResourceData]);
  useEffect(() => () => cancellation.current?.abort(), [id]);
  const isEgyptPatient = Boolean(
    egyptBusinessUnitFromEntityId(resource.data?.parent.new_entityid),
  );
  const physicalDischargeCleared = hasClearedPhysicalDischarge(
    resource.data?.activities || [],
  );
  const patientDischargeCompleted =
    resource.data?.parent.crad2_status === COMPLETED_PATIENT_STATUS;
  const physicalDelayReasonRequired = resource.data
    ? egyptDischargeDelayState(resource.data.parent, currentTime)
        .isPhysicalDischargeDelayReasonRequired
    : false;
  useEffect(() => {
    setCurrentTime(new Date());
    const timer = window.setInterval(() => setCurrentTime(new Date()), 30000);
    return () => window.clearInterval(timer);
  }, [isEgyptPatient]);
  const sequence: ReturnType<typeof activitySequence> = resource.data
    ? activitySequence(
        resource.data.activities,
        expectHomeMedications,
        isEgyptPatient,
        currentTime.getTime(),
      )
    : { current: undefined, waitingForHomeMedications: false };
  const active = sequence.current;
  useEffect(() => {
    if (
      expectHomeMedications &&
      resource.data &&
      hasHomeMedicationsActivity(resource.data.activities)
    )
      setExpectHomeMedications(false);
  }, [expectHomeMedications, resource.data]);
  async function save(input: ActivityInput) {
    if (!active || !resource.data || busy || resource.refreshing) return;
    const controller = new AbortController();
    cancellation.current?.abort();
    cancellation.current = controller;
    setBusy(true);
    setMessage("Saving activity...");
    let saved = false;
    const actionName =
      choiceOptions(tables.activity, "crad2_status")[input.action] || "Updated";
    const savedToast = () =>
      notify({
        kind: "success",
        title: "Activity saved",
        message: `${activityDisplayName(active, snapshot?.activities)} — ${actionName}`,
      });
    const waitForHomeMedications =
      activityRules(active).initiation &&
      input.action === "408520000" &&
      Number(input.homeMedicationDispensingRequired) ===
        HOME_MEDICATION_DISPENSING_YES &&
      isEgyptPatient;
    const isPhysicalCompletionAttempt = isExitPermitPhysicalClearEvent(
      active,
      input.action,
      isEgyptPatient,
    );
    const activityValidation = {
      physicalDelayReasonRequired: egyptDischargeDelayState(
        resource.data.parent,
        new Date(),
      ).isPhysicalDischargeDelayReasonRequired,
      isEgyptPatient,
    };
    try {
      buildActivityPayload(active, input, activityValidation);
      if (waitForHomeMedications) setExpectHomeMedications(true);
      const before = await captureDischargeWorkflowState(id);
      const shouldWaitForCompletion =
        isPhysicalCompletionAttempt &&
        before.parent.crad2_status !== COMPLETED_PATIENT_STATUS;
      controller.signal.throwIfAborted();
      await activityService.save(active, input, activityValidation);
      saved = true;
      onChanged();
      setMessage("Updating the workflow...");
      await new Promise((r) => setTimeout(r, 500));
      controller.signal.throwIfAborted();
      const baseline = await captureDischargeWorkflowState(id);
      controller.signal.throwIfAborted();
      resource.setData(baseline);
      let latest = baseline;
      const workflowChanged =
        workflowSignal(before, active.crad2_dischargeactivityid) !==
        workflowSignal(baseline, active.crad2_dischargeactivityid);
      const expectedActivityLoaded =
        !waitForHomeMedications ||
        hasHomeMedicationsActivity(baseline.activities);
      const expectedCompletionLoaded =
        !shouldWaitForCompletion ||
        baseline.parent.crad2_status === COMPLETED_PATIENT_STATUS;
      if (workflowChanged && expectedActivityLoaded && expectedCompletionLoaded) {
        setMessage("");
        savedToast();
      } else {
        const result = await pollDischargeWorkflow(
          id,
          baseline,
          active.crad2_dischargeactivityid,
          resource.setData,
          controller.signal,
          waitForHomeMedications || shouldWaitForCompletion
            ? {
                acceptChange: (snapshot) =>
                  waitForHomeMedications
                    ? hasHomeMedicationsActivity(snapshot.activities)
                    : snapshot.parent.crad2_status ===
                      COMPLETED_PATIENT_STATUS,
              }
            : undefined,
        );
        latest = result.snapshot;
        if (result.changed) savedToast();
        setMessage(
          result.changed
            ? ""
            : result.failures
              ? "Activity saved. Some workflow refreshes failed. Refresh to check the current state."
              : "Activity saved. Workflow update is still processing.",
        );
      }
      if (
        isExitPermitCompletionEvent(
          before.parent.crad2_status,
          latest.parent.crad2_status,
          active,
          input.action,
          isEgyptPatient,
        )
      ) {
        setMessage("");
        setCompletionPermitReady(true);
      }
      setFormVersion((v) => v + 1);
      onChanged();
    } catch (e) {
      if (!controller.signal.aborted) {
        if (!saved && waitForHomeMedications)
          setExpectHomeMedications(false);
        console.error("Activity operation failed", e);
        if (saved)
          setMessage(
            "Activity saved, but the latest workflow state could not be loaded. Refresh before making another update.",
          );
        else {
          setMessage("");
          notify({
            kind: "error",
            title: "Activity not saved",
            message: errorMessage(e),
          });
        }
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  async function generateExitPermit() {
    if (!resource.data || permitBusy) return;
    if (
      resource.data.parent.crad2_status !== COMPLETED_PATIENT_STATUS ||
      !hasClearedPhysicalDischarge(resource.data.activities)
    ) {
      setPermitError(
        "The Exit Permit becomes available after Physical Discharge is cleared and the Patient Discharge is completed.",
      );
      return;
    }
    const preview = openPreparingExitPermitWindow();
    if (!preview) {
      setPermitError("Allow pop-ups for this app, then try again.");
      return;
    }
    setPermitBusy(true);
    setPermitError("");
    try {
      // The permit prints the Patient Code, so wait for it here if it has not arrived yet.
      const code =
        patientCode.data ??
        (await dischargeService.getPatientCode(id).catch(() => ({})));
      const permit = await exitPermitService.load(
        { ...resource.data.parent, ...code },
        resource.data.activities,
      );
      if (!permit) {
        preview.close();
        setPermitError("Exit Permits are available only for Egypt cases with Entity ID 1, 2, or 4.");
        return;
      }
      if (!permit.canGenerate) {
        preview.close();
        setPermitError(
          "The completed Patient, Financial, and Physical Discharge state could not be verified. Refresh the record and try again.",
        );
        return;
      }
      openExitPermitPreview(permit, preview);
    } catch (error) {
      preview.close();
      console.error("Exit Permit generation failed", error);
      setPermitError(errorMessage(error));
    } finally {
      setPermitBusy(false);
    }
  }
  if (resource.loading && !resource.data)
    return <LoadingState message="Loading patient workspace..." />;
  if (resource.error)
    return <ErrorState error={resource.error} retry={resource.refresh} />;
  const snapshot = resource.data;
  if (!snapshot) return null;
  const parent = { ...snapshot.parent, ...patientCode.data };
  return (
    <section className="patient-panel">
      <div className="patient-header-bar">
        <div className="patient-header-top">
          <button className="btn-back" disabled={busy} onClick={back}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="19" y1="12" x2="5" y2="12"></line><polyline points="12 19 5 12 12 5"></polyline></svg>
            <span>Back to Worklist</span>
          </button>
          <div className="patient-header-actions">
            {isEgyptPatient && (
              <button
                type="button"
                className="btn-outline-modern exit-permit-action"
                disabled={
                  busy ||
                  permitBusy ||
                  !physicalDischargeCleared ||
                  !patientDischargeCompleted
                }
                onClick={generateExitPermit}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="6 9 6 2 18 2 18 9"></polyline><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"></path><rect x="6" y="14" width="12" height="8"></rect></svg>
                <span>{permitBusy ? "Preparing Permit…" : "Generate Exit Permit"}</span>
              </button>
            )}
            <RecordLink className="btn-outline-modern" table={tables.patient} id={id}>
              <span>Open Full Record</span>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg>
            </RecordLink>
          </div>
        </div>
        <div className="patient-title-block">
          <h1 className="patient-name">{snapshot.parent.crad2_patientname || "Patient Workspace"}</h1>
          <div className="patient-meta-badges">
            {snapshot.parent.new_patientid && (
              <span className="meta-badge">MRN: <strong>{snapshot.parent.new_patientid}</strong></span>
            )}
            {snapshot.parent.crad2_visitid && (
              <span className="meta-badge">Visit: <strong>{snapshot.parent.crad2_visitid}</strong></span>
            )}
            {snapshot.parent.crad2_dischargereference && (
              <span className="meta-badge">Ref: <strong>{snapshot.parent.crad2_dischargereference}</strong></span>
            )}
          </div>
        </div>
      </div>
      <div className="patient-body">
        <PatientIdentity patient={parent} />
        <section className="patient-main">
          <DischargeState
            activity={active ?? sequence.waitingForForward}
            activities={snapshot.activities}
            waitingForHomeMedications={
              sequence.waitingForHomeMedications
            }
          />
          <div className="timeline">
            <ActivityTimeline
              activities={snapshot.activities}
              currentActivityId={
                sequence.waitingForHomeMedications
                  ? null
                  : (active ?? sequence.waitingForForward)
                      ?.crad2_dischargeactivityid
              }
            />
          </div>
          {sequence.waitingForHomeMedications ? (
            <div className="activity-form">
              <LoadingState
                message="Waiting for Home Medications Preparation..."
                subtitle="The workflow is creating the required activity. This view will update automatically."
              />
            </div>
          ) : sequence.waitingForForward ? (
            <div className="activity-form">
              <LoadingState
                message={`${forwardedStepName(sequence.waitingForForward, snapshot.activities) ?? sequence.waitingForForward.crad2_subject} forwarded to ${displayValue(sequence.waitingForForward, "_crad2_forwardtoteam_value", null, "the selected team")}...`}
                subtitle="The workflow is creating the forwarded team's step. This normally takes a few seconds; if it does not appear within 3 minutes, this step opens again so it can be forwarded elsewhere."
              />
            </div>
          ) : active && isClearedActivity(active) ? (
            // Every step is cleared. Offering the last step again would let it be cleared twice,
            // which makes the workflow create duplicate steps.
            <div className="activity-form steps-complete" role="status">
              <div className="steps-complete-icon" aria-hidden="true">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg>
              </div>
              <div>
                <div className="steps-complete-title">
                  {snapshot.parent.crad2_status === COMPLETED_PATIENT_STATUS
                    ? "Discharge completed"
                    : "All steps are cleared"}
                </div>
                <div className="steps-complete-text">
                  {snapshot.parent.crad2_status === COMPLETED_PATIENT_STATUS
                    ? `Every discharge step is cleared. Last step: ${activityDisplayName(active, snapshot.activities)}.`
                    : `${activityDisplayName(active, snapshot.activities)} was the last step and it is cleared. If the workflow adds another step, it will appear here automatically.`}
                </div>
              </div>
            </div>
          ) : active ? (
            <>
            {sequence.forwardStuck && (
              <div className="forward-stuck" role="status">
                <strong>
                  {forwardedStepName(sequence.forwardStuck, snapshot.activities) ??
                    sequence.forwardStuck.crad2_subject}{" "}
                  forwarded to{" "}
                  {displayValue(
                    sequence.forwardStuck,
                    "_crad2_forwardtoteam_value",
                    null,
                    "a team",
                  )}{" "}
                  on {displayDateTime(sequence.forwardStuck, "modifiedon")}
                </strong>
                , but the workflow has not created a step for that team. That
                team may not receive discharge steps. Forward this step to
                another team, or ask the system administrator to check the
                workflow.
              </div>
            )}
            <ActivityPanel
              key={`${active.crad2_dischargeactivityid}-${active.modifiedon || ""}-${formVersion}-${revision}`}
              activity={active}
              onSave={save}
              busy={busy}
              checking={resource.refreshing}
              refresh={resource.refresh}
              physicalDelayReasonRequired={physicalDelayReasonRequired}
              isEgyptPatient={isEgyptPatient}
              previousLabel={previousActivityLabel(active, snapshot.activities)}
              title={activityDisplayName(active, snapshot.activities)}
            />
            </>
          ) : (
            <div className="activity-form">No activity selected.</div>
          )}
          <AlertsPanel patient={snapshot.parent} revision={revision} />
        </section>
      </div>
      {message && (
        <Modal
          title={
            busy
              ? "Updating Activity"
              : message.toLowerCase().startsWith("activity saved")
                ? "Activity Saved"
                : "Activity Update Failed"
          }
          close={busy ? undefined : () => setMessage("")}
        >
          {busy ? (
            <LoadingState
              message={message}
              subtitle="Writing updates to Dataverse and refreshing workflow status..."
            />
          ) : (
            <div className="modal-result">
              <p className="small" style={{ marginBottom: "16px" }}>{message}</p>
              <div className="form-actions">
                <button
                  className="btn-primary"
                  onClick={() => {
                    setMessage("");
                    resource.refresh();
                  }}
                >
                  Refresh View
                </button>
                <button className="btn-outline-modern" onClick={() => setMessage("")}>
                  Close
                </button>
              </div>
            </div>
          )}
        </Modal>
      )}
      {permitError && (
        <Modal title="Exit Permit Unavailable" close={() => setPermitError("")}>
          <div className="modal-result">
            <p className="small" style={{ marginBottom: "16px" }}>{permitError}</p>
            <div className="form-actions">
              <button className="btn-primary" onClick={() => setPermitError("")}>
                Close
              </button>
            </div>
          </div>
        </Modal>
      )}
      {completionPermitReady && (
        <Modal
          title="Discharge Completed"
          close={() => setCompletionPermitReady(false)}
        >
          <div className="modal-result">
            <p className="small" style={{ marginBottom: "16px" }}>
              The Patient Discharge has completed successfully. The Exit Permit is ready to download.
            </p>
            <div className="form-actions">
              <button
                className="btn-primary"
                onClick={() => {
                  setCompletionPermitReady(false);
                  void generateExitPermit();
                }}
              >
                Download Exit Permit
              </button>
              <button
                className="btn-outline-modern"
                onClick={() => setCompletionPermitReady(false)}
              >
                Close
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
