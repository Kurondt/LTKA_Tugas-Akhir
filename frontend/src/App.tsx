import { useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import {
  api,
  post,
  fileForm,
  claimSchema,
  claimSummarySchema,
  healthSchema,
  knowledgeSchema,
  datasetSchema,
  datasetCaseSchema,
  documentsSchema,
  extractionSchema,
  indexSchema,
  connectionSchema,
  reviewSchema,
} from "./api";
import type {
  Claim,
  ClaimDocument,
  ClaimSummary,
  Health,
  Knowledge,
  Dataset,
  Evidence,
  Reference,
} from "./api";
import { DocumentFormEditor } from "./components/DocumentFormEditor";
import { DocumentComparison } from "./components/DocumentComparison";

type Finding = Claim["findings"][number];

type StepId =
  | "identity"
  | "dates"
  | "duplicate"
  | "total"
  | "clinical"
  | "decision";

type StepStatus = "verified" | "flagged" | "pending";

interface VerificationStep {
  id: StepId;
  number: number;
  label: string;
  status: StepStatus;
  count: number;
  statusText: string;
}

interface ReviewDraft {
  decision: string;
  note: string;
}

const MAX_FILES = 10;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const CLAIM_EXTENSIONS = [".pdf", ".txt", ".md", ".png", ".jpg", ".jpeg"];
const REF_EXTENSIONS = [".pdf", ".txt", ".md"];

function loadWorkspace() {
  return Promise.all([
    api("/api/health", healthSchema),
    api("/api/claims", z.array(claimSummarySchema)),
    api("/api/knowledge", knowledgeSchema),
  ]);
}

function formatDate(value: string) {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(parsed);
}

function validateFileList(
  files: FileList | null,
  allowedExtensions: string[],
): string | null {
  if (!files || files.length === 0) {
    return "Select at least one file before uploading.";
  }
  if (files.length > MAX_FILES) {
    return `You selected ${files.length} files. Upload up to ${MAX_FILES} files per batch.`;
  }
  for (const file of Array.from(files)) {
    const lower = file.name.toLowerCase();
    const okExt = allowedExtensions.some((ext) => lower.endsWith(ext));
    if (!okExt) {
      return `"${file.name}" is not a supported format (${allowedExtensions.join(", ")}).`;
    }
    if (file.size > MAX_FILE_BYTES) {
      return `"${file.name}" exceeds the 10 MB per-file limit.`;
    }
  }
  return null;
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
  isDecision = false,
): string {
  if (isDecision) {
    if (status === "verified") return "Reviewed";
    if (status === "flagged") return "Needs review";
    return "Pending";
  }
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
  const hasReviewed = claim.reviews.some((r) => r.decision === "reviewed");
  const hasNeedsReview = claim.reviews.length > 0 && !hasReviewed;
  const clinicalStatus: StepStatus =
    buckets.clinical.length > 0
      ? "flagged"
      : claim.ai_status === "completed"
        ? "verified"
        : "pending";
  const decisionStatus: StepStatus = hasReviewed
    ? "verified"
    : hasNeedsReview
      ? "flagged"
      : "pending";

  const defs: Array<{
    id: StepId;
    number: number;
    label: string;
    status: StepStatus;
    count: number;
    isDecision?: boolean;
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
      isDecision: true,
    },
  ];

  return defs.map((d) => ({
    id: d.id,
    number: d.number,
    label: d.label,
    status: d.status,
    count: d.count,
    statusText: stepStatusSummary(d.status, d.count, d.isDecision),
  }));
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
    normalized === "high"
      ? "High"
      : normalized === "medium"
        ? "Medium"
        : "Low";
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

function Empty({ children }: { children: string }) {
  return (
    <div className="empty">
      <IconClaims />
      <strong>{children}</strong>
    </div>
  );
}

export default function App() {
  const [view, setView] = useState<"claims" | "knowledge">("claims");
  const [health, setHealth] = useState<Health>();
  const [claims, setClaims] = useState<ClaimSummary[]>([]);
  const [knowledge, setKnowledge] = useState<Knowledge>([]);
  const [active, setActive] = useState<Claim>();
  const [selectedStep, setSelectedStep] = useState<StepId | null>(null);
  const [editor, setEditor] = useState(false);
  const [title, setTitle] = useState("");
  const [structuredDocs, setStructuredDocs] = useState<ClaimDocument[]>([]);
  const [documentJSON, setDocumentJSON] = useState("");
  const [claimFileNames, setClaimFileNames] = useState<string[]>([]);
  const [refFileNames, setRefFileNames] = useState<string[]>([]);
  const [editorError, setEditorError] = useState<string>();
  const [knowledgeError, setKnowledgeError] = useState<string>();
  const [decisionStatusMsg, setDecisionStatusMsg] = useState<string>();
  const [dataset, setDataset] = useState<Dataset>();
  const [drafts, setDrafts] = useState<Record<string, ReviewDraft>>({});
  const [message, setMessage] = useState<{ text: string; error: boolean }>();
  const [busy, setBusy] = useState(false);
  const claimFiles = useRef<HTMLInputElement>(null);
  const referenceFiles = useRef<HTMLInputElement>(null);
  const reviewNoteRef = useRef<HTMLTextAreaElement>(null);

  const activeDraft: ReviewDraft = active
    ? (drafts[active.id] ?? { decision: "needs_review", note: "" })
    : { decision: "needs_review", note: "" };

  function updateActiveDraft(patch: Partial<ReviewDraft>) {
    if (!active) return;
    setDrafts((prev) => ({
      ...prev,
      [active.id]: {
        ...(prev[active.id] ?? { decision: "needs_review", note: "" }),
        ...patch,
      },
    }));
  }

  async function refresh() {
    const [nextHealth, nextClaims, nextKnowledge] = await loadWorkspace();
    setHealth(nextHealth);
    setClaims(nextClaims);
    setKnowledge(nextKnowledge);
  }

  useEffect(() => {
    let subscribed = true;
    void loadWorkspace()
      .then(([nextHealth, nextClaims, nextKnowledge]) => {
        if (!subscribed) return;
        setHealth(nextHealth);
        setClaims(nextClaims);
        setKnowledge(nextKnowledge);
      })
      .catch((error) => {
        if (!subscribed) return;
        setMessage({
          text:
            error instanceof Error
              ? error.message
              : "Could not load the workspace.",
          error: true,
        });
      });
    return () => {
      subscribed = false;
    };
  }, []);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && editor) {
        setEditor(false);
        setEditorError(undefined);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editor]);

  async function run(
    work: () => Promise<string | void>,
    onError?: (text: string) => void,
  ) {
    setBusy(true);
    setMessage(undefined);
    try {
      const text = await work();
      if (text) setMessage({ text, error: false });
    } catch (error) {
      const text = error instanceof Error ? error.message : "Request failed.";
      if (onError) onError(text);
      setMessage({ text, error: true });
    } finally {
      setBusy(false);
    }
  }

  function syncDocuments(docs: ClaimDocument[]) {
    setStructuredDocs(docs);
    setDocumentJSON(JSON.stringify(docs, null, 2));
    setEditorError(undefined);
  }

  function handleJsonEdit(raw: string) {
    setDocumentJSON(raw);
    setEditorError(undefined);
    try {
      const parsed: unknown = JSON.parse(raw);
      const checked = documentsSchema.safeParse(parsed);
      if (checked.success) {
        setStructuredDocs(checked.data);
      }
    } catch {
      // Keep raw text editable until valid JSON is entered.
    }
  }

  function selectClaim(claim: Claim, clearDraft = false) {
    setActive(claim);
    setSelectedStep(null);
    setDecisionStatusMsg(undefined);
    if (clearDraft) {
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[claim.id];
        return next;
      });
    }
  }

  const sortedClaims = useMemo(
    () => [...claims].sort((a, b) => b.risk_score - a.risk_score),
    [claims],
  );

  const steps = useMemo(
    () => (active ? computeVerificationSteps(active) : []),
    [active],
  );

  const visibleFindings = useMemo(() => {
    if (!active) return [];
    if (!selectedStep || selectedStep === "decision") return active.findings;
    return active.findings.filter(
      (finding) => classifyFindingStep(finding) === selectedStep,
    );
  }, [active, selectedStep]);

  const statusLabel = !health
    ? "Checking services…"
    : !health.ai_available
      ? "AI worker unavailable"
      : health.ai_configured
        ? `Live AI · ${health.model}`
        : health.demo_mode
          ? "Demo mode (rules only)"
          : "AI configuration required";

  return (
    <div className="workspace-shell">
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>

      <aside className="sidebar" aria-label="Sentinel workspace navigation">
        <a
          className="brand"
          href="#main-content"
          aria-label="Sentinel home"
          onClick={(e) => {
            e.preventDefault();
            setView("claims");
            setEditor(false);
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
            onClick={() => setView("claims")}
          >
            <IconClaims />
            <span>Claim review</span>
            <span className="nav-count" aria-hidden="true">
              {claims.length}
            </span>
          </button>
          <button
            type="button"
            className={`nav ${view === "knowledge" ? "active" : ""}`}
            aria-current={view === "knowledge" ? "page" : undefined}
            onClick={() => setView("knowledge")}
          >
            <IconBook />
            <span>Knowledge base</span>
            <span className="nav-count" aria-hidden="true">
              {knowledge.length}
            </span>
          </button>
        </nav>

        <section className="sidebar-queue" aria-label="Priority claim queue">
          <div className="queue-header">
            <h2>Priority queue</h2>
            <button
              type="button"
              className="button primary compact"
              onClick={() => {
                setView("claims");
                setEditor(true);
                setEditorError(undefined);
              }}
            >
              + New claim
            </button>
          </div>
          {sortedClaims.length ? (
            <ul className="queue-list">
              {sortedClaims.map((c) => {
                const isSelected = active?.id === c.id && view === "claims";
                const hasDraft = Boolean(drafts[c.id]?.note.trim());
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
                    <div className="queue-item-actions">
                      <span className={`queue-priority ${c.priority}`}>
                        {c.priority}
                        {hasDraft ? " · Draft" : ""}
                      </span>
                      <button
                        type="button"
                        className="queue-open"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            setView("claims");
                            setEditor(false);
                            selectClaim(
                              await api(`/api/claims/${c.id}`, claimSchema),
                            );
                          })
                        }
                      >
                        View results
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="queue-empty">No claims submitted yet.</p>
          )}
        </section>

        <div className="sidebar-bottom">
          <div className={`status-line ${health?.ai_configured ? "ready" : ""}`}>
            <span className="status-dot" aria-hidden="true" />
            <span>{statusLabel}</span>
          </div>
          <button
            type="button"
            className="sidebar-link"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const result = await api("/api/ai/check", connectionSchema, {
                  method: "POST",
                });
                return `${result.message} Model: ${result.model}`;
              })
            }
          >
            Test AI connection
          </button>
        </div>
      </aside>

      <main className="main" id="main-content" tabIndex={-1}>
        {health &&
          (!health.ai_configured ||
            health.demo_mode ||
            !health.ai_available) && (
            <div className="banner warning-banner" role="status">
              {!health.ai_available
                ? "Automated document extraction and AI clinical review are currently offline. Saved claims remain readable."
                : health.demo_mode
                  ? "DEMO MODE (rules only): AI clinical checks are disabled. Results reflect deterministic rules only."
                  : "AI clinical review is not configured yet. Deterministic checks remain active; ask an administrator to configure model credentials."}
            </div>
          )}

        {message && (
          <div
            role={message.error ? "alert" : "status"}
            className={`banner ${message.error ? "error-banner" : "info-banner"}`}
          >
            {message.text}
          </div>
        )}

        {busy && (
          <div className="banner info-banner" role="status" aria-live="polite">
            Processing request…
          </div>
        )}

        {view === "claims" && (
          <div className="view-body">
            {editor && (
              <section className="panel" aria-label="New claim submission">
                <div className="panel-heading">
                  <h1>New claim</h1>
                  <button
                    type="button"
                    className="button secondary"
                    onClick={() => {
                      setEditor(false);
                      setEditorError(undefined);
                    }}
                  >
                    Close
                  </button>
                </div>
                {editorError && (
                  <div className="inline-error" role="alert">
                    {editorError}
                  </div>
                )}
                <div className="form-stack">
                  <div className="field">
                    <label htmlFor="claim-title">Claim title</label>
                    <input
                      id="claim-title"
                      maxLength={200}
                      required
                      placeholder="e.g. RS Harapan Bunda — Inpatient claim"
                      value={title}
                      onChange={(e) => {
                        setTitle(e.target.value);
                        setEditorError(undefined);
                      }}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="claim-files">Documents for one claim</label>
                    <div className="upload-box">
                      <strong>Claim form, receipt, and medical summary</strong>
                      <span className="field-hint" id="claim-files-hint">
                        1–10 files · max 10 MB each · PDF (up to 20 pages), TXT,
                        MD, PNG, JPG
                      </span>
                      <input
                        id="claim-files"
                        ref={claimFiles}
                        type="file"
                        accept=".pdf,.txt,.md,.png,.jpg,.jpeg"
                        aria-describedby="claim-files-hint"
                        multiple
                        onChange={(e) => {
                          setEditorError(undefined);
                          setClaimFileNames(
                            Array.from(e.target.files ?? []).map((f) => f.name),
                          );
                        }}
                      />
                      {claimFileNames.length > 0 && (
                        <ul className="staged-files">
                          {claimFileNames.map((name) => (
                            <li key={name}>{name}</li>
                          ))}
                        </ul>
                      )}
                      <button
                        type="button"
                        className="button secondary"
                        disabled={busy}
                        onClick={() => {
                          const validation = validateFileList(
                            claimFiles.current?.files ?? null,
                            CLAIM_EXTENSIONS,
                          );
                          if (validation) {
                            setEditorError(validation);
                            return;
                          }
                          setEditorError(undefined);
                          void run(async () => {
                            const result = await api(
                              "/api/extract",
                              extractionSchema,
                              {
                                method: "POST",
                                body: fileForm(
                                  claimFiles.current?.files ?? null,
                                ),
                              },
                            );
                            syncDocuments(result.documents);
                            return result.message;
                          }, setEditorError);
                        }}
                      >
                        Extract documents
                      </button>
                    </div>
                  </div>
                  <DocumentFormEditor
                    documents={structuredDocs}
                    documentJSON={documentJSON}
                    onDocumentsChange={syncDocuments}
                    onJsonChange={handleJsonEdit}
                  />
                  <details className="disclosure">
                    <summary>Demo &amp; benchmark fixtures</summary>
                    <div className="disclosure-body">
                      <div className="field">
                        <label htmlFor="dataset-case">
                          Synthetic benchmark case
                        </label>
                        <select
                          id="dataset-case"
                          defaultValue=""
                          disabled={busy}
                          onChange={(e) => {
                            const id = e.target.value;
                            if (id)
                              void run(async () => {
                                const data = await api(
                                  `/api/datasets/prepared/${encodeURIComponent(id)}`,
                                  datasetCaseSchema,
                                );
                                setTitle(data.title);
                                syncDocuments(data.documents);
                                return `Loaded ${data.benchmark.variant}. Amounts remain in USD. Clinical correctness is unverified.`;
                              }, setEditorError);
                          }}
                        >
                          <option value="">
                            Select a prepared claim and variant
                          </option>
                          {dataset?.cases.map((c) => (
                            <option value={c.id} key={c.id}>
                              {c.title}
                            </option>
                          ))}
                        </select>
                        {dataset && (
                          <p className="dataset-note">
                            {dataset.manifest.source ?? "Prepared dataset"}:{" "}
                            {dataset.manifest.counts.prepared_cases} synthetic
                            cases. Labels describe injected administrative
                            anomalies, not verified fraud or clinical
                            correctness.
                          </p>
                        )}
                      </div>
                      <div className="fixture-actions">
                        <button
                          type="button"
                          className="button secondary"
                          disabled={busy}
                          onClick={() =>
                            void run(async () => {
                              setDataset(
                                await api(
                                  "/api/datasets/prepared",
                                  datasetSchema,
                                ),
                              );
                            }, setEditorError)
                          }
                        >
                          Load prepared dataset
                        </button>
                        <button
                          type="button"
                          className="button secondary"
                          disabled={busy}
                          onClick={() =>
                            void run(async () => {
                              const docs = await api(
                                "/demo.json",
                                documentsSchema,
                              );
                              setTitle(
                                "Synthetic example · Inconsistent claim data",
                              );
                              syncDocuments(docs);
                              return "Synthetic example loaded.";
                            }, setEditorError)
                          }
                        >
                          Load synthetic example
                        </button>
                      </div>
                    </div>
                  </details>
                  <div className="editor-actions">
                    <button
                      type="button"
                      className="button primary"
                      disabled={busy}
                      onClick={() => {
                        if (!title.trim()) {
                          setEditorError(
                            "Enter a claim title before running analysis.",
                          );
                          return;
                        }
                        if (!documentJSON.trim()) {
                          setEditorError(
                            "Extract uploaded documents or add a document before analyzing.",
                          );
                          return;
                        }
                        let parsed: unknown;
                        try {
                          parsed = JSON.parse(documentJSON);
                        } catch {
                          setEditorError(
                            "Structured document data is not valid JSON. Check for missing commas, quotes, or brackets.",
                          );
                          return;
                        }
                        const validated = documentsSchema.safeParse(parsed);
                        if (!validated.success) {
                          setEditorError(
                            "Document data is missing required fields or has invalid types. Verify filenames and 3-letter currency codes.",
                          );
                          return;
                        }
                        setEditorError(undefined);
                        void run(async () => {
                          const claim = await api(
                            "/api/claims",
                            claimSchema,
                            post({
                              title: title.trim(),
                              documents: validated.data,
                              use_ai: true,
                            }),
                          );
                          selectClaim(claim, true);
                          setEditor(false);
                          await refresh();
                          return "Analysis completed and saved.";
                        }, setEditorError);
                      }}
                    >
                      Analyze claim
                    </button>
                  </div>
                </div>
              </section>
            )}

            {active ? (
              <section className="dossier" aria-label="Claim results">
                <header className="case-header">
                  <div className="case-header-copy">
                    <h1>{active.title}</h1>
                    <p className="case-meta">
                      {formatDate(active.created_at)} ·{" "}
                      {active.analysis_mode === "ai"
                        ? "Live AI + rules"
                        : "Demo rules only"}{" "}
                      · {active.documents.length} documents
                    </p>
                  </div>
                  <div
                    className={`priority-pill ${active.priority}`}
                    aria-label={`Heuristic review priority ${active.risk_score} out of 100 (${active.priority})`}
                  >
                    Priority {active.risk_score} / 100
                  </div>
                </header>

                <nav
                  className="step-track"
                  aria-label="Claim verification steps"
                >
                  {steps.map((step) => {
                    const isSelected = selectedStep === step.id;
                    return (
                      <button
                        type="button"
                        key={step.id}
                        className={`step-node ${step.status} ${isSelected ? "active" : ""}`}
                        aria-pressed={
                          step.id === "decision" ? undefined : isSelected
                        }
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
                        <span
                          className={`step-dot ${step.status}`}
                          aria-hidden="true"
                        >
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

                {active.warnings.length > 0 && (
                  <div className="warnings-stack">
                    {active.warnings.map((warning, i) => (
                      <div
                        className="banner warning-banner"
                        role="status"
                        key={i}
                      >
                        {warning}
                      </div>
                    ))}
                  </div>
                )}

                <div className="dossier-grid">
                  <div className="findings-column">
                    <DocumentComparison documents={active.documents} />
                    <section className="sheet">
                      <div className="sheet-header">
                        <h2>
                          {selectedStep
                            ? `Step findings: ${steps.find((s) => s.id === selectedStep)?.label}`
                            : "Flagged verification steps"}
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
                                  <span className="category-pill">
                                    {finding.category}
                                  </span>
                                </div>
                              </div>
                              <p className="finding-body">
                                {finding.explanation}
                              </p>
                              {finding.evidence.map((e, j) => (
                                <Source key={j} item={e} claim={active} />
                              ))}
                            </article>
                          ))}
                        </div>
                      ) : (
                        <p className="clean-copy">
                          No indicators were found in the available checks.
                          Verify document completeness before recording your
                          decision.
                        </p>
                      )}
                    </section>

                    {active.references.length > 0 && (
                      <details className="disclosure">
                        <summary>
                          Retrieved references ({active.references.length})
                        </summary>
                        <div className="disclosure-body">
                          <References items={active.references} />
                        </div>
                      </details>
                    )}

                    <details className="disclosure">
                      <summary>
                        Document data ({active.documents.length})
                      </summary>
                      <div className="disclosure-body">
                        {active.documents.map((doc, i) => (
                          <div className="reference" key={i}>
                            <strong>{doc.filename}</strong>
                            <pre className="doc-pre">
                              {JSON.stringify(doc, null, 2)}
                            </pre>
                          </div>
                        ))}
                      </div>
                    </details>
                  </div>

                  <aside className="sheet decision-column">
                    <div className="sheet-header">
                      <h2>6. Verifier decision</h2>
                    </div>
                    {decisionStatusMsg && (
                      <div className="inline-success" role="status">
                        {decisionStatusMsg}
                      </div>
                    )}
                    <form
                      className="decision-form"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const trimmed = activeDraft.note.trim();
                        if (trimmed.length < 3) {
                          setMessage({
                            text: "Enter at least 3 characters explaining your review outcome.",
                            error: true,
                          });
                          return;
                        }
                        void run(async () => {
                          await api(
                            `/api/claims/${active.id}/reviews`,
                            reviewSchema,
                            post({
                              decision: activeDraft.decision,
                              note: activeDraft.note,
                            }),
                          );
                          selectClaim(
                            await api(`/api/claims/${active.id}`, claimSchema),
                            true,
                          );
                          setDecisionStatusMsg(
                            "Audit note saved to the claim trail.",
                          );
                          return "Reviewer note saved.";
                        });
                      }}
                    >
                      <div className="field">
                        <label htmlFor="review-decision">Review outcome</label>
                        <select
                          id="review-decision"
                          value={activeDraft.decision}
                          onChange={(e) =>
                            updateActiveDraft({ decision: e.target.value })
                          }
                        >
                          <option value="needs_review">
                            Further review needed
                          </option>
                          <option value="reviewed">Review completed</option>
                        </select>
                      </div>
                      <div className="field">
                        <label htmlFor="review-note">
                          Review reasons and outcome
                        </label>
                        <textarea
                          id="review-note"
                          ref={reviewNoteRef}
                          minLength={3}
                          maxLength={4000}
                          required
                          rows={5}
                          placeholder="Record verification rationale and next steps…"
                          value={activeDraft.note}
                          onChange={(e) =>
                            updateActiveDraft({ note: e.target.value })
                          }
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

                    {active.reviews.length > 0 && (
                      <div className="audit-trail">
                        <h3>Audit history</h3>
                        {active.reviews.map((review) => (
                          <div className="review-log" key={review.id}>
                            <strong>
                              {review.decision === "reviewed"
                                ? "Review completed"
                                : "Further review needed"}
                            </strong>
                            <span className="review-date">
                              {formatDate(review.created_at)}
                            </span>
                            <p>{review.note}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </aside>
                </div>
              </section>
            ) : (
              !editor && (
                <section className="welcome-panel">
                  {claims.length ? (
                    <>
                      <h1>Select a claim from the priority queue</h1>
                      <p>
                        Open any submission on the left to walk through its
                        6-step verification checklist, inspect verbatim source
                        quotes, and record your audit decision.
                      </p>
                    </>
                  ) : (
                    <>
                      <Empty>Start with one claim</Empty>
                      <p>
                        Upload a claim bundle or load a synthetic fixture to
                        begin verification.
                      </p>
                      <button
                        type="button"
                        className="button primary"
                        onClick={() => setEditor(true)}
                      >
                        Upload first claim
                      </button>
                    </>
                  )}
                </section>
              )
            )}
          </div>
        )}

        {view === "knowledge" && (
          <div className="view-body">
            <header className="case-header">
              <div className="case-header-copy">
                <h1>Knowledge base</h1>
                <p className="case-meta">
                  Approved clinical guidelines and claim policies used to ground
                  RAG verification.
                </p>
              </div>
            </header>
            <div className="single-column">
              <section className="panel">
                <h2>Add references</h2>
                {knowledgeError && (
                  <div className="inline-error" role="alert">
                    {knowledgeError}
                  </div>
                )}
                <div className="field">
                  <label htmlFor="knowledge-files">Reference documents</label>
                  <div className="upload-box">
                    <strong>Upload PDF, TXT, or MD guidelines</strong>
                    <span className="field-hint" id="knowledge-files-hint">
                      1–10 files · max 10 MB each · up to 20 pages per PDF
                    </span>
                    <input
                      id="knowledge-files"
                      type="file"
                      accept=".pdf,.txt,.md"
                      aria-describedby="knowledge-files-hint"
                      multiple
                      ref={referenceFiles}
                      onChange={(e) => {
                        setKnowledgeError(undefined);
                        setRefFileNames(
                          Array.from(e.target.files ?? []).map((f) => f.name),
                        );
                      }}
                    />
                    {refFileNames.length > 0 && (
                      <ul className="staged-files">
                        {refFileNames.map((name) => (
                          <li key={name}>{name}</li>
                        ))}
                      </ul>
                    )}
                    <button
                      type="button"
                      className="button primary"
                      disabled={busy}
                      onClick={() => {
                        const validation = validateFileList(
                          referenceFiles.current?.files ?? null,
                          REF_EXTENSIONS,
                        );
                        if (validation) {
                          setKnowledgeError(validation);
                          return;
                        }
                        setKnowledgeError(undefined);
                        void run(async () => {
                          const result = await api(
                            "/api/knowledge",
                            indexSchema,
                            {
                              method: "POST",
                              body: fileForm(
                                referenceFiles.current?.files ?? null,
                              ),
                            },
                          );
                          await refresh();
                          if (referenceFiles.current)
                            referenceFiles.current.value = "";
                          setRefFileNames([]);
                          return `References indexed. ${result.total_chunks} chunks available.`;
                        }, setKnowledgeError);
                      }}
                    >
                      Index references
                    </button>
                  </div>
                </div>
              </section>

              <section className="panel">
                <h2>Indexed references</h2>
                {knowledge.length ? (
                  <ul className="ref-list">
                    {knowledge.map((k) => (
                      <li className="ref-row" key={k.filename}>
                        <strong className="ref-name">{k.filename}</strong>
                        <span className="ref-meta">
                          {k.pages} pages · {k.chunks} chunks
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <Empty>No references yet</Empty>
                )}
              </section>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
