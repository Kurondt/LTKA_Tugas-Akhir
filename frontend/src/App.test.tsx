import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import App from "./App";
import { api, claimSchema } from "./api";

const health = {
  status: "ok",
  ai_available: true,
  ai_configured: false,
  model: null,
  demo_mode: true,
  reference_chunks: 0,
};
const documents = [
  { filename: "synthetic.txt", raw_text: "<script>source text</script>" },
];
const claim = {
  id: "synthetic-claim",
  title: "Synthetic review",
  created_at: "2026-12-01T00:00:00Z",
  risk_score: 0,
  priority: "low",
  ai_status: "not_configured",
  findings: [],
  documents,
  warnings: ["Model review was not performed."],
  references: [],
  analysis_mode: "demo",
  model: null,
  disclaimer: "Heuristic priority, not a fraud probability.",
  reviews: [],
};
afterEach(() => vi.unstubAllGlobals());

function reply(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

function requestJSON(options?: RequestInit): unknown {
  if (typeof options?.body !== "string")
    throw new Error("Expected a JSON request body.");
  return JSON.parse(options.body);
}

test("loads synthetic documents, saves analysis, and records a reviewer note through the Go API", async () => {
  let saved = false;
  let reviewed = false;
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, options?: RequestInit) => {
      calls.push(`${options?.method ?? "GET"} ${url}`);
      let body: unknown;
      if (url === "/api/health") body = health;
      else if (url === "/api/knowledge") body = [];
      else if (url === "/demo.json") body = documents;
      else if (url === "/api/claims" && options?.method === "POST") {
        expect(requestJSON(options)).toMatchObject({
          title: claim.title,
          use_ai: true,
          documents: [{ currency: "IDR", document_type: "other" }],
        });
        saved = true;
        body = claim;
      } else if (url === "/api/claims") body = saved ? [claim] : [];
      else if (url.endsWith("/reviews")) {
        expect(requestJSON(options)).toEqual({
          decision: "needs_review",
          note: "Synthetic review outcome.",
        });
        reviewed = true;
        body = {
          id: 1,
          created_at: claim.created_at,
          decision: "needs_review",
          note: "Synthetic review outcome.",
        };
      } else if (url === "/api/claims/synthetic-claim")
        body = {
          ...claim,
          reviews: reviewed
            ? [
                {
                  id: 1,
                  created_at: claim.created_at,
                  decision: "needs_review",
                  note: "Synthetic review outcome.",
                },
              ]
            : [],
        };
      else throw new Error(`Unexpected URL ${url}`);
      return reply(body);
    }),
  );
  const user = userEvent.setup();
  render(<App />);
  await screen.findByText("Start with one claim");
  await user.click(screen.getByRole("button", { name: "+ New claim" }));
  await user.click(screen.getByText("Demo & benchmark fixtures"));
  await user.click(
    screen.getByRole("button", { name: "Load synthetic example" }),
  );
  await user.clear(screen.getByLabelText("Claim title"));
  await user.type(screen.getByLabelText("Claim title"), claim.title);
  await user.click(screen.getByRole("button", { name: "Analyze claim" }));
  const results = await screen.findByRole("region", { name: "Claim results" });
  expect(
    within(results).getByText("Model review was not performed."),
  ).toBeInTheDocument();
  await user.type(
    within(results).getByLabelText("Review reasons and outcome"),
    "Synthetic review outcome.",
  );
  await user.click(within(results).getByRole("button", { name: "Save note" }));
  expect(
    await screen.findByText("Synthetic review outcome."),
  ).toBeInTheDocument();
  expect(calls).toContain("POST /api/claims/synthetic-claim/reviews");
  expect(calls.some((c) => c.includes("/internal/"))).toBe(false);
});

test("shows service errors and rejects an incomplete report at the response boundary", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => reply({ detail: "AI worker unavailable." }, 503)),
  );
  render(<App />);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "AI worker unavailable.",
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(() => reply({ id: "incomplete" })),
  );
  await expect(api("/api/claims/incomplete", claimSchema)).rejects.toThrow();
});

test("renders uploaded source text as text without executing markup", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) =>
      reply(
        url === "/api/health"
          ? health
          : url === "/api/knowledge"
            ? []
            : url === "/api/claims"
              ? [claim]
              : claim,
      ),
    ),
  );
  render(<App />);
  await userEvent.click(
    await screen.findByRole("button", { name: "View results" }),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("region", { name: "Claim results" }),
    ).toBeInTheDocument(),
  );
  expect(screen.getByText(/<script>source text<\/script>/)).toBeInTheDocument();
  expect(document.querySelector("script")).toBeNull();
});

test("indexes a reference document in the knowledge base without exposing a chat UI", async () => {
  let indexed = false;
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, options?: RequestInit) => {
      if (url === "/api/health")
        return reply({ ...health, reference_chunks: indexed ? 1 : 0 });
      if (url === "/api/claims") return reply([]);
      if (url === "/api/knowledge" && options?.method === "POST") {
        expect(options.body).toBeInstanceOf(FormData);
        indexed = true;
        return reply({ total_chunks: 1 });
      }
      if (url === "/api/knowledge")
        return reply(
          indexed ? [{ filename: "guide.md", pages: 1, chunks: 1 }] : [],
        );
      throw new Error(`Unexpected URL ${url}`);
    }),
  );
  const user = userEvent.setup();
  render(<App />);
  await screen.findByText("Start with one claim");
  expect(
    screen.queryByRole("button", { name: "Reference assistant" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Knowledge base" }));
  await user.upload(
    screen.getByLabelText("Reference documents"),
    new File(["Synthetic review is required."], "guide.md", {
      type: "text/markdown",
    }),
  );
  await user.click(screen.getByRole("button", { name: "Index references" }));
  expect(await screen.findByText("guide.md")).toBeInTheDocument();
});

test("loads a prepared CMS case into the editor without submitting it or changing its currency", async () => {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, options?: RequestInit) => {
      calls.push(`${options?.method ?? "GET"} ${url}`);
      if (url === "/api/health") return reply(health);
      if (url === "/api/claims" || url === "/api/knowledge") return reply([]);
      if (url === "/api/datasets/prepared")
        return reply({
          manifest: {
            source: "CMS DE-SynPUF",
            counts: { prepared_cases: 1, selected_claims: 1 },
          },
          cases: [{ id: "synthetic-case", title: "Synthetic encounter" }],
        });
      if (url === "/api/datasets/prepared/synthetic-case")
        return reply({
          title: "Synthetic encounter",
          documents: [
            {
              filename: "synthetic.txt",
              currency: "USD",
              total_amount: 123.45,
            },
          ],
          benchmark: { variant: "baseline" },
        });
      throw new Error(`Unexpected URL ${url}`);
    }),
  );
  const user = userEvent.setup();
  render(<App />);
  await screen.findByText("Start with one claim");
  await user.click(screen.getByRole("button", { name: "+ New claim" }));
  await user.click(screen.getByText("Demo & benchmark fixtures"));
  await user.click(
    screen.getByRole("button", { name: "Load prepared dataset" }),
  );
  await screen.findByRole("option", { name: "Synthetic encounter" });
  expect(screen.getByText(/CMS DE-SynPUF: 1 synthetic cases/)).toBeVisible();
  await user.selectOptions(
    screen.getByLabelText("Synthetic benchmark case"),
    "synthetic-case",
  );
  await waitFor(() =>
    expect(screen.getByLabelText("Claim title")).toHaveValue(
      "Synthetic encounter",
    ),
  );
  const editor = screen.getByLabelText("Review and correct structured data");
  if (!(editor instanceof HTMLTextAreaElement))
    throw new Error("Expected the document editor.");
  const value: unknown = JSON.parse(editor.value);
  expect(value).toMatchObject([{ currency: "USD", total_amount: 123.45 }]);
  expect(calls).not.toContain("POST /api/claims");
});

test("edits structured claim documents without raw JSON and highlights cross-document mismatches", async () => {
  const multiDocClaim = {
    ...claim,
    id: "multi-doc-claim",
    title: "RS Harapan Bunda",
    risk_score: 78,
    priority: "high" as const,
    documents: [
      {
        filename: "claim_form.pdf",
        document_type: "claim_form" as const,
        patient_name: "Budi Santoso",
        total_amount: 18450000,
        currency: "IDR",
        item_amounts: [],
        raw_text: "",
      },
      {
        filename: "receipt.pdf",
        document_type: "receipt" as const,
        patient_name: "Budi Santoso",
        total_amount: 19250000,
        currency: "IDR",
        item_amounts: [19250000],
        raw_text: "",
      },
    ],
  };
  let saved = false;
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, options?: RequestInit) => {
      if (url === "/api/health") return reply(health);
      if (url === "/api/knowledge") return reply([]);
      if (url === "/api/claims" && options?.method === "POST") {
        saved = true;
        return reply(multiDocClaim);
      }
      if (url === "/api/claims") return reply(saved ? [multiDocClaim] : []);
      throw new Error(`Unexpected URL ${url}`);
    }),
  );
  const user = userEvent.setup();
  render(<App />);
  await screen.findByText("Start with one claim");
  await user.click(screen.getByRole("button", { name: "+ New claim" }));
  await user.type(screen.getByLabelText("Claim title"), "RS Harapan Bunda");
  await user.click(screen.getByRole("button", { name: "+ Add document" }));
  await user.type(screen.getByLabelText("Patient name"), "Budi Santoso");
  await user.type(screen.getByLabelText("Total amount"), "18450000");
  await user.click(screen.getByRole("button", { name: "+ Add line item" }));
  await user.type(screen.getByLabelText("Item 1"), "19250000");
  expect(screen.getByText(/vs total/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Analyze claim" }));
  const comparison = await screen.findByRole("region", {
    name: "Cross-document comparison",
  });
  expect(
    within(comparison).getByText("1 field mismatch"),
  ).toBeInTheDocument();
  expect(within(comparison).getByText("Mismatch")).toBeInTheDocument();
});
