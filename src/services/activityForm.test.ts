import { afterEach, describe, expect, it, vi } from "vitest";
import {
  activityDisplayName,
  activityService,
  activitySequence,
  FORWARD_STEP_WAIT_MS,
  forwardedStepName,
  missingActivityFields,
  previousActivityLabel,
  readableDataverseError,
  type Activity,
  type ActivityInput,
} from "./activityService";
import { attachmentBytes } from "../components/attachments";
import { physicalQuestions } from "../config/schema";
import { MicrosoftDataverseService } from "../generated/services/MicrosoftDataverseService";

const id = "11111111-1111-1111-1111-111111111111";
const step = (subject: string, extra: Partial<Activity> = {}) =>
  ({
    crad2_dischargeactivityid: subject,
    crad2_subject: subject,
    crad2_status: 100000000,
    ...extra,
  }) as Activity;
const input = (extra: Partial<ActivityInput> = {}): ActivityInput => ({
  action: "",
  instructions: "",
  pharmacyReturn: "",
  withDues: "",
  homeMedicationDispensingRequired: "",
  followUp: "",
  comment: "",
  physical: {},
  ...extra,
});

afterEach(() => vi.restoreAllMocks());

describe("required fields left empty (highlighted on Save)", () => {
  it("flags the Action when nothing was chosen", () => {
    expect(missingActivityFields(step("Room Cleaning"), input())).toEqual(["action"]);
  });

  it("flags every empty Request Initiation field at once, not one error at a time", () => {
    expect(
      missingActivityFields(step("Request Initiation"), input()),
    ).toEqual(["instructions", "pharmacyReturn", "action", "delayReason"]);
  });

  it("flags the team when forwarding without one", () => {
    expect(missingActivityFields(step("Room Cleaning"), input({ action: "2" }))).toEqual(["team"]);
  });

  it("flags each Physical Discharge confirmation once an Action is chosen", () => {
    const missing = missingActivityFields(
      step("Physical Discharge"),
      input({ action: "100000000" }),
    );
    expect(missing).toEqual(physicalQuestions.map(([field]) => `physical:${field}`));
  });

  it("finds nothing missing for a complete save", () => {
    expect(
      missingActivityFields(step("Room Cleaning"), input({ action: "408520000" })),
    ).toEqual([]);
  });
});

describe("forward whose team step never appears", () => {
  const forwardedAt = "2026-11-26T12:36:10Z";
  const t = Date.parse(forwardedAt);
  const forwarded = step("Forward from AHJ-Outpatient Pharmacy to AHBS", {
    crad2_status: 2,
    modifiedon: forwardedAt,
  });
  const earlier = step("Room Cleaning", { crad2_status: 2, modifiedon: "2026-11-26T12:27:12Z" });

  it("keeps waiting for the workflow for a few minutes", () => {
    const state = activitySequence([forwarded], false, false, t + 60_000);
    expect(state.current).toBeUndefined();
    expect(state.waitingForForward).toBe(forwarded);
  });

  it("stops waiting and reopens the step so it can be forwarded elsewhere", () => {
    const state = activitySequence([forwarded], false, false, t + FORWARD_STEP_WAIT_MS + 1);
    expect(state.current).toBe(forwarded);
    expect(state.forwardStuck).toBe(forwarded);
    expect(state.waitingForForward).toBeUndefined();
  });

  it("follows the latest forward when several are waiting", () => {
    const state = activitySequence([earlier, forwarded], false, false, t + 60_000);
    expect(state.waitingForForward).toBe(forwarded);
  });
});

describe("Previous Activity when the workflow left it empty", () => {
  const initiation = step("Request Initiation", { and_startdate: "2026-11-26T11:07:50Z" });
  const homeMeds = step("Home Medications Preparation", { and_startdate: "2026-11-26T11:10:00Z" });
  const returns = step("Medications Return", {
    and_startdate: "2026-11-26T11:27:00Z",
    _crad2_previousactivity_value: "Request Initiation",
  });

  it("shows the step created just before it", () => {
    expect(previousActivityLabel(homeMeds, [initiation, homeMeds, returns])).toBe("Request Initiation");
  });

  it("links Home Medications Preparation to Request Initiation even when other steps came between", () => {
    const roomCleaning = step("Room Cleaning", { and_startdate: "2026-11-29T12:40:00Z", _crad2_previousactivity_value: "x" });
    const lateHomeMeds = step("Home Medications Preparation", { and_startdate: "2026-11-29T12:41:00Z" });
    expect(previousActivityLabel(lateHomeMeds, [initiation, roomCleaning, lateHomeMeds])).toBe("Request Initiation");
  });

  it("leaves the first step and recorded values alone", () => {
    expect(previousActivityLabel(initiation, [initiation, homeMeds])).toBeUndefined();
    expect(previousActivityLabel(returns, [initiation, homeMeds, returns])).toBeUndefined();
  });
});

describe("forward steps show the step being forwarded (code app only)", () => {
  // Shapes as the workflow writes them in aemara.
  const roomCleaning = step("Room Cleaning 🧼", { crad2_dischargeactivityid: "rc", crad2_status: 2 });
  const first = step("Forward from AHJ-House Keeping to AHJ-Outpatient Pharmacy ➡️", {
    crad2_dischargeactivityid: "f1",
    crad2_status: 2,
    _crad2_previousactivity_value: "RC",
  });
  const second = step("Forward from AHJ-Outpatient Pharmacy to AHBS ➡️", {
    crad2_dischargeactivityid: "f2",
    _crad2_previousactivity_value: "f1",
  });
  const rows = [roomCleaning, first, second];

  it("leads with the forwarded step's name", () => {
    expect(activityDisplayName(first, rows)).toBe(
      "Room Cleaning 🧼 — Forward from AHJ-House Keeping to AHJ-Outpatient Pharmacy ➡️",
    );
  });

  it("follows a step forwarded twice back to the original step", () => {
    expect(forwardedStepName(second, rows)).toBe("Room Cleaning 🧼");
  });

  it("uses the Previous Activity name when that step is not loaded", () => {
    const alone = step("Forward from AHJ-Nursing to AHJ-Front Office ➡️", {
      _crad2_previousactivity_value: "pd",
      "_crad2_previousactivity_value@OData.Community.Display.V1.FormattedValue": "Physical Discharge 🛏️",
    } as Partial<Activity>);
    expect(activityDisplayName(alone, [alone])).toBe(
      "Physical Discharge 🛏️ — Forward from AHJ-Nursing to AHJ-Front Office ➡️",
    );
  });

  it("leaves other steps, and forwards it cannot trace, as they are", () => {
    expect(activityDisplayName(roomCleaning, rows)).toBe("Room Cleaning 🧼");
    const untraced = step("Forward from A to B ➡️");
    expect(activityDisplayName(untraced, [untraced])).toBe("Forward from A to B ➡️");
  });

  it("does not change the record's subject", () => {
    activityDisplayName(first, rows);
    expect(first.crad2_subject).toBe("Forward from AHJ-House Keeping to AHJ-Outpatient Pharmacy ➡️");
  });
});

describe("attachments", () => {
  it("reads the downloaded file whether it arrives as bytes, base64 or $content", () => {
    const hello = [104, 101, 108, 108, 111];
    expect([...attachmentBytes(new Uint8Array(hello))]).toEqual(hello);
    expect([...attachmentBytes("aGVsbG8=")]).toEqual(hello);
    expect([...attachmentBytes({ $content: "aGVsbG8=" })]).toEqual(hello);
  });

  it("uploads with a single content type (the SDK's binary one) and the file name", async () => {
    const upload = vi
      .spyOn(MicrosoftDataverseService, "UpdateEntityFileImageFieldContentWithOrganization")
      .mockResolvedValue({ success: true, data: undefined });
    await activityService.upload(id, new File(["hello"], "report.pdf", { type: "application/pdf" }));
    const [contentType, , , recordId, field, body, name] = upload.mock.calls[0];
    // Our own content-type header is left out; a second value made Dataverse reject the upload.
    expect(contentType).toBeUndefined();
    expect([recordId, field, body, name]).toEqual([id, "new_attachment", "aGVsbG8=", "report.pdf"]);
  });

  it("shows Dataverse's own reason when an upload fails", async () => {
    vi.spyOn(MicrosoftDataverseService, "UpdateEntityFileImageFieldContentWithOrganization")
      .mockResolvedValue({
        success: false,
        data: undefined,
        error: new Error("Principal user is missing prvWritecrad2_dischargeactivity privilege"),
      });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(
      activityService.upload(id, new File(["x"], "a.txt")),
    ).rejects.toThrow("Upload failed: Principal user is missing prvWritecrad2_dischargeactivity privilege");
  });

  it("shortens a Dataverse error with a stack trace to its one useful sentence", () => {
    const raw = JSON.stringify({
      error: {
        code: "0x80048d19",
        message:
          "Error identified in Payload provided by the user for Entity :'', For more information on this error please follow this help link https://go.microsoft.com/fwlink/?linkid=2195293 ----> InnerException : Microsoft.OData.ODataContentTypeException: The specified content type 'application/octet-stream, application/octet-stream' contains either no media type or more than one media type, which is not allowed. You must specify exactly one media type as the content type.\r\n   at Microsoft.OData.MediaTypeUtils.ParseContentType(String contentTypeHeader)",
      },
    });
    expect(readableDataverseError(raw)).toBe(
      "The specified content type 'application/octet-stream, application/octet-stream' contains either no media type or more than one media type, which is not allowed. You must specify exactly one media type as the content type.",
    );
    expect(readableDataverseError("Principal user is missing prvWrite privilege")).toBe(
      "Principal user is missing prvWrite privilege",
    );
  });

  it("refuses empty and oversized files before uploading", async () => {
    const upload = vi.spyOn(MicrosoftDataverseService, "UpdateEntityFileImageFieldContentWithOrganization");
    await expect(activityService.upload(id, new File([], "empty.pdf"))).rejects.toThrow("empty");
    const big = new File(["x"], "big.pdf");
    Object.defineProperty(big, "size", { value: 40 * 1024 * 1024 });
    await expect(activityService.upload(id, big)).rejects.toThrow("up to 32 MB");
    expect(upload).not.toHaveBeenCalled();
  });
});
