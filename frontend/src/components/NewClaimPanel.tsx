import { useMemo, useRef, useState } from "react";
import {
  api,
  claimSchema,
  datasetCaseSchema,
  datasetSchema,
  documentsSchema,
  extractionSchema,
  fileForm,
  post,
} from "../api";
import type { Claim, ClaimDocument, ClaimFile, Dataset } from "../api";
import { CLAIM_EXTENSIONS, formatBytes, validateFileList } from "../helpers";
import { DocumentFormEditor } from "./DocumentFormEditor";
import { DocumentPreviewModal } from "./DocumentPreviewModal";

interface NewClaimPanelProps {
  busy: boolean;
  run: (
    work: () => Promise<string | void>,
    onError?: (text: string) => void,
  ) => Promise<void>;
  onCreated: (claim: Claim) => Promise<void>;
  onClose: () => void;
}

export function NewClaimPanel({
  busy,
  run,
  onCreated,
  onClose,
}: NewClaimPanelProps) {
  const [title, setTitle] = useState("");
  const [structuredDocs, setStructuredDocs] = useState<ClaimDocument[]>([]);
  const [documentJSON, setDocumentJSON] = useState("");
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [extractedFiles, setExtractedFiles] = useState<File[]>([]);
  const [previewFile, setPreviewFile] = useState<File | null>(null);
  const [uploadId, setUploadId] = useState<string | null>(null);
  const [stagedFiles, setStagedFiles] = useState<ClaimFile[]>([]);
  const [dragging, setDragging] = useState(false);
  const [extractError, setExtractError] = useState<string>();
  const [fixtureError, setFixtureError] = useState<string>();
  const [analyzeError, setAnalyzeError] = useState<string>();
  const [dataset, setDataset] = useState<Dataset>();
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
    setDocumentJSON(JSON.stringify(docs, null, 2));
    setAnalyzeError(undefined);
  }

  function clearStagedUpload() {
    setUploadId(null);
    setStagedFiles([]);
    setExtractedFiles([]);
  }

  function handleJsonEdit(raw: string) {
    setDocumentJSON(raw);
    setAnalyzeError(undefined);
    try {
      const parsed: unknown = JSON.parse(raw);
      const checked = documentsSchema.safeParse(parsed);
      if (checked.success) {
        setStructuredDocs(checked.data);
      }
    } catch {
      // Keep raw text editable until valid JSON is entered.
    }
  }

  function handleFileSelection(files: FileList | File[] | null) {
    setExtractError(undefined);
    setSelectedFiles(files ? Array.from(files) : []);
  }

  function removeSelectedFile(index: number) {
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
      setExtractError(validation);
      return;
    }
    setExtractError(undefined);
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
    }, setExtractError);
  }

  function handleAnalyze() {
    if (!title.trim()) {
      setAnalyzeError("Enter a claim title before running analysis.");
      return;
    }
    if (!documentJSON.trim()) {
      setAnalyzeError(
        "Extract uploaded documents or add a document before analyzing.",
      );
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(documentJSON);
    } catch {
      setAnalyzeError(
        "Structured document data is not valid JSON. Check for missing commas, quotes, or brackets.",
      );
      return;
    }
    const validated = documentsSchema.safeParse(parsed);
    if (!validated.success) {
      setAnalyzeError(
        "Document data is missing required fields or has invalid types. Verify filenames and 3-letter currency codes.",
      );
      return;
    }
    setAnalyzeError(undefined);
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
    }, setAnalyzeError);
  }

  return (
    <section className="panel" aria-label="New claim submission">
      <div className="panel-heading">
        <h1>New claim</h1>
        <button type="button" className="button secondary" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="form-stack">
        <div className="field">
          <label htmlFor="claim-title">Claim title</label>
          <input
            id="claim-title"
            maxLength={200}
            required
            placeholder="e.g. RS Harapan Bunda, Inpatient claim"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              setAnalyzeError(undefined);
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
              Drop files here or browse · 1–10 files · max 10 MB each · PDF (up
              to 20 pages), TXT, MD, PNG, JPG
            </span>
            <input
              id="claim-files"
              ref={claimFilesRef}
              type="file"
              accept=".pdf,.txt,.md,.png,.jpg,.jpeg"
              aria-describedby="claim-files-hint"
              multiple
              onChange={(e) => handleFileSelection(e.target.files)}
            />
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
            {extractError && (
              <div className="inline-error" role="alert">
                {extractError}
              </div>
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
          documentJSON={documentJSON}
          previewFilesByName={previewFilesByName}
          onPreviewFile={setPreviewFile}
          onDocumentsChange={syncDocuments}
          onJsonChange={handleJsonEdit}
        />

        <details className="disclosure">
          <summary>Demo &amp; benchmark fixtures</summary>
          <div className="disclosure-body">
            <div className="field">
              <label htmlFor="dataset-case">Synthetic benchmark case</label>
              <select
                id="dataset-case"
                defaultValue=""
                disabled={busy}
                onChange={(e) => {
                  const id = e.target.value;
                  if (id) {
                    setFixtureError(undefined);
                    void run(async () => {
                      const data = await api(
                        `/api/datasets/prepared/${encodeURIComponent(id)}`,
                        datasetCaseSchema,
                      );
                      setTitle(data.title);
                      clearStagedUpload();
                      syncDocuments(data.documents);
                      return `Loaded ${data.benchmark.variant}. Amounts remain in USD. Clinical correctness is unverified.`;
                    }, setFixtureError);
                  }
                }}
              >
                <option value="">Select a prepared claim and variant</option>
                {dataset?.cases.map((c) => (
                  <option value={c.id} key={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
              {dataset && (
                <p className="dataset-note">
                  {dataset.manifest.source ?? "Prepared dataset"}:{" "}
                  {dataset.manifest.counts.prepared_cases} synthetic cases.
                  Labels describe injected administrative anomalies, not
                  verified fraud or clinical correctness.
                </p>
              )}
            </div>
            {fixtureError && (
              <div className="inline-error" role="alert">
                {fixtureError}
              </div>
            )}
            <div className="fixture-actions">
              <button
                type="button"
                className="button secondary"
                disabled={busy}
                onClick={() => {
                  setFixtureError(undefined);
                  void run(async () => {
                    setDataset(
                      await api("/api/datasets/prepared", datasetSchema),
                    );
                  }, setFixtureError);
                }}
              >
                Load prepared dataset
              </button>
              <button
                type="button"
                className="button secondary"
                disabled={busy}
                onClick={() => {
                  setFixtureError(undefined);
                  void run(async () => {
                    const docs = await api("/demo.json", documentsSchema);
                    setTitle("Synthetic example · Inconsistent claim data");
                    clearStagedUpload();
                    syncDocuments(docs);
                    return "Synthetic example loaded.";
                  }, setFixtureError);
                }}
              >
                Load synthetic example
              </button>
            </div>
          </div>
        </details>

        <div className="editor-footer">
          {analyzeError && (
            <div className="inline-error" role="alert">
              {analyzeError}
            </div>
          )}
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
