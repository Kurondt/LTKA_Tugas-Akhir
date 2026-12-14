import { z } from "zod";

const optionalText = z.string().nullable().optional();

export const documentSchema = z
  .object({
    filename: z.string().min(1).max(200),
    document_type: z
      .enum(["claim_form", "receipt", "medical_summary", "other"])
      .default("other"),
    patient_name: optionalText,
    participant_id: optionalText,
    invoice_number: optionalText,
    provider: optionalText,
    service_date: optionalText,
    registration_date: optionalText,
    diagnosis: optionalText,
    procedure: optionalText,
    total_amount: z.number().nonnegative().nullable().optional(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .default("IDR"),
    item_amounts: z.array(z.number().nonnegative()).default([]),
    raw_text: z.string().default(""),
  })
  .strict();

export const documentsSchema = z.array(documentSchema).min(1).max(10);

const evidenceSchema = z.object({ source: z.string(), quote: z.string() });

const referenceSchema = z.object({
  id: z.string(),
  filename: z.string(),
  page: z.number(),
  text: z.string(),
});

const findingSchema = z.object({
  code: z.string(),
  category: z.string(),
  severity: z.enum(["low", "medium", "high"]),
  title: z.string(),
  explanation: z.string(),
  evidence: z.array(evidenceSchema),
  origin: z.enum(["rule", "model"]),
});

export const reviewDecisionSchema = z.enum([
  "needs_review",
  "reviewed",
  "acknowledged_resubmission",
]);

export const reviewSummarySchema = z.object({
  id: z.number(),
  created_at: z.string(),
  decision: reviewDecisionSchema,
  note: z.string(),
  related_claim_id: optionalText,
  reviewer_name: optionalText,
});

export const reviewSchema = reviewSummarySchema.extend({
  claim_id: optionalText,
  reviewer_id: optionalText,
});

export const claimFileSchema = z.object({
  id: z.string(),
  upload_id: optionalText,
  claim_id: optionalText,
  filename: z.string(),
  content_type: z.string(),
  size_bytes: z.number(),
  sha256: z.string(),
  created_at: z.string(),
});

export const claimSummarySchema = z.object({
  id: z.string(),
  created_at: z.string(),
  title: z.string(),
  risk_score: z.number(),
  priority: z.enum(["low", "medium", "high"]),
  ai_status: z.string(),
  findings: z.array(findingSchema),
  latest_review: reviewSummarySchema.nullable().optional(),
});

export const claimSchema = claimSummarySchema.extend({
  verification: z
    .record(
      z.enum(["identity", "dates", "duplicate", "total", "clinical"]),
      z.enum(["flagged", "no_flags", "insufficient_evidence"]),
    )
    .nullable()
    .optional(),
  clinical_review: z
    .object({
      status: z.enum([
        "findings_supported",
        "no_supported_findings",
        "insufficient_evidence",
        "not_run",
      ]),
      assessments: z.array(
        z.object({
          source: z.string(),
          status: z.enum([
            "findings_supported",
            "no_supported_findings",
            "insufficient_evidence",
          ]),
          reason: z.string(),
          reference_ids: z.array(z.string()),
        }),
      ),
    })
    .nullable()
    .optional(),
  documents: documentsSchema,
  warnings: z.array(z.string()),
  references: z.array(referenceSchema),
  analysis_mode: z.string(),
  model: optionalText,
  disclaimer: z.string(),
  reviews: z.array(reviewSchema).default([]),
  files: z.array(claimFileSchema).default([]),
});

export const healthSchema = z.object({
  status: z.string(),
  ai_available: z.boolean(),
  ai_configured: z.boolean(),
  model: optionalText,
  vision_enabled: z.boolean().default(false),
  demo_mode: z.boolean(),
  reference_chunks: z.number(),
  auth_enabled: z.boolean().default(false),
});

export const userSchema = z.object({
  id: z.string(),
  username: z.string(),
  name: z.string(),
  role: z.enum(["verifier", "admin"]),
});

export const authMeSchema = z.object({
  auth_enabled: z.boolean(),
  user: userSchema.nullable(),
});

export const loginResponseSchema = z.object({
  user: userSchema,
});

export const logoutResponseSchema = z.object({
  status: z.string(),
});

export const knowledgeSchema = z.array(
  z.object({ filename: z.string(), pages: z.number(), chunks: z.number() }),
);

export const knowledgeDocumentSchema = z.object({
  filename: z.string(),
  pages: z.number(),
  chunks: z.array(referenceSchema),
  file: z
    .object({
      id: z.string(),
      filename: z.string(),
      size_bytes: z.number(),
      sha256: z.string(),
    })
    .nullable()
    .optional(),
});

export const deleteKnowledgeSchema = z.object({
  filename: z.string(),
  deleted_chunks: z.number(),
  total_chunks: z.number(),
});

const deleteAllKnowledgeSchema = z.object({
  deleted_files: z.number().int().nonnegative(),
  deleted_chunks: z.number().int().nonnegative(),
  cleanup_failures: z.number().int().nonnegative(),
});

export function deleteAllKnowledge() {
  return api("/api/knowledge", deleteAllKnowledgeSchema, {
    ...post({ confirmation: "DELETE_ALL_REFERENCES" }),
    method: "DELETE",
  });
}

export const extractionSchema = z.object({
  documents: documentsSchema,
  message: z.string(),
  mode: optionalText,
  upload_id: optionalText,
  files: z.array(claimFileSchema).optional(),
});

export const indexSchema = z.object({ total_chunks: z.number() });

export type ClaimDocument = z.infer<typeof documentSchema>;
export type Claim = z.infer<typeof claimSchema>;
export type ClaimSummary = z.infer<typeof claimSummarySchema>;
export type ClaimFile = z.infer<typeof claimFileSchema>;
export type Review = z.infer<typeof reviewSchema>;
export type ReviewSummary = z.infer<typeof reviewSummarySchema>;
export type ReviewDecision = z.infer<typeof reviewDecisionSchema>;
export type Health = z.infer<typeof healthSchema>;
export type User = z.infer<typeof userSchema>;
export type Knowledge = z.infer<typeof knowledgeSchema>;
export type KnowledgeDocument = z.infer<typeof knowledgeDocumentSchema>;
export type Evidence = z.infer<typeof evidenceSchema>;
export type Reference = z.infer<typeof referenceSchema>;

export type ClaimSort = "score_desc" | "priority_desc" | "created_desc";
export type PriorityFilter = "" | "high" | "medium" | "low";
export type ReviewStatusFilter =
  "" | "unreviewed" | "needs_review" | "reviewed" | "acknowledged_resubmission";

export interface ClaimsQuery {
  sort?: ClaimSort;
  priority?: PriorityFilter;
  review_status?: ReviewStatusFilter;
  search?: string;
  limit?: number;
  offset?: number;
}

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function parseApiResponse<T>(
  path: string,
  schema: z.ZodType<T>,
  options?: RequestInit,
): Promise<{ data: T; headers: Headers }> {
  const response = await fetch(path, {
    credentials: "same-origin",
    ...options,
  });
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    if (!response.ok) {
      throw new ApiError("Request failed. Please try again.", response.status);
    }
    throw new Error("Could not parse server response.");
  }
  if (!response.ok) {
    const error = z.object({ detail: z.unknown() }).safeParse(data);
    const detail = error.success
      ? error.data.detail
      : "Request failed. Please try again.";
    throw new ApiError(
      typeof detail === "string" ? detail : JSON.stringify(detail),
      response.status,
    );
  }
  return { data: schema.parse(data), headers: response.headers };
}

export async function api<T>(
  path: string,
  schema: z.ZodType<T>,
  options?: RequestInit,
): Promise<T> {
  const { data } = await parseApiResponse(path, schema, options);
  return data;
}

export function buildClaimsUrl(query: ClaimsQuery = {}): string {
  const params = new URLSearchParams();
  if (query.sort) params.set("sort", query.sort);
  if (query.priority) params.set("priority", query.priority);
  if (query.review_status) params.set("review_status", query.review_status);
  const trimmedSearch = query.search?.trim();
  if (trimmedSearch) params.set("search", trimmedSearch);
  if (typeof query.limit === "number") params.set("limit", String(query.limit));
  if (typeof query.offset === "number" && query.offset > 0) {
    params.set("offset", String(query.offset));
  }
  const qs = params.toString();
  return qs ? `/api/claims?${qs}` : "/api/claims";
}

export async function listClaims(
  query: ClaimsQuery = {},
): Promise<{ items: ClaimSummary[]; totalCount: number }> {
  const { data, headers } = await parseApiResponse(
    buildClaimsUrl(query),
    z.array(claimSummarySchema),
  );
  const rawTotal = headers.get("X-Total-Count");
  const parsedTotal = rawTotal !== null ? Number(rawTotal) : NaN;
  const totalCount =
    Number.isFinite(parsedTotal) && parsedTotal >= 0
      ? parsedTotal
      : data.length;
  return { items: data, totalCount };
}

export function fetchMe() {
  return api("/api/auth/me", authMeSchema);
}

export function login(username: string, password: string) {
  return api(
    "/api/auth/login",
    loginResponseSchema,
    post({ username, password }),
  );
}

export function logout() {
  return api("/api/auth/logout", logoutResponseSchema, { method: "POST" });
}

export function fetchKnowledgeDocument(filename: string) {
  return api(
    `/api/knowledge/${encodeURIComponent(filename)}`,
    knowledgeDocumentSchema,
  );
}

export function knowledgeFileUrl(fileId: string): string {
  return `/api/knowledge/files/${encodeURIComponent(fileId)}`;
}

export function deleteKnowledge(filename: string) {
  return api(
    `/api/knowledge/${encodeURIComponent(filename)}`,
    deleteKnowledgeSchema,
    { method: "DELETE" },
  );
}

export function claimFileUrl(claimId: string, fileRef: string): string {
  return `/api/claims/${encodeURIComponent(claimId)}/files/${encodeURIComponent(fileRef)}`;
}

export function deleteClaims(claimId?: string) {
  return api(
    claimId ? `/api/claims/${encodeURIComponent(claimId)}` : "/api/claims",
    z.object({ deleted_claims: z.number(), cleanup_failures: z.number() }),
    {
      ...post({ confirmation: claimId ? "DELETE_CLAIM" : "DELETE_ALL_CLAIMS" }),
      method: "DELETE",
    },
  );
}

export function post(data: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  };
}

export function fileForm(files: FileList | File[] | null): FormData {
  const list = files ? Array.from(files) : [];
  if (!list.length) throw new Error("Select documents first.");
  if (list.length > 10) throw new Error("Select at most 10 files.");
  const body = new FormData();
  for (const file of list) {
    if (file.size > 10 * 1024 * 1024)
      throw new Error("Each file must be at most 10 MB.");
    body.append("files", file);
  }
  return body;
}
