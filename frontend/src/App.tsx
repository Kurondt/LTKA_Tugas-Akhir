import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  api,
  claimSchema,
  deleteClaims,
  fetchMe,
  healthSchema,
  knowledgeSchema,
  listClaims,
  logout,
  post,
  reviewSchema,
} from "./api";
import type { Claim, ClaimSummary, Health, Knowledge, User } from "./api";
import { DeleteClaimsDialog } from "./components/DeleteClaimsDialog";
import { ClaimDossier } from "./components/ClaimDossier";
import type { ReviewDraft } from "./components/ClaimDossier";
import { KnowledgeBaseView } from "./components/KnowledgeBaseView";
import { LoginView } from "./components/LoginView";
import { NewClaimPanel } from "./components/NewClaimPanel";
import { Sidebar } from "./components/Sidebar";
import { ClaimsView } from "./components/ClaimsView";
import type { TriageFilters } from "./components/ClaimsView";
import { ToastProvider } from "./components/ToastProvider";
import { useToast } from "./toast";
import { useDebouncedSearch } from "./useDebouncedSearch";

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
  return (
    <ToastProvider>
      <Workspace />
    </ToastProvider>
  );
}

function Workspace() {
  const notify = useToast();
  const [view, setView] = useState<"claims" | "knowledge">("claims");
  const [health, setHealth] = useState<Health>();
  const [healthUnavailable, setHealthUnavailable] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [claims, setClaims] = useState<ClaimSummary[]>([]);
  const [totalClaims, setTotalClaims] = useState(0);
  const [filters, setFilters] = useState<TriageFilters>(DEFAULT_FILTERS);
  const debouncedSearch = useDebouncedSearch(filters.search);
  const [knowledge, setKnowledge] = useState<Knowledge>([]);
  const [active, setActive] = useState<Claim>();
  const [editor, setEditor] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<
    Pick<Claim, "id" | "title"> | "all" | null
  >(null);
  const [drafts, setDrafts] = useState<Record<string, ReviewDraft>>({});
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
    setDrafts({});
    setDeleteTarget(null);
    setClaims([]);
    setTotalClaims(0);
    setKnowledge([]);
    notify("Your session has expired. Sign in to continue.", "error");
  }, [notify]);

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
    setHealthUnavailable(false);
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
        notify(
          error instanceof Error
            ? error.message
            : "Could not load the workspace.",
          "error",
        );
      }
    }
    void bootstrap();
    return () => {
      subscribed = false;
    };
  }, [loadWorkspaceData, notify]);

  useEffect(() => {
    if (!authReady) return;
    let subscribed = true;
    let pending = false;
    async function refreshHealth() {
      if (pending || document.visibilityState === "hidden") return;
      pending = true;
      try {
        const nextHealth = await api("/api/health", healthSchema);
        if (subscribed) {
          setHealth(nextHealth);
          setHealthUnavailable(false);
        }
      } catch {
        if (subscribed) setHealthUnavailable(true);
      } finally {
        pending = false;
      }
    }
    const onFocus = () => void refreshHealth();
    const interval = window.setInterval(onFocus, 60_000);
    window.addEventListener("focus", onFocus);
    return () => {
      subscribed = false;
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocus);
    };
  }, [authReady]);

  // Re-fetch claims when triage filters or pagination change after initial load.
  useEffect(() => {
    if (
      !initialLoadedRef.current ||
      needsLogin ||
      filters.search !== debouncedSearch
    )
      return;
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
        notify(
          error instanceof Error ? error.message : "Could not load claims.",
          "error",
        );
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
    filters.search,
    filters.sort,
    handleUnauthorized,
    needsLogin,
    notify,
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

  const run = useCallback(
    async (work: () => Promise<string | void>) => {
      setBusy(true);
      try {
        const text = await work();
        if (text) notify(text, "success");
      } catch (error) {
        if (error instanceof ApiError && error.status === 401 && authEnabled) {
          handleUnauthorized();
          return;
        }
        const text = error instanceof Error ? error.message : "Request failed.";
        notify(text, "error");
      } finally {
        setBusy(false);
      }
    },
    [authEnabled, handleUnauthorized, notify],
  );

  function selectClaim(claim: Claim, clearDraft = false) {
    setActive(claim);
    if (clearDraft) {
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[claim.id];
        return next;
      });
    }
  }

  function goToClaims() {
    setView("claims");
    setEditor(false);
    setActive(undefined);
  }

  function handleDeleteClaims() {
    if (deleteTarget === null) return;
    const target = deleteTarget;
    void run(async () => {
      const result = await deleteClaims(
        target === "all" ? undefined : target.id,
      );
      setDeleteTarget(null);
      setDrafts((previous) => {
        if (target === "all") return {};
        const next = { ...previous };
        delete next[target.id];
        return next;
      });
      goToClaims();
      const nextFilters = { ...filters, offset: 0 };
      setFilters(nextFilters);
      notify(
        `Deleted ${result.deleted_claims} claim${result.deleted_claims === 1 ? "" : "s"}.`,
        "success",
      );
      if (result.cleanup_failures > 0) {
        notify(
          "Claims were deleted. Some stored PDFs are awaiting cleanup.",
          "info",
        );
      }
      await refreshClaims(nextFilters);
    });
  }

  function updateActiveDraft(patch: Partial<ReviewDraft>) {
    if (!active) return;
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
    const trimmed = draft.note.trim();
    if (trimmed.length < 3) {
      notify(
        "Enter at least 3 characters explaining your review outcome.",
        "error",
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
      return "Reviewer note saved.";
    });
  }

  function handleLoginSuccess(signedInUser: User) {
    setUser(signedInUser);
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
      setDrafts({});
      setDeleteTarget(null);
      initialLoadedRef.current = false;
      return "Signed out.";
    });
  }

  if (needsLogin) {
    return <LoginView onSuccess={handleLoginSuccess} />;
  }

  return (
    <div className="workspace-shell">
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>

      <Sidebar
        view={view}
        totalClaims={totalClaims}
        knowledgeCount={knowledge.length}
        busy={busy}
        user={user}
        health={health}
        healthUnavailable={healthUnavailable || (authReady && !health)}
        onSelectHome={goToClaims}
        onSelectView={(nextView) => {
          setView(nextView);
          setEditor(false);
          setActive(undefined);
        }}
        onLogout={handleLogout}
      />

      <main className="main" id="main-content" tabIndex={-1}>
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
                  onClose={goToClaims}
                />
              </div>
            ) : active ? (
              <ClaimDossier
                key={active.id}
                claim={active}
                draft={activeDraft}
                busy={busy}
                onDraftChange={updateActiveDraft}
                onSubmitReview={handleSubmitReview}
                onOpenClaim={openClaimById}
                onBack={goToClaims}
                onDelete={() => setDeleteTarget(active)}
              />
            ) : (
              <ClaimsView
                claims={claims}
                totalClaims={totalClaims}
                filters={filters}
                draftClaimIds={draftClaimIds}
                busy={busy}
                onNewClaim={() => setEditor(true)}
                onOpenClaim={openClaimById}
                onDeleteClaim={setDeleteTarget}
                onDeleteAll={() => setDeleteTarget("all")}
                onFiltersChange={(patch) =>
                  setFilters((previous) => ({ ...previous, ...patch }))
                }
                onClearFilters={() => setFilters(DEFAULT_FILTERS)}
              />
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
      {deleteTarget !== null && (
        <DeleteClaimsDialog
          title={deleteTarget === "all" ? undefined : deleteTarget.title}
          allWorkspaceClaims={!authEnabled || user?.role === "admin"}
          busy={busy}
          onConfirm={handleDeleteClaims}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
