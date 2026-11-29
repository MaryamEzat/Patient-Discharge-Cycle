import { afterEach, describe, expect, it, vi } from "vitest";
import {
  activityService,
  activitySequence,
  FORWARD_STEP_WAIT_MS,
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
