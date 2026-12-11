import type {
  ClaimSort,
  ClaimSummary,
  PriorityFilter,
  ReviewStatusFilter,
  User,
} from "../api";
import { reviewStatusBadgeText } from "../helpers";

export interface TriageFilters {
  sort: ClaimSort;
  priority: PriorityFilter;
  review_status: ReviewStatusFilter;
  search: string;
  limit: number;
  offset: number;
}

interface SidebarProps {
  view: "claims" | "knowledge";
  claims: ClaimSummary[];
  totalClaims: number;
  knowledgeCount: number;
  activeClaimId?: string;
  draftClaimIds: Set<string>;
  filters: TriageFilters;
  busy: boolean;
  user: User | null;
  onSelectHome: () => void;
  onSelectView: (view: "claims" | "knowledge") => void;
  onNewClaim: () => void;
  onOpenClaim: (id: string) => void;
  onFiltersChange: (patch: Partial<TriageFilters>) => void;
  onTestAi: () => void;
  onLogout: () => void;
}

function IconClaims() {
  return (
    <svg
      className="icon"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      aria-hidden="true"
    >
      <rect x="3" y="2.5" width="14" height="15" rx="1.5" />
      <path d="M6.5 7h7M6.5 10.5h7M6.5 14h4.5" strokeLinecap="round" />
    </svg>
  );
}

function IconBook() {
  return (
    <svg
      className="icon"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      aria-hidden="true"
    >
      <path
        d="M3.5 4.5A2 2 0 0 1 5.5 2.5H16.5v15H5.5a2 2 0 0 1-2-2v-11Z"
        strokeLinejoin="round"
      />
      <path d="M7 2.5v15M10 7h3.5" strokeLinecap="round" />
    </svg>
  );
}

export function Sidebar({
  view,
  claims,
  totalClaims,
  knowledgeCount,
  activeClaimId,
  draftClaimIds,
  filters,
  busy,
  user,
  onSelectHome,
  onSelectView,
  onNewClaim,
  onOpenClaim,
  onFiltersChange,
  onTestAi,
  onLogout,
}: SidebarProps) {
  const hasFilters = Boolean(
    filters.priority || filters.review_status || filters.search.trim(),
  );
  const pageStart = totalClaims === 0 ? 0 : filters.offset + 1;
  const pageEnd = Math.min(filters.offset + claims.length, totalClaims);
  const canPrev = filters.offset > 0;
  const canNext = filters.offset + filters.limit < totalClaims;

  return (
    <aside className="sidebar" aria-label="Sentinel workspace navigation">
      <a
        className="brand"
        href="#main-content"
        aria-label="Sentinel home"
        onClick={(e) => {
          e.preventDefault();
          onSelectHome();
        }}
      >
        <svg
          className="brand-icon"
          viewBox="517 186 374 377"
          aria-hidden="true"
        >
          <image href="/sentinel.png" width="1408" height="768" />
        </svg>
        <span>
          Senti<span className="brand-accent">nel</span>
        </span>
      </a>

      <nav className="nav-list" aria-label="Main navigation">
        <button
          type="button"
          className={`nav ${view === "claims" ? "active" : ""}`}
          aria-current={view === "claims" ? "page" : undefined}
          onClick={() => onSelectView("claims")}
        >
          <IconClaims />
          <span>Claim review</span>
          <span className="nav-count" aria-hidden="true">
            {totalClaims}
          </span>
        </button>
        <button
          type="button"
          className={`nav ${view === "knowledge" ? "active" : ""}`}
          aria-current={view === "knowledge" ? "page" : undefined}
          onClick={() => onSelectView("knowledge")}
        >
          <IconBook />
          <span>Knowledge base</span>
          <span className="nav-count" aria-hidden="true">
            {knowledgeCount}
          </span>
        </button>
      </nav>

      <section className="sidebar-queue" aria-label="Priority claim queue">
        <div className="queue-header">
          <h2>Priority queue</h2>
          <button
            type="button"
            className="button primary compact"
            onClick={onNewClaim}
          >
            + New claim
          </button>
        </div>

        <div className="queue-controls" aria-label="Triage queue filters">
          <input
            type="search"
            className="queue-input"
            aria-label="Search claims"
            placeholder="Search claim title…"
            value={filters.search}
            onChange={(e) =>
              onFiltersChange({ search: e.target.value, offset: 0 })
            }
          />
          <select
            className="queue-select"
            aria-label="Sort claims"
            value={filters.sort}
            onChange={(e) =>
              onFiltersChange({
                sort: e.target.value as ClaimSort,
                offset: 0,
              })
            }
          >
            <option value="score_desc">Sort: Highest score</option>
            <option value="priority_desc">Sort: Priority tier</option>
            <option value="created_desc">Sort: Newest first</option>
          </select>
          <div className="queue-filter-row">
            <select
              className="queue-select"
              aria-label="Filter by priority"
              value={filters.priority}
              onChange={(e) =>
                onFiltersChange({
                  priority: e.target.value as PriorityFilter,
                  offset: 0,
                })
              }
            >
              <option value="">All priorities</option>
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
            </select>
            <select
              className="queue-select"
              aria-label="Filter by review status"
              value={filters.review_status}
              onChange={(e) =>
                onFiltersChange({
                  review_status: e.target.value as ReviewStatusFilter,
                  offset: 0,
                })
              }
            >
              <option value="">All statuses</option>
              <option value="unreviewed">Unreviewed</option>
              <option value="needs_review">Needs review</option>
              <option value="reviewed">Reviewed</option>
              <option value="acknowledged_resubmission">Resubmission</option>
            </select>
          </div>
        </div>

        {claims.length ? (
          <ul className="queue-list">
            {claims.map((c) => {
              const isSelected = activeClaimId === c.id && view === "claims";
              const hasDraft = draftClaimIds.has(c.id);
              const reviewLabel = reviewStatusBadgeText(
                c.latest_review?.decision,
              );
              const reviewClass = (
                c.latest_review?.decision ?? "unreviewed"
              ).replaceAll("_", "-");
              return (
                <li
                  className={`queue-item ${isSelected ? "selected" : ""}`}
                  key={c.id}
                >
                  <div className="queue-item-main">
                    <strong className="queue-title">{c.title}</strong>
                    <span
                      className={`queue-score ${c.priority}`}
                      aria-label={`Priority ${c.risk_score} out of 100`}
                    >
                      {c.risk_score}
                    </span>
                  </div>
                  <div className="queue-meta-row">
                    <span className={`queue-review-pill ${reviewClass}`}>
                      {reviewLabel}
                    </span>
                    {hasDraft && <span className="queue-draft">Draft</span>}
                  </div>
                  <div className="queue-item-actions">
                    <span className={`queue-priority ${c.priority}`}>
                      {c.priority}
                    </span>
                    <button
                      type="button"
                      className="queue-open"
                      disabled={busy}
                      onClick={() => onOpenClaim(c.id)}
                    >
                      View results
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="queue-empty">
            {hasFilters
              ? "No claims match these filters."
              : "No claims submitted yet."}
          </p>
        )}

        {(canPrev || canNext) && (
          <div className="queue-pagination" aria-label="Queue pagination">
            <span className="queue-page-info">
              {pageStart}–{pageEnd} of {totalClaims}
            </span>
            <div className="queue-page-buttons">
              <button
                type="button"
                className="queue-open"
                disabled={busy || !canPrev}
                onClick={() =>
                  onFiltersChange({
                    offset: Math.max(0, filters.offset - filters.limit),
                  })
                }
              >
                Prev
              </button>
              <button
                type="button"
                className="queue-open"
                disabled={busy || !canNext}
                onClick={() =>
                  onFiltersChange({ offset: filters.offset + filters.limit })
                }
              >
                Next
              </button>
            </div>
          </div>
        )}
      </section>

      <div className="sidebar-bottom">
        {user && (
          <div className="sidebar-user">
            <div className="sidebar-user-meta">
              <strong className="sidebar-user-name">{user.name}</strong>
              <span className="sidebar-user-role">{user.role}</span>
            </div>
            <button
              type="button"
              className="sidebar-link"
              disabled={busy}
              onClick={onLogout}
            >
              Sign out
            </button>
          </div>
        )}
        <button
          type="button"
          className="sidebar-link"
          disabled={busy}
          onClick={onTestAi}
        >
          Test AI connection
        </button>
      </div>
    </aside>
  );
}
