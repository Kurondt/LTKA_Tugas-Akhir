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
  auth_enabled: false,
};
const documents = [
  { filename: "synthetic.txt", raw_text: "<script>source text</script>" },
];
const claim = {
  id: "synthetic-claim",
  title: "Synthetic review",
  created_at: "2026-12-01T00:00:00Z",
  risk_score: 0,
  priority: "low" as const,
  ai_status: "not_configured",
  findings: [],
  documents,
  warnings: ["Model review was not performed."],
  references: [],
  analysis_mode: "demo",
  model: null,
  disclaimer: "Heuristic priority, not a fraud probability.",
  reviews: [],
  files: [],
};

afterEach(() => vi.unstubAllGlobals());

function reply(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json", ...extraHeaders },
    }),
  );
}

function isClaimsListUrl(url: string, options?: RequestInit): boolean {
  return (
    (url === "/api/claims" || url.startsWith("/api/claims?")) &&
    (!options?.method || options.method === "GET")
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
      } else if (isClaimsListUrl(url, options)) body = saved ? [claim] : [];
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

test("shows service errors, scrolls to top for global errors, and rejects an incomplete report at the response boundary", async () => {
  const scrollTo = vi.fn();
  vi.stubGlobal("scrollTo", scrollTo);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => reply({ detail: "AI worker unavailable." }, 503)),
  );
  render(<App />);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "AI worker unavailable.",
  );
  expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 0 }));
  vi.stubGlobal(
    "fetch",
    vi.fn(() => reply({ id: "incomplete" })),
  );
  await expect(api("/api/claims/incomplete", claimSchema)).rejects.toThrow();
});

test("renders uploaded source text as text without executing markup", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, options?: RequestInit) =>
      reply(
        url === "/api/health"
          ? health
          : url === "/api/knowledge"
            ? []
            : isClaimsListUrl(url, options)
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

test("indexes, filters, and deletes a reference document in the knowledge base without exposing a chat UI", async () => {
  let items: Array<{ filename: string; pages: number; chunks: number }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, options?: RequestInit) => {
      if (url === "/api/health")
        return reply({ ...health, reference_chunks: items.length });
      if (isClaimsListUrl(url, options)) return reply([]);
      if (url === "/api/knowledge" && options?.method === "POST") {
        expect(options.body).toBeInstanceOf(FormData);
        items = [
          { filename: "guide.md", pages: 1, chunks: 2 },
          { filename: "policy.pdf", pages: 4, chunks: 8 },
        ];
        return reply({ total_chunks: 10 });
      }
      if (url === "/api/knowledge/guide.md" && !options?.method) {
        return reply({
          filename: "guide.md",
          pages: 2,
          chunks: [
            {
              id: "chk-1",
              filename: "guide.md",
              page: 1,
              text: "<script>alert(1)</script>Synthetic review is required for MRI.",
            },
            {
              id: "chk-2",
              filename: "guide.md",
              page: 2,
              text: "Second page documentation criteria.",
            },
          ],
        });
      }
      if (url === "/api/knowledge/guide.md" && options?.method === "DELETE") {
        items = items.filter((item) => item.filename !== "guide.md");
        return reply({
          filename: "guide.md",
          deleted_chunks: 2,
          total_chunks: 8,
        });
      }
      if (url === "/api/knowledge") return reply(items);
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
  // Preview staged reference file before indexing
  await user.click(screen.getByRole("button", { name: "Preview guide.md" }));
  const stagedDialog = await screen.findByRole("dialog");
  expect(
    await within(stagedDialog).findByText("Synthetic review is required."),
  ).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Index references" }));
  expect(await screen.findByText("guide.md")).toBeInTheDocument();
  expect(screen.getByText("policy.pdf")).toBeInTheDocument();

  // Inspect indexed reference content inline (safely as plain text, with search and page filter)
  await user.click(
    screen.getByRole("button", { name: "View content for guide.md" }),
  );
  const viewer = await screen.findByRole("region", {
    name: "Indexed content for guide.md",
  });
  expect(
    await within(viewer).findByText(
      /<script>alert\(1\)<\/script>Synthetic review is required for MRI\./,
    ),
  ).toBeInTheDocument();
  expect(document.querySelector("script")).toBeNull();
  expect(
    within(viewer).getByText("Second page documentation criteria."),
  ).toBeInTheDocument();

  await user.selectOptions(
    within(viewer).getByLabelText("Filter pages in guide.md"),
    "2",
  );
  expect(
    within(viewer).queryByText(/Synthetic review is required for MRI/),
  ).not.toBeInTheDocument();
  expect(
    within(viewer).getByText("Second page documentation criteria."),
  ).toBeInTheDocument();

  await user.selectOptions(
    within(viewer).getByLabelText("Filter pages in guide.md"),
    "",
  );
  await user.type(
    within(viewer).getByLabelText("Search within guide.md"),
    "MRI",
  );
  expect(
    within(viewer).getByText(/Synthetic review is required for MRI/),
  ).toBeInTheDocument();
  expect(
    within(viewer).queryByText("Second page documentation criteria."),
  ).not.toBeInTheDocument();

  await user.click(
    screen.getByRole("button", { name: "Hide content for guide.md" }),
  );
  expect(
    screen.queryByRole("region", { name: "Indexed content for guide.md" }),
  ).not.toBeInTheDocument();

  // Filter references by filename
  await user.type(screen.getByLabelText("Filter references"), "guide");
  expect(screen.queryByText("policy.pdf")).not.toBeInTheDocument();

  // Two-step delete confirmation
  await user.click(screen.getByRole("button", { name: "Delete guide.md" }));
  await user.click(screen.getByRole("button", { name: "Confirm delete" }));
  expect(await screen.findByText(/Deleted "guide.md"/)).toBeInTheDocument();
});

test("loads a prepared CMS case into the editor without submitting it or changing its currency", async () => {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, options?: RequestInit) => {
      calls.push(`${options?.method ?? "GET"} ${url}`);
      if (url === "/api/health") return reply(health);
      if (isClaimsListUrl(url, options) || url === "/api/knowledge")
        return reply([]);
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

test("edits structured claim documents without raw JSON, warns on date order, and highlights cross-document mismatches", async () => {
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
      if (isClaimsListUrl(url, options))
        return reply(saved ? [multiDocClaim] : []);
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
  await user.type(screen.getByLabelText("Service date"), "2026-05-01");
  await user.type(screen.getByLabelText("Registration date"), "2026-05-05");
  expect(
    screen.getByText(/Service date \(2026-05-01\) precedes registration date/),
  ).toBeInTheDocument();
  await user.type(screen.getByLabelText("Total amount"), "18450000");
  await user.click(screen.getByRole("button", { name: "+ Add line item" }));
  await user.type(screen.getByLabelText("Item 1"), "19250000");
  expect(screen.getByText(/vs total/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Analyze claim" }));
  const comparison = await screen.findByRole("region", {
    name: "Cross-document comparison",
  });
  expect(within(comparison).getByText("1 field mismatch")).toBeInTheDocument();
  expect(within(comparison).getByText("Mismatch")).toBeInTheDocument();
});

test("enforces verifier authentication and admin RBAC when auth_enabled is true", async () => {
  let signedIn = false;
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, options?: RequestInit) => {
      if (url === "/api/health")
        return reply({ ...health, auth_enabled: true });
      if (url === "/api/auth/me") {
        if (!signedIn)
          return reply({ detail: "Authentication required." }, 401);
        return reply({
          auth_enabled: true,
          user: {
            id: "u-ver",
            username: "verifier1",
            name: "Dr. Sari",
            role: "verifier",
          },
        });
      }
      if (url === "/api/auth/login" && options?.method === "POST") {
        const body = requestJSON(options) as {
          username: string;
          password: string;
        };
        if (body.password !== "correct-pass") {
          return reply({ detail: "Invalid username or password." }, 401);
        }
        signedIn = true;
        return reply({
          user: {
            id: "u-ver",
            username: "verifier1",
            name: "Dr. Sari",
            role: "verifier",
          },
        });
      }
      if (url === "/api/auth/logout" && options?.method === "POST") {
        signedIn = false;
        return reply({ status: "ok" });
      }
      if (isClaimsListUrl(url, options)) return reply([]);
      if (url === "/api/knowledge")
        return reply([{ filename: "policy.pdf", pages: 2, chunks: 5 }]);
      throw new Error(`Unexpected URL ${url}`);
    }),
  );
  const user = userEvent.setup();
  render(<App />);
  expect(
    await screen.findByRole("button", { name: "Sign in" }),
  ).toBeInTheDocument();

  // Bad password shows error
  await user.type(screen.getByLabelText("Username"), "verifier1");
  await user.type(screen.getByLabelText("Password"), "wrong");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Invalid username or password.",
  );

  // Valid login enters workspace
  await user.clear(screen.getByLabelText("Password"));
  await user.type(screen.getByLabelText("Password"), "correct-pass");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  expect(await screen.findByText("Dr. Sari")).toBeInTheDocument();

  // Verifier role cannot upload or delete in Knowledge Base
  await user.click(screen.getByRole("button", { name: "Knowledge base" }));
  expect(
    await screen.findByText(
      /Admin role is required to upload or delete knowledge base references/,
    ),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Delete policy.pdf" }),
  ).not.toBeInTheDocument();

  // Sign out returns to login view
  await user.click(screen.getByRole("button", { name: "Sign out" }));
  expect(
    await screen.findByRole("button", { name: "Sign in" }),
  ).toBeInTheDocument();
});

test("supports server-side triage filters, pagination, and acknowledged_resubmission with related claim", async () => {
  const seenUrls: string[] = [];
  const dupClaim = {
    ...claim,
    id: "claim-dup-2",
    title: "Duplicate Billing Case",
    risk_score: 65,
    priority: "high" as const,
    findings: [
      {
        code: "possible_duplicate",
        category: "Duplication",
        severity: "high" as const,
        title: "Possible match with a previous claim",
        explanation: "Invoice and provider match a prior submission.",
        evidence: [
          { source: "claim:claim-prior-1", quote: "Prior claim summary" },
        ],
        origin: "rule" as const,
      },
    ],
    latest_review: null,
  };
  let savedReviews: Array<Record<string, unknown>> = [];

  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, options?: RequestInit) => {
      seenUrls.push(`${options?.method ?? "GET"} ${url}`);
      if (url === "/api/health") return reply(health);
      if (url === "/api/knowledge") return reply([]);
      if (isClaimsListUrl(url, options)) {
        return reply([dupClaim], 200, { "X-Total-Count": "25" });
      }
      if (url === "/api/claims/claim-dup-2") {
        return reply({ ...dupClaim, reviews: savedReviews });
      }
      if (url === "/api/claims/claim-prior-1") {
        return reply({ ...claim, id: "claim-prior-1", title: "Prior Claim 1" });
      }
      if (
        url === "/api/claims/claim-dup-2/reviews" &&
        options?.method === "POST"
      ) {
        const body = requestJSON(options);
        expect(body).toEqual({
          decision: "acknowledged_resubmission",
          note: "Verified legitimate corrected resubmission.",
          related_claim_id: "claim-prior-1",
        });
        const rec = {
          id: 9,
          created_at: "2026-12-11T10:00:00Z",
          decision: "acknowledged_resubmission",
          note: "Verified legitimate corrected resubmission.",
          related_claim_id: "claim-prior-1",
          reviewer_name: "Dr. Budi",
        };
        savedReviews = [rec];
        return reply(rec, 201);
      }
      throw new Error(`Unexpected URL ${url}`);
    }),
  );

  const user = userEvent.setup();
  render(<App />);
  expect(await screen.findByText("Duplicate Billing Case")).toBeInTheDocument();
  expect(screen.getByText("1–1 of 25")).toBeInTheDocument();

  // Filter & paginate
  await user.selectOptions(screen.getByLabelText("Filter by priority"), "high");
  await user.selectOptions(
    screen.getByLabelText("Filter by review status"),
    "unreviewed",
  );
  await user.click(screen.getByRole("button", { name: "Next" }));
  await waitFor(() =>
    expect(
      seenUrls.some(
        (u) =>
          u.includes("priority=high") &&
          u.includes("review_status=unreviewed") &&
          u.includes("offset=20"),
      ),
    ).toBe(true),
  );

  // Open claim & record acknowledged_resubmission using suggestion button
  await user.click(screen.getByRole("button", { name: "View results" }));
  const results = await screen.findByRole("region", { name: "Claim results" });
  expect(within(results).getByText("Rule check")).toBeInTheDocument();

  await user.selectOptions(
    within(results).getByLabelText("Review outcome"),
    "acknowledged_resubmission",
  );
  await user.click(
    within(results).getByRole("button", { name: "Use claim-prior-1" }),
  );
  await user.type(
    within(results).getByLabelText("Review reasons and outcome"),
    "Verified legitimate corrected resubmission.",
  );
  await user.click(within(results).getByRole("button", { name: "Save note" }));

  expect(await screen.findByText(/Dr\. Budi/)).toBeInTheDocument();
  // Clicking related claim jumps to prior claim
  await user.click(screen.getByRole("button", { name: "claim-prior-1" }));
  expect(await screen.findByText("Prior Claim 1")).toBeInTheDocument();
});

test("forwards upload_id from extract to claim creation and previews attached original files safely", async () => {
  const attachedFile = {
    id: "file-txt-1",
    upload_id: "upload-abc",
    claim_id: "claim-with-file",
    filename: "receipt.txt",
    content_type: "text/plain; charset=utf-8",
    size_bytes: 512,
    sha256: "deadbeef",
    created_at: "2026-12-11T09:00:00Z",
  };
  const claimWithFile = {
    ...claim,
    id: "claim-with-file",
    title: "Staged Upload Claim",
    documents: [
      {
        filename: "receipt.txt",
        document_type: "receipt" as const,
        total_amount: 500000,
        currency: "IDR",
        item_amounts: [],
        raw_text: "Original receipt text",
      },
    ],
    files: [attachedFile],
  };

  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, options?: RequestInit) => {
      if (url === "/api/health") return reply(health);
      if (url === "/api/knowledge") return reply([]);
      if (isClaimsListUrl(url, options)) return reply([]);
      if (url === "/api/extract" && options?.method === "POST") {
        return reply({
          documents: claimWithFile.documents,
          message: "Review and correct extracted fields before analysis.",
          upload_id: "upload-abc",
          files: [attachedFile],
        });
      }
      if (url === "/api/claims" && options?.method === "POST") {
        expect(requestJSON(options)).toMatchObject({
          title: "Staged Upload Claim",
          upload_id: "upload-abc",
        });
        return reply(claimWithFile, 201);
      }
      if (url === "/api/claims/claim-with-file/files/file-txt-1") {
        return Promise.resolve(
          new Response("<script>alert(1)</script>Receipt line 1", {
            status: 200,
            headers: { "Content-Type": "text/plain; charset=utf-8" },
          }),
        );
      }
      throw new Error(`Unexpected URL ${url}`);
    }),
  );

  const user = userEvent.setup();
  render(<App />);
  await screen.findByText("Start with one claim");
  await user.click(screen.getByRole("button", { name: "+ New claim" }));
  await user.type(screen.getByLabelText("Claim title"), "Staged Upload Claim");
  await user.upload(
    screen.getByLabelText("Documents for one claim"),
    new File(["Receipt line 1"], "receipt.txt", { type: "text/plain" }),
  );
  // Preview immediately after selecting the file, before extracting or analyzing
  await user.click(screen.getByRole("button", { name: "Preview receipt.txt" }));
  const preExtractDialog = await screen.findByRole("dialog");
  expect(
    await within(preExtractDialog).findByText("Receipt line 1"),
  ).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  // Pressing Escape on the preview modal must keep the New claim panel open
  expect(
    screen.getByRole("region", { name: "New claim submission" }),
  ).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Extract documents" }));
  expect(await screen.findByText(/1 original file staged/)).toBeInTheDocument();

  // Preview uploaded file directly from the extracted document editor before analyzing
  await user.click(
    screen.getByRole("button", { name: "Preview uploaded file" }),
  );
  const preAnalyzeDialog = await screen.findByRole("dialog");
  expect(
    await within(preAnalyzeDialog).findByText("Receipt line 1"),
  ).toBeInTheDocument();
  await user.click(
    within(preAnalyzeDialog).getByRole("button", { name: "Close" }),
  );
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Analyze claim" }));
  const attachedSection = await screen.findByRole("region", {
    name: "Attached original documents",
  });
  await user.click(
    within(attachedSection).getByRole("button", { name: "View original" }),
  );
  const dialog = await screen.findByRole("dialog");
  expect(
    await within(dialog).findByText("<script>alert(1)</script>Receipt line 1"),
  ).toBeInTheDocument();
  expect(document.querySelector("script")).toBeNull();

  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("filters findings by verification step, checks AI connectivity, and validates editor and review inputs", async () => {
  const flaggedClaim = {
    ...claim,
    id: "flagged-claim",
    title: "Multi-finding Claim",
    risk_score: 90,
    priority: "high" as const,
    ai_status: "completed",
    findings: [
      {
        code: "inconsistent_patient_name",
        category: "Document consistency",
        severity: "medium" as const,
        title: "Conflicting patient name",
        explanation: "Names differ across documents.",
        evidence: [{ source: "doc:1", quote: "Patient: Budi" }],
        origin: "rule" as const,
      },
      {
        code: "date_order",
        category: "Chronology",
        severity: "medium" as const,
        title: "Service predates registration",
        explanation: "Service date is earlier than registration.",
        evidence: [{ source: "doc:1", quote: "Service date: 2026-01-01" }],
        origin: "rule" as const,
      },
      {
        code: "amount_sum",
        category: "Billing",
        severity: "low" as const,
        title: "Total differs from line item sum",
        explanation: "Check billing items.",
        evidence: [{ source: "doc:1", quote: "Total: 100" }],
        origin: "rule" as const,
      },
      {
        code: "clinical_mismatch",
        category: "Diagnosis and procedure",
        severity: "medium" as const,
        title: "Procedure unsupported by guideline",
        explanation: "Guideline requires prior diagnostic test.",
        evidence: [{ source: "ref-1", quote: "Prior test required." }],
        origin: "model" as const,
      },
    ],
    references: [
      {
        id: "ref-1",
        filename: "guideline.pdf",
        page: 2,
        text: "Prior test required.",
      },
    ],
  };

  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, options?: RequestInit) => {
      if (url === "/api/health") return reply(health);
      if (url === "/api/knowledge") return reply([]);
      if (isClaimsListUrl(url, options)) return reply([flaggedClaim]);
      if (url === "/api/claims/flagged-claim") return reply(flaggedClaim);
      if (url === "/api/ai/check" && options?.method === "POST") {
        return reply({
          message: "The AI call succeeded.",
          model: "test-model",
        });
      }
      throw new Error(`Unexpected URL ${url}`);
    }),
  );

  const user = userEvent.setup();
  render(<App />);
  await screen.findByText("Multi-finding Claim");

  // Test AI connection
  await user.click(screen.getByRole("button", { name: "Test AI connection" }));
  expect(
    await screen.findByText("The AI call succeeded. Model: test-model"),
  ).toBeInTheDocument();

  // Open claim and filter by verification steps
  await user.click(screen.getByRole("button", { name: "View results" }));
  const results = await screen.findByRole("region", { name: "Claim results" });
  expect(within(results).getByText("Model review")).toBeInTheDocument();

  await user.click(
    within(results).getByRole("button", { name: /Step 5: Clinical/ }),
  );
  expect(
    within(results).getByText("Procedure unsupported by guideline"),
  ).toBeInTheDocument();
  expect(
    within(results).queryByText("Conflicting patient name"),
  ).not.toBeInTheDocument();

  await user.click(
    within(results).getByRole("button", { name: "Show all findings" }),
  );
  expect(
    within(results).getByText("Conflicting patient name"),
  ).toBeInTheDocument();

  // Step 6 focuses review note and short note shows inline error next to Save note
  await user.click(
    within(results).getByRole("button", { name: /Step 6: Decision/ }),
  );
  expect(
    within(results).getByLabelText("Review reasons and outcome"),
  ).toHaveFocus();
  await user.type(
    within(results).getByLabelText("Review reasons and outcome"),
    "   ",
  );
  await user.click(within(results).getByRole("button", { name: "Save note" }));
  expect(within(results).getByRole("alert")).toHaveTextContent(
    "Enter at least 3 characters explaining your review outcome.",
  );

  // Editor opens as its own view (hiding the open claim) and validates inputs
  await user.click(screen.getByRole("button", { name: "+ New claim" }));
  expect(
    screen.queryByRole("region", { name: "Claim results" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Analyze claim" }));
  expect(
    screen.getByText("Enter a claim title before running analysis."),
  ).toBeInTheDocument();
  await user.type(screen.getByLabelText("Claim title"), "Bad JSON Claim");
  await user.click(screen.getByRole("button", { name: "Analyze claim" }));
  expect(
    screen.getByText(/Extract uploaded documents or add a document/),
  ).toBeInTheDocument();
  await user.click(screen.getByText("Advanced JSON"));
  await user.type(
    screen.getByLabelText("Review and correct structured data"),
    "{{broken",
  );
  await user.click(screen.getByRole("button", { name: "Analyze claim" }));
  expect(
    screen.getByText(/Structured document data is not valid JSON/),
  ).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(
    screen.queryByRole("region", { name: "New claim submission" }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("region", { name: "Claim results" }),
  ).toBeInTheDocument();
});
