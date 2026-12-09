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
export const reviewSchema = z.object({
  id: z.number(),
  created_at: z.string(),
  decision: z.enum(["needs_review", "reviewed"]),
  note: z.string(),
});
export const claimSummarySchema = z.object({
  id: z.string(),
  created_at: z.string(),
  title: z.string(),
  risk_score: z.number(),
  priority: z.enum(["low", "medium", "high"]),
  ai_status: z.string(),
  findings: z.array(findingSchema),
});
export const claimSchema = claimSummarySchema.extend({
  documents: documentsSchema,
  warnings: z.array(z.string()),
  references: z.array(referenceSchema),
  analysis_mode: z.string(),
  model: optionalText,
  disclaimer: z.string(),
  reviews: z.array(reviewSchema).default([]),
});
export const healthSchema = z.object({
  status: z.string(),
  ai_available: z.boolean(),
  ai_configured: z.boolean(),
  model: optionalText,
  demo_mode: z.boolean(),
  reference_chunks: z.number(),
});
export const knowledgeSchema = z.array(
  z.object({ filename: z.string(), pages: z.number(), chunks: z.number() }),
);
export const chatSchema = z.object({
  answer: z.string(),
  citations: z.array(evidenceSchema),
  references: z.array(referenceSchema),
});
export const datasetSchema = z.object({
  manifest: z.object({
    source: z.string().optional(),
    counts: z.object({
      prepared_cases: z.number(),
      selected_encounters: z.number().optional(),
      selected_claims: z.number().optional(),
    }),
  }),
  cases: z.array(z.object({ id: z.string(), title: z.string() })),
});
export const datasetCaseSchema = z.object({
  title: z.string(),
  documents: documentsSchema,
  benchmark: z.object({ variant: z.string() }),
});
export const extractionSchema = z.object({
  documents: documentsSchema,
  message: z.string(),
});
export const indexSchema = z.object({ total_chunks: z.number() });
export const connectionSchema = z.object({
  message: z.string(),
  model: z.string(),
});
export type ClaimDocument = z.infer<typeof documentSchema>;
export type Claim = z.infer<typeof claimSchema>;
export type ClaimSummary = z.infer<typeof claimSummarySchema>;
export type Health = z.infer<typeof healthSchema>;
export type Knowledge = z.infer<typeof knowledgeSchema>;
export type Chat = z.infer<typeof chatSchema>;
export type Dataset = z.infer<typeof datasetSchema>;
export type Evidence = z.infer<typeof evidenceSchema>;
export type Reference = z.infer<typeof referenceSchema>;

export async function api<T>(
  path: string,
  schema: z.ZodType<T>,
  options?: RequestInit,
): Promise<T> {
  const response = await fetch(path, options);
  const data: unknown = await response.json();
  if (!response.ok) {
    const error = z.object({ detail: z.unknown() }).safeParse(data);
    const detail = error.success
      ? error.data.detail
      : "Request failed. Please try again.";
    throw new Error(
      typeof detail === "string" ? detail : JSON.stringify(detail),
    );
  }
  return schema.parse(data);
}
export function post(data: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  };
}
export function fileForm(files: FileList | null): FormData {
  if (!files?.length) throw new Error("Select documents first.");
  if (files.length > 10) throw new Error("Select at most 10 files.");
  const body = new FormData();
  for (const file of files) {
    if (file.size > 10 * 1024 * 1024)
      throw new Error("Each file must be at most 10 MB.");
    body.append("files", file);
  }
  return body;
}
