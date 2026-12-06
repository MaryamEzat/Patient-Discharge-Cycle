import { useState } from "react";
import {
  activityDisplayName,
  currentActivity,
  isForwardedActivity,
  previousActivityLabel,
  type Activity,
} from "../services/activityService";
import { downloadActivityAttachment } from "./attachments";
import { errorMessage } from "./ErrorState";
import { useToast } from "./Toast";
import {
  displayChoice,
  displayDateTime,
  displayValue,
  firstDisplayDateTime,
  truthy,
} from "../presentation/format";
import { tables } from "../config/schema";

/**
 * Stage shown before the owner. "Forward from X to Y" steps have no stage, so show the team the
 * step was forwarded from (new_from) instead of a bare dash.
 */
export function activityStageLabel(activity: Activity) {
  const stage = displayChoice(activity, tables.activity, "crad2_statge", "");
  if (stage) return stage;
  const from = displayValue(activity, "_new_from_value", null, "");
  return from ? `Forwarded from ${from}` : "-";
}

/** A step's attached file, downloadable from the timeline. */
function TimelineAttachment({ activity }: { activity: Activity }) {
  const notify = useToast();
  const [busy, setBusy] = useState(false);
  const name = activity.new_attachment_name;
  if (!name) return null;
  return (
    <div className="timeline-meta timeline-attachment">
      <span aria-hidden="true">📎</span>
      <button
        type="button"
        className="link-button"
        title={`Download ${name}`}
        disabled={busy}
        onClick={(event) => {
          event.stopPropagation();
          setBusy(true);
          downloadActivityAttachment(activity, name)
            .catch((error) => {
              console.error("Attachment download", error);
              notify({
                kind: "error",
                title: "Attachment not downloaded",
                message: errorMessage(error),
              });
            })
            .finally(() => setBusy(false));
        }}
      >
        {busy ? "Downloading..." : name}
      </button>
    </div>
  );
}

export function ActivityTimeline({
  activities,
  compact = false,
  onOpen,
  currentActivityId,
}: {
  activities: Activity[];
  compact?: boolean;
  onOpen?: () => void;
  currentActivityId?: string | null;
}) {
  const current =
    currentActivityId === undefined
      ? currentActivity(activities)
      : activities.find(
          (activity) =>
            activity.crad2_dischargeactivityid === currentActivityId,
        );
  if (!activities.length)
    return <div className="empty-state">No discharge activities found.</div>;

  if (compact)
    return (
      <div className="steps-subgrid">
        <div className="steps-list">
          {activities.map((a, i) => (
            <div
              className={`step-card${onOpen ? " step-card-clickable" : ""}`}
              key={a.crad2_dischargeactivityid}
              role={onOpen ? "button" : undefined}
              tabIndex={onOpen ? 0 : undefined}
              aria-label={onOpen ? `Open patient record from ${activityDisplayName(a, activities)}` : undefined}
              onClick={onOpen}
              onKeyDown={(event) => {
                if (onOpen && (event.key === "Enter" || event.key === " ")) {
                  event.preventDefault();
                  onOpen();
                }
              }}
            >
              <div className="step-index">{i + 1}</div>
              <div>
                <div className="step-main-title">{activityDisplayName(a, activities)}</div>
                <div className="step-main-sub">
                  {displayValue(a, "_ownerid_value")}
                </div>
              </div>
              <div className="step-meta">
                {displayChoice(a, tables.activity, "crad2_status")}
                <span className="small">
                  {a.crad2_status === 408520000
                    ? firstDisplayDateTime(a, ["crad2_actiondate", "modifiedon", "and_startdate"])
                    : displayDateTime(a, "and_startdate")}
                </span>
              </div>
              <div className="step-detail-grid">
                {[
                  ["Comment", displayValue(a, "new_comment")],
                  ["Delay Reason", displayValue(a, "_and_delayreason_value")],
                  [
                    a.crad2_status === 408520000 ? "Clearance Date" : "Start Date",
                    a.crad2_status === 408520000
                      ? firstDisplayDateTime(a, ["crad2_actiondate", "modifiedon", "and_startdate"])
                      : displayDateTime(a, "and_startdate"),
                  ],
                  ["Pending Date", displayDateTime(a, "crda1_pendingdate")],
                  ["Attachment", a.new_attachment_name || "-"],
                ].map(([label, value]) => (
                  <div className="step-detail" key={label}>
                    <strong>{label}</strong>
                    {value}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="steps-footer">Rows: {activities.length}</div>
      </div>
    );

  return (
    <>
      <div className="panel-label">Workflow Timeline</div>
      <div className="timeline-steps">
        {activities.map((a) => (
          <div
            key={a.crad2_dischargeactivityid}
            className={`timeline-node node-${a.crad2_status === 408520000 ? "completed" : a === current ? "current" : truthy(a.and_isdelayed) ? "delayed" : "pending"}`}
          >
            <div className="node-dot" />
            <div className="timeline-title">{activityDisplayName(a, activities)}</div>
            <div className="timeline-meta">
              {activityStageLabel(a)} | {displayValue(a, "_ownerid_value")}
            </div>
            {isForwardedActivity(a) && (
              <div className="timeline-meta">
                Forwarded To: {displayValue(a, "_crad2_forwardtoteam_value")}
              </div>
            )}
            <div className="timeline-meta">
              {displayChoice(a, tables.activity, "crad2_status")} |{" "}
              {a.crad2_status === 408520000
                ? firstDisplayDateTime(a, ["crad2_actiondate", "modifiedon", "and_startdate"])
                : displayDateTime(a, "and_startdate")}
            </div>
            <div className="timeline-meta">
              Previous Activity:{" "}
              {previousActivityLabel(a, activities) ??
                displayValue(a, "_crad2_previousactivity_value")}
            </div>
            <TimelineAttachment activity={a} />
          </div>
        ))}
      </div>
    </>
  );
}
