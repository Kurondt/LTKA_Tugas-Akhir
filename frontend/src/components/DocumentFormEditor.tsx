import { useState } from "react";
import type { ClaimDocument } from "../api";

interface DocumentFormEditorProps {
  documents: ClaimDocument[];
  documentJSON: string;
  previewFilesByName?: Record<string, File>;
  onPreviewFile?: (file: File) => void;
  onDocumentsChange: (docs: ClaimDocument[]) => void;
  onJsonChange: (raw: string) => void;
}

const DOC_TYPE_LABELS: Record<ClaimDocument["document_type"], string> = {
  claim_form: "Claim form",
  receipt: "Receipt",
  medical_summary: "Medical summary",
  other: "Other",
};

function createBlankDocument(index: number): ClaimDocument {
  return {
    filename: `document-${index + 1}.pdf`,
    document_type:
      index === 0
        ? "claim_form"
        : index === 1
          ? "receipt"
          : index === 2
            ? "medical_summary"
            : "other",
    patient_name: "",
    participant_id: "",
    invoice_number: "",
    provider: "",
    service_date: "",
    registration_date: "",
    diagnosis: "",
    procedure: "",
    total_amount: null,
    currency: "IDR",
    item_amounts: [],
    raw_text: "",
  };
}

function formatAmount(value: number, currency: string): string {
  return `${currency} ${value.toLocaleString("en-US")}`;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const CORE_TYPES: Array<{
  type: ClaimDocument["document_type"];
  label: string;
}> = [
  { type: "claim_form", label: "Claim form" },
  { type: "receipt", label: "Receipt" },
  { type: "medical_summary", label: "Medical summary" },
];

export function DocumentFormEditor({
  documents,
  documentJSON,
  previewFilesByName,
  onPreviewFile,
  onDocumentsChange,
  onJsonChange,
}: DocumentFormEditorProps) {
  const [activeIndex, setActiveIndex] = useState(0);
  const safeIndex =
    documents.length === 0 ? 0 : Math.min(activeIndex, documents.length - 1);
  const current = documents[safeIndex];
  const matchedFile =
    current && previewFilesByName
      ? previewFilesByName[current.filename]
      : undefined;

  function updateCurrent(patch: Partial<ClaimDocument>) {
    if (!current) return;
    const next = documents.map((doc, i) =>
      i === safeIndex ? { ...doc, ...patch } : doc,
    );
    onDocumentsChange(next);
  }

  function addDocument() {
    if (documents.length >= 10) return;
    const next = [...documents, createBlankDocument(documents.length)];
    onDocumentsChange(next);
    setActiveIndex(next.length - 1);
  }

  function removeDocument(index: number) {
    if (documents.length <= 1) return;
    const next = documents.filter((_, i) => i !== index);
    onDocumentsChange(next);
    setActiveIndex(Math.max(0, Math.min(safeIndex, next.length - 1)));
  }

  function updateLineItem(itemIndex: number, raw: string) {
    if (!current) return;
    const parsed = raw.trim() === "" ? 0 : Number(raw);
    const value = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
    const nextItems = current.item_amounts.map((amt, i) =>
      i === itemIndex ? value : amt,
    );
    updateCurrent({ item_amounts: nextItems });
  }

  function addLineItem() {
    if (!current) return;
    updateCurrent({ item_amounts: [...current.item_amounts, 0] });
  }

  function removeLineItem(itemIndex: number) {
    if (!current) return;
    updateCurrent({
      item_amounts: current.item_amounts.filter((_, i) => i !== itemIndex),
    });
  }

  const lineItemSum = current
    ? current.item_amounts.reduce((acc, n) => acc + n, 0)
    : 0;
  const hasLineItemVariance =
    current !== undefined &&
    current.item_amounts.length > 0 &&
    typeof current.total_amount === "number" &&
    Math.abs(lineItemSum - current.total_amount) > 0.01;

  const hasDateOrderWarning =
    current !== undefined &&
    Boolean(current.service_date) &&
    Boolean(current.registration_date) &&
    ISO_DATE_RE.test(current.service_date ?? "") &&
    ISO_DATE_RE.test(current.registration_date ?? "") &&
    (current.service_date ?? "") < (current.registration_date ?? "");

  const presentTypes = new Set(documents.map((d) => d.document_type));

  return (
    <div className="doc-editor">
      <div className="doc-editor-bar">
        <div
          className="doc-tabs"
          role="tablist"
          aria-label="Claim bundle documents"
        >
          {documents.map((doc, i) => (
            <div
              className={`doc-tab-wrap ${i === safeIndex ? "active" : ""}`}
              key={`${doc.filename}-${i}`}
            >
              <button
                type="button"
                role="tab"
                aria-selected={i === safeIndex}
                className="doc-tab"
                onClick={() => setActiveIndex(i)}
              >
                <span className="doc-tab-name">{doc.filename}</span>
                <span className="doc-tab-type">
                  {DOC_TYPE_LABELS[doc.document_type]}
                </span>
              </button>
              {documents.length > 1 && (
                <button
                  type="button"
                  className="doc-tab-remove"
                  aria-label={`Remove ${doc.filename}`}
                  onClick={() => removeDocument(i)}
                >
                  <svg
                    className="completeness-icon"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    aria-hidden="true"
                  >
                    <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
                  </svg>
                </button>
              )}
            </div>
          ))}
        </div>
        {documents.length < 10 && (
          <button
            type="button"
            className="button secondary compact"
            onClick={addDocument}
          >
            + Add document
          </button>
        )}
      </div>

      {documents.length > 0 && (
        <div
          className="bundle-completeness"
          aria-label="Document bundle completeness"
        >
          {CORE_TYPES.map((item) => {
            const present = presentTypes.has(item.type);
            return (
              <span
                key={item.type}
                className={`completeness-chip ${present ? "present" : "missing"}`}
              >
                {present ? (
                  <svg
                    className="completeness-icon"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    aria-hidden="true"
                  >
                    <path
                      d="M3.2 8.4 6.5 11.7 12.8 4.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                ) : (
                  <svg
                    className="completeness-icon"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    aria-hidden="true"
                  >
                    <circle cx="8" cy="8" r="5" />
                  </svg>
                )}
                <span>{item.label}</span>
              </span>
            );
          })}
        </div>
      )}

      {current ? (
        <div
          className="doc-form-panel"
          role="tabpanel"
          aria-label={`Fields for ${current.filename}`}
        >
          {matchedFile && onPreviewFile && (
            <div className="doc-form-head">
              <span className="doc-form-file-label">
                Uploaded file: <strong>{matchedFile.name}</strong>
              </span>
              <button
                type="button"
                className="button secondary compact"
                onClick={() => onPreviewFile(matchedFile)}
              >
                Preview uploaded file
              </button>
            </div>
          )}
          {hasDateOrderWarning && (
            <div className="inline-warning" role="status">
              Service date ({current.service_date}) precedes registration date (
              {current.registration_date}).
            </div>
          )}
          <div className="doc-form-grid">
            <div className="field">
              <label htmlFor="doc-filename">Filename</label>
              <input
                id="doc-filename"
                maxLength={200}
                value={current.filename}
                onChange={(e) => updateCurrent({ filename: e.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor="doc-type">Document type</label>
              <select
                id="doc-type"
                value={current.document_type}
                onChange={(e) =>
                  updateCurrent({
                    document_type: e.target
                      .value as ClaimDocument["document_type"],
                  })
                }
              >
                <option value="claim_form">Claim form</option>
                <option value="receipt">Receipt / itemized bill</option>
                <option value="medical_summary">Medical summary</option>
                <option value="other">Other</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="doc-patient">Patient name</label>
              <input
                id="doc-patient"
                value={current.patient_name ?? ""}
                onChange={(e) =>
                  updateCurrent({
                    patient_name: e.target.value || null,
                  })
                }
              />
            </div>
            <div className="field">
              <label htmlFor="doc-participant">Participant ID</label>
              <input
                id="doc-participant"
                value={current.participant_id ?? ""}
                onChange={(e) =>
                  updateCurrent({
                    participant_id: e.target.value || null,
                  })
                }
              />
            </div>
            <div className="field">
              <label htmlFor="doc-provider">Provider</label>
              <input
                id="doc-provider"
                value={current.provider ?? ""}
                onChange={(e) =>
                  updateCurrent({
                    provider: e.target.value || null,
                  })
                }
              />
            </div>
            <div className="field">
              <label htmlFor="doc-invoice">Invoice number</label>
              <input
                id="doc-invoice"
                value={current.invoice_number ?? ""}
                onChange={(e) =>
                  updateCurrent({
                    invoice_number: e.target.value || null,
                  })
                }
              />
            </div>
            <div className="field">
              <label htmlFor="doc-service-date">Service date</label>
              <input
                id="doc-service-date"
                placeholder="YYYY-MM-DD"
                value={current.service_date ?? ""}
                onChange={(e) =>
                  updateCurrent({
                    service_date: e.target.value || null,
                  })
                }
              />
            </div>
            <div className="field">
              <label htmlFor="doc-reg-date">Registration date</label>
              <input
                id="doc-reg-date"
                placeholder="YYYY-MM-DD"
                value={current.registration_date ?? ""}
                onChange={(e) =>
                  updateCurrent({
                    registration_date: e.target.value || null,
                  })
                }
              />
            </div>
            <div className="field">
              <label htmlFor="doc-diagnosis">Diagnosis</label>
              <input
                id="doc-diagnosis"
                value={current.diagnosis ?? ""}
                onChange={(e) =>
                  updateCurrent({
                    diagnosis: e.target.value || null,
                  })
                }
              />
            </div>
            <div className="field">
              <label htmlFor="doc-procedure">Procedure</label>
              <input
                id="doc-procedure"
                value={current.procedure ?? ""}
                onChange={(e) =>
                  updateCurrent({
                    procedure: e.target.value || null,
                  })
                }
              />
            </div>
            <div className="field">
              <label htmlFor="doc-total">Total amount</label>
              <input
                id="doc-total"
                type="number"
                min={0}
                step="any"
                value={current.total_amount ?? ""}
                onChange={(e) => {
                  const val = e.target.value.trim();
                  if (val === "") {
                    updateCurrent({ total_amount: null });
                    return;
                  }
                  const num = Number(val);
                  if (Number.isFinite(num) && num >= 0) {
                    updateCurrent({ total_amount: num });
                  }
                }}
              />
            </div>
            <div className="field">
              <label htmlFor="doc-currency">Currency (ISO)</label>
              <input
                id="doc-currency"
                maxLength={3}
                value={current.currency}
                onChange={(e) =>
                  updateCurrent({
                    currency: e.target.value.toUpperCase().slice(0, 3),
                  })
                }
              />
            </div>
          </div>

          <div className="line-items-block">
            <div className="line-items-head">
              <h3>Itemized amounts</h3>
              <div className="line-items-summary">
                {current.item_amounts.length > 0 && (
                  <span
                    className={`line-sum ${hasLineItemVariance ? "variance" : ""}`}
                  >
                    Sum: {formatAmount(lineItemSum, current.currency || "IDR")}
                    {hasLineItemVariance &&
                    typeof current.total_amount === "number"
                      ? ` (${lineItemSum > current.total_amount ? "+" : ""}${(lineItemSum - current.total_amount).toLocaleString("en-US")} vs total)`
                      : ""}
                  </span>
                )}
                <button
                  type="button"
                  className="button secondary compact"
                  onClick={addLineItem}
                >
                  + Add line item
                </button>
              </div>
            </div>
            {current.item_amounts.length > 0 && (
              <div className="line-items-list">
                {current.item_amounts.map((amount, idx) => (
                  <div className="line-item-row" key={idx}>
                    <label
                      className="line-item-label"
                      htmlFor={`line-item-${idx}`}
                    >
                      Item {idx + 1}
                    </label>
                    <input
                      id={`line-item-${idx}`}
                      className="line-item-input"
                      type="number"
                      min={0}
                      step="any"
                      value={amount}
                      onChange={(e) => updateLineItem(idx, e.target.value)}
                    />
                    <button
                      type="button"
                      className="button secondary compact"
                      aria-label={`Remove line item ${idx + 1}`}
                      onClick={() => removeLineItem(idx)}
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <details className="disclosure">
            <summary>Extracted source text</summary>
            <div className="disclosure-body">
              <div className="field">
                <label htmlFor="doc-raw-text">Source text</label>
                <textarea
                  id="doc-raw-text"
                  rows={5}
                  value={current.raw_text}
                  onChange={(e) => updateCurrent({ raw_text: e.target.value })}
                />
              </div>
            </div>
          </details>
        </div>
      ) : (
        <div className="doc-empty-box">
          <p className="clean-copy">
            Extract uploaded files above, add a blank document, or load a
            fixture below to review structured fields.
          </p>
        </div>
      )}

      <details className="disclosure">
        <summary>Advanced JSON</summary>
        <div className="disclosure-body">
          <div className="field">
            <label htmlFor="document-json">
              Review and correct structured data
            </label>
            <textarea
              id="document-json"
              rows={8}
              spellCheck={false}
              value={documentJSON}
              onChange={(e) => onJsonChange(e.target.value)}
            />
          </div>
        </div>
      </details>
    </div>
  );
}
