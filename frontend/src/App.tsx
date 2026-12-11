import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  api,
  claimSchema,
  connectionSchema,
  fetchMe,
  healthSchema,
  knowledgeSchema,
  listClaims,
  logout,
  post,
  reviewSchema,
} from "./api";
import type { Claim, ClaimSummary, Health, Knowledge, User } from "./api";
import { ClaimDossier } from "./components/ClaimDossier";
import type { ReviewDraft } from "./components/ClaimDossier";
import { KnowledgeBaseView } from "./components/KnowledgeBaseView";
import { LoginView } from "./components/LoginView";
import { NewClaimPanel } from "./components/NewClaimPanel";
import { Sidebar } from "./components/Sidebar";
import type { TriageFilters } from "./components/Sidebar";

const DEFAULT_FILTERS: TriageFilters = {
  sort: "score_desc",
  priority: "",
  review_status: "",
  search: "",
  limit: 20,
  offset: 0,
};

const EMPTY_DRAFT: ReviewDraft = {
  decision: "needs_review",
  note: "",
  relatedClaimId: "",
};

export default function App() {
  const [view, setView] = useState<"claims" | "knowledge">("claims");
  const [health, setHealth] = useState<Health>();
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [authNotice, setAuthNotice] = useState<string>();
  const [claims, setClaims] = useState<ClaimSummary[]>([]);
  const [totalClaims, setTotalClaims] = useState(0);
  const [filters, setFilters] = useState<TriageFilters>(DEFAULT_FILTERS);
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [knowledge, setKnowledge] = useState<Knowledge>([]);
  const [active, setActive] = useState<Claim>();
  const [editor, setEditor] = useState(false);
  const [decisionStatusMsg, setDecisionStatusMsg] = useState<string>();
  const [decisionError, setDecisionError] = useState<string>();
  const [drafts, setDrafts] = useState<Record<string, ReviewDraft>>({});
  const [message, setMessage] = useState<{ text: string; error: boolean }>();
  const [busy, setBusy] = useState(false);
  const initialLoadedRef = useRef(false);

  const authEnabled = Boolean(health?.auth_enabled);
  const needsLogin = authReady && authEnabled && !user;
  const canManageKnowledge = !authEnabled || user?.role === "admin";

  const activeDraft: ReviewDraft = active
    ? (drafts[active.id] ?? EMPTY_DRAFT)
    : EMPTY_DRAFT;

  const draftClaimIds = useMemo(
    () =>
      new Set(
        Object.entries(drafts)
          .filter(([, draft]) => Boolean(draft.note.trim()))
          .map(([id]) => id),
      ),
    [drafts],
  );

  const queryForFilters = useCallback(
    (source: TriageFilters, searchTerm: string) => ({
      sort: source.sort,
      priority: source.priority,
      review_status: source.review_status,
      search: searchTerm,
      limit: source.limit,
      offset: source.offset,
    }),
    [],
  );

  const handleUnauthorized = useCallback(() => {
    setUser(null);
    setActive(undefined);
    setEditor(false);
    setAuthNotice("Your session has expired. Sign in to continue.");
  }, []);

  const loadWorkspaceData = useCallback(
    async (nextFilters: TriageFilters, searchTerm: string) => {
      const [claimsResult, nextKnowledge] = await Promise.all([
        listClaims(queryForFilters(nextFilters, searchTerm)),
        api("/api/knowledge", knowledgeSchema),
      ]);
      setClaims(claimsResult.items);
      setTotalClaims(claimsResult.totalCount);
      setKnowledge(nextKnowledge);
    },
    [queryForFilters],
  );

  const refreshClaims = useCallback(
    async (nextFilters = filters, searchTerm = debouncedSearch) => {
      const claimsResult = await listClaims(
        queryForFilters(nextFilters, searchTerm),
      );
      setClaims(claimsResult.items);
      setTotalClaims(claimsResult.totalCount);
    },
    [debouncedSearch, filters, queryForFilters],
  );

  const refreshWorkspace = useCallback(async () => {
    const nextHealth = await api("/api/health", healthSchema);
    setHealth(nextHealth);
    await loadWorkspaceData(filters, debouncedSearch);
  }, [debouncedSearch, filters, loadWorkspaceData]);

  // Initial bootstrap: health → optional auth probe → workspace data.
  useEffect(() => {
    let subscribed = true;
    async function bootstrap() {
      try {
        const nextHealth = await api("/api/health", healthSchema);
        if (!subscribed) return;
        setHealth(nextHealth);
        if (nextHealth.auth_enabled) {
          try {
            const me = await fetchMe();
            if (!subscribed) return;
            setUser(me.user);
            setAuthReady(true);
            if (!me.user) return;
          } catch (err) {
            if (!subscribed) return;
            if (err instanceof ApiError && err.status === 401) {
              setUser(null);
              setAuthReady(true);
              return;
            }
            throw err;
          }
        } else {
          setAuthReady(true);
        }
        await loadWorkspaceData(DEFAULT_FILTERS, "");
        if (subscribed) initialLoadedRef.current = true;
      } catch (error) {
        if (!subscribed) return;
        setAuthReady(true);
        setMessage({
          text:
            error instanceof Error
              ? error.message
              : "Could not load the workspace.",
          error: true,
        });
      }
    }
    void bootstrap();
    return () => {
      subscribed = false;
    };
  }, [loadWorkspaceData]);

  // Debounce search text slightly while applying dropdown/pagination changes immediately.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(filters.search);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [filters.search]);

  // Re-fetch claims when triage filters or pagination change after initial load.
  useEffect(() => {
    if (!initialLoadedRef.current || needsLogin) return;
    let activeEffect = true;
    void listClaims({
      sort: filters.sort,
      priority: filters.priority,
      review_status: filters.review_status,
      search: debouncedSearch,
      limit: filters.limit,
      offset: filters.offset,
    })
      .then((result) => {
        if (!activeEffect) return;
        setClaims(result.items);
        setTotalClaims(result.totalCount);
      })
      .catch((error) => {
        if (!activeEffect) return;
        if (error instanceof ApiError && error.status === 401 && authEnabled) {
          handleUnauthorized();
          return;
        }
        setMessage({
          text:
            error instanceof Error ? error.message : "Could not load claims.",
          error: true,
        });
      });
    return () => {
      activeEffect = false;
    };
  }, [
    authEnabled,
    debouncedSearch,
    filters.limit,
    filters.offset,
    filters.priority,
    filters.review_status,
    filters.sort,
    handleUnauthorized,
    needsLogin,
  ]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (
        e.key === "Escape" &&
        editor &&
        !document.querySelector('[role="dialog"]')
      ) {
        setEditor(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editor]);

  useEffect(() => {
    if (!message?.error || typeof window.scrollTo !== "function") return;
    const reducedMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({
      top: 0,
      behavior: reducedMotion ? "auto" : "smooth",
    });
  }, [message]);

  const run = useCallback(
    async (
      work: () => Promise<string | void>,
      onError?: (text: string) => void,
    ) => {
      setBusy(true);
      setMessage(undefined);
      try {
        const text = await work();
        if (text) setMessage({ text, error: false });
      } catch (error) {
        if (error instanceof ApiError && error.status === 401 && authEnabled) {
          handleUnauthorized();
          return;
        }
        const text = error instanceof Error ? error.message : "Request failed.";
        if (onError) {
          onError(text);
        } else {
          setMessage({ text, error: true });
        }
      } finally {
        setBusy(false);
      }
    },
    [authEnabled, handleUnauthorized],
  );

  function selectClaim(claim: Claim, clearDraft = false) {
    setActive(claim);
    setDecisionStatusMsg(undefined);
    setDecisionError(undefined);
    if (clearDraft) {
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[claim.id];
        return next;
      });
    }
  }

  function updateActiveDraft(patch: Partial<ReviewDraft>) {
    if (!active) return;
    setDecisionError(undefined);
    setDrafts((prev) => ({
      ...prev,
      [active.id]: {
        ...(prev[active.id] ?? EMPTY_DRAFT),
        ...patch,
      },
    }));
  }

  function openClaimById(id: string) {
    if (!id) return;
    void run(async () => {
      setView("claims");
      setEditor(false);
      selectClaim(await api(`/api/claims/${id}`, claimSchema));
    });
  }

  function handleSubmitReview(draft: ReviewDraft) {
    if (!active) return;
    setDecisionError(undefined);
    const trimmed = draft.note.trim();
    if (trimmed.length < 3) {
      setDecisionError(
        "Enter at least 3 characters explaining your review outcome.",
      );
      return;
    }
    const payload: {
      decision: ReviewDraft["decision"];
      note: string;
      related_claim_id?: string;
    } = {
      decision: draft.decision,
      note: draft.note,
    };
    const related = draft.relatedClaimId.trim();
    if (draft.decision === "acknowledged_resubmission" && related) {
      payload.related_claim_id = related;
    }
    void run(async () => {
      await api(
        `/api/claims/${active.id}/reviews`,
        reviewSchema,
        post(payload),
      );
      selectClaim(await api(`/api/claims/${active.id}`, claimSchema), true);
      await refreshClaims();
      setDecisionStatusMsg("Audit note saved to the claim trail.");
      return "Reviewer note saved.";
    }, setDecisionError);
  }

  function handleLoginSuccess(signedInUser: User) {
    setUser(signedInUser);
    setAuthNotice(undefined);
    setMessage(undefined);
    void run(async () => {
      await loadWorkspaceData(filters, debouncedSearch);
      initialLoadedRef.current = true;
    });
  }

  function handleLogout() {
    void run(async () => {
      await logout();
      setUser(null);
      setActive(undefined);
      setEditor(false);
      setClaims([]);
      setTotalClaims(0);
      setKnowledge([]);
      initialLoadedRef.current = false;
      setAuthNotice(undefined);
    });
  }

  if (needsLogin) {
    return (
      <LoginView onSuccess={handleLoginSuccess} initialNotice={authNotice} />
    );
  }

  return (
    <div className="workspace-shell">
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>

      <Sidebar
        view={view}
        claims={claims}
        totalClaims={totalClaims}
        knowledgeCount={knowledge.length}
        activeClaimId={editor ? undefined : active?.id}
        draftClaimIds={draftClaimIds}
        filters={filters}
        busy={busy}
        user={user}
        onSelectHome={() => {
          setView("claims");
          setEditor(false);
        }}
        onSelectView={(nextView) => {
          setView(nextView);
          setEditor(false);
        }}
        onNewClaim={() => {
          setView("claims");
          setEditor(true);
        }}
        onOpenClaim={openClaimById}
        onFiltersChange={(patch) =>
          setFilters((prev) => ({ ...prev, ...patch }))
        }
        onTestAi={() =>
          void run(async () => {
            const result = await api("/api/ai/check", connectionSchema, {
              method: "POST",
            });
            return `${result.message} Model: ${result.model}`;
          })
        }
        onLogout={handleLogout}
      />

      <main className="main" id="main-content" tabIndex={-1}>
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
            {editor ? (
              <div className="single-column">
                <NewClaimPanel
                  busy={busy}
                  run={run}
                  onCreated={async (claim) => {
                    selectClaim(claim, true);
                    setEditor(false);
                    await refreshWorkspace();
                  }}
                  onClose={() => setEditor(false)}
                />
              </div>
            ) : active ? (
              <ClaimDossier
                key={active.id}
                claim={active}
                draft={activeDraft}
                decisionStatusMsg={decisionStatusMsg}
                decisionError={decisionError}
                busy={busy}
                onDraftChange={updateActiveDraft}
                onSubmitReview={handleSubmitReview}
                onOpenClaim={openClaimById}
              />
            ) : (
              <section className="welcome-panel">
                {totalClaims > 0 || claims.length > 0 ? (
                  <>
                    <h1>Select a claim from the priority queue</h1>
                    <p>
                      Open a claim on the left to inspect cross-document checks,
                      review verbatim quotes, and record your decision.
                    </p>
                  </>
                ) : (
                  <>
                    <div className="empty">
                      <strong>Start with one claim</strong>
                    </div>
                    <p>
                      Upload a claim bundle or load a synthetic fixture to begin
                      verification.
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
            )}
          </div>
        )}

        {view === "knowledge" && (
          <KnowledgeBaseView
            knowledge={knowledge}
            canManage={canManageKnowledge}
            busy={busy}
            run={run}
            onChanged={refreshWorkspace}
          />
        )}
      </main>
    </div>
  );
}
