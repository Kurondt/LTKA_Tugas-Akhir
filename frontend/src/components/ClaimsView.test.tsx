import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { claimSummarySchema } from "../api";
import { ClaimsView } from "./ClaimsView";
import type { TriageFilters } from "./ClaimsView";

test("shows the introduction for no records and keeps filters for an empty search result", async () => {
  const filters: TriageFilters = {
    sort: "score_desc",
    priority: "",
    review_status: "",
    search: "",
    limit: 20,
    offset: 0,
  };
  const props = {
    filters,
    draftClaimIds: new Set<string>(),
    busy: false,
    onNewClaim: vi.fn(),
    onOpenClaim: vi.fn(),
    onDeleteClaim: vi.fn(),
    onDeleteAll: vi.fn(),
    onFiltersChange: vi.fn(),
    onClearFilters: vi.fn(),
  };
  const { rerender } = render(
    <ClaimsView {...props} claims={[]} totalClaims={0} />,
  );
  expect(
    screen.getByRole("heading", { level: 1, name: "Start with one claim" }),
  ).toBeVisible();
  expect(
    screen.getByRole("heading", { name: "What Sentinel checks" }),
  ).toBeVisible();
  expect(screen.queryByLabelText("Search claims")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("heading", { name: "Submitted claims" }),
  ).not.toBeInTheDocument();
  expect(screen.queryByText("Claim review")).not.toBeInTheDocument();
  await userEvent.click(
    screen.getByRole("button", { name: "Upload first claim" }),
  );
  expect(props.onNewClaim).toHaveBeenCalledOnce();

  const claim = claimSummarySchema.parse({
    id: "claim-1",
    title: "First submission",
    created_at: "2026-12-01T00:00:00Z",
    risk_score: 0,
    priority: "low",
    ai_status: "completed",
    findings: [],
  });
  rerender(<ClaimsView {...props} claims={[claim]} totalClaims={1} />);
  expect(screen.getByRole("table", { name: "Submitted claims" })).toBeVisible();
  expect(screen.queryByText("Start with one claim")).not.toBeInTheDocument();

  rerender(
    <ClaimsView
      {...props}
      filters={{ ...filters, search: "missing" }}
      claims={[]}
      totalClaims={0}
    />,
  );
  expect(screen.getByLabelText("Search claims")).toHaveValue("missing");
  expect(
    screen.getByRole("heading", { name: "No claims match these filters" }),
  ).toBeVisible();
  expect(screen.queryByText("Start with one claim")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(props.onClearFilters).toHaveBeenCalledOnce();
});
