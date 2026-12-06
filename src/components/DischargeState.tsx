import { activityDisplayName, type Activity } from "../services/activityService";
import {
  displayChoice,
  displayDateTime,
  displayValue,
} from "../presentation/format";
import { tables } from "../config/schema";
import { StatusBadge } from "./StatusBadge";
import { RecordLink } from "./RecordLink";
import { activityStageLabel } from "./ActivityTimeline";
export function DischargeState({
  activity,
  activities = [],
  waitingForHomeMedications = false,
}: {
  activity?: Activity;
  /** All of the patient's steps, to name the step a forward step carries. */
  activities?: Activity[];
  waitingForHomeMedications?: boolean;
}) {
  return (
    <div className="current-activity">
      {waitingForHomeMedications ? (
        <>
          <div className="panel-label">Current Activity</div>
          <div className="activity-title">Home Medications Preparation</div>
          <div className="small">Waiting for the activity to be created...</div>
        </>
      ) : activity ? (
        <>
          <div className="activity-head">
            <div>
              <div className="panel-label">Current Activity</div>
              <div className="activity-title">{activityDisplayName(activity, activities)}</div>
              <div className="small">{activityStageLabel(activity)}</div>
            </div>
            <div className="activity-actions-wrap">
              <StatusBadge
                label={displayChoice(activity, tables.activity, "crad2_status")}
              />
              <RecordLink
                table={tables.activity}
                id={activity.crad2_dischargeactivityid}
              >
                Open Activity Form
              </RecordLink>
            </div>
          </div>
          <div className="activity-meta">
            <span>Owner: {displayValue(activity, "_ownerid_value")}</span>
            <span>Started: {displayDateTime(activity, "and_startdate")}</span>
          </div>
        </>
      ) : (
        <div className="small">No current activity</div>
      )}
    </div>
  );
}
