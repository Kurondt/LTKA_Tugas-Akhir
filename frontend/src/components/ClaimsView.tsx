import type {
  ClaimSort,
  ClaimSummary,
  PriorityFilter,
  ReviewStatusFilter,
} from "../api";
import { formatDate, reviewStatusBadgeText } from "../helpers";
import { ReferencePagination } from "./ReferencePagination";

export interface TriageFilters {
  sort: ClaimSort;
  priority: PriorityFilter;
  review_status: ReviewStatusFilter;
  search: string;
  limit: number;
  offset: number;
}

interface ClaimsViewProps {
  claims: ClaimSummary[];
  totalClaims: number;
  filters: TriageFilters;
  draftClaimIds: Set<string>;
  busy: boolean;
  onNewClaim: () => void;
  onOpenClaim: (id: string) => void;
  onDeleteClaim: (claim: ClaimSummary) => void;
  onDeleteAll: () => void;
  onFiltersChange: (patch: Partial<TriageFilters>) => void;
  onClearFilters: () => void;
}

export function ClaimsView({
  claims,
  totalClaims,
  filters,
  draftClaimIds,
  busy,
  onNewClaim,
  onOpenClaim,
  onDeleteClaim,
  onDeleteAll,
  onFiltersChange,
  onClearFilters,
}: ClaimsViewProps) {
  const hasFilters = Boolean(
    filters.search || filters.priority || filters.review_status,
  );
  const pageCount = Math.max(1, Math.ceil(totalClaims / filters.limit));
  const currentPage = Math.min(
    pageCount,
    Math.floor(filters.offset / filters.limit) + 1,
  );

  if (claims.length === 0 && totalClaims === 0 && !hasFilters) {
    return (
      <section className="claim-welcome" aria-label="Get started with claims">
        <div className="claim-welcome-copy">
          <h1>Start with one claim</h1>
          <p>
            Upload the medical summary, bill, and claim form for one submission.
            Check the extracted fields before running analysis.
          </p>
          <button
            type="button"
            className="button primary"
            disabled={busy}
            onClick={onNewClaim}
          >
            Upload first claim
          </button>
        </div>
        <aside
          className="claim-welcome-guide"
          aria-labelledby="claim-guide-title"
        >
          <h2 id="claim-guide-title">What Sentinel checks</h2>
          <dl>
            <div>
              <dt>Document consistency</dt>
              <dd>
                Conflicting identities, dates, and amounts across the claim
                bundle.
              </dd>
            </div>
            <div>
              <dt>Submission history</dt>
              <dd>Repeated documents and similarities to earlier claims.</dd>
            </div>
            <div>
              <dt>Clinical evidence</dt>
              <dd>
                Diagnosis and procedure conflicts supported by your indexed
                references.
              </dd>
            </div>
          </dl>
        </aside>
      </section>
    );
  }

  return (
    <>
      <header className="case-header">
        <div className="case-header-copy">
          <h1>Claim review</h1>
          <p className="case-meta">
            Review medical documents, inspect anomaly findings, and record your
            decision.
          </p>
        </div>
      </header>
      <section className="panel" aria-labelledby="submitted-claims-title">
        <div className="panel-heading">
          <div>
            <h2 id="submitted-claims-title">Submitted claims</h2>
            <p className="case-meta">
              {totalClaims} {hasFilters ? "matching " : ""}
              {totalClaims === 1 ? "claim" : "claims"}
            </p>
          </div>
          <div className="ref-actions" role="group" aria-label="Claim actions">
            <button
              type="button"
              className="button primary compact"
              disabled={busy}
              onClick={onNewClaim}
            >
              New claim
            </button>
            {(totalClaims > 0 || hasFilters) && (
              <button
                type="button"
                className="button danger compact"
                disabled={busy}
                onClick={onDeleteAll}
              >
                Delete all claims
              </button>
            )}
          </div>
        </div>
        <div className="claim-filters" role="group" aria-label="Claim filters">
          <input
            type="search"
            className="kb-search-input claim-search"
            aria-label="Search claims"
            placeholder="Search claim title..."
            value={filters.search}
            onChange={(event) =>
              onFiltersChange({ search: event.target.value, offset: 0 })
            }
          />
          <select
            aria-label="Sort claims"
            value={filters.sort}
            onChange={(event) =>
              onFiltersChange({
                sort: event.target.value as ClaimSort,
                offset: 0,
              })
            }
          >
            <option value="score_desc">Highest score</option>
            <option value="priority_desc">Priority tier</option>
            <option value="created_desc">Newest first</option>
          </select>
          <select
            aria-label="Filter by priority"
            value={filters.priority}
            onChange={(event) =>
              onFiltersChange({
                priority: event.target.value as PriorityFilter,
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
            aria-label="Filter by review status"
            value={filters.review_status}
            onChange={(event) =>
              onFiltersChange({
                review_status: event.target.value as ReviewStatusFilter,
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
          {hasFilters && (
            <button
              type="button"
              className="link-button"
              disabled={busy}
              onClick={onClearFilters}
            >
              Clear filters
            </button>
          )}
        </div>
        {claims.length > 0 ? (
          <div className="reference-table-wrap">
            <table
              className="reference-table claims-table"
              aria-labelledby="submitted-claims-title"
            >
              <thead>
                <tr>
                  <th scope="col" className="claim-title-cell">
                    Claim
                  </th>
                  <th scope="col">Submitted</th>
                  <th scope="col">Priority</th>
                  <th scope="col">Review status</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {claims.map((claim) => (
                  <tr key={claim.id}>
                    <th scope="row" className="ref-name claim-title-cell">
                      {claim.title}
                      {draftClaimIds.has(claim.id) && (
                        <span className="claim-draft">Unsaved note</span>
                      )}
                    </th>
                    <td>{formatDate(claim.created_at)}</td>
                    <td>
                      <span
                        className={`claim-priority ${claim.priority}`}
                        aria-label={`Priority ${claim.risk_score} out of 100 (${claim.priority})`}
                      >
                        {claim.priority}{" "}
                        <span className="claim-score">
                          {claim.risk_score}/100
                        </span>
                      </span>
                    </td>
                    <td>
                      {reviewStatusBadgeText(claim.latest_review?.decision)}
                    </td>
                    <td>
                      <div className="ref-actions">
                        <button
                          type="button"
                          className="button secondary compact"
                          disabled={busy}
                          onClick={() => onOpenClaim(claim.id)}
                        >
                          View results
                        </button>
                        <button
                          type="button"
                          className="link-button delete-link"
                          disabled={busy}
                          onClick={() => onDeleteClaim(claim)}
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="reference-empty">
            <h3>No claims match these filters</h3>
            <p>Try another title or clear the filters.</p>
          </div>
        )}
        {totalClaims > 0 && (
          <nav className="kb-pagination" aria-label="Claim pagination">
            <span>
              {filters.offset + 1}–
              {Math.min(filters.offset + claims.length, totalClaims)} of{" "}
              {totalClaims} claims · Page {currentPage} of {pageCount}
            </span>
            <ReferencePagination
              itemLabel="claims"
              currentPage={currentPage}
              pageCount={pageCount}
              busy={busy}
              onPageChange={(page) =>
                onFiltersChange({ offset: (page - 1) * filters.limit })
              }
            />
          </nav>
        )}
      </section>
    </>
  );
}
