import { ResponsiveSelect } from "./ResponsiveSelect";
import { ResponsiveDatePicker } from "./ResponsiveDatePicker";
import type {
  DischargeView,
  Filters,
  Patient,
} from "../services/dischargeService";
import { choiceOptions, tables } from "../config/schema";
import { useEffect, useRef, useState } from "react";
import { useScope } from "../scope/ScopeContext";
import {
  EGYPT_BUSINESS_UNITS,
  type EgyptBusinessUnitEntityId,
} from "../scope/scope";
import {
  availableTeamViews,
  filterTeamView,
  teamView,
} from "../config/teamViews";

export function FilterBar({
  filters,
  change,
  rows,
  view,
  teamNames,
  activeCount,
  onClear,
}: {
  filters: Filters;
  change: (f: Filters) => void;
  rows: Patient[];
  view: DischargeView;
  /** Discharge team names for the country; undefined until loaded (then all teams are offered). */
  teamNames?: string[];
  /** Filters applied in this view (bar + column filters); drives the Clear filters button. */
  activeCount: number;
  onClear: () => void;
}) {
  const { value: scope } = useScope();
  const showBusinessUnit = scope === "Egypt";
  // Team filter (model-driven "Pendings" views); not offered in the Delays view.
  const showTeam = Boolean(scope) && view === "all";
  const teams = scope ? availableTeamViews(teamNames, scope, filters.businessUnit) : [];
  const selectedTeam = teamView(filters.team);
  if (selectedTeam && !teams.includes(selectedTeam)) teams.unshift(selectedTeam);
  const teamCount = (team: string) =>
    filterTeamView(rows, { team, hospital: filters.businessUnit }).length;
  const [search, setSearch] = useState(filters.search);
  const dateValue = view === "delayed" ? filters.dateFrom : filters.dischargeDate;

  // Search cleared from outside the box (filter chip ✕, Clear filters): empty the box too.
  // Only clears are synced, so a slower debounced value never overwrites newer typing.
  const appliedSearch = useRef(filters.search);
  useEffect(() => {
    if (filters.search === appliedSearch.current) return;
    appliedSearch.current = filters.search;
    if (filters.search === "") setSearch("");
  }, [filters.search]);

  useEffect(() => {
    if (search === filters.search) return;
    const timer = setTimeout(() => change({ ...filters, search }), 400);
    return () => clearTimeout(timer);
  }, [search, filters, change]);

  useEffect(() => {
    if (view !== "delayed" || (!filters.unit && !filters.dischargeType)) return;
    change({
      ...filters,
      unit: "",
      dischargeType: "",
    });
  }, [view, filters.unit, filters.dischargeType]);

  return (
    <div className="filter-card-container">
      <div className="filter-card">
        <div className="filter-search-box">
          <svg
            className="search-icon"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
          <input
            aria-label="Search patients"
            className="search-input"
            placeholder="Search by Patient Name, MRN, Visit ID, or Phone..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search && (
            <button
              type="button"
              className="clear-search-btn"
              title="Clear search"
              onClick={() => {
                setSearch("");
                change({ ...filters, search: "" });
              }}
            >
              ✕
            </button>
          )}
        </div>

        <div
          className={`filter-controls-group${
            showBusinessUnit ? " has-business-unit" : ""
          }`}
        >
          {showBusinessUnit && (
            <div
              className={`select-wrapper bu-filter-wrapper${filters.businessUnit ? " is-active" : ""}`}
            >
              <svg
                className="filter-icon"
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
              </svg>
              <ResponsiveSelect
                aria-label="Business Unit"
                className="modern-select"
                value={filters.businessUnit}
                onValueChange={(value) =>
                  change({
                    ...filters,
                    businessUnit: value as "" | EgyptBusinessUnitEntityId,
                  })
                }
              >
                <option value="">All Business Units</option>
                {EGYPT_BUSINESS_UNITS.map((businessUnit) => (
                  <option
                    key={businessUnit.entityId}
                    value={businessUnit.entityId}
                  >
                    {businessUnit.label}
                  </option>
                ))}
              </ResponsiveSelect>
            </div>
          )}
          {showTeam && (
            <div
              className={`select-wrapper team-filter-wrapper${filters.team ? " is-active" : ""}`}
            >
              <svg
                className="filter-icon"
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
                <path d="M16 3.13a4 4 0 0 1 0 7.75" />
              </svg>
              <ResponsiveSelect
                aria-label="Team"
                className="modern-select"
                value={filters.team}
                onValueChange={(team) => change({ ...filters, team })}
              >
                <option value="">All Teams</option>
                {teams.map((team) => (
                  <option key={team.key} value={team.key}>
                    {team.label} · {teamCount(team.key)}
                  </option>
                ))}
              </ResponsiveSelect>
            </div>
          )}
          <div
            className={`select-wrapper status-filter-wrapper${filters.status ? " is-active" : ""}`}
          >
            <svg
              className="filter-icon"
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
            </svg>
            <ResponsiveSelect
              aria-label="Status"
              className="modern-select"
              value={filters.status}
              onValueChange={(value) => change({ ...filters, status: value })}
            >
              <option value="">All Statuses</option>
              {Object.entries(choiceOptions(tables.patient, "crad2_status"))
                .filter(([v]) => rows.some((r) => String(r.crad2_status) === v))
                .map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
            </ResponsiveSelect>
          </div>

          <div
            className={`date-input-group compact-date-filter${dateValue ? " is-active" : ""}`}
          >
            <ResponsiveDatePicker
              label={
                view === "delayed"
                  ? "Physician Discharge Date"
                  : "Filter by Discharge Date"
              }
              value={dateValue}
              onChange={(value) =>
                change(
                  view === "delayed"
                    ? { ...filters, dateFrom: value, dateTo: value }
                    : { ...filters, dischargeDate: value },
                )
              }
              iconOnly
            />
          </div>

          <button
            type="button"
            className={`btn-clear-filters${activeCount ? " has-filters" : ""}`}
            onClick={() => {
              setSearch("");
              onClear();
            }}
            disabled={!activeCount}
            title={activeCount ? "Remove every applied filter" : "No filters applied"}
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
              aria-hidden="true"
            >
              <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
              <line x1="16" y1="16" x2="22" y2="22" />
              <line x1="22" y1="16" x2="16" y2="22" />
            </svg>
            <span>Clear filters</span>
            {activeCount > 0 && (
              <span className="filter-count" aria-label={`${activeCount} applied`}>
                {activeCount}
              </span>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
