---
name: Sentinel Review Workspace
description: Official institutional hospital claim verification desk built around one combined dark-teal sidebar, a calm white numbered 6-step verification track, and spacious 16px reading sheets.
colors:
  sidebar-bg: "#102e3a"
  sidebar-hover: "#1a3f4e"
  sidebar-active: "#214a56"
  sidebar-border: "#1e4452"
  sidebar-ink: "#e2ecef"
  sidebar-muted: "#a6c2cc"
  clinical-teal: "#097f83"
  clinical-teal-deep: "#0b5d61"
  clinical-teal-hover: "#076a6e"
  clinical-teal-bright: "#6ed3ca"
  clinical-teal-soft: "#9eede1"
  slate-ground: "#f3f6f8"
  paper-surface: "#ffffff"
  paper-tint: "#f6f9fa"
  ink-primary: "#182d36"
  ink-muted: "#4a636e"
  hairline: "#d3dfe4"
  hairline-strong: "#b8c8d0"
  signal-amber: "#b45309"
  signal-amber-bright: "#f59e0b"
  signal-amber-bg: "#fef3c7"
  signal-amber-ink: "#92400e"
  error-bg: "#fef2f2"
  error-border: "#dc2626"
  error-ink: "#991b1b"
typography:
  headline:
    fontFamily: "\"IBM Plex Sans\", -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, sans-serif"
    fontSize: "1.625rem"
    fontWeight: 700
    lineHeight: 1.25
    letterSpacing: "-0.02em"
  title:
    fontFamily: "\"IBM Plex Sans\", -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 700
    lineHeight: 1.3
  body:
    fontFamily: "\"IBM Plex Sans\", -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "\"IBM Plex Sans\", -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 600
    lineHeight: 1.4
  priority-numeral:
    fontFamily: "\"IBM Plex Mono\", ui-monospace, SFMono-Regular, Consolas, monospace"
    fontSize: "1.0625rem"
    fontWeight: 600
    lineHeight: 1.25
  code:
    fontFamily: "\"IBM Plex Mono\", ui-monospace, SFMono-Regular, Consolas, monospace"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
rounded:
  none: "0px"
  sm: "4px"
  md: "6px"
  full: "9999px"
spacing:
  xs: "6px"
  sm: "12px"
  md: "18px"
  lg: "28px"
  xl: "36px"
components:
  button-primary:
    backgroundColor: "{colors.clinical-teal}"
    textColor: "{colors.paper-surface}"
    rounded: "{rounded.sm}"
    padding: "11px 18px"
  button-primary-hover:
    backgroundColor: "{colors.clinical-teal-hover}"
  button-secondary:
    backgroundColor: "{colors.paper-surface}"
    textColor: "{colors.sidebar-bg}"
    rounded: "{rounded.sm}"
    padding: "11px 18px"
  step-track:
    backgroundColor: "{colors.paper-surface}"
    textColor: "{colors.ink-primary}"
    rounded: "{rounded.md}"
    padding: "14px 20px"
  sheet:
    backgroundColor: "{colors.paper-surface}"
    textColor: "{colors.ink-primary}"
    rounded: "{rounded.md}"
    padding: "24px 26px"
---

## Overview

Sentinel's operational web workspace uses the **Guided Hospital Verification Desk** visual system. It combines the steady authority of an official hospital information system (deep dark-teal institutional sidebar, crisp slate-paper canvas, clean white reading sheets) with a calm white numbered 6-step verification track and large, uncluttered `16px` typography.

Core visual posture:
- **Signals, never verdicts:** Review priority (`0–100`) and amber flags indicate where a verifier should inspect first, never a fraud probability.
- **No dashboard fluff:** Zero 4-box KPI stat headers, zero eyebrow kickers, and zero tiny micro-text metadata clutter.
- **Single combined sidebar:** Navigation, the ranked priority queue, and service-mode status live inside one `300px` dark-teal institutional rail so the main workspace commits fully to the open claim dossier.

## Colors

- **Shell & Navigation:** `#102e3a` (`--sidebar-bg`) anchors the left rail; `#163744` (`--step-bar-bg`) grounds the 6-step verification bar.
- **Executable Actions Only:** Solid `#097f83` (`--teal`) is reserved strictly for primary actions the verifier can execute (`+ New claim`, `Analyze claim`, `Save note`, `Index references`).
- **Working Surfaces:** `#f3f6f8` (`--ground`) canvas with flat `#ffffff` (`--surface`) reading panels and `#f6f9fa` (`--surface-tint`) verbatim quote blocks, separated by `1px solid #d3dfe4` (`--line`) hairlines.
- **Semantic Review Signals:** `#b45309` (`--signal-amber`) and `#fef3c7` (`--signal-amber-bg`) mark flagged review signals and medium/high priority scores, always paired with icons and text labels (never color alone).

## Typography

- **Self-Hosted Clinical Stack:** `"IBM Plex Sans"` (400, 500, 600, 700) for all workspace and sidebar priority queue UI copy, paired with `"IBM Plex Mono"` (400, 500, 600) for priority numerals, chunk identifiers, pagination counters, and raw source text. Base body size is `16px` (`1rem`) with `1.5` line height.
- **Minimum Readability Floor:** Avoid tiny `10px–11px` helper text; secondary labels stay at `13px–15px` (`0.8125rem–0.9375rem`).
- **Tabular Numerals:** All priority scores (`risk_score`) and nav counts apply `font-variant-numeric: tabular-nums`.
- **Measure:** Finding explanations and indexed reference chunks cap at `72ch` for comfortable sustained reading during long shifts.

## Layout

- **Desktop (`> 1180px`):** Two-column shell (`300px` sticky combined dark-teal sidebar + `1fr` workspace). Open claim dossiers flow vertically from **Case Header** → **6-Step Verification Bar** (`repeat(6, 1fr)`) → **Two-Column Dossier Grid** (`1.35fr` findings/evidence left, `0.65fr` isolated verifier decision panel right).
- **Tablet (`<= 1180px`):** Step bar wraps to `3×2` and the dossier grid stacks cleanly into one column.
- **Mobile (`<= 860px`):** Sidebar becomes static top block, step bar wraps to `2×3`, and workspace padding tightens to `20px`.

## Elevation & Depth

- **Flat Hairline Architecture:** Depth is communicated through surface contrast (`#f3f6f8` canvas vs. `#ffffff` sheets) and `1px` structural rules (`#d3dfe4`), never drop shadows or glassmorphism.

## Shapes

- **Institutional Geometry:** Working sheets, step tiles, finding panels, and verbatim quote blocks use crisp `0px` corners. Interactive controls (buttons, inputs, selects, sidebar queue items) use a restrained `4px` radius.

## Components

- **Combined Sidebar (`.sidebar`):** Sentinel mark (`frontend/public/sentinel.png`), 2 main navigation views (`Claim review`, `Knowledge base`) with authored `1.75px` SVG icons, priority-sorted claim queue with `"View results"` actions, and Live AI / Demo mode + `Anomali ≠ Fraud` footer.
- **6-Step Verification Track (`.step-track` / `.step-node`):** Calm white sheet with circular status badges (`✓` verified in soft teal, step numeral in soft amber when flagged, neutral when pending) across `1. Identity`, `2. Dates`, `3. Duplicate`, `4. Total`, `5. Clinical`, and `6. Decision`. Clicking a step filters findings to that step; clicking Step 6 focuses the audit note input.
- **Finding & Evidence Cards (`.finding-card` / `.evidence`):** Plain-text rendered explanations and verbatim source quotations (`blockquote.evidence`) with document/page attribution.
- **Isolated Decision Panel (`.decision-column`):** Dedicated right-hand audit decision form (`needs_review` / `reviewed`), rationale textarea, primary `Save note` action, and append-only audit history.

## Do's and Don'ts

- **Do** keep `Anomali ≠ Fraud` and Live AI / Demo mode status unmistakably visible.
- **Do** pair every status color with an icon and explicit text label for WCAG 2.1 AA compliance.
- **Do** render all uploaded document text and citations as plain React text (never `dangerouslySetInnerHTML`).
- **Don't** add 4-box KPI metric headers, eyebrow kickers above headings, or decorative micro-text metadata.
- **Don't** split navigation and the claim queue into two competing left sidebars.
