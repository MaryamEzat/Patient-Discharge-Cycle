import { describe, it, expect, vi } from "vitest";
import { allPages, unwrap } from "./data";
import {
  activityBusinessRules,
  activitySequence,
  currentActivity,
  buildActivityPayload,
  HOME_MEDICATION_DISPENSING_YES,
  type Activity,
  type ActivityInput,
} from "./activityService";
import {
  workflowSignal,
  pollDischargeWorkflow,
  type WorkflowSnapshot,
} from "./workflowPollingService";
import { displayChoice, displayValue } from "../presentation/format";
import { attribute, binding, selectFields, tables } from "../config/schema";
import type { IGetAllOptions } from "../generated/models/CommonModels";
const id = "11111111-1111-1111-1111-111111111111";
const other = "22222222-2222-2222-2222-222222222222";
const activity = (subject: string) =>
  ({
    crad2_dischargeactivityid: id,
    crad2_subject: subject,
    crad2_status: 100000000,
  }) as Activity;
const input = (): ActivityInput => ({
  action: "408520000",
  instructions: "",
  pharmacyReturn: "",
  withDues: "",
  homeMedicationDispensingRequired: "",
  followUp: "",
  comment: "",
  physical: {},
});
describe("complete paging", () => {
  it("collects more than 5000 rows and preserves filter/order on every page", async () => {
    const seen: IGetAllOptions[] = [];
    const result = await allPages(
      async (options) => {
        seen.push(options);
        return options.skipToken
          ? { success: true, data: [5001, 5002] }
          : {
              success: true,
              data: Array.from({ length: 5000 }, (_, i) => i + 1),
              skipToken: "opaque+token",
            };
      },
      { filter: "statecode eq 0", orderBy: ["createdon desc"], top: 25 },
    );
    expect(result).toHaveLength(5002);
    expect(seen[1]).toMatchObject({
      filter: "statecode eq 0",
      orderBy: ["createdon desc"],
      skipToken: "opaque+token",
    });
    expect(seen[0].top).toBeUndefined();
  });
  it("fails instead of returning misleading partial totals", async () => {
    let page = 0;
    await expect(
      allPages(async () =>
        ++page === 1
          ? { success: true, data: [1], skipToken: "next" }
          : { success: false, data: [], error: new Error("denied") },
      ),
    ).rejects.toThrow();
  });
  it("rejects repeated continuation tokens", async () => {
    await expect(
      allPages(async () => ({ success: true, data: [1], skipToken: "same" })),
    ).rejects.toThrow("completely");
  });
});
describe("activity business validation", () => {
  it("applies the With dues business rule and saves its value", () => {
    const a = {
      ...activity("Financial Discharge"),
      "_ownerid_value@OData.Community.Display.V1.FormattedValue":
        "Egypt Finance",
    } as Activity;
    expect(activityBusinessRules(a, "408520000").withDues).toBe(true);
    expect(() => buildActivityPayload(a, input())).toThrow("With dues");
    expect(
      buildActivityPayload(a, { ...input(), withDues: "293170000" })[
        "cr301_withdues" as keyof ReturnType<typeof buildActivityPayload>
      ],
    ).toBe(293170000);
    expect(activityBusinessRules(a, "2").withDues).toBe(false);
  });
  it("never applies Egypt-only activity fields to an AHJ patient", () => {
    const financial = {
      ...activity("Financial Discharge"),
      "_ownerid_value@OData.Community.Display.V1.FormattedValue": "Egypt Finance",
    } as Activity;
    // Seen in AEMARA: an AHJ patient's initiation assigned to an Egypt nursing team.
    const initiation = {
      ...activity("Request Initiation"),
      "_and_teamlookup_value@OData.Community.Display.V1.FormattedValue":
        "AMH-Nursing Discharge First Step",
    } as Activity;
    expect(activityBusinessRules(financial, "408520000", false).withDues).toBe(false);
    expect(
      activityBusinessRules(initiation, "408520000", false).homeMedicationDispensing,
    ).toBe(false);
    expect(activityBusinessRules(financial, "408520000", true).withDues).toBe(true);
    expect(
      activityBusinessRules(initiation, "408520000", true).homeMedicationDispensing,
    ).toBe(true);
    expect(() =>
      buildActivityPayload(financial, input(), { isEgyptPatient: false }),
    ).not.toThrow();
  });
  it("applies the Home Medication Dispensing team rule", () => {
    const egyptActivity = {
      ...activity("Home Medications Preparation"),
      "_and_teamlookup_value@OData.Community.Display.V1.FormattedValue":
        "SMH-Nursing Discharge First Step",
    } as Activity;
    const ahjActivity = {
      ...egyptActivity,
      "_and_teamlookup_value@OData.Community.Display.V1.FormattedValue":
        "AHJ-Nursing Discharge First Step",
    } as Activity;
    expect(
      activityBusinessRules(egyptActivity, "408520000")
        .homeMedicationDispensing,
    ).toBe(true);
    expect(
      activityBusinessRules(ahjActivity, "408520000")
        .homeMedicationDispensing,
    ).toBe(false);
    const i = {
      ...input(),
      delayReason: { id: other, name: "Reason" },
      homeMedicationDispensingRequired: "293170001",
    };
    expect(
      buildActivityPayload(egyptActivity, i)[
        "cr301_homemedicationdispensingrequired" as keyof ReturnType<
          typeof buildActivityPayload
        >
      ],
    ).toBe(293170001);
  });
  it("preserves zero for physical No", () => {
    const i = input();
    i.physical = Object.fromEntries(
      [
        "and_didyoureceivethedischargesummary",
        "and_didyoureceiveyourhomemedications",
        "and_doyouhaveafollowupappointment",
      ].map((f) => [f, "0"]),
    );
    const p = buildActivityPayload(activity("Physical Discharge"), i);
    expect(p.and_didyoureceiveyourhomemedications).toBe(0);
    expect(p.crad2_actiondate).toBeTruthy();
  });
  it("requires and binds the existing delay lookup for delayed Egypt Physical Discharge", () => {
    const i = input();
    i.physical = Object.fromEntries(
      [
        "and_didyoureceivethedischargesummary",
        "and_didyoureceiveyourhomemedications",
        "and_doyouhaveafollowupappointment",
      ].map((field) => [field, "1"]),
    );
    expect(() =>
      buildActivityPayload(activity("Physical Discharge"), i, {
        physicalDelayReasonRequired: true,
      }),
    ).toThrow("Physical Discharge Delay Reason");
    const payload = buildActivityPayload(
      activity("Physical Discharge"),
      { ...i, delayReason: { id: other, name: "Clinical delay" } },
      { physicalDelayReasonRequired: true },
    );
    expect(payload["and_DelayReason@odata.bind"]).toBe(
      `/and_delayreasonses(${other})`,
    );
  });
  it("rejects missing confirmations and required delay/team choices", () => {
    expect(() =>
      buildActivityPayload(activity("Physical Discharge"), input()),
    ).toThrow("confirmations");
    expect(() =>
      buildActivityPayload(activity("Request Initiation"), input()),
    ).toThrow("Delay Reason");
    expect(() =>
      buildActivityPayload(activity("Financial Discharge"), {
        ...input(),
        action: "2",
      }),
    ).toThrow("team");
  });
  it("preserves request booleans and integer pharmacy choices", () => {
    const p = buildActivityPayload(activity("Request Initiation"), {
      ...input(),
      instructions: "true",
      pharmacyReturn: "false",
      delayReason: { id: other, name: "Reason" },
    });
    expect(p.new_dischargeinstructions).toBe(true);
    expect(p.crad2_pharmacyreturn).toBe(false);
    expect(p.new_pharmacyreturn).toBe(2);
    expect(p["and_DelayReason@odata.bind"]).toBe(
      `/and_delayreasonses(${other})`,
    );
    expect(p).not.toHaveProperty("new_dischargeinstructionsss");
  });
  it("requires the physical confirmations for every action, like the model-driven form", () => {
    const fields = [
      "and_didyoureceivethedischargesummary",
      "and_didyoureceiveyourhomemedications",
      "and_doyouhaveafollowupappointment",
    ];
    const forward = { ...input(), action: "2", team: { id: other, name: "Team" } };
    for (const action of [forward, { ...input(), action: "100000000" }])
      expect(() =>
        buildActivityPayload(activity("Physical Discharge"), action),
      ).toThrow("confirmations");
    const p = buildActivityPayload(activity("Physical Discharge"), {
      ...forward,
      physical: Object.fromEntries(fields.map((f, i) => [f, String(i)])),
    });
    expect(p.and_didyoureceivethedischargesummary).toBe(0);
    expect(p.and_didyoureceiveyourhomemedications).toBe(1);
    expect(p.and_doyouhaveafollowupappointment).toBe(2);
    expect(p["crad2_ForwardToTeam@odata.bind"]).toBe(`/teams(${other})`);
    expect(p.crad2_actiondate).toBeUndefined();
    // Other steps never get the questions.
    expect(
      buildActivityPayload(activity("Back From AHJ-Front Office To AHJ-Nursing"), forward),
    ).not.toHaveProperty("and_didyoureceivethedischargesummary");
  });
});
describe("Home Medication workflow sequencing", () => {
  it("waits instead of falling through to Financial Discharge", () => {
    const request = {
      ...activity("Request Initiation"),
      crad2_status: 408520000,
      cr301_homemedicationdispensingrequired:
        HOME_MEDICATION_DISPENSING_YES,
    } as Activity;
    const financial = {
      ...activity("Financial Discharge"),
      crad2_dischargeactivityid: other,
    } as Activity;

    const state = activitySequence([request, financial]);
    expect(state.waitingForHomeMedications).toBe(true);
    expect(state.current).toBeUndefined();
  });

  it("prioritizes Home Medications until cleared, then permits Financial Discharge", () => {
    const request = {
      ...activity("Request Initiation"),
      crad2_status: 408520000,
      cr301_homemedicationdispensingrequired:
        HOME_MEDICATION_DISPENSING_YES,
    } as Activity;
    const financial = {
      ...activity("Financial Discharge"),
      crad2_dischargeactivityid: other,
    } as Activity;
    const home = {
      ...activity("Home Medications Preparation"),
      crad2_dischargeactivityid: "33333333-3333-3333-3333-333333333333",
    } as Activity;

    expect(activitySequence([request, financial, home]).current).toBe(home);
    expect(
      activitySequence([
        request,
        financial,
        { ...home, crad2_status: 408520000 },
      ]).current,
    ).toBe(financial);
  });

  it("keeps the No route on the existing Financial Discharge sequence", () => {
    const request = {
      ...activity("Request Initiation"),
      crad2_status: 408520000,
      cr301_homemedicationdispensingrequired: 293170001,
    } as Activity;
    const financial = {
      ...activity("Financial Discharge"),
      crad2_dischargeactivityid: other,
    } as Activity;

    expect(activitySequence([request, financial])).toMatchObject({
      current: financial,
      waitingForHomeMedications: false,
    });
  });
  it("keeps KSA on its existing sequence even if legacy data contains the choice", () => {
    const request = {
      ...activity("Request Initiation"),
      crad2_status: 408520000,
      cr301_homemedicationdispensingrequired:
        HOME_MEDICATION_DISPENSING_YES,
    } as Activity;
    const financial = {
      ...activity("Financial Discharge"),
      crad2_dischargeactivityid: other,
    } as Activity;

    expect(activitySequence([request, financial], false, false).current).toBe(
      financial,
    );
  });
});
describe("Forward To Team sequencing", () => {
  const ids = {
    physical: "44444444-4444-4444-4444-444444444444",
    forward: "55555555-5555-5555-5555-555555555555",
    back: "66666666-6666-6666-6666-666666666666",
  };
  const cleared = (subject: string, id: string) =>
    ({ ...activity(subject), crad2_dischargeactivityid: id, crad2_status: 408520000 }) as Activity;
  const forwarded = {
    ...activity("Physical Discharge"),
    crad2_dischargeactivityid: ids.physical,
    crad2_status: 2,
  } as Activity;
  const forwardStep = {
    ...activity("Forward from AHJ-Nursing to AHJ-Front Office"),
    crad2_dischargeactivityid: ids.forward,
    crad2_status: 100000000,
    _crad2_previousactivity_value: ids.physical,
  } as Activity;

  it("moves to the forward step instead of reopening the forwarded step", () => {
    const rows = [cleared("Financial Discharge", other), forwarded, forwardStep];
    expect(activitySequence(rows, false, false).current).toBe(forwardStep);
    expect(currentActivity(rows)).toBe(forwardStep);
  });

  it("waits for the workflow instead of offering the forwarded step again", () => {
    const state = activitySequence([cleared("Financial Discharge", other), forwarded], false, false);
    expect(state.current).toBeUndefined();
    expect(state.waitingForForward).toBe(forwarded);
  });

  it("continues with the Back From step and never returns to the forwarded step", () => {
    const back = {
      ...activity("Back From AHJ-Front Office To AHJ-Nursing"),
      crad2_dischargeactivityid: ids.back,
      crad2_status: 100000000,
      _crad2_previousactivity_value: ids.forward,
    } as Activity;
    const rows = [forwarded, { ...forwardStep, crad2_status: 408520000 } as Activity, back];
    expect(activitySequence(rows, false, false).current).toBe(back);
    const done = [forwarded, { ...forwardStep, crad2_status: 408520000 } as Activity, { ...back, crad2_status: 408520000 } as Activity];
    expect(activitySequence(done, false, false).current?.crad2_dischargeactivityid).toBe(ids.back);
  });
});
describe("generated schema and labels", () => {
  it("keeps valid choice zero and uses labels, never GUIDs", () => {
    expect(
      displayChoice({ and_statusnew: 0 }, tables.early, "and_statusnew"),
    ).toBe("Draft");
    expect(
      displayChoice({ crad2_status: 999 }, tables.patient, "crad2_status"),
    ).toBe("Label unavailable");
    expect(displayValue({ _ownerid_value: id }, "_ownerid_value")).toBe("-");
    expect(
      displayValue(
        {
          _ownerid_value: id,
          "_ownerid_value@OData.Community.Display.V1.FormattedValue": "Nursing",
        },
        "_ownerid_value",
      ),
    ).toBe("Nursing");
  });
  it("uses generated alert fallback and verified binding", () => {
    expect(
      displayValue(
        { crad2_patientdischargeid: id, crda1_whatsappflag: 382720000 },
        "crda1_whatsappflag",
      ),
    ).not.toBe("382720000");
    expect(binding(tables.alert, "and_patient", tables.patient, id)).toEqual({
      "and_Patient@odata.bind": `/crad2_patientdischarges(${id})`,
    });
  });
  it("excludes invalid synthetic lookups and respects read-only count metadata", () => {
    expect(
      selectFields(tables.patient, [
        "_crad2_patientidlookup_value",
        "_ownerid_value",
        "owneridname",
      ]),
    ).toEqual(["_ownerid_value"]);
    expect(
      attribute(tables.early, "crda1_countofpatients")["x-ms-read-only"],
    ).toBe(true);
  });
  it("does not treat a failed SDK operation as success", () => {
    expect(() =>
      unwrap({
        success: false,
        data: undefined,
        error: new Error("raw error"),
      }),
    ).toThrow("could not");
  });
});
describe("backend workflow observation", () => {
  const snapshot = () =>
    ({
      parent: {
        crad2_patientdischargeid: other,
        crad2_status: 408520001,
        crda1_currentstepf: "Request Initiation",
        modifiedon: "2026-09-01",
      },
      activities: [activity("Request Initiation")],
    }) as WorkflowSnapshot;
  it("does not interpret PATCH confirmation or modifiedon as workflow completion", () => {
    const before = snapshot(),
      after = snapshot();
    after.parent.modifiedon = "2026-09-02";
    after.activities[0].crad2_status = 408520000;
    after.activities[0].crad2_actiondate = "2026-09-02";
    expect(workflowSignal(before, id)).toBe(workflowSignal(after, id));
  });
  it("detects new actual activities", () => {
    const before = snapshot(),
      after = snapshot();
    after.activities.push({
      ...activity("Financial Discharge"),
      crad2_dischargeactivityid: other,
    });
    expect(workflowSignal(before, id)).not.toBe(workflowSignal(after, id));
  });
  it("polls until backend state changes and reports timeouts honestly", async () => {
    vi.useFakeTimers();
    try {
      const baseline = snapshot(),
        next = snapshot();
      next.parent.crad2_pendingon = 408520002;
      const read = vi
        .fn()
        .mockResolvedValueOnce(baseline)
        .mockResolvedValueOnce(next);
      const onSnapshot = vi.fn();
      const promise = pollDischargeWorkflow(
        other,
        baseline,
        id,
        onSnapshot,
        new AbortController().signal,
        { read, intervalMs: 10, timeoutMs: 50 },
      );
      await vi.advanceTimersByTimeAsync(20);
      expect((await promise).changed).toBe(true);
      expect(onSnapshot).toHaveBeenCalledTimes(2);
      const timeout = pollDischargeWorkflow(
        other,
        baseline,
        id,
        () => {},
        new AbortController().signal,
        { read: async () => baseline, intervalMs: 10, timeoutMs: 20 },
      );
      await vi.advanceTimersByTimeAsync(20);
      expect((await timeout).changed).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
  it("keeps polling past an early workflow change until the expected activity exists", async () => {
    vi.useFakeTimers();
    try {
      const baseline = snapshot();
      const financialOnly = snapshot();
      financialOnly.parent.crda1_currentstepf = "Financial Discharge";
      financialOnly.activities.push({
        ...activity("Financial Discharge"),
        crad2_dischargeactivityid: other,
      });
      const withHomeMedications = snapshot();
      withHomeMedications.activities.push({
        ...activity("Home Medications Preparation"),
        crad2_dischargeactivityid: other,
      });
      const read = vi
        .fn()
        .mockResolvedValueOnce(financialOnly)
        .mockResolvedValueOnce(withHomeMedications);
      const promise = pollDischargeWorkflow(
        other,
        baseline,
        id,
        () => {},
        new AbortController().signal,
        {
          read,
          intervalMs: 10,
          timeoutMs: 50,
          acceptChange: (value) =>
            value.activities.some((item) =>
              item.crad2_subject?.toLowerCase().includes("home medications"),
            ),
        },
      );
      await vi.advanceTimersByTimeAsync(20);
      expect((await promise).snapshot).toBe(withHomeMedications);
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
