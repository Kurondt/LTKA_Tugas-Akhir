---
version: 1
slug: "frontend-src-app-tsx"
primary_target: "frontend/src/App.tsx"
related_targets: ["frontend/src/style.css"]
---

# Surface Brief: Sentinel Review Workspace

- **Scope:** Operational web workspace (`frontend/src/App.tsx`, `frontend/src/style.css`)
- **Mode:** Operate
- **Audience & Job:** Medical claim verifiers (*verifikator klaim medis*) triaging multi-document claims, inspecting deterministic and RAG-grounded anomaly signals with verbatim source quotes, and recording append-only human audit decisions; plus knowledge base administrators uploading clinical guidelines.
- **Constraints:** Preserve Sentinel logo mark (`frontend/public/sentinel.png`), calm non-accusatory "Anomali ≠ Fraud" framing, plain-text untrusted quote rendering, Go `/api/*` contract, and existing Vitest integration test contracts. Zero KPI stat boxes, zero eyebrows/kickers, zero tiny cluttering info text.

## Direction contract

THESIS: An official institutional hospital verification console built around one combined dark-teal sidebar and a bold 6-step verification bar, refusing both 4-box SaaS KPI dashboards and cluttered double-sidebar layouts.

OWN-WORLD: Deep hospital dark-teal shell (`#102E3A`), calibrated step-bar teal (`#163744`), executable-action clinical teal (`#097F83`), cool slate paper (`#F3F6F8`), crisp white working sheets (`#FFFFFF`), deep slate ink (`#182D36`), amber review signals (`#B45309`), authored 1.75px SVG icons, 16px uncluttered body typography, and crisp hairline rules with no rounded-box sidebars or eyebrow kickers.

STORY: A verifier immediately sees prioritized claims in the combined sidebar, opens a dossier to scan its 6 verification steps (Identity, Dates, Duplicate, Total, Clinical, Decision), inspects flagged findings backed by verbatim source quotes, and records a traceable human decision in the isolated right-hand decision panel.

FIRST VIEWPORT: Combined 300px dark-teal sidebar on the left (Sentinel mark, 3 nav links, ranked claim queue, Live AI/Demo + Anomali ≠ Fraud footer); right workspace opens directly into the active claim header with tabular priority score, the 6-step dark-teal verification bar, and a two-column split with large-type findings/quotes on the left and the isolated verifier decision form on the right.

FORM: Clinical Checklist & Step-Gate Console, position 6 on the Round 3 grounded list, seed:dccb60c974ef2c50.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance.
