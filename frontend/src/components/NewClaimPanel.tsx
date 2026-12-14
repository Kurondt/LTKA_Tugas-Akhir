import { useMemo, useRef, useState } from "react";
import {
  api,
  claimSchema,
  documentsSchema,
  extractionSchema,
  fileForm,
  post,
} from "../api";
import type { Claim, ClaimDocument, ClaimFile } from "../api";
import {
  appendSelectedFiles,
  CLAIM_EXTENSIONS,
  formatBytes,
  validateFileList,
} from "../helpers";
import { DocumentFormEditor } from "./DocumentFormEditor";
import { DocumentPreviewModal } from "./DocumentPreviewModal";
import { useToast } from "../toast";

interface NewClaimPanelProps {
  busy: boolean;
  run: (work: () => Promise<string | void>) => Promise<void>;
  onCreated: (claim: Claim) => Promise<void>;
  onClose: () => void;
}

export function NewClaimPanel({
  busy,
  run,
  onCreated,
  onClose,
}: NewClaimPanelProps) {
  const notify = useToast();
  const [title, setTitle] = useState("");
  const [structuredDocs, setStructuredDocs] = useState<ClaimDocument[]>([]);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [extractedFiles, setExtractedFiles] = useState<File[]>([]);
  const [previewFile, setPreviewFile] = useState<File | null>(null);
  const [uploadId, setUploadId] = useState<string | null>(null);
  const [stagedFiles, setStagedFiles] = useState<ClaimFile[]>([]);
  const [dragging, setDragging] = useState(false);
  const claimFilesRef = useRef<HTMLInputElement>(null);

  const previewFilesByName = useMemo(() => {
    const map: Record<string, File> = {};
    for (const file of extractedFiles) {
      map[file.name] = file;
    }
    for (const file of selectedFiles) {
      map[file.name] = file;
    }
    return map;
  }, [extractedFiles, selectedFiles]);

  function syncDocuments(docs: ClaimDocument[]) {
    setStructuredDocs(docs);
  }

  function invalidateExtraction() {
    setStructuredDocs([]);
    setExtractedFiles([]);
    setUploadId(null);
    setStagedFiles([]);
  }

  function handleFileSelection(files: FileList | File[] | null) {
    if (busy) return;
    const next = appendSelectedFiles(selectedFiles, files);
    if (next === selectedFiles) return;
    const validation = validateFileList(next, CLAIM_EXTENSIONS);
    if (validation) {
      notify(validation, "error");
      return;
    }
    invalidateExtraction();
    setSelectedFiles(next);
  }

  function removeSelectedFile(index: number) {
    if (busy) return;
    invalidateExtraction();
    const removed = selectedFiles[index];
    setSelectedFiles((prev) => prev.filter((_, i) => i !== index));
    if (removed && previewFile === removed) {
      setPreviewFile(null);
    }
    if (claimFilesRef.current) claimFilesRef.current.value = "";
  }

  function handleExtract() {
    const validation = validateFileList(selectedFiles, CLAIM_EXTENSIONS);
    if (validation) {
      notify(validation, "error");
      return;
    }
    const snapshot = [...selectedFiles];
    void run(async () => {
      const result = await api("/api/extract", extractionSchema, {
        method: "POST",
        body: fileForm(snapshot),
      });
      syncDocuments(result.documents);
      setExtractedFiles(snapshot);
      setUploadId(result.upload_id ?? null);
      setStagedFiles(result.files ?? []);
      return result.message;
    });
  }

  function handleAnalyze() {
    if (!title.trim()) {
      notify("Enter a claim title before running analysis.", "error");
      return;
    }
    if (extractedFiles.length === 0 || structuredDocs.length === 0) {
      notify("Upload and extract PDF documents before analyzing.", "error");
      return;
    }
    const validated = documentsSchema.safeParse(structuredDocs);
    if (!validated.success) {
      notify(
        "Document data is missing required fields or has invalid types. Verify filenames and 3-letter currency codes.",
        "error",
      );
      return;
    }
    void run(async () => {
      const payload: {
        title: string;
        documents: ClaimDocument[];
        use_ai: boolean;
        upload_id?: string;
      } = {
        title: title.trim(),
        documents: validated.data,
        use_ai: true,
      };
      if (uploadId) payload.upload_id = uploadId;
      const claim = await api("/api/claims", claimSchema, post(payload));
      await onCreated(claim);
      return "Analysis completed and saved.";
    });
  }

  return (
    <section className="panel new-claim" aria-label="New claim submission">
      <div className="panel-heading">
        <div className="claim-heading-copy">
          <h1>New claim</h1>
          <p className="case-meta">
            Upload one claim bundle, then check the extracted fields before
            analysis.
          </p>
        </div>
        <button type="button" className="button secondary" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="form-stack claim-submission">
        <div className="field claim-title-field">
          <label htmlFor="claim-title">Claim title</label>
          <input
            id="claim-title"
            maxLength={200}
            required
            placeholder="e.g. RS Harapan Bunda, Inpatient claim"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="claim-files">Documents for one claim</label>
          <div
            className={`upload-box ${dragging ? "dragging" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              handleFileSelection(e.dataTransfer.files);
            }}
          >
            <strong>Claim form, receipt, and medical summary</strong>
            <span className="field-hint" id="claim-files-hint">
              Drop files here or browse to add PDFs · up to 10 files per claim ·
              max 10 MB each · up to 20 pages per PDF
            </span>
            <input
              id="claim-files"
              ref={claimFilesRef}
              type="file"
              hidden
              disabled={busy}
              accept=".pdf"
              aria-describedby="claim-files-hint"
              multiple
              onChange={(e) => {
                handleFileSelection(e.currentTarget.files);
                e.currentTarget.value = "";
              }}
            />
            <div className="file-picker-controls">
              <button
                type="button"
                className="button secondary"
                disabled={busy}
                aria-describedby="claim-files-hint claim-files-count"
                onClick={() => claimFilesRef.current?.click()}
              >
                Add PDFs
              </button>
              <span
                className="field-hint"
                id="claim-files-count"
                aria-live="polite"
              >
                {selectedFiles.length
                  ? `${selectedFiles.length} ${selectedFiles.length === 1 ? "PDF" : "PDFs"} selected`
                  : "No PDFs selected"}
              </span>
            </div>
            {selectedFiles.length > 0 && (
              <ul className="staged-files">
                {selectedFiles.map((file, idx) => (
                  <li className="staged-file-row" key={`${file.name}-${idx}`}>
                    <span>
                      {file.name} ({formatBytes(file.size)})
                    </span>
                    <span className="staged-file-actions">
                      <button
                        type="button"
                        className="link-button compact-link"
                        aria-label={`Preview ${file.name}`}
                        onClick={() => setPreviewFile(file)}
                      >
                        Preview
                      </button>
                      <button
                        type="button"
                        className="link-button compact-link"
                        aria-label={`Remove ${file.name}`}
                        onClick={() => removeSelectedFile(idx)}
                      >
                        Remove
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {uploadId && stagedFiles.length > 0 && (
              <p className="field-hint">
                {stagedFiles.length} original{" "}
                {stagedFiles.length === 1 ? "file" : "files"} staged and will
                attach when you save this claim.
              </p>
            )}
            <button
              type="button"
              className="button secondary"
              disabled={busy}
              onClick={handleExtract}
            >
              Extract documents
            </button>
          </div>
        </div>

        <DocumentFormEditor
          documents={structuredDocs}
          previewFilesByName={previewFilesByName}
          onPreviewFile={setPreviewFile}
          onDocumentsChange={syncDocuments}
        />

        <div className="editor-footer">
          <div className="editor-actions">
            <button
              type="button"
              className="button primary"
              disabled={busy}
              onClick={handleAnalyze}
            >
              Analyze claim
            </button>
          </div>
        </div>
      </div>

      {previewFile && (
        <DocumentPreviewModal
          localFile={previewFile}
          onClose={() => setPreviewFile(null)}
        />
      )}
    </section>
  );
}
