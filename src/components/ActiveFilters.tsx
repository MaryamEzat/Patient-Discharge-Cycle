export interface ActiveFilterChip {
  key: string;
  label: string;
  value: string;
  remove: () => void;
}

/** One slim line that makes applied filters obvious, each removable on its own. */
export function ActiveFilters({
  chips,
  shown,
  total,
}: {
  chips: ActiveFilterChip[];
  shown: number;
  total: number;
}) {
  if (!chips.length) return null;
  return (
    <div className="active-filters" role="status" aria-label="Applied filters">
      <span className="active-filters-title">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
        </svg>
        Filtered
      </span>
      <ul className="active-filter-chips">
        {chips.map((chip) => (
          <li key={chip.key} className="active-filter-chip">
            <span className="active-filter-label">{chip.label}:</span>
            <span className="active-filter-value" title={chip.value}>
              {chip.value}
            </span>
            <button
              type="button"
              aria-label={`Remove ${chip.label} filter`}
              title="Remove this filter"
              onClick={chip.remove}
            >
              ✕
            </button>
          </li>
        ))}
      </ul>
      <span className="active-filters-count">
        <strong>{shown.toLocaleString()}</strong> of {total.toLocaleString()} shown
      </span>
    </div>
  );
}
