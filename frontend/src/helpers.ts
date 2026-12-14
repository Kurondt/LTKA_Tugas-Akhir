import type { ReviewDecision } from "./api";

export const MAX_FILES = 10;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const CLAIM_EXTENSIONS = [".pdf"];
export const REF_EXTENSIONS = [".pdf"];

export function formatDate(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(parsed);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function appendSelectedFiles(
  current: File[],
  incoming: FileList | File[] | null,
): File[] {
  const names = new Set(current.map((file) => file.name));
  const additions = Array.from(incoming ?? []).filter((file) => {
    if (names.has(file.name)) return false;
    names.add(file.name);
    return true;
  });
  return additions.length ? [...current, ...additions] : current;
}

export function validateFileList(
  files: FileList | File[] | null,
  allowedExtensions: string[],
): string | null {
  const list = files ? Array.from(files) : [];
  if (list.length === 0) {
    return "Select at least one file before uploading.";
  }
  if (list.length > MAX_FILES) {
    return `You selected ${list.length} files. Upload up to ${MAX_FILES} files per batch.`;
  }
  for (const file of list) {
    const lower = file.name.toLowerCase();
    const okExt = allowedExtensions.some((ext) => lower.endsWith(ext));
    if (!okExt) {
      return `"${file.name}" is not a supported format (${allowedExtensions.join(", ")}).`;
    }
    if (file.size > MAX_FILE_BYTES) {
      return `"${file.name}" exceeds the 10 MB per-file limit.`;
    }
  }
  return null;
}

export function reviewDecisionLabel(decision: ReviewDecision): string {
  if (decision === "reviewed") return "Review completed";
  if (decision === "acknowledged_resubmission") {
    return "Acknowledged resubmission";
  }
  return "Further review needed";
}

export function reviewStatusBadgeText(
  decision: ReviewDecision | null | undefined,
): string {
  if (decision === "reviewed") return "Reviewed";
  if (decision === "acknowledged_resubmission") return "Resubmission";
  if (decision === "needs_review") return "Needs review";
  return "Unreviewed";
}
