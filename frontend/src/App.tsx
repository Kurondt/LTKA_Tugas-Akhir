import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  api,
  post,
  fileForm,
  claimSchema,
  claimSummarySchema,
  healthSchema,
  knowledgeSchema,
  chatSchema,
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
  ClaimSummary,
  Health,
  Knowledge,
  Chat,
  Dataset,
  Evidence,
  Reference,
} from "./api";

function loadWorkspace() {
  return Promise.all([
    api("/api/health", healthSchema),
    api("/api/claims", z.array(claimSummarySchema)),
    api("/api/knowledge", knowledgeSchema),
  ]);
}

function date(value: string) {
  return new Date(value).toLocaleString("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  });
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
      <span className="empty-symbol">▤</span>
      <strong>{children}</strong>
    </div>
  );
}

export default function App() {
  const [view, setView] = useState<"claims" | "knowledge" | "assistant">(
    "claims",
  );
  const [health, setHealth] = useState<Health>();
  const [claims, setClaims] = useState<ClaimSummary[]>([]);
  const [knowledge, setKnowledge] = useState<Knowledge>([]);
  const [active, setActive] = useState<Claim>();
  const [editor, setEditor] = useState(false);
  const [title, setTitle] = useState("");
  const [documentJSON, setDocumentJSON] = useState("");
  const [dataset, setDataset] = useState<Dataset>();
  const [decision, setDecision] = useState("needs_review");
  const [note, setNote] = useState("");
  const [question, setQuestion] = useState("");
  const [chatClaim, setChatClaim] = useState("");
  const [chatContext, setChatContext] = useState<Claim>();
  const [answer, setAnswer] = useState<Chat>();
  const [message, setMessage] = useState<{ text: string; error: boolean }>();
  const [busy, setBusy] = useState(false);
  const claimFiles = useRef<HTMLInputElement>(null);
  const referenceFiles = useRef<HTMLInputElement>(null);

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
  async function run(work: () => Promise<string | void>) {
    setBusy(true);
    setMessage(undefined);
    try {
      const text = await work();
      if (text) setMessage({ text, error: false });
    } catch (error) {
      setMessage({
        text: error instanceof Error ? error.message : "Request failed.",
        error: true,
      });
    } finally {
      setBusy(false);
    }
  }
  function selectClaim(claim: Claim) {
    setActive(claim);
    setNote("");
    setDecision("needs_review");
  }
  const status = !health
    ? "Checking services…"
    : !health.ai_available
      ? "AI worker unavailable"
      : health.ai_configured
        ? `API configured · ${health.model}`
        : health.demo_mode
          ? "DEMO WITHOUT AI"
          : "AI configuration required";

  return (
    <>
      <aside className="sidebar">
        <a className="brand" href="/" aria-label="Sentinel home">
          <svg
            className="brand-icon"
            viewBox="517 186 374 377"
            aria-hidden="true"
          >
            <image href="/sentinel.png" width="1408" height="768" />
          </svg>
          Senti
          <span className="brand-accent">nel</span>
        </a>
        <div className="workspace-label">REVIEW WORKSPACE</div>
        <nav aria-label="Main navigation">
          <button
            className={`nav ${view === "claims" ? "active" : ""}`}
            onClick={() => setView("claims")}
          >
            <span aria-hidden="true">▤</span>Claim review
          </button>
          <button
            className={`nav ${view === "knowledge" ? "active" : ""}`}
            onClick={() => setView("knowledge")}
          >
            <span aria-hidden="true">▧</span>Knowledge base
          </button>
          <button
            className={`nav ${view === "assistant" ? "active" : ""}`}
            onClick={() => {
              setView("assistant");
              setChatClaim(active?.id ?? "");
              setAnswer(undefined);
            }}
          >
            <span aria-hidden="true">✧</span>Reference assistant
          </button>
        </nav>
        <div className="sidebar-bottom">
          <span className="review-badge">AI-ASSISTED REVIEW</span>
          <p>
            Signals for review.
            <br />
            Decisions remain yours.
          </p>
        </div>
      </aside>
      <main>
        <header className="topbar">
          <span>
            Workspace <span className="slash">/</span>Medical document review
          </span>
          <div className={`status ${health?.ai_configured ? "ready" : ""}`}>
            {status}
          </div>
        </header>
        <div className="content">
          {health &&
            (!health.ai_configured ||
              health.demo_mode ||
              !health.ai_available) && (
              <div className="notice">
                {!health.ai_available
                  ? "Start the Python AI worker to extract documents and analyze claims. Saved records remain available."
                  : health.demo_mode
                    ? "DEMO MODE: results may use rules only. This mode does not demonstrate AI capability."
                    : "Set LLM_API_KEY and LLM_MODEL in .env and restart the Python worker. Upload relevant guidelines before RAG analysis."}
              </div>
            )}
          <button
            className="text-button"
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
          {message && (
            <div
              role={message.error ? "alert" : "status"}
              className={message.error ? "warning" : "notice"}
            >
              {message.text}
            </div>
          )}
          {busy && <p role="status">Processing request…</p>}
          {view === "claims" && (
            <section>
              <div className="page-heading">
                <div>
                  <div className="eyebrow">DOCUMENT ANALYSIS</div>
                  <h1>Claim review</h1>
                  <p>
                    Match documents. Find inconsistencies. Trace the evidence.
                  </p>
                </div>
                <button
                  className="button primary"
                  onClick={() => setEditor(true)}
                >
                  + New claim
                </button>
              </div>
              <div className="metrics">
                <div className="metric">
                  <span>Claims reviewed</span>
                  <strong>{claims.length}</strong>
                  <small>Stored in PostgreSQL</small>
                </div>
                <div className="metric">
                  <span>High priority</span>
                  <strong>
                    {claims.filter((c) => c.priority === "high").length}
                  </strong>
                  <small>Heuristic score ≥ 60</small>
                </div>
                <div className="metric">
                  <span>References available</span>
                  <strong>{health?.reference_chunks ?? 0}</strong>
                  <small>Document chunks for RAG</small>
                </div>
              </div>
              <div className="notice">
                An anomaly starts a review. Scores are heuristic priorities, not
                fraud probabilities.
              </div>
              {editor && (
                <section className="panel">
                  <div className="panel-heading">
                    <h2>New claim</h2>
                    <button
                      className="text-button"
                      onClick={() => setEditor(false)}
                    >
                      Close
                    </button>
                  </div>
                  <label htmlFor="claim-title">Claim title</label>
                  <input
                    id="claim-title"
                    maxLength={200}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                  <label htmlFor="claim-files">Documents for one claim</label>
                  <div className="upload-box">
                    <strong>Claim form, receipt, and medical summary</strong>
                    <span>
                      PDF, TXT, MD, PNG, JPG · up to 10 files, 10 MB each
                    </span>
                    <input
                      id="claim-files"
                      ref={claimFiles}
                      type="file"
                      accept=".pdf,.txt,.md,.png,.jpg,.jpeg"
                      multiple
                    />
                    <button
                      className="button"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          const result = await api(
                            "/api/extract",
                            extractionSchema,
                            {
                              method: "POST",
                              body: fileForm(claimFiles.current?.files ?? null),
                            },
                          );
                          setDocumentJSON(
                            JSON.stringify(result.documents, null, 2),
                          );
                          return result.message;
                        })
                      }
                    >
                      Extract documents
                    </button>
                  </div>
                  <p className="helper">
                    Documents are sent to the configured model provider. Upload
                    only documents approved for processing.
                  </p>
                  <label htmlFor="document-json">
                    Review and correct structured data
                  </label>
                  <p className="helper">
                    Dates: YYYY-MM-DD. Amounts: numbers with an explicit
                    currency code.
                  </p>
                  <textarea
                    id="document-json"
                    rows={12}
                    spellCheck={false}
                    value={documentJSON}
                    onChange={(e) => setDocumentJSON(e.target.value)}
                  />
                  <label htmlFor="dataset-case">Synthetic benchmark case</label>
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
                          setDocumentJSON(
                            JSON.stringify(data.documents, null, 2),
                          );
                          return `Loaded ${data.benchmark.variant}. Amounts remain in USD. Clinical correctness is unverified.`;
                        });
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
                    <p className="helper">
                      {dataset.manifest.source ?? "Prepared dataset"}:{" "}
                      {dataset.manifest.counts.prepared_cases} synthetic cases.
                      Labels describe injected administrative anomalies, not
                      verified fraud or clinical correctness.
                    </p>
                  )}
                  <div className="editor-actions">
                    <button
                      className="text-button"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          setDataset(
                            await api("/api/datasets/prepared", datasetSchema),
                          );
                        })
                      }
                    >
                      Load prepared dataset
                    </button>
                    <button
                      className="text-button"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          const docs = await api("/demo.json", documentsSchema);
                          setTitle(
                            "Synthetic example · Inconsistent claim data",
                          );
                          setDocumentJSON(JSON.stringify(docs, null, 2));
                          return "Synthetic example loaded.";
                        })
                      }
                    >
                      Load synthetic example
                    </button>
                    <button
                      className="button primary"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          if (!title.trim())
                            throw new Error("Enter a claim title.");
                          const parsed: unknown = JSON.parse(documentJSON);
                          const documents = documentsSchema.parse(parsed);
                          const claim = await api(
                            "/api/claims",
                            claimSchema,
                            post({
                              title: title.trim(),
                              documents,
                              use_ai: true,
                            }),
                          );
                          selectClaim(claim);
                          setEditor(false);
                          await refresh();
                          return "Analysis completed and saved.";
                        })
                      }
                    >
                      Analyze claim
                    </button>
                  </div>
                </section>
              )}
              <section className="panel">
                <div className="panel-heading">
                  <div>
                    <h2>Review history</h2>
                    <p>Indicators include reasons and supporting sources.</p>
                  </div>
                  <span className="pill">Rules + RAG</span>
                </div>
                {claims.length ? (
                  claims.map((c) => (
                    <div className="claim-row" key={c.id}>
                      <div className={`score ${c.priority}`}>
                        {c.risk_score}
                      </div>
                      <div className="row-main">
                        <strong>{c.title}</strong>
                        <p>
                          {date(c.created_at)} · {c.findings.length} indicators
                          {c.ai_status !== "completed" &&
                            " · Review incomplete"}
                        </p>
                      </div>
                      <span className={`badge ${c.priority}`}>
                        {c.priority}
                      </span>
                      <button
                        className="button"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            selectClaim(
                              await api(`/api/claims/${c.id}`, claimSchema),
                            );
                          })
                        }
                      >
                        View results
                      </button>
                    </div>
                  ))
                ) : (
                  <Empty>Start with one claim</Empty>
                )}
              </section>
              {active && (
                <section className="panel" aria-label="Claim results">
                  <div className="panel-heading">
                    <div>
                      <div className="eyebrow">REVIEW RESULTS</div>
                      <h2>{active.title}</h2>
                      <p>{date(active.created_at)}</p>
                    </div>
                    <div className={`score ${active.priority}`}>
                      {active.risk_score}
                    </div>
                  </div>
                  <p className="detail-subtitle">
                    {active.analysis_mode === "ai"
                      ? "AI analysis + rules"
                      : "Demo analysis"}{" "}
                    · Priority {active.priority} · {active.disclaimer}
                  </p>
                  {active.warnings.map((warning, i) => (
                    <div className="warning" key={i}>
                      {warning}
                    </div>
                  ))}
                  <div className="findings">
                    {active.findings.length ? (
                      active.findings.map((finding, i) => (
                        <article className="finding" key={i}>
                          <span className={`badge ${finding.severity}`}>
                            {finding.category}
                          </span>{" "}
                          <span className="helper">
                            {finding.origin === "model"
                              ? "Model review + references"
                              : "Rule check"}
                          </span>
                          <h3>{finding.title}</h3>
                          <p>{finding.explanation}</p>
                          {finding.evidence.map((e, j) => (
                            <Source key={j} item={e} claim={active} />
                          ))}
                        </article>
                      ))
                    ) : (
                      <p>
                        No indicators were found in the available checks. Review
                        completeness notes before making a decision.
                      </p>
                    )}
                  </div>
                  <details>
                    <summary>
                      Retrieved references ({active.references.length})
                    </summary>
                    <References items={active.references} />
                  </details>
                  <details>
                    <summary>Document data ({active.documents.length})</summary>
                    {active.documents.map((doc, i) => (
                      <div className="reference" key={i}>
                        <strong>{doc.filename}</strong>
                        <p>{JSON.stringify(doc, null, 2)}</p>
                      </div>
                    ))}
                  </details>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void run(async () => {
                        await api(
                          `/api/claims/${active.id}/reviews`,
                          reviewSchema,
                          post({ decision, note }),
                        );
                        selectClaim(
                          await api(`/api/claims/${active.id}`, claimSchema),
                        );
                        return "Reviewer note saved.";
                      });
                    }}
                  >
                    <label htmlFor="review-decision">Reviewer notes</label>
                    <select
                      id="review-decision"
                      value={decision}
                      onChange={(e) => setDecision(e.target.value)}
                    >
                      <option value="needs_review">
                        Further review needed
                      </option>
                      <option value="reviewed">Review completed</option>
                    </select>
                    <label htmlFor="review-note">
                      Review reasons and outcome
                    </label>
                    <textarea
                      id="review-note"
                      minLength={3}
                      maxLength={4000}
                      required
                      rows={3}
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                    />
                    <div className="editor-actions">
                      <span className="helper">
                        Notes are stored in the review audit trail.
                      </span>
                      <button className="button" disabled={busy}>
                        Save note
                      </button>
                    </div>
                  </form>
                  {active.reviews.map((review) => (
                    <div className="review-log" key={review.id}>
                      <strong>
                        {review.decision === "reviewed"
                          ? "Review completed"
                          : "Further review needed"}
                      </strong>{" "}
                      · {date(review.created_at)}
                      <p>{review.note}</p>
                    </div>
                  ))}
                </section>
              )}
            </section>
          )}
          {view === "knowledge" && (
            <section>
              <div className="page-heading">
                <div>
                  <div className="eyebrow">TRACEABLE CONTEXT</div>
                  <h1>Knowledge base</h1>
                  <p>Upload guidelines and policies to ground RAG analysis.</p>
                </div>
              </div>
              <div className="notice">
                Use approved medical guidelines or claim policies. Built-in
                examples are workflow fixtures only.
              </div>
              <section className="panel">
                <h2>Add references</h2>
                <label htmlFor="knowledge-files">Reference documents</label>
                <div className="upload-box">
                  <strong>Give every finding context</strong>
                  <span>PDF, TXT, MD · up to 20 pages per PDF</span>
                  <input
                    id="knowledge-files"
                    type="file"
                    accept=".pdf,.txt,.md"
                    multiple
                    ref={referenceFiles}
                  />
                  <button
                    className="button primary"
                    disabled={busy}
                    onClick={() =>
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
                        return `References indexed. ${result.total_chunks} chunks available.`;
                      })
                    }
                  >
                    Index references
                  </button>
                </div>
              </section>
              <section className="panel">
                <div className="panel-heading">
                  <h2>Reference collection</h2>
                  <span className="pill">BM25 reference search</span>
                </div>
                {knowledge.length ? (
                  knowledge.map((k) => (
                    <div className="claim-row" key={k.filename}>
                      <div className="row-main">
                        <strong>{k.filename}</strong>
                        <p>
                          {k.pages} pages · {k.chunks} chunks
                        </p>
                      </div>
                      <span className="pill">Indexed</span>
                    </div>
                  ))
                ) : (
                  <Empty>No references yet</Empty>
                )}
              </section>
            </section>
          )}
          {view === "assistant" && (
            <section>
              <div className="page-heading">
                <div>
                  <div className="eyebrow">ASK YOUR SOURCES</div>
                  <h1>Reference assistant</h1>
                  <p>Explore supporting documents and verified quotations.</p>
                </div>
              </div>
              <section className="panel">
                <label htmlFor="chat-claim">Claim context</label>
                <select
                  id="chat-claim"
                  value={chatClaim}
                  onChange={(e) => {
                    setChatClaim(e.target.value);
                    setAnswer(undefined);
                  }}
                >
                  <option value="">Knowledge base only</option>
                  {claims.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
                <label htmlFor="chat-question">Your question</label>
                <textarea
                  id="chat-question"
                  rows={3}
                  maxLength={2000}
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                />
                <div className="editor-actions">
                  <span className="helper">
                    Answers use the available source documents.
                  </span>
                  <button
                    className="button primary"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        if (question.trim().length < 3)
                          throw new Error(
                            "Enter a question with at least three characters.",
                          );
                        const context = chatClaim
                          ? await api(`/api/claims/${chatClaim}`, claimSchema)
                          : undefined;
                        const result = await api(
                          "/api/chat",
                          chatSchema,
                          post({
                            question: question.trim(),
                            claim_id: chatClaim || null,
                          }),
                        );
                        setChatContext(context);
                        setAnswer(result);
                      })
                    }
                  >
                    Search and answer
                  </button>
                </div>
                {answer && (
                  <div aria-live="polite">
                    <div className="answer">{answer.answer}</div>
                    {answer.citations.map((citation, i) => (
                      <Source
                        key={i}
                        item={citation}
                        claim={chatContext}
                        references={answer.references}
                      />
                    ))}
                    <References items={answer.references} />
                  </div>
                )}
              </section>
            </section>
          )}
          <footer>Sentinel · Medical claim review support system · LTKA</footer>
        </div>
      </main>
    </>
  );
}
