import { describe, expect, it } from "vitest";
import type { Patient } from "../services/dischargeService";
import {
  availableTeamViews,
  filterTeamView,
  selectionFromMemberships,
} from "./teamViews";

const OWNER = "_ownerid_value@OData.Community.Display.V1.FormattedValue";
const row = (
  id: string,
  owner: string,
  extra: Partial<Patient> = {},
): Patient =>
  ({
    crad2_patientdischargeid: id,
    crad2_status: 408520001,
    new_entityid: "4",
    [OWNER]: owner,
    ...extra,
  }) as unknown as Patient;

const ids = (rows: Patient[]) => rows.map((r) => r.crad2_patientdischargeid);

describe("team Pendings views (same rules as the model-driven views)", () => {
  const rows = [
    row("amh-nursing", "AMH-Nursing"),
    row("amh-first-step", "AMH-Nursing Discharge First Step"),
    row("ash-nursing", "ASH-Nursing", { new_entityid: "1" }),
    row("amh-billing", "AMH-Billing"),
    row("amh-billing-waiting", "AMH-Billing", {
      new_outpatientpharmacypending: "Outpatient Pharmacy",
    }),
    row("amh-nursing-waiting", "AMH-Nursing", {
      new_outpatientpharmacypending: "Outpatient Pharmacy",
    }),
    row("amh-completed", "AMH-Nursing", { crad2_status: 408520002 }),
    row("amh-missed", "AMH-Billing", { crad2_status: 749510002 }),
    row("user-owned", "Mariam Hisham Ezzat"),
  ];

  it("matches owner names containing the team, only for open cases", () => {
    expect(ids(filterTeamView(rows, { team: "nursing", hospital: "" }))).toEqual([
      "amh-nursing",
      "amh-first-step",
      "ash-nursing",
      "amh-nursing-waiting",
    ]);
  });

  it("leaves Outpatient Pharmacy cases out of Billing and adds them to Outpatient Pharmacy", () => {
    expect(ids(filterTeamView(rows, { team: "billing", hospital: "" }))).toEqual([
      "amh-billing",
    ]);
    expect(
      ids(filterTeamView(rows, { team: "outpatient-pharmacy", hospital: "" })),
    ).toEqual(["amh-billing-waiting", "amh-nursing-waiting"]);
  });

  it("narrows to one hospital and lists every open case for All teams", () => {
    expect(ids(filterTeamView(rows, { team: "nursing", hospital: "1" }))).toEqual([
      "ash-nursing",
    ]);
    expect(filterTeamView(rows, { team: "", hospital: "" })).toHaveLength(7);
  });

  it("offers only the teams that exist for the country or hospital", () => {
    const names = [
      "AHJ-Front Office",
      "AHJ-Nursing",
      "AMH-Nursing",
      "AMH-Billing",
      "ASH-Nursing",
    ];
    expect(availableTeamViews(names, "Egypt", "").map((v) => v.key)).toEqual([
      "nursing",
      "billing",
    ]);
    expect(availableTeamViews(names, "Egypt", "1").map((v) => v.key)).toEqual([
      "nursing",
    ]);
    expect(
      availableTeamViews(names, "Saudi Arabia", "").map((v) => v.key),
    ).toEqual(["nursing", "front-office"]);
    expect(availableTeamViews(undefined, "Egypt", "")).toHaveLength(10);
  });

  it("opens a user's own view only when their teams point to exactly one", () => {
    expect(
      selectionFromMemberships(
        ["AMH-Nursing", "AMH-Nursing Discharge First Step", "Sales"],
        "Egypt",
      ),
    ).toEqual({ team: "nursing", hospital: "4" });
    expect(selectionFromMemberships(["AHJ-Billing"], "Saudi Arabia")).toEqual({
      team: "billing",
      hospital: "",
    });
    expect(
      selectionFromMemberships(["AMH-Nursing", "AMH-Billing"], "Egypt"),
    ).toBeNull();
    expect(selectionFromMemberships(["AHJ-Nursing"], "Egypt")).toBeNull();
  });
});
