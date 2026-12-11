import type { ClaimDocument, ClaimFile } from "../api";

interface DocumentComparisonProps {
  documents: ClaimDocument[];
  files?: ClaimFile[];
  onPreviewFile?: (file: ClaimFile) => void;
}

const DOC_TYPE_LABELS: Record<ClaimDocument["document_type"], string> = {
  claim_form: "Claim form",
  receipt: "Receipt",
  medical_summary: "Medical summary",
  other: "Other",
};

interface ComparisonRow {
  label: string;
  values: string[];
  mismatch: boolean;
}

const EMPTY_CELL = "-";

function normalizeText(value: string | null | undefined): string {
  return (value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

function formatTotal(doc: ClaimDocument): string {
  if (typeof doc.total_amount !== "number") return EMPTY_CELL;
  return `${doc.currency} ${doc.total_amount.toLocaleString("en-US")}`;
}

function formatLineItemSum(doc: ClaimDocument): string {
  if (!doc.item_amounts.length) return EMPTY_CELL;
  const sum = doc.item_amounts.reduce((acc, n) => acc + n, 0);
  return `${doc.currency} ${sum.toLocaleString("en-US")}`;
}

function hasTextMismatch(values: Array<string | null | undefined>): boolean {
  const nonEmpty = values.map(normalizeText).filter(Boolean);
  return new Set(nonEmpty).size > 1;
}

function hasAmountMismatch(documents: ClaimDocument[]): boolean {
  const stated = documents
    .filter((d) => typeof d.total_amount === "number")
    .map((d) => `${d.currency}:${d.total_amount}`);
  if (new Set(stated).size > 1) return true;
  return documents.some((d) => {
    if (!d.item_amounts.length || typeof d.total_amount !== "number")
      return false;
    const sum = d.item_amounts.reduce((acc, n) => acc + n, 0);
    return Math.abs(sum - d.total_amount) > 0.01;
  });
}

function buildRows(documents: ClaimDocument[]): ComparisonRow[] {
  const candidates: ComparisonRow[] = [
    {
      label: "Patient",
      values: documents.map((d) => d.patient_name?.trim() || EMPTY_CELL),
      mismatch: hasTextMismatch(documents.map((d) => d.patient_name)),
    },
    {
      label: "Participant ID",
      values: documents.map((d) => d.participant_id?.trim() || EMPTY_CELL),
      mismatch: hasTextMismatch(documents.map((d) => d.participant_id)),
    },
    {
      label: "Provider",
      values: documents.map((d) => d.provider?.trim() || EMPTY_CELL),
      mismatch: hasTextMismatch(documents.map((d) => d.provider)),
    },
    {
      label: "Invoice #",
      values: documents.map((d) => d.invoice_number?.trim() || EMPTY_CELL),
      mismatch: hasTextMismatch(documents.map((d) => d.invoice_number)),
    },
    {
      label: "Service date",
      values: documents.map((d) => d.service_date?.trim() || EMPTY_CELL),
      mismatch: hasTextMismatch(documents.map((d) => d.service_date)),
    },
    {
      label: "Registration date",
      values: documents.map((d) => d.registration_date?.trim() || EMPTY_CELL),
      mismatch: hasTextMismatch(documents.map((d) => d.registration_date)),
    },
    {
      label: "Declared total",
      values: documents.map(formatTotal),
      mismatch: hasAmountMismatch(documents),
    },
    {
      label: "Line-item sum",
      values: documents.map(formatLineItemSum),
      mismatch: documents.some((d) => {
        if (!d.item_amounts.length || typeof d.total_amount !== "number")
          return false;
        const sum = d.item_amounts.reduce((acc, n) => acc + n, 0);
        return Math.abs(sum - d.total_amount) > 0.01;
      }),
    },
    {
      label: "Diagnosis",
      values: documents.map((d) => d.diagnosis?.trim() || EMPTY_CELL),
      mismatch: hasTextMismatch(documents.map((d) => d.diagnosis)),
    },
    {
      label: "Procedure",
      values: documents.map((d) => d.procedure?.trim() || EMPTY_CELL),
      mismatch: hasTextMismatch(documents.map((d) => d.procedure)),
    },
  ];
  return candidates.filter((row) => row.values.some((v) => v !== EMPTY_CELL));
}

export function DocumentComparison({
  documents,
  files = [],
  onPreviewFile,
}: DocumentComparisonProps) {
  const rows = buildRows(documents);
  if (rows.length === 0) return null;

  const mismatchCount = rows.filter((r) => r.mismatch).length;
  const isSingle = documents.length === 1;
  const fileByName = new Map(files.map((f) => [f.filename, f]));

  return (
    <section
      className="sheet"
      aria-label={
        isSingle ? "Extracted claim summary" : "Cross-document comparison"
      }
    >
      <div className="sheet-header">
        <h2>
          {isSingle ? "Extracted claim fields" : "Cross-document comparison"}
        </h2>
        {!isSingle && mismatchCount > 0 && (
          <span className="mismatch-badge">
            <svg
              className="step-icon"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              aria-hidden="true"
            >
              <path d="M8 2.2 14 13H2L8 2.2Z" strokeLinejoin="round" />
              <path d="M8 6.2v3.2M8 11.4h.01" strokeLinecap="round" />
            </svg>
            <span>
              {mismatchCount === 1
                ? "1 field mismatch"
                : `${mismatchCount} field mismatches`}
            </span>
          </span>
        )}
      </div>

      <div className="comparison-wrap">
        <table className="comparison-table">
          <thead>
            <tr>
              <th scope="col">Field</th>
              {documents.map((doc, i) => {
                const attached = fileByName.get(doc.filename);
                return (
                  <th scope="col" key={`${doc.filename}-${i}`}>
                    <span className="col-doc-type">
                      {DOC_TYPE_LABELS[doc.document_type]}
                    </span>
                    <span className="col-doc-file">{doc.filename}</span>
                    {attached && onPreviewFile && (
                      <button
                        type="button"
                        className="link-button compact-link"
                        onClick={() => onPreviewFile(attached)}
                      >
                        View original
                      </button>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={row.label}
                className={row.mismatch ? "mismatch-row" : undefined}
              >
                <th scope="row">
                  <span>{row.label}</span>
                  {row.mismatch && (
                    <span className="row-mismatch-tag">Mismatch</span>
                  )}
                </th>
                {row.values.map((val, i) => (
                  <td
                    key={i}
                    className={val === EMPTY_CELL ? "empty-cell" : undefined}
                  >
                    {val}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
