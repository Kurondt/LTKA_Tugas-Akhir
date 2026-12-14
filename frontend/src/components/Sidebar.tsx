import type { Health, User } from "../api";

interface SidebarProps {
  view: "claims" | "knowledge";
  totalClaims: number;
  knowledgeCount: number;
  busy: boolean;
  user: User | null;
  health: Health | undefined;
  healthUnavailable: boolean;
  onSelectHome: () => void;
  onSelectView: (view: "claims" | "knowledge") => void;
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
  totalClaims,
  knowledgeCount,
  busy,
  user,
  health,
  healthUnavailable,
  onSelectHome,
  onSelectView,
  onLogout,
}: SidebarProps) {
  const aiState =
    healthUnavailable || (health && !health.ai_available)
      ? "unavailable"
      : !health
        ? "checking"
        : health.ai_configured
          ? "configured"
          : "unconfigured";
  const aiLabel = {
    checking: "Checking AI status",
    unavailable: "AI unavailable",
    configured: "AI configured",
    unconfigured: "AI not configured",
  }[aiState];

  return (
    <aside className="sidebar" aria-label="Sentinel workspace navigation">
      <a
        className="brand"
        href="#main-content"
        aria-label="Sentinel home"
        onClick={(e) => {
          e.preventDefault();
          if (!busy) onSelectHome();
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
          disabled={busy}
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
          disabled={busy}
          onClick={() => onSelectView("knowledge")}
        >
          <IconBook />
          <span>Knowledge base</span>
          <span className="nav-count" aria-hidden="true">
            {knowledgeCount}
          </span>
        </button>
      </nav>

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
        <div
          className={`sidebar-ai-status ${aiState}`}
          role="status"
          aria-label="AI service status"
          title="Service and configuration status. Model access is checked during extraction and analysis."
        >
          <span className="sidebar-ai-dot" aria-hidden="true" />
          <div>
            <span className="sidebar-ai-label">{aiLabel}</span>
            {aiState === "configured" && health?.model && (
              <span className="sidebar-ai-model">{health.model}</span>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
}
