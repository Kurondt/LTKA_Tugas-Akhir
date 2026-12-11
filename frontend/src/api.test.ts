import { afterEach, expect, test, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import {
  ApiError,
  api,
  buildClaimsUrl,
  claimFileUrl,
  claimSchema,
  deleteKnowledge,
  documentsSchema,
  extractionSchema,
  fetchKnowledgeDocument,
  fetchMe,
  fileForm,
  listClaims,
  login,
  logout,
  post,
} from "./api";

afterEach(() => vi.unstubAllGlobals());

test("parses response defaults and preserves source text and currency", async () => {
  const source = "<script>synthetic source</script>";
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify([
            { filename: "claim.txt", currency: "USD", raw_text: source },
          ]),
        ),
      ),
    ),
  );
  const docs = await api(
    "/api/extract",
    documentsSchema,
    post({ title: "Synthetic claim" }),
  );
  expect(docs[0]).toMatchObject({
    currency: "USD",
    document_type: "other",
    item_amounts: [],
    raw_text: source,
  });
});

test.each([
  { detail: "AI worker unavailable.", expected: "AI worker unavailable." },
  {
    detail: [{ loc: ["body", "documents"], msg: "Invalid document" }],
    expected: "Invalid document",
  },
])(
  "preserves API errors without returning a successful result: $expected",
  async ({ detail, expected }) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify({ detail }), { status: 422 }),
        ),
      ),
    );
    await expect(api("/api/claims", documentsSchema)).rejects.toThrow(expected);
  },
);

test("surfaces HTTP status on ApiError including non-JSON error bodies", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve(new Response("Unauthorized", { status: 401 }))),
  );
  await expect(fetchMe()).rejects.toMatchObject({
    name: "ApiError",
    status: 401,
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ detail: "Invalid credentials." }), {
          status: 401,
        }),
      ),
    ),
  );
  try {
    await login("verifier1", "wrong");
    throw new Error("Expected login to reject");
  } catch (err) {
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(401);
    expect((err as ApiError).message).toBe("Invalid credentials.");
  }
});

test("rejects unsupported or malformed document response shapes", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify([{ filename: "claim.txt", total_amount: -1 }]),
        ),
      ),
    ),
  );
  await expect(api("/api/extract", documentsSchema)).rejects.toThrow();
});

test("builds triage query URLs and reads X-Total-Count header", async () => {
  expect(buildClaimsUrl()).toBe("/api/claims");
  expect(
    buildClaimsUrl({
      sort: "priority_desc",
      priority: "high",
      review_status: "acknowledged_resubmission",
      search: "  RS Harapan  ",
      limit: 20,
      offset: 40,
    }),
  ).toBe(
    "/api/claims?sort=priority_desc&priority=high&review_status=acknowledged_resubmission&search=RS+Harapan&limit=20&offset=40",
  );

  const summary = {
    id: "clm-1",
    created_at: "2026-12-11T09:00:00Z",
    title: "RS Harapan",
    risk_score: 75,
    priority: "high",
    ai_status: "completed",
    findings: [],
    latest_review: {
      id: 7,
      created_at: "2026-12-11T09:05:00Z",
      decision: "acknowledged_resubmission",
      note: "Verified resubmission.",
      related_claim_id: "clm-0",
      reviewer_name: "Dr. Sari",
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify([summary]), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "X-Total-Count": "42",
          },
        }),
      ),
    ),
  );
  const result = await listClaims({ sort: "score_desc", limit: 20, offset: 0 });
  expect(result.totalCount).toBe(42);
  expect(result.items[0]?.latest_review?.decision).toBe(
    "acknowledged_resubmission",
  );
  expect(result.items[0]?.latest_review?.reviewer_name).toBe("Dr. Sari");
});

test("parses auth, deleteKnowledge, upload_id extraction, and claim file URLs", async () => {
  const calls: Array<{ url: string; method?: string }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, options?: RequestInit) => {
      calls.push({ url, method: options?.method });
      if (url === "/api/auth/login") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              user: {
                id: "u1",
                username: "admin1",
                name: "Admin",
                role: "admin",
              },
            }),
          ),
        );
      }
      if (url === "/api/auth/logout") {
        return Promise.resolve(new Response(JSON.stringify({ status: "ok" })));
      }
      if (url.startsWith("/api/knowledge/") && options?.method === "DELETE") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              filename: "policy v1.pdf",
              deleted_chunks: 4,
              total_chunks: 10,
            }),
          ),
        );
      }
      if (url.startsWith("/api/knowledge/")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              filename: "policy v1.pdf",
              pages: 2,
              chunks: [
                {
                  id: "chunk-1",
                  filename: "policy v1.pdf",
                  page: 1,
                  text: "Coverage criteria page 1",
                },
              ],
            }),
          ),
        );
      }
      throw new Error(`Unexpected URL ${url}`);
    }),
  );

  const loginRes = await login("admin1", "password123");
  expect(loginRes.user.role).toBe("admin");
  const logoutRes = await logout();
  expect(logoutRes.status).toBe("ok");
  const docRes = await fetchKnowledgeDocument("policy v1.pdf");
  expect(docRes.filename).toBe("policy v1.pdf");
  expect(docRes.chunks).toHaveLength(1);
  expect(calls[2]).toEqual({
    url: "/api/knowledge/policy%20v1.pdf",
    method: undefined,
  });
  const delRes = await deleteKnowledge("policy v1.pdf");
  expect(delRes.deleted_chunks).toBe(4);
  expect(calls[3]).toEqual({
    url: "/api/knowledge/policy%20v1.pdf",
    method: "DELETE",
  });
  expect(claimFileUrl("c 1", "f/2")).toBe("/api/claims/c%201/files/f%2F2");

  const extracted = extractionSchema.parse({
    documents: [{ filename: "scan.png" }],
    message: "Review fields.",
    upload_id: "up-123",
    files: [
      {
        id: "file-1",
        upload_id: "up-123",
        filename: "scan.png",
        content_type: "image/png",
        size_bytes: 1200,
        sha256: "abc",
        created_at: "2026-12-11T09:00:00Z",
      },
    ],
  });
  expect(extracted.upload_id).toBe("up-123");
  expect(extracted.files?.[0]?.id).toBe("file-1");

  const parsedClaim = claimSchema.parse({
    id: "c1",
    created_at: "2026-12-11T09:00:00Z",
    title: "Test",
    risk_score: 0,
    priority: "low",
    ai_status: "completed",
    findings: [],
    documents: [{ filename: "scan.png" }],
    warnings: [],
    references: [],
    analysis_mode: "ai",
    disclaimer: "Heuristic priority.",
    reviews: [],
    files: extracted.files,
  });
  expect(parsedClaim.files).toHaveLength(1);
});

test("validates upload limits before sending files", async () => {
  expect(() => fileForm(null)).toThrow("Select documents first.");
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  const user = userEvent.setup();
  const file = new File(["synthetic source"], "claim.txt", {
    type: "text/plain",
  });
  await user.upload(input, file);
  expect(fileForm(input.files).getAll("files")).toEqual([file]);
  await user.upload(
    input,
    Array.from({ length: 11 }, (_, i) => new File(["synthetic"], `${i}.txt`)),
  );
  expect(() => fileForm(input.files)).toThrow("Select at most 10 files.");
  await user.upload(
    input,
    new File([new Uint8Array(10 * 1024 * 1024 + 1)], "large.txt"),
  );
  expect(() => fileForm(input.files)).toThrow(
    "Each file must be at most 10 MB.",
  );
});
