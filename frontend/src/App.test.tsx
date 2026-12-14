import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import App from "./App";
import { api, claimSchema } from "./api";
import { KnowledgeBaseView } from "./components/KnowledgeBaseView";
import { ToastProvider } from "./components/ToastProvider";

test("paginates references and confirms deleting the whole collection even when filtered", async () => {
  let references = Array.from({ length: 23 }, (_, index) => ({
    filename: `policy-${String(index + 1).padStart(2, "0")}.pdf`,
    pages: 1,
    chunks: 1,
  }));
  let deletes = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, options?: RequestInit) => {
      if (url === "/api/health") return reply(health);
      if (isClaimsListUrl(url, options)) return reply([]);
      if (url === "/api/knowledge" && options?.method === "DELETE") {
        expect(requestJSON(options)).toEqual({
          confirmation: "DELETE_ALL_REFERENCES",
        });
        deletes++;
        references = [];
        return reply({
          deleted_files: 23,
          deleted_chunks: 23,
          cleanup_failures: 0,
        });
      }
      if (url === "/api/knowledge") return reply(references);
      throw new Error(`Unexpected URL ${url}`);
    }),
  );
  const user = userEvent.setup();
  render(<App />);
  await screen.findByText("Start with one claim");
  await user.click(screen.getByRole("button", { name: "Knowledge base" }));
  const table = screen.getByRole("table", { name: "Indexed references" });
  expect(
    within(table)
      .getAllByRole("columnheader")
      .map((cell) => cell.textContent),
  ).toEqual(["Document", "Pages", "Chunks", "Actions"]);
  expect(within(table).getAllByRole("row")).toHaveLength(11);
  expect(screen.getByText("1–10 of 23 references · Page 1 of 3")).toBeVisible();
  expect(screen.queryByText("policy-11.pdf")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Next references" }));
  expect(
    screen.getByText("11–20 of 23 references · Page 2 of 3"),
  ).toBeVisible();
  expect(screen.queryByText("policy-01.pdf")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Next references" }));
  expect(
    screen.getByText("21–23 of 23 references · Page 3 of 3"),
  ).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Next references" }),
  ).toBeDisabled();
  await user.type(screen.getByLabelText("Filter references"), "policy-01");
  expect(
    await screen.findByText("1–1 of 1 references · Page 1 of 1"),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Delete all" }));
  const confirmation = screen.getByRole("alertdialog", {
    name: "Delete all references?",
  });
  expect(confirmation).toHaveTextContent("Delete all 23 indexed references");
  expect(confirmation).toHaveTextContent("outside the current filter");
  expect(
    within(confirmation).getByRole("button", { name: "Cancel" }),
  ).toHaveFocus();
  const confirmDelete = within(confirmation).getByRole("button", {
    name: "Confirm delete all",
  });
  expect(confirmDelete).toBeDisabled();
  await user.click(confirmDelete);
  expect(deletes).toBe(0);
  const confirmationInput = within(confirmation).getByLabelText(
    "Type DELETE to confirm",
  );
  await user.type(confirmationInput, "delete");
  expect(confirmDelete).toBeDisabled();
  await user.clear(confirmationInput);
  await user.type(confirmationInput, "DELETE");
  expect(confirmDelete).toBeEnabled();
  await user.click(
    within(confirmation).getByRole("button", { name: "Cancel" }),
  );
  expect(deletes).toBe(0);
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Filter references")).toHaveValue("policy-01");
  await user.click(screen.getByRole("button", { name: "Delete all" }));
  expect(screen.getByLabelText("Type DELETE to confirm")).toHaveValue("");
  expect(
    screen.getByRole("button", { name: "Confirm delete all" }),
  ).toBeDisabled();
  // Browsers dispatch cancel when Escape is pressed in a modal dialog.
  fireEvent(
    screen.getByRole("alertdialog"),
    new Event("cancel", { cancelable: true }),
  );
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  expect(deletes).toBe(0);
  await user.click(screen.getByRole("button", { name: "Delete all" }));
  await user.type(screen.getByLabelText("Type DELETE to confirm"), "DELETE");
  await user.click(screen.getByRole("button", { name: "Confirm delete all" }));
  expect(await screen.findByText("No references yet")).toBeVisible();
  expect(
    await screen.findByText("Deleted all 23 references (23 chunks removed)."),
  ).toBeVisible();
  expect(deletes).toBe(1);
});

test("returns to an available reference page after the last item on a later page disappears", async () => {
  const references = Array.from({ length: 11 }, (_, index) => ({
    filename: `reference-${index + 1}.pdf`,
    pages: 1,
    chunks: 1,
  }));
  const props = {
    canManage: false,
    busy: false,
    run: vi.fn(),
    onChanged: vi.fn(),
  };
  const { rerender } = render(
    <KnowledgeBaseView {...props} knowledge={references} />,
    { wrapper: ToastProvider },
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Next references" }),
  );
  expect(
    screen.getByText("11–11 of 11 references · Page 2 of 2"),
  ).toBeVisible();
  rerender(
    <KnowledgeBaseView {...props} knowledge={references.slice(0, 10)} />,
  );
  expect(screen.getByText("1–10 of 10 references · Page 1 of 1")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Delete all" }),
  ).not.toBeInTheDocument();
});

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
  { filename: "synthetic.pdf", raw_text: "<script>source text</script>" },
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

test("debounces claim search until typing pauses, applies dropdown filters immediately, and cancels pending searches on exit", async () => {
  const queries: URLSearchParams[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, options?: RequestInit) => {
      if (url === "/api/health") return reply(health);
      if (url === "/api/knowledge") return reply([]);
      if (isClaimsListUrl(url, options)) {
        queries.push(new URL(url, "http://sentinel.test").searchParams);
        return reply([claim]);
      }
      throw new Error(`Unexpected URL ${url}`);
    }),
  );
  const { unmount } = render(<App />);
  await waitFor(() => expect(queries).toHaveLength(1));
  queries.length = 0;
  vi.useFakeTimers();
  try {
    const input = screen.getByLabelText("Search claims");
    fireEvent.change(input, { target: { value: "Alpha" } });
    expect(input).toHaveValue("Alpha");
    await act(() => vi.advanceTimersByTimeAsync(299));
    expect(queries).toHaveLength(0);
    fireEvent.change(input, { target: { value: "Alpha beta" } });
    await act(() => vi.advanceTimersByTimeAsync(299));
    expect(queries).toHaveLength(0);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(queries.map((query) => query.get("search"))).toEqual(["Alpha beta"]);
    fireEvent.change(screen.getByLabelText("Filter by priority"), {
      target: { value: "high" },
    });
    expect(queries).toHaveLength(2);
    expect(queries[1].get("priority")).toBe("high");
    fireEvent.change(input, { target: { value: "Pending search" } });
    unmount();
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(queries).toHaveLength(2);
  } finally {
    unmount();
    vi.useRealTimers();
  }
});

test("keeps legacy reference text accessible and explains how to restore PDF preview", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      reply({
        filename: "legacy.pdf",
        pages: 1,
        chunks: [
          {
            id: "old",
            filename: "legacy.pdf",
            page: 1,
            text: "Previously indexed policy text",
          },
        ],
        file: null,
      }),
    ),
  );
  render(
    <KnowledgeBaseView
      knowledge={[{ filename: "legacy.pdf", pages: 1, chunks: 1 }]}
      canManage={true}
      busy={false}
      run={vi.fn()}
      onChanged={vi.fn()}
    />,
    { wrapper: ToastProvider },
  );
  await userEvent.click(
    screen.getByRole("button", { name: "View content for legacy.pdf" }),
  );
  expect(
    await screen.findByText(/The original PDF was not retained/),
  ).toBeVisible();
  expect(screen.getByText("Previously indexed policy text")).toBeVisible();
  expect(screen.queryByTitle("PDF of legacy.pdf")).not.toBeInTheDocument();
});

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

test("uploads PDF documents, saves analysis, and records a reviewer note through the Go API", async () => {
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
      else if (url === "/api/extract")
        body = { documents, message: "Extracted PDF documents." };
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
  await user.click(screen.getByRole("button", { name: "Upload first claim" }));
  await user.upload(
    screen.getByLabelText("Documents for one claim"),
    new File(["%PDF-1.7"], "synthetic.pdf", { type: "application/pdf" }),
  );
  await user.click(screen.getByRole("button", { name: "Extract documents" }));
  await screen.findByLabelText("Filename");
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

test("shows service errors in a dismissible toast without scrolling and rejects an incomplete report at the response boundary", async () => {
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
  expect(scrollTo).not.toHaveBeenCalled();
  const alert = screen.getByRole("alert");
  expect(alert).toHaveClass("toast-error");
  await userEvent.click(
    within(alert).getByRole("button", { name: "Dismiss notification" }),
  );
  await waitFor(() =>
    expect(screen.queryByRole("alert")).not.toBeInTheDocument(),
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
  expect(
    screen.getByRole("button", { name: /Step 1: Identity, Not recorded/ }),
  ).toBeVisible();
  expect(
    screen.getByRole("button", { name: /Step 5: Clinical, Not recorded/ }),
  ).toBeVisible();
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
          { filename: "guide.pdf", pages: 1, chunks: 2 },
          { filename: "policy.pdf", pages: 4, chunks: 8 },
        ];
        return reply({ total_chunks: 10 });
      }
      if (url === "/api/knowledge/guide.pdf" && !options?.method) {
        return reply({
          filename: "guide.pdf",
          pages: 2,
          file: {
            id: "78409c1978f94add9e9a6925ee2c6909",
            filename: "guide.pdf",
            size_bytes: 1200,
            sha256: "reference-checksum",
          },
          chunks: [
            {
              id: "chk-1",
              filename: "guide.pdf",
              page: 1,
              text: "<script>alert(1)</script>Synthetic review is required for MRI.",
            },
            {
              id: "chk-2",
              filename: "guide.pdf",
              page: 2,
              text: "Second page documentation criteria.",
            },
          ],
        });
      }
      if (url === "/api/knowledge/guide.pdf" && options?.method === "DELETE") {
        items = items.filter((item) => item.filename !== "guide.pdf");
        return reply({
          filename: "guide.pdf",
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
    new File(["Synthetic review is required."], "guide.pdf", {
      type: "application/pdf",
    }),
  );
  // Preview staged reference file before indexing
  await user.click(screen.getByRole("button", { name: "Preview guide.pdf" }));
  const stagedDialog = await screen.findByRole("dialog");
  expect(
    await within(stagedDialog).findByTitle("Preview of guide.pdf"),
  ).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Index references" }));
  expect(await screen.findByText("guide.pdf")).toBeInTheDocument();
  expect(screen.getByText("policy.pdf")).toBeInTheDocument();

  // Inspect indexed reference content inline (safely as plain text, with search and page filter)
  await user.click(
    screen.getByRole("button", { name: "View content for guide.pdf" }),
  );
  const viewer = await screen.findByRole("region", {
    name: "Indexed content for guide.pdf",
  });
  expect(
    await within(viewer).findByText(
      /<script>alert\(1\)<\/script>Synthetic review is required for MRI\./,
    ),
  ).toBeInTheDocument();
  expect(document.querySelector("script")).toBeNull();
  expect(within(viewer).getByTitle("PDF of guide.pdf")).toHaveAttribute(
    "src",
    "/api/knowledge/files/78409c1978f94add9e9a6925ee2c6909",
  );
  expect(
    within(viewer).getByRole("link", { name: "Open PDF in new tab" }),
  ).toHaveAttribute(
    "href",
    "/api/knowledge/files/78409c1978f94add9e9a6925ee2c6909",
  );
  expect(
    within(viewer).getByText("Second page documentation criteria."),
  ).toBeInTheDocument();

  await user.selectOptions(
    within(viewer).getByLabelText("Filter pages in guide.pdf"),
    "2",
  );
  expect(
    within(viewer).queryByText(/Synthetic review is required for MRI/),
  ).not.toBeInTheDocument();
  expect(
    within(viewer).getByText("Second page documentation criteria."),
  ).toBeInTheDocument();

  await user.selectOptions(
    within(viewer).getByLabelText("Filter pages in guide.pdf"),
    "",
  );
  await user.type(
    within(viewer).getByLabelText("Search within guide.pdf"),
    "MRI",
  );
  expect(
    within(viewer).getByText(/Synthetic review is required for MRI/),
  ).toBeInTheDocument();
  await waitFor(() =>
    expect(
      within(viewer).queryByText("Second page documentation criteria."),
    ).not.toBeInTheDocument(),
  );

  await user.click(
    screen.getByRole("button", { name: "Hide content for guide.pdf" }),
  );
  expect(
    screen.queryByRole("region", { name: "Indexed content for guide.pdf" }),
  ).not.toBeInTheDocument();

  // Filter references by filename
  await user.type(screen.getByLabelText("Filter references"), "guide");
  await waitFor(() =>
    expect(screen.queryByText("policy.pdf")).not.toBeInTheDocument(),
  );

  // Two-step delete confirmation
  await user.click(screen.getByRole("button", { name: "Delete guide.pdf" }));
  await user.click(screen.getByRole("button", { name: "Confirm delete" }));
  expect(await screen.findByText(/Deleted "guide.pdf"/)).toBeInTheDocument();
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
      if (url === "/api/extract")
        return reply({
          documents: [
            {
              filename: "claim_form.pdf",
              currency: "IDR",
              document_type: "claim_form",
              raw_text: "Patient name: Budi Santoso",
            },
          ],
          message: "Extracted PDF",
        });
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
  await user.click(screen.getByRole("button", { name: "Upload first claim" }));
  await user.type(screen.getByLabelText("Claim title"), "RS Harapan Bunda");
  await user.upload(
    screen.getByLabelText("Documents for one claim"),
    new File(["%PDF-1.7"], "claim_form.pdf", { type: "application/pdf" }),
  );
  await user.click(screen.getByRole("button", { name: "Extract documents" }));
  await screen.findByLabelText("Patient name");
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
  expect(
    screen.getByText("1–1 of 25 claims · Page 1 of 2"),
  ).toBeInTheDocument();

  // Filter & paginate
  await user.selectOptions(screen.getByLabelText("Filter by priority"), "high");
  await user.selectOptions(
    screen.getByLabelText("Filter by review status"),
    "unreviewed",
  );
  await user.click(screen.getByRole("button", { name: "Next claims" }));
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
    filename: "receipt.pdf",
    content_type: "application/pdf",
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
        filename: "receipt.pdf",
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
            headers: { "Content-Type": "application/pdf" },
          }),
        );
      }
      throw new Error(`Unexpected URL ${url}`);
    }),
  );

  const user = userEvent.setup();
  render(<App />);
  await screen.findByText("Start with one claim");
  await user.click(screen.getByRole("button", { name: "Upload first claim" }));
  await user.type(screen.getByLabelText("Claim title"), "Staged Upload Claim");
  await user.upload(
    screen.getByLabelText("Documents for one claim"),
    new File(["Receipt line 1"], "receipt.pdf", { type: "application/pdf" }),
  );
  // Preview immediately after selecting the file, before extracting or analyzing
  await user.click(screen.getByRole("button", { name: "Preview receipt.pdf" }));
  const preExtractDialog = await screen.findByRole("dialog");
  expect(
    await within(preExtractDialog).findByTitle("Preview of receipt.pdf"),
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
    await within(preAnalyzeDialog).findByTitle("Preview of receipt.pdf"),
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
    await within(dialog).findByTitle("Preview of receipt.pdf"),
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
      throw new Error(`Unexpected URL ${url}`);
    }),
  );

  const user = userEvent.setup();
  render(<App />);
  await screen.findByText("Multi-finding Claim");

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

  // Step 6 focuses the review note; short notes produce an error toast.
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
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Enter at least 3 characters explaining your review outcome.",
  );

  // Return to the claim list before creating another submission.
  await user.click(screen.getByRole("button", { name: "Back to claims" }));
  await user.click(screen.getByRole("button", { name: "New claim" }));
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
    screen.getByText("Upload and extract PDF documents before analyzing."),
  ).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(
    screen.queryByRole("region", { name: "New claim submission" }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("table", { name: "Submitted claims" }),
  ).toBeInTheDocument();
});

test("shows insufficient evidence instead of checked for unavailable comparisons", async () => {
  const report = {
    ...claim,
    ai_status: "completed",
    clinical_review: { status: "insufficient_evidence", assessments: [] },
    verification: {
      identity: "insufficient_evidence",
      dates: "no_flags",
      duplicate: "insufficient_evidence",
      total: "insufficient_evidence",
      clinical: "insufficient_evidence",
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      if (url === "/api/health") return reply(health);
      if (url === "/api/knowledge") return reply([]);
      if (url === `/api/claims/${claim.id}`) return reply(report);
      if (url.startsWith("/api/claims")) return reply([report]);
      throw new Error(`Unexpected URL ${url}`);
    }),
  );
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "View results" }));
  const results = await screen.findByRole("region", { name: "Claim results" });
  expect(
    within(results).getByRole("button", {
      name: /Step 1: Identity, Insufficient evidence/,
    }),
  ).toBeVisible();
  expect(
    within(results).getByRole("button", {
      name: /Step 3: Duplicate, Insufficient evidence/,
    }),
  ).toBeVisible();
  expect(
    within(results).getByRole("button", {
      name: /Step 5: Clinical, Insufficient evidence/,
    }),
  ).toBeVisible();
});

test("adding a PDF keeps the earlier selection and invalidates the previous extraction", async () => {
  const requests: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, options?: RequestInit) => {
      requests.push(`${options?.method ?? "GET"} ${url}`);
      if (url === "/api/health") return reply(health);
      if (url === "/api/knowledge" || url.startsWith("/api/claims"))
        return reply([]);
      if (url === "/api/extract")
        return reply({
          documents: [
            {
              filename: "first.pdf",
              currency: "USD",
              raw_text: "Original transcript",
            },
          ],
          message: "Extracted PDF",
        });
      throw new Error(`Unexpected URL ${url}`);
    }),
  );
  const user = userEvent.setup();
  render(<App />);
  await user.click(
    await screen.findByRole("button", { name: "Upload first claim" }),
  );
  await user.type(screen.getByLabelText("Claim title"), "PDF review");
  const input = screen.getByLabelText("Documents for one claim");
  await user.upload(
    input,
    new File(["%PDF-1.7"], "first.pdf", { type: "application/pdf" }),
  );
  await user.click(screen.getByRole("button", { name: "Extract documents" }));
  await screen.findByLabelText("Filename");
  await user.upload(
    input,
    new File(["%PDF-1.7"], "additional.pdf", { type: "application/pdf" }),
  );
  expect(
    screen.getByRole("button", { name: "Remove first.pdf" }),
  ).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Remove additional.pdf" }),
  ).toBeVisible();
  expect(screen.queryByLabelText("Filename")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Analyze claim" }));
  expect(
    screen.getByText("Upload and extract PDF documents before analyzing."),
  ).toBeVisible();
  expect(requests).not.toContain("POST /api/claims");
});

test("shows a result toast after a pending request without a processing toast", async () => {
  let completeIndex: ((response: Response) => void) | undefined;
  const pendingIndex = new Promise<Response>((resolve) => {
    completeIndex = resolve;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, options?: RequestInit) => {
      if (url === "/api/health") return reply(health);
      if (url === "/api/knowledge" && options?.method === "POST")
        return pendingIndex;
      if (isClaimsListUrl(url, options) || url === "/api/knowledge")
        return reply([]);
      throw new Error(`Unexpected URL ${url}`);
    }),
  );
  const user = userEvent.setup();
  render(<App />);
  await screen.findByText("Start with one claim");
  await user.click(screen.getByRole("button", { name: "Knowledge base" }));
  await user.upload(
    screen.getByLabelText("Reference documents"),
    new File(["%PDF-1.7"], "policy.pdf", { type: "application/pdf" }),
  );
  await user.click(screen.getByRole("button", { name: "Index references" }));
  const notifications = screen.getByRole("region", { name: "Notifications" });
  expect(notifications).toBeEmptyDOMElement();
  completeIndex?.(await reply({ total_chunks: 1 }));
  expect(await within(notifications).findByRole("status")).toHaveTextContent(
    "References indexed. 1 chunks available.",
  );
});

test("updates AI service status automatically without making a model test call", async () => {
  let currentHealth = { ...health, ai_configured: true, model: "test-model" };
  let unavailable = false;
  const requests: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, options?: RequestInit) => {
      requests.push(`${options?.method ?? "GET"} ${url}`);
      if (url === "/api/health")
        return unavailable
          ? Promise.reject(new Error("Service unreachable"))
          : reply(currentHealth);
      if (isClaimsListUrl(url, options) || url === "/api/knowledge")
        return reply([]);
      throw new Error(`Unexpected URL ${url}`);
    }),
  );
  vi.useFakeTimers();
  try {
    const { unmount } = render(<App />);
    const status = screen.getByRole("status", { name: "AI service status" });
    expect(status).toHaveTextContent("Checking AI status");
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(status).toHaveTextContent("AI configured");
    expect(status).toHaveTextContent("test-model");
    expect(
      screen.queryByRole("button", { name: "Test AI connection" }),
    ).not.toBeInTheDocument();

    unavailable = true;
    await act(async () => {
      fireEvent.focus(window);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(status).toHaveTextContent("AI unavailable");
    expect(status).not.toHaveTextContent("test-model");
    expect(
      screen.getByRole("region", { name: "Notifications" }),
    ).toBeEmptyDOMElement();

    unavailable = false;
    currentHealth = { ...currentHealth, ai_available: false };
    await act(async () => {
      fireEvent.focus(window);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(status).toHaveTextContent("AI unavailable");
    currentHealth = {
      ...currentHealth,
      ai_available: true,
      ai_configured: false,
    };
    await act(async () => {
      fireEvent.focus(window);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(status).toHaveTextContent("AI not configured");

    currentHealth = { ...currentHealth, ai_configured: true };
    await act(() => vi.advanceTimersByTimeAsync(59_999));
    expect(status).toHaveTextContent("AI not configured");
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(status).toHaveTextContent("AI configured");
    unmount();
    const count = requests.length;
    fireEvent.focus(window);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(requests).toHaveLength(count);
  } finally {
    vi.useRealTimers();
  }
  expect(requests.every((request) => request.startsWith("GET "))).toBe(true);
});

test("returns to the claim home and confirms individual and bulk deletion without deleting on cancel", async () => {
  let records = [
    claim,
    { ...claim, id: "second-claim", title: "Second review" },
  ];
  const deletions: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, options?: RequestInit) => {
      if (url === "/api/health") return reply(health);
      if (url === "/api/knowledge") return reply([]);
      if (options?.method === "DELETE") {
        deletions.push(url);
        if (url === "/api/claims") {
          expect(requestJSON(options)).toEqual({
            confirmation: "DELETE_ALL_CLAIMS",
          });
          records = [];
        } else {
          expect(requestJSON(options)).toEqual({
            confirmation: "DELETE_CLAIM",
          });
          records = records.filter(
            (record) => `/api/claims/${record.id}` !== url,
          );
        }
        return reply({ deleted_claims: 1, cleanup_failures: 0 });
      }
      if (isClaimsListUrl(url, options)) {
        const query =
          new URL(url, "http://sentinel.test").searchParams.get("search") ?? "";
        return reply(records.filter((record) => record.title.includes(query)));
      }
      if (url === `/api/claims/${claim.id}`) return reply(claim);
      throw new Error(`Unexpected URL ${url}`);
    }),
  );
  const user = userEvent.setup();
  render(<App />);
  await screen.findByRole("heading", { name: "Submitted claims" });
  const sidebar = screen.getByRole("complementary", {
    name: "Sentinel workspace navigation",
  });
  expect(
    within(sidebar).queryByLabelText("Search claims"),
  ).not.toBeInTheDocument();
  expect(within(sidebar).queryByText("Priority queue")).not.toBeInTheDocument();
  expect(
    within(sidebar).queryByRole("button", { name: "New claim" }),
  ).not.toBeInTheDocument();
  const table = within(screen.getByRole("main")).getByRole("table", {
    name: "Submitted claims",
  });
  expect(
    within(table)
      .getAllByRole("columnheader")
      .map((cell) => cell.textContent),
  ).toEqual(["Claim", "Submitted", "Priority", "Review status", "Actions"]);
  await user.click(within(table).getAllByRole("button", { name: "Delete" })[0]);
  expect(
    screen.getByRole("alertdialog", { name: "Delete this claim?" }),
  ).toHaveTextContent(claim.title);
  const confirmSingle = screen.getByRole("button", {
    name: "Confirm delete claim",
  });
  expect(confirmSingle).toBeDisabled();
  await user.click(confirmSingle);
  expect(deletions).toEqual([]);
  const singleConfirmation = screen.getByLabelText("Type DELETE to confirm");
  await user.type(singleConfirmation, "delete");
  expect(confirmSingle).toBeDisabled();
  await user.clear(singleConfirmation);
  await user.type(singleConfirmation, "DELETE");
  expect(confirmSingle).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(deletions).toEqual([]);
  expect(
    screen.queryByRole("region", { name: "Claim results" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getAllByRole("button", { name: "View results" })[0]);
  await screen.findByRole("region", { name: "Claim results" });
  await user.type(
    screen.getByLabelText("Review reasons and outcome"),
    "Draft to preserve",
  );
  await user.click(screen.getByRole("button", { name: "Back to claims" }));
  expect(
    screen.queryByRole("region", { name: "Claim results" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getAllByRole("button", { name: "View results" })[0]);
  expect(
    await screen.findByLabelText("Review reasons and outcome"),
  ).toHaveValue("Draft to preserve");
  await user.click(screen.getByRole("button", { name: "Claim review" }));
  expect(
    screen.queryByRole("region", { name: "Claim results" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getAllByRole("button", { name: "View results" })[0]);
  await screen.findByRole("region", { name: "Claim results" });
  await user.click(screen.getByRole("link", { name: "Sentinel home" }));
  expect(
    screen.queryByRole("region", { name: "Claim results" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getAllByRole("button", { name: "View results" })[0]);
  await screen.findByRole("region", { name: "Claim results" });
  await user.click(screen.getByRole("button", { name: "Delete claim" }));
  let dialog = screen.getByRole("alertdialog", { name: "Delete this claim?" });
  expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
  expect(within(dialog).getByLabelText("Type DELETE to confirm")).toHaveValue(
    "",
  );
  expect(
    within(dialog).getByRole("button", { name: "Confirm delete claim" }),
  ).toBeDisabled();
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(deletions).toEqual([]);
  expect(screen.getByLabelText("Review reasons and outcome")).toHaveValue(
    "Draft to preserve",
  );
  await user.click(screen.getByRole("button", { name: "Delete claim" }));
  await user.type(screen.getByLabelText("Type DELETE to confirm"), "DELETE");
  await user.click(
    screen.getByRole("button", { name: "Confirm delete claim" }),
  );
  await screen.findByRole("heading", {
    name: "Submitted claims",
  });
  expect(deletions).toEqual([`/api/claims/${claim.id}`]);
  expect(screen.queryByText("Unsaved note")).not.toBeInTheDocument();
  await user.type(screen.getByLabelText("Search claims"), "nonexistent");
  expect(
    await screen.findByRole("heading", {
      name: "No claims match these filters",
    }),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Clear filters" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Delete all claims" }));
  dialog = screen.getByRole("alertdialog", { name: "Delete all claims?" });
  expect(dialog).toHaveTextContent("outside the current filters");
  expect(
    within(dialog).getByRole("button", { name: "Confirm delete all" }),
  ).toBeDisabled();
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  expect(deletions).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: "Delete all claims" }));
  await user.type(screen.getByLabelText("Type DELETE to confirm"), "delete");
  expect(
    screen.getByRole("button", { name: "Confirm delete all" }),
  ).toBeDisabled();
  await user.clear(screen.getByLabelText("Type DELETE to confirm"));
  await user.type(screen.getByLabelText("Type DELETE to confirm"), "DELETE");
  await user.click(screen.getByRole("button", { name: "Confirm delete all" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Clear filters" })).toBeEnabled(),
  );
  await user.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(
    await screen.findByRole("heading", { name: "Start with one claim" }),
  ).toBeVisible();
  expect(deletions).toEqual([`/api/claims/${claim.id}`, "/api/claims"]);
});

test("retains the claim and confirmation dialog when deletion fails", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, options?: RequestInit) => {
      if (url === "/api/health") return reply(health);
      if (url === "/api/knowledge") return reply([]);
      if (isClaimsListUrl(url, options)) return reply([claim]);
      if (options?.method === "DELETE")
        return reply({ detail: "Could not delete claims." }, 500);
      return reply(claim);
    }),
  );
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "View results" }));
  await user.click(await screen.findByRole("button", { name: "Delete claim" }));
  await user.type(screen.getByLabelText("Type DELETE to confirm"), "DELETE");
  await user.click(
    screen.getByRole("button", { name: "Confirm delete claim" }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Could not delete claims.",
  );
  expect(screen.getByRole("alertdialog")).toBeVisible();
  expect(screen.getByRole("region", { name: "Claim results" })).toBeVisible();
});

test("uses numbered claim pages and validates page jumps before requesting another server page", async () => {
  const offsets: number[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, options?: RequestInit) => {
      if (url === "/api/health") return reply(health);
      if (url === "/api/knowledge") return reply([]);
      if (isClaimsListUrl(url, options)) {
        const offset = Number(
          new URL(url, "http://sentinel.test").searchParams.get("offset") ?? 0,
        );
        offsets.push(offset);
        return reply(
          Array.from({ length: Math.min(20, 201 - offset) }, (_, index) => ({
            ...claim,
            id: `claim-${offset + index}`,
            title: `Review ${offset + index + 1}`,
          })),
          200,
          { "X-Total-Count": "201" },
        );
      }
      throw new Error(`Unexpected URL ${url}`);
    }),
  );
  const user = userEvent.setup();
  render(<App />);
  await screen.findByRole("table", { name: "Submitted claims" });
  const pagination = screen.getByRole("navigation", {
    name: "Claim pagination",
  });
  expect(
    within(pagination).getByRole("button", { name: "Page 1" }),
  ).toHaveAttribute("aria-current", "page");
  await user.click(
    within(pagination).getByRole("button", { name: "Next claims" }),
  );
  expect(await screen.findByText("Review 21")).toBeVisible();
  expect(screen.queryByText("Review 1")).not.toBeInTheDocument();
  expect(
    within(pagination).getByRole("button", { name: "Page 2" }),
  ).toHaveAttribute("aria-current", "page");
  await user.click(
    within(pagination).getByRole("button", { name: "Jump to later page" }),
  );
  const input = screen.getByLabelText("Page number");
  const before = offsets.length;
  await user.type(input, "12");
  await user.click(screen.getByRole("button", { name: "Go" }));
  expect(input).toHaveAttribute("aria-invalid", "true");
  expect(offsets).toHaveLength(before);
  await user.clear(input);
  await user.type(input, "11");
  await user.click(screen.getByRole("button", { name: "Go" }));
  expect(await screen.findByText("Review 201")).toBeVisible();
  expect(
    within(pagination).getByRole("button", { name: "Next claims" }),
  ).toBeDisabled();
  expect(
    screen.getByText("201–201 of 201 claims · Page 11 of 11"),
  ).toBeVisible();
  expect(offsets).toEqual([0, 20, 200]);
});
