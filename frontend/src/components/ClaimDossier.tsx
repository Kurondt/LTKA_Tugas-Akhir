import { useMemo, useRef, useState } from "react";
import type {
  Claim,
  ClaimFile,
  Evidence,
  Reference,
  ReviewDecision,
} from "../api";
import { formatBytes, formatDate, reviewDecisionLabel } from "../helpers";
import { DocumentComparison } from "./DocumentComparison";
import { DocumentPreviewModal } from "./DocumentPreviewModal";

type Finding = Claim["findings"][number];

export type StepId =
  "identity" | "dates" | "duplicate" | "total" | "clinical" | "decision";

type StepStatus = "verified" | "flagged" | "pending";

interface VerificationStep {
  id: StepId;
  number: number;
  label: string;
  status: StepStatus;
  count: number;
  statusText: string;
}

export interface ReviewDraft {
  decision: ReviewDecision;
  note: string;
  relatedClaimId: string;
}

interface ClaimDossierProps {
  claim: Claim;
  draft: ReviewDraft;
  busy: boolean;
  onDraftChange: (patch: Partial<ReviewDraft>) => void;
  onSubmitReview: (draft: ReviewDraft) => void;
  onOpenClaim: (claimId: string) => void;
  onBack: () => void;
  onDelete: () => void;
}

function classifyFindingStep(finding: Finding): StepId {
  const text =
    `${finding.category} ${finding.title} ${finding.explanation}`.toLowerCase();
  if (
    finding.category.toLowerCase().includes("duplicate") ||
    text.includes("duplicate") ||
    text.includes("replay")
  ) {
    return "duplicate";
  }
  if (
    finding.origin === "model" ||
    text.includes("diagnosis") ||
    text.includes("procedure") ||
    text.includes("clinical") ||
    text.includes("guideline")
  ) {
    return "clinical";
  }
  if (
    text.includes("amount") ||
    text.includes("total") ||
    text.includes("sum") ||
    text.includes("currency") ||
    text.includes("receipt") ||
    text.includes("outlier") ||
    text.includes("bill")
  ) {
    return "total";
  }
  if (
    text.includes("date") ||
    text.includes("registration") ||
    text.includes("discharge") ||
    text.includes("predat")
  ) {
    return "dates";
  }
  return "identity";
}

function stepStatusSummary(
  status: StepStatus,
  count: number,
  decisionLabel?: string,
): string {
  if (decisionLabel !== undefined) return decisionLabel;
  if (status === "flagged") {
    return count === 1 ? "1 flag" : `${count} flags`;
  }
  if (status === "pending") return "Not run";
  return "Checked";
}

function computeVerificationSteps(claim: Claim): VerificationStep[] {
  const buckets: Record<StepId, Finding[]> = {
    identity: [],
    dates: [],
    duplicate: [],
    total: [],
    clinical: [],
    decision: [],
  };
  for (const finding of claim.findings) {
    buckets[classifyFindingStep(finding)].push(finding);
  }
  const latestDecision = claim.reviews.at(-1)?.decision;
  const clinicalStatus: StepStatus =
    buckets.clinical.length > 0
      ? "flagged"
      : claim.clinical_review?.status === "insufficient_evidence"
        ? "pending"
        : claim.ai_status === "completed"
          ? "verified"
          : "pending";
  const decisionStatus: StepStatus =
    latestDecision === "reviewed" ||
    latestDecision === "acknowledged_resubmission"
      ? "verified"
      : latestDecision === "needs_review"
        ? "flagged"
        : "pending";
  const decisionText =
    latestDecision === "reviewed"
      ? "Reviewed"
      : latestDecision === "acknowledged_resubmission"
        ? "Resubmission"
        : latestDecision === "needs_review"
          ? "Needs review"
          : "Pending";

  const defs: Array<{
    id: StepId;
    number: number;
    label: string;
    status: StepStatus;
    count: number;
    decisionLabel?: string;
  }> = [
    {
      id: "identity",
      number: 1,
      label: "Identity",
      status: buckets.identity.length ? "flagged" : "verified",
      count: buckets.identity.length,
    },
    {
      id: "dates",
      number: 2,
      label: "Dates",
      status: buckets.dates.length ? "flagged" : "verified",
      count: buckets.dates.length,
    },
    {
      id: "duplicate",
      number: 3,
      label: "Duplicate",
      status: buckets.duplicate.length ? "flagged" : "verified",
      count: buckets.duplicate.length,
    },
    {
      id: "total",
      number: 4,
      label: "Total",
      status: buckets.total.length ? "flagged" : "verified",
      count: buckets.total.length,
    },
    {
      id: "clinical",
      number: 5,
      label: "Clinical",
      status: clinicalStatus,
      count: buckets.clinical.length,
    },
    {
      id: "decision",
      number: 6,
      label: "Decision",
      status: decisionStatus,
      count: claim.reviews.length,
      decisionLabel: decisionText,
    },
  ];

  return defs.map((d) => {
    const availability =
      d.id === "decision" ? undefined : claim.verification?.[d.id];
    const unrecorded =
      d.id !== "decision" && availability === undefined && d.count === 0;
    const status: StepStatus =
      availability === "insufficient_evidence" || unrecorded
        ? "pending"
        : availability === "flagged"
          ? "flagged"
          : d.status;
    const statusText = unrecorded
      ? "Not recorded"
      : availability === "insufficient_evidence" ||
          (d.id === "clinical" &&
            claim.clinical_review?.status === "insufficient_evidence")
        ? "Insufficient evidence"
        : d.id === "clinical" && status === "verified"
          ? "No supported findings"
          : stepStatusSummary(status, d.count, d.decisionLabel);
    return {
      id: d.id,
      number: d.number,
      label: d.label,
      status,
      count: d.count,
      statusText,
    };
  });
}

function StepIcon({ status }: { status: StepStatus }) {
  if (status === "verified") {
    return (
      <svg
        className="step-icon"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        aria-hidden="true"
      >
        <path
          d="M3.2 8.4 6.5 11.7 12.8 4.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (status === "flagged") {
    return (
      <svg
        className="step-icon"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        aria-hidden="true"
      >
        <path d="M8 2.2 14 13H2L8 2.2Z" strokeLinejoin="round" />
        <path d="M8 6.2v3.2M8 11.4h.01" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg
      className="step-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="5" />
    </svg>
  );
}

function SeverityLabel({ severity }: { severity: string }) {
  const normalized = severity.toLowerCase();
  const label =
    normalized === "high" ? "High" : normalized === "medium" ? "Medium" : "Low";
  const status: StepStatus =
    normalized === "high" || normalized === "medium" ? "flagged" : "verified";
  return (
    <span className={`severity-pill ${normalized}`}>
      <StepIcon status={status} />
      <span>{label}</span>
    </span>
  );
}

function Source({
  item,
  claim,
  references = [],
}: {
  item: Evidence;
  claim?: Claim;
  references?: Reference[];
}) {
  const reference = [...references, ...(claim?.references ?? [])].find(
    (r) => r.id === item.source,
  );
  const label = item.source.startsWith("doc:")
    ? claim?.documents[Number(item.source.slice(4)) - 1]?.filename
    : reference && `${reference.filename} · page ${reference.page}`;
  return (
    <blockquote className="evidence">
      <strong>{label || item.source}</strong>
      <p>{item.quote}</p>
    </blockquote>
  );
}

function References({ items }: { items: Reference[] }) {
  return items.map((item) => (
    <div className="reference" key={item.id}>
      <strong>
        {item.filename} · page {item.page}
      </strong>
      <p>{item.text}</p>
    </div>
  ));
}

export function ClaimDossier({
  claim,
  draft,
  busy,
  onDraftChange,
  onSubmitReview,
  onOpenClaim,
  onBack,
  onDelete,
}: ClaimDossierProps) {
  const [selectedStep, setSelectedStep] = useState<StepId | null>(null);
  const [previewFile, setPreviewFile] = useState<ClaimFile | null>(null);
  const reviewNoteRef = useRef<HTMLTextAreaElement>(null);

  const steps = useMemo(() => computeVerificationSteps(claim), [claim]);

  const visibleFindings = useMemo(() => {
    if (!selectedStep || selectedStep === "decision") return claim.findings;
    return claim.findings.filter(
      (finding) => classifyFindingStep(finding) === selectedStep,
    );
  }, [claim, selectedStep]);

  const relatedClaimSuggestions = useMemo(() => {
    const ids = new Set<string>();
    for (const finding of claim.findings) {
      for (const ev of finding.evidence) {
        if (ev.source.startsWith("claim:")) {
          const id = ev.source.slice(6).trim();
          if (id && id !== claim.id) ids.add(id);
        }
      }
    }
    return Array.from(ids);
  }, [claim]);

  return (
    <section className="dossier" aria-label="Claim results">
      <nav className="claim-toolbar" aria-label="Claim actions">
        <button
          type="button"
          className="link-button"
          disabled={busy}
          onClick={onBack}
        >
          Back to claims
        </button>
        <button
          type="button"
          className="button danger compact"
          disabled={busy}
          onClick={onDelete}
        >
          Delete claim
        </button>
      </nav>
      <header className="case-header">
        <div className="case-header-copy">
          <h1>{claim.title}</h1>
          <p className="case-meta">
            {formatDate(claim.created_at)} · {claim.documents.length}{" "}
            {claim.documents.length === 1 ? "document" : "documents"}
          </p>
        </div>
        <div
          className={`priority-pill ${claim.priority}`}
          aria-label={`Review priority ${claim.risk_score} out of 100 (${claim.priority})`}
        >
          Priority {claim.risk_score} / 100
        </div>
      </header>

      <nav className="step-track" aria-label="Claim verification steps">
        {steps.map((step) => {
          const isSelected = selectedStep === step.id;
          return (
            <button
              type="button"
              key={step.id}
              className={`step-node ${step.status} ${isSelected ? "active" : ""}`}
              aria-pressed={step.id === "decision" ? undefined : isSelected}
              aria-label={`Step ${step.number}: ${step.label}, ${step.statusText}`}
              onClick={() => {
                if (step.id === "decision") {
                  setSelectedStep(null);
                  reviewNoteRef.current?.focus();
                  return;
                }
                setSelectedStep(isSelected ? null : step.id);
              }}
            >
              <span className={`step-dot ${step.status}`} aria-hidden="true">
                <StepIcon status={step.status} />
              </span>
              <span className="step-text">
                <span className="step-label">
                  {step.number}. {step.label}
                </span>
                <span className={`step-state ${step.status}`}>
                  {step.statusText}
                </span>
              </span>
            </button>
          );
        })}
      </nav>

      {claim.warnings.length > 0 && (
        <div className="warnings-stack">
          {claim.warnings.map((warning, i) => (
            <div className="banner warning-banner" role="status" key={i}>
              {warning}
            </div>
          ))}
        </div>
      )}

      <div className="dossier-grid">
        <div className="findings-column">
          <DocumentComparison
            documents={claim.documents}
            files={claim.files}
            onPreviewFile={setPreviewFile}
          />

          <section className="sheet">
            <div className="sheet-header">
              <h2>
                {selectedStep
                  ? `Step findings: ${steps.find((s) => s.id === selectedStep)?.label}`
                  : "Verification findings"}
              </h2>
              {selectedStep && (
                <button
                  type="button"
                  className="link-button"
                  onClick={() => setSelectedStep(null)}
                >
                  Show all findings
                </button>
              )}
            </div>

            {visibleFindings.length ? (
              <div className="finding-list">
                {visibleFindings.map((finding, i) => (
                  <article className="finding-item" key={i}>
                    <div className="finding-head">
                      <h3>{finding.title}</h3>
                      <div className="finding-tags">
                        <SeverityLabel severity={finding.severity} />
                        <span className="finding-meta">
                          <span>{finding.category}</span>
                          <span className="finding-meta-sep" aria-hidden="true">
                            /
                          </span>
                          <span className={`finding-origin ${finding.origin}`}>
                            {finding.origin === "model"
                              ? "Model review"
                              : "Rule check"}
                          </span>
                        </span>
                      </div>
                    </div>
                    <p className="finding-body">{finding.explanation}</p>
                    {finding.evidence.map((e, j) => (
                      <Source key={j} item={e} claim={claim} />
                    ))}
                  </article>
                ))}
              </div>
            ) : (
              <p className="clean-copy">
                {selectedStep
                  ? `No findings flagged for ${steps.find((s) => s.id === selectedStep)?.label ?? "this step"}.`
                  : "No anomaly indicators flagged across available checks. Verify document completeness before recording your decision."}
              </p>
            )}
          </section>

          {claim.files.length > 0 && (
            <section className="sheet" aria-label="Attached original documents">
              <div className="sheet-header">
                <h2>Original uploaded files ({claim.files.length})</h2>
              </div>
              <ul className="ref-list">
                {claim.files.map((file) => (
                  <li className="ref-row" key={file.id}>
                    <div>
                      <strong className="ref-name">{file.filename}</strong>
                      <div className="ref-meta">
                        {file.content_type} · {formatBytes(file.size_bytes)}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="button secondary compact"
                      onClick={() => setPreviewFile(file)}
                    >
                      View original
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {claim.references.length > 0 && (
            <details className="disclosure">
              <summary>
                Retrieved references ({claim.references.length})
              </summary>
              <div className="disclosure-body">
                <References items={claim.references} />
              </div>
            </details>
          )}

          <details className="disclosure">
            <summary>Document data ({claim.documents.length})</summary>
            <div className="disclosure-body">
              {claim.documents.map((doc, i) => (
                <div className="reference" key={i}>
                  <strong>{doc.filename}</strong>
                  <pre className="doc-pre">{JSON.stringify(doc, null, 2)}</pre>
                </div>
              ))}
            </div>
          </details>
        </div>

        <aside className="sheet decision-column">
          <div className="sheet-header">
            <h2>6. Verifier decision</h2>
          </div>
          <form
            noValidate
            className="decision-form"
            onSubmit={(e) => {
              e.preventDefault();
              onSubmitReview(draft);
            }}
          >
            <div className="field">
              <label htmlFor="review-decision">Review outcome</label>
              <select
                id="review-decision"
                value={draft.decision}
                onChange={(e) =>
                  onDraftChange({
                    decision: e.target.value as ReviewDecision,
                  })
                }
              >
                <option value="needs_review">Further review needed</option>
                <option value="reviewed">Review completed</option>
                <option value="acknowledged_resubmission">
                  Acknowledged resubmission
                </option>
              </select>
            </div>

            {draft.decision === "acknowledged_resubmission" && (
              <div className="field">
                <label htmlFor="review-related-claim">
                  Related prior claim ID (optional)
                </label>
                <input
                  id="review-related-claim"
                  placeholder="e.g. prior claim identifier"
                  value={draft.relatedClaimId}
                  onChange={(e) =>
                    onDraftChange({ relatedClaimId: e.target.value })
                  }
                />
                {relatedClaimSuggestions.length > 0 && (
                  <div className="related-suggestions">
                    <span className="field-hint">Flagged prior claims:</span>
                    {relatedClaimSuggestions.map((id) => (
                      <button
                        key={id}
                        type="button"
                        className="button secondary compact"
                        onClick={() => onDraftChange({ relatedClaimId: id })}
                      >
                        Use {id}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="field">
              <label htmlFor="review-note">Review reasons and outcome</label>
              <textarea
                id="review-note"
                ref={reviewNoteRef}
                minLength={3}
                maxLength={4000}
                required
                rows={5}
                placeholder="Record verification rationale and next steps…"
                value={draft.note}
                onChange={(e) => onDraftChange({ note: e.target.value })}
              />
            </div>
            <button
              type="submit"
              className="button primary full-width"
              disabled={busy}
            >
              Save note
            </button>
          </form>

          {claim.reviews.length > 0 && (
            <div className="audit-trail">
              <h3>Audit history</h3>
              {claim.reviews.map((review) => (
                <div className="review-log" key={review.id}>
                  <strong>{reviewDecisionLabel(review.decision)}</strong>
                  <span className="review-date">
                    {formatDate(review.created_at)}
                    {review.reviewer_name ? ` · ${review.reviewer_name}` : ""}
                  </span>
                  {review.related_claim_id && (
                    <div className="review-related">
                      <span>Related claim: </span>
                      <button
                        type="button"
                        className="link-button compact-link"
                        disabled={busy}
                        onClick={() =>
                          onOpenClaim(review.related_claim_id ?? "")
                        }
                      >
                        {review.related_claim_id}
                      </button>
                    </div>
                  )}
                  <p>{review.note}</p>
                </div>
              ))}
            </div>
          )}
        </aside>
      </div>

      {previewFile && (
        <DocumentPreviewModal
          claimId={claim.id}
          file={previewFile}
          onClose={() => setPreviewFile(null)}
        />
      )}
    </section>
  );
}
