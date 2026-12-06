import { ResponsiveSelect } from "../components/ResponsiveSelect";
import { useEffect, useState } from "react";
import {
  earlyDraftKey,
  earlyDischargeService,
  earlyDraftBusinessUnit,
  isSubmitted,
  type Inpatient,
  type IpdVisit,
} from "../services/earlyDischargeService";
import { useResource } from "../hooks/useResource";
import {
  displayChoice,
  displayValue,
  displayDateTime,
  firstDisplayDateTime,
} from "../presentation/format";
import {
  getEarlyPatientDisplayData,
  getInpatientDisplayData,
  getIpdVisitDisplayData,
} from "../presentation/reference";
import { tables } from "../config/schema";
import { LoadingState } from "../components/LoadingState";
import { InlineSpinner, useToast } from "../components/Toast";
import { ErrorState, errorMessage } from "../components/ErrorState";
import { StatusBadge } from "../components/StatusBadge";
export function EarlyDraftPage({
  id,
  revision,
  back,
}: {
  id: string;
  revision: number;
  back: () => void;
}) {
  const draft = useResource(
    () => earlyDischargeService.get(id),
    [id, revision],
    { cacheKey: earlyDraftKey(id) },
  );
  const patients = useResource(
    () => earlyDischargeService.children(id),
    [id, revision],
    { cacheKey: `early-children:${id.toLowerCase()}` },
  );
  const [type, setType] = useState("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Inpatient[]>([]);
  const [selected, setSelected] = useState<Inpatient>();
  const [visitResults, setVisitResults] = useState<IpdVisit[]>([]);
  const [selectedVisit, setSelectedVisit] = useState<IpdVisit>();
  const [searchState, setSearchState] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  // Which action is running, so only its own button shows the spinner.
  const [pending, setPending] = useState<"" | "add" | "submit">("");
  const notify = useToast();
  const submitted = !!draft.data && isSubmitted(draft.data);
  const businessUnit = earlyDraftBusinessUnit(draft.data);
  const isAhjDraft = businessUnit === "AHJ";
  const isEgyptDraft = ["ASH", "SMH", "AMH"].includes(businessUnit);
  useEffect(() => {
    let active = true;
    setSelected(undefined);
    setResults([]);
    setSelectedVisit(undefined);
    setVisitResults([]);
    if (
      (!isAhjDraft && !isEgyptDraft) ||
      !type ||
      query.trim().length < 2 ||
      submitted
    )
      return;
    setSearchState(
      isAhjDraft ? "Searching inpatients..." : "Searching IPD visits...",
    );
    const t = setTimeout(
      () =>
        (isAhjDraft
          ? earlyDischargeService
              .search(query.trim(), "Saudi Arabia")
              .then((rows) => {
                if (active) setResults(rows);
                return rows.length;
              })
          : earlyDischargeService
              .searchEgyptVisits(query.trim(), businessUnit)
              .then((rows) => {
                if (active) setVisitResults(rows);
                return rows.length;
              })
        )
          .then((count) => {
            if (active)
              setSearchState(
                count
                  ? ""
                  : isAhjDraft
                    ? "No matching inpatients found."
                    : `No matching IPD visits found for ${businessUnit}.`,
              );
          })
          .catch((e) => {
            console.error("Early Discharge patient search failed", e);
            if (active)
              setSearchState(
                isAhjDraft
                  ? "Unable to search inpatient list."
                  : "Unable to search IPD visits.",
              );
          }),
      350,
    );
    return () => {
      active = false;
      clearTimeout(t);
    };
  }, [query, type, submitted, isAhjDraft, isEgyptDraft, businessUnit]);
  async function add() {
    if ((!selected && !selectedVisit) || !draft.data || busy) return;
    const name = isEgyptDraft
      ? (selectedVisit && (getIpdVisitDisplayData(selectedVisit).patientName || selectedVisit.ipd_name)) || "The patient"
      : selected?.and_patientname || selected?.and_name || "The patient";
    setBusy(true);
    setPending("add");
    setMessage("");
    let created = false;
    try {
      if (isEgyptDraft && selectedVisit)
        await earlyDischargeService.addEgypt(draft.data, selectedVisit, type);
      else if (isAhjDraft && selected)
        await earlyDischargeService.add(draft.data, selected, type);
      else return;
      created = true;
      setSelected(undefined);
      setSelectedVisit(undefined);
      setQuery("");
      setResults([]);
      setVisitResults([]);
      const rows = await earlyDischargeService.children(id);
      patients.setData(rows);
      draft.refresh();
      notify({
        kind: "success",
        title: "Patient added",
        message: `${name} was added to this Early Discharge draft.`,
      });
    } catch (e) {
      console.error("Draft add failed", e);
      if (created) {
        setMessage(
          "Patient added, but the list or count could not be refreshed. Refresh before adding again.",
        );
        patients.refresh();
      } else
        notify({ kind: "error", title: "Patient not added", message: errorMessage(e) });
    } finally {
      setBusy(false);
      setPending("");
    }
  }
  async function submit() {
    if (busy) return;
    setBusy(true);
    setPending("submit");
    setMessage("");
    try {
      await earlyDischargeService.submit(id);
      notify({ kind: "success", title: "Draft submitted" });
      back();
    } catch (e) {
      console.error("Draft submission failed", e);
      notify({ kind: "error", title: "Draft not submitted", message: errorMessage(e) });
    } finally {
      setBusy(false);
      setPending("");
    }
  }
  if (draft.loading && !draft.data)
    return <LoadingState message="Loading early discharge draft..." />;
  if (draft.error)
    return <ErrorState error={draft.error} retry={draft.refresh} />;
  if (!draft.data) return null;
  const d = draft.data;
  const date = firstDisplayDateTime(d, [
    "and_dischargedate",
    "and_date",
    "createdon",
  ]);
  const status = displayChoice(d, tables.early, "and_statusnew");
  const patientColumns = isAhjDraft
    ? [
        ["dischargeType", "Discharge Type"],
        ["patientCode", "Patient Code"],
        ["patientName", "Patient Name"],
        ["visitId", "Visit ID"],
        ["room", "Room"],
        ["bed", "Bed"],
        ["nurseStation", "Nurse Station"],
        ["physician", "Physician"],
        ["admissionDoctor", "Admission Doctor"],
        ["specialty", "Specialty"],
        ["admissionDate", "Admission Date"],
        ["cancellationReason", "Cancellation Reason"],
        ["isSubmitted", "Submitted"],
      ] as const
    : [
        ["dischargeType", "Discharge Type"],
        ["visitId", "Visit ID"],
        ["patientCode", "Patient Code"],
        ["patientName", "Patient Name"],
        ["admissionStatus", "Admission Status"],
        ["floor", "Floor"],
        ["bed", "Bed"],
        ["physician", "Physician"],
        ["specialty", "Specialty"],
        ["cancellationReason", "Cancellation Reason"],
        ["isSubmitted", "Submitted"],
      ] as const;
  return (
    <section className="patient-panel">
      <div className="patient-header-bar">
        <div className="patient-header-top">
          <button className="btn-back" disabled={busy} onClick={back}>
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <line x1="19" y1="12" x2="5" y2="12"></line>
              <polyline points="12 19 5 12 12 5"></polyline>
            </svg>
            <span>Back to Early Discharges</span>
          </button>
          <div className="patient-header-right">
            <button
              className="btn-outline-modern"
              onClick={draft.refresh}
              disabled={busy}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M23 4v6h-6"></path>
                <path d="M1 20v-6h6"></path>
                <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path>
              </svg>
              <span>Refresh Draft</span>
            </button>
          </div>
        </div>
        <div className="patient-title-block">
          <h1 className="patient-name">Early Discharge Draft — {date}</h1>
          <div className="patient-meta-badges">
            <span className="meta-badge">
              Status: <strong>{status}</strong>
            </span>
            <span className="meta-badge">
              Draft Rows:{" "}
              <strong>
                {patients.loading && !patients.data ? "..." : (patients.data?.length ?? 0)}
              </strong>
            </span>
            {submitted && (
              <span className="meta-badge">
                Submitted By:{" "}
                <strong>{displayValue(d, "_and_submittedby_value")}</strong>
              </span>
            )}
          </div>
        </div>
      </div>
      <div className="early-workspace">
        <section className="early-draft-overview">
          {[
            ["Status", status],
            ["Business Unit", businessUnit || "Unknown"],
            [
              "Draft Rows",
              patients.loading && !patients.data ? "..." : String(patients.data?.length ?? 0),
            ],
            ["Created", displayDateTime(d, "createdon")],
            ["Submission", displayDateTime(d, "and_submissiondate")],
            ["Submitted By", displayValue(d, "_and_submittedby_value")],
          ].map(([label, value]) => (
            <div className="early-metric" key={label}>
              <div className="summary-label">{label}</div>
              <div className="summary-value">
                {label === "Status" ? <StatusBadge label={value} /> : value}
              </div>
            </div>
          ))}
          <div className="early-submit-area">
            <button
              className="btn-submit btn-working"
              disabled={
                submitted || busy || patients.loading || !!patients.error
              }
              onClick={() => void submit()}
            >
              {pending === "submit" && <InlineSpinner />}
              {pending === "submit" ? "Submitting..." : "Submit Draft"}
            </button>
          </div>
        </section>
        {message && (
          <div role="status" className="section-surface notice">
            {message}
          </div>
        )}
        {!isAhjDraft && !isEgyptDraft && (
          <div role="status" className="section-surface notice">
            This draft's Business Unit is unavailable or unsupported. Patient
            selection is disabled.
          </div>
        )}
        <section className="early-draft-layout">
          {(isAhjDraft || isEgyptDraft) && (
          <div className="early-add-panel">
            <div className="early-panel-head">
              <div>
                <div className="panel-label">Add Patient</div>
                <div className="early-panel-title">Draft Entry</div>
              </div>
              <StatusBadge label={status} />
            </div>
            <div className="draft-form">
              <div className="form-row">
                <label className="label" htmlFor="earlyType">
                  Discharge Type
                </label>
                <ResponsiveSelect
                  id="earlyType"
                  disabled={submitted || busy}
                  value={type}
                  onValueChange={(value) => {
                    setType(value);
                    setQuery("");
                    setSelected(undefined);
                    setSelectedVisit(undefined);
                  }}
                >
                  <option value="">Select type</option>
                  <option value="1">Early</option>
                  <option value="2">Planned</option>
                </ResponsiveSelect>
              </div>
              <div className="form-row">
                <label className="label" htmlFor="earlySearch">
                  Patient Search
                </label>
                <input
                  id="earlySearch"
                  placeholder={
                    isEgyptDraft
                      ? "Search IPD visit by visit, patient code or name"
                      : "Search inpatient by patient code or name"
                  }
                  value={query}
                  disabled={submitted || busy || !type}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
              <div className="draft-patient-list">
                {submitted ? (
                  <div className="small">Submitted drafts are read-only.</div>
                ) : !type ? (
                  <div className="small">
                    Select a discharge type to enable patient search.
                  </div>
                ) : query.trim().length < 2 ? (
                  <div className="small">
                    Type at least 2 characters to search.
                  </div>
                ) : searchState ? (
                  <div className="small">{searchState}</div>
                ) : isEgyptDraft ? (
                  visitResults.map((row) => {
                    const v = getIpdVisitDisplayData(row);
                    return (
                      <button
                        type="button"
                        key={row.ipd_visitid}
                        disabled={busy}
                        className={`patient-result ${selectedVisit?.ipd_visitid === row.ipd_visitid ? "selected" : ""}`}
                        onClick={() => setSelectedVisit(row)}
                      >
                        <div className="name">
                          {v.patientName || "Patient name unavailable"} — Visit{" "}
                          {v.visitId || "-"}
                        </div>
                        <div className="meta">
                          Patient Code: {v.patientCode || "-"} |{" "}
                          {v.admissionStatus || "-"} | {v.floor || "-"} /{" "}
                          {v.bed || "-"}
                        </div>
                      </button>
                    );
                  })
                ) : (
                  results.map((row) => {
                    const p = getInpatientDisplayData(row);
                    return (
                      <button
                        type="button"
                        key={row.and_inpatientlistid}
                        disabled={busy}
                        className={`patient-result ${selected?.and_inpatientlistid === row.and_inpatientlistid ? "selected" : ""}`}
                        onClick={() => setSelected(row)}
                      >
                        <div className="name">
                          {p.patientName || p.patientCode}
                        </div>
                        <div className="meta">
                          Patient ID: {p.patientId} | Visit: {p.visitId} |{" "}
                          {p.room} / {p.bed}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
              {selected && (
                <div className="small">
                  {selected.and_patientname || selected.and_name} selected
                </div>
              )}
              {selectedVisit && (
                <div className="small">
                  Visit {selectedVisit.ipd_name} selected
                </div>
              )}
              <div className="form-actions">
                <button
                  className="btn-primary btn-working"
                  disabled={
                    submitted ||
                    busy ||
                    !(isEgyptDraft ? selectedVisit : selected) ||
                    !type ||
                    patients.loading ||
                    !!patients.error
                  }
                  onClick={() => void add()}
                >
                  {pending === "add" && <InlineSpinner />}
                  {pending === "add" ? "Adding patient..." : "Add Patient"}
                </button>
              </div>
            </div>
          </div>
          )}
          <div className="early-patient-panel">
            <div className="early-panel-head">
              <div>
                <div className="panel-label">Rows In Draft</div>
                <div className="early-panel-title">Draft Rows</div>
              </div>
              <button onClick={patients.refresh} disabled={busy}>
                Refresh
              </button>
            </div>
            {patients.loading && !patients.data ? (
              <LoadingState message="Loading draft rows..." />
            ) : patients.error ? (
              <ErrorState error={patients.error} retry={patients.refresh} />
            ) : !patients.data?.length ? (
              <div className="small">
                No draft rows are available.
              </div>
            ) : (
              <div className="draft-existing">
                <div className="worklist-desktop-view">
                <table className="worklist-table">
                  <thead>
                    <tr>
                      {patientColumns.map(([, h]) => (
                        <th key={h}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {patients.data.map((row) => {
                      const p = getEarlyPatientDisplayData(row) as Record<
                        string,
                        string
                      >;
                      return (
                        <tr key={row.and_earlydischarge_ipdvisitsid}>
                          {patientColumns.map(([k]) => (
                            <td key={k}>{p[k] || "-"}</td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                </div>
                <div className="worklist-mobile-cards">
                  {patients.data.map((row) => {
                    const p = getEarlyPatientDisplayData(row) as Record<string, string>;
                    return <article className="mobile-patient-card" key={row.and_earlydischarge_ipdvisitsid}>
                      <strong className="mobile-patient-name">{p.patientName || p.patientCode || "Blank placeholder"}</strong>
                      <dl className="early-card-details">
                        {patientColumns.map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{p[key] || "-"}</dd></div>)}
                      </dl>
                    </article>;
                  })}
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
    </section>
  );
}
