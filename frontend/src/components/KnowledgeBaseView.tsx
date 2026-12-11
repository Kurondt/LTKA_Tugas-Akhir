import { useMemo, useRef, useState } from "react";
import {
  api,
  deleteKnowledge,
  fetchKnowledgeDocument,
  fileForm,
  indexSchema,
} from "../api";
import type { Knowledge, KnowledgeDocument } from "../api";
import { formatBytes, REF_EXTENSIONS, validateFileList } from "../helpers";
import { DocumentPreviewModal } from "./DocumentPreviewModal";

interface KnowledgeBaseViewProps {
  knowledge: Knowledge;
  canManage: boolean;
  busy: boolean;
  run: (
    work: () => Promise<string | void>,
    onError?: (text: string) => void,
  ) => Promise<void>;
  onChanged: () => Promise<void>;
}

function pluralize(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function KnowledgeBaseView({
  knowledge,
  canManage,
  busy,
  run,
  onChanged,
}: KnowledgeBaseViewProps) {
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [previewFile, setPreviewFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [uploadError, setUploadError] = useState<string>();
  const [deleteError, setDeleteError] = useState<string>();
  const [filter, setFilter] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [expandedFile, setExpandedFile] = useState<string | null>(null);
  const [loadedDocs, setLoadedDocs] = useState<
    Record<string, KnowledgeDocument>
  >({});
  const [loadingFile, setLoadingFile] = useState<string | null>(null);
  const [docError, setDocError] = useState<{
    filename: string;
    message: string;
  } | null>(null);
  const [contentSearch, setContentSearch] = useState("");
  const [pageFilter, setPageFilter] = useState("");
  const referenceFilesRef = useRef<HTMLInputElement>(null);
  const loadRequestRef = useRef(0);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return knowledge;
    return knowledge.filter((item) => item.filename.toLowerCase().includes(q));
  }, [knowledge, filter]);

  const totals = useMemo(
    () =>
      knowledge.reduce(
        (acc, item) => ({
          pages: acc.pages + item.pages,
          chunks: acc.chunks + item.chunks,
        }),
        { pages: 0, chunks: 0 },
      ),
    [knowledge],
  );

  function handleFileSelection(files: FileList | File[] | null) {
    setUploadError(undefined);
    setSelectedFiles(files ? Array.from(files) : []);
  }

  async function loadDocumentContent(filename: string) {
    const requestId = ++loadRequestRef.current;
    setLoadingFile(filename);
    setDocError(null);
    try {
      const doc = await fetchKnowledgeDocument(filename);
      if (loadRequestRef.current !== requestId) return;
      setLoadedDocs((prev) => ({ ...prev, [filename]: doc }));
    } catch (err) {
      if (loadRequestRef.current !== requestId) return;
      setDocError({
        filename,
        message:
          err instanceof Error
            ? err.message
            : "Could not load indexed reference content.",
      });
    } finally {
      if (loadRequestRef.current === requestId) {
        setLoadingFile(null);
      }
    }
  }

  function handleToggleContent(filename: string) {
    if (expandedFile === filename) {
      setExpandedFile(null);
      return;
    }
    setExpandedFile(filename);
    setContentSearch("");
    setPageFilter("");
    setDocError(null);
    if (!loadedDocs[filename]) {
      void loadDocumentContent(filename);
    }
  }

  function handleIndex() {
    const validation = validateFileList(selectedFiles, REF_EXTENSIONS);
    if (validation) {
      setUploadError(validation);
      return;
    }
    setUploadError(undefined);
    void run(async () => {
      const result = await api("/api/knowledge", indexSchema, {
        method: "POST",
        body: fileForm(selectedFiles),
      });
      setLoadedDocs({});
      setExpandedFile(null);
      await onChanged();
      if (referenceFilesRef.current) referenceFilesRef.current.value = "";
      setSelectedFiles([]);
      return `References indexed. ${result.total_chunks} chunks available.`;
    }, setUploadError);
  }

  function handleDelete(filename: string) {
    setDeleteError(undefined);
    void run(async () => {
      const result = await deleteKnowledge(filename);
      setConfirmDelete(null);
      setLoadedDocs((prev) => {
        const next = { ...prev };
        delete next[filename];
        return next;
      });
      if (expandedFile === filename) {
        setExpandedFile(null);
      }
      await onChanged();
      return `Deleted "${result.filename}" (${result.deleted_chunks} chunks removed).`;
    }, setDeleteError);
  }

  return (
    <div className="view-body">
      <header className="case-header">
        <div className="case-header-copy">
          <h1>Knowledge base</h1>
          <p className="case-meta">
            Approved clinical guidelines and claim policies used to ground RAG
            verification.
          </p>
        </div>
      </header>
      <div className="single-column">
        <section className="panel">
          <h2>Add references</h2>
          {canManage ? (
            <div className="field">
              <label htmlFor="knowledge-files">Reference documents</label>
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
                <strong>Upload PDF, TXT, or MD guidelines</strong>
                <span className="field-hint" id="knowledge-files-hint">
                  Drop files here or browse · 1–10 files · max 10 MB each · up
                  to 20 pages per PDF
                </span>
                <input
                  id="knowledge-files"
                  type="file"
                  accept=".pdf,.txt,.md"
                  aria-describedby="knowledge-files-hint"
                  multiple
                  ref={referenceFilesRef}
                  onChange={(e) => handleFileSelection(e.target.files)}
                />
                {selectedFiles.length > 0 && (
                  <ul className="staged-files">
                    {selectedFiles.map((file, idx) => (
                      <li
                        className="staged-file-row"
                        key={`${file.name}-${idx}`}
                      >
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
                            onClick={() => {
                              setSelectedFiles((prev) =>
                                prev.filter((_, i) => i !== idx),
                              );
                              if (previewFile === file) {
                                setPreviewFile(null);
                              }
                              if (referenceFilesRef.current) {
                                referenceFilesRef.current.value = "";
                              }
                            }}
                          >
                            Remove
                          </button>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {uploadError && (
                  <div className="inline-error" role="alert">
                    {uploadError}
                  </div>
                )}
                <button
                  type="button"
                  className="button primary"
                  disabled={busy}
                  onClick={handleIndex}
                >
                  Index references
                </button>
              </div>
            </div>
          ) : (
            <p className="clean-copy">
              Admin role is required to upload or delete knowledge base
              references.
            </p>
          )}
        </section>

        <section className="panel">
          <div className="panel-heading">
            <div>
              <h2>Indexed references</h2>
              {knowledge.length > 0 && (
                <p className="case-meta">
                  {pluralize(knowledge.length, "file", "files")} ·{" "}
                  {pluralize(totals.pages, "page", "pages")} ·{" "}
                  {pluralize(totals.chunks, "chunk", "chunks")}
                </p>
              )}
            </div>
            {knowledge.length > 0 && (
              <div className="kb-search">
                <input
                  type="search"
                  className="kb-search-input"
                  aria-label="Filter references"
                  placeholder="Filter by filename…"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                />
              </div>
            )}
          </div>
          {deleteError && (
            <div className="inline-error" role="alert">
              {deleteError}
            </div>
          )}
          {filtered.length ? (
            <ul className="ref-list">
              {filtered.map((k) => {
                const isExpanded = expandedFile === k.filename;
                const doc = loadedDocs[k.filename];
                const isLoading = loadingFile === k.filename;
                const errorForDoc =
                  docError?.filename === k.filename ? docError.message : null;
                const availablePages = doc
                  ? Array.from(new Set(doc.chunks.map((c) => c.page))).sort(
                      (a, b) => a - b,
                    )
                  : [];
                const searchLower = contentSearch.trim().toLowerCase();
                const visibleChunks = doc
                  ? doc.chunks.filter((chunk) => {
                      if (pageFilter && String(chunk.page) !== pageFilter) {
                        return false;
                      }
                      if (
                        searchLower &&
                        !chunk.text.toLowerCase().includes(searchLower)
                      ) {
                        return false;
                      }
                      return true;
                    })
                  : [];

                return (
                  <li
                    className={`ref-item ${isExpanded ? "expanded" : ""}`}
                    key={k.filename}
                  >
                    <div className="ref-item-head">
                      <div>
                        <strong className="ref-name">{k.filename}</strong>
                        <div className="ref-meta">
                          {pluralize(k.pages, "page", "pages")} ·{" "}
                          {pluralize(k.chunks, "chunk", "chunks")}
                        </div>
                      </div>
                      <div className="ref-actions">
                        <button
                          type="button"
                          className="button secondary compact"
                          aria-expanded={isExpanded}
                          aria-label={
                            isExpanded
                              ? `Hide content for ${k.filename}`
                              : `View content for ${k.filename}`
                          }
                          onClick={() => handleToggleContent(k.filename)}
                        >
                          {isExpanded ? "Hide content" : "View content"}
                        </button>
                        {canManage &&
                          (confirmDelete === k.filename ? (
                            <>
                              <button
                                type="button"
                                className="button danger compact"
                                disabled={busy}
                                onClick={() => handleDelete(k.filename)}
                              >
                                Confirm delete
                              </button>
                              <button
                                type="button"
                                className="button secondary compact"
                                disabled={busy}
                                onClick={() => setConfirmDelete(null)}
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="button secondary compact"
                              disabled={busy}
                              aria-label={`Delete ${k.filename}`}
                              onClick={() => setConfirmDelete(k.filename)}
                            >
                              Delete
                            </button>
                          ))}
                      </div>
                    </div>

                    {isExpanded && (
                      <div
                        className="ref-viewer"
                        role="region"
                        aria-label={`Indexed content for ${k.filename}`}
                      >
                        {isLoading && (
                          <p className="clean-copy" role="status">
                            Loading indexed content…
                          </p>
                        )}
                        {errorForDoc && (
                          <div className="inline-error" role="alert">
                            <span>{errorForDoc} </span>
                            <button
                              type="button"
                              className="link-button compact-link"
                              onClick={() =>
                                void loadDocumentContent(k.filename)
                              }
                            >
                              Retry
                            </button>
                          </div>
                        )}
                        {!isLoading && !errorForDoc && doc && (
                          <>
                            <div className="ref-viewer-bar">
                              <p className="ref-viewer-summary">
                                {visibleChunks.length === doc.chunks.length
                                  ? `${pluralize(doc.chunks.length, "chunk", "chunks")} across ${pluralize(doc.pages, "page", "pages")}`
                                  : `Showing ${visibleChunks.length} of ${doc.chunks.length} chunks`}
                              </p>
                              {(doc.chunks.length > 1 ||
                                availablePages.length > 1) && (
                                <div className="ref-viewer-controls">
                                  <input
                                    type="search"
                                    className="ref-viewer-search"
                                    aria-label={`Search within ${k.filename}`}
                                    placeholder="Search indexed text…"
                                    value={contentSearch}
                                    onChange={(e) =>
                                      setContentSearch(e.target.value)
                                    }
                                  />
                                  {availablePages.length > 1 && (
                                    <select
                                      className="ref-viewer-select"
                                      aria-label={`Filter pages in ${k.filename}`}
                                      value={pageFilter}
                                      onChange={(e) =>
                                        setPageFilter(e.target.value)
                                      }
                                    >
                                      <option value="">All pages</option>
                                      {availablePages.map((p) => (
                                        <option value={String(p)} key={p}>
                                          Page {p}
                                        </option>
                                      ))}
                                    </select>
                                  )}
                                </div>
                              )}
                            </div>

                            {visibleChunks.length > 0 ? (
                              <ol className="ref-chunk-list">
                                {visibleChunks.map((chunk, idx) => (
                                  <li className="ref-chunk" key={chunk.id}>
                                    <div className="ref-chunk-head">
                                      <span className="ref-chunk-page">
                                        Page {chunk.page}
                                      </span>
                                      <span className="ref-chunk-id">
                                        Chunk {idx + 1} · {chunk.id}
                                      </span>
                                    </div>
                                    <p className="ref-chunk-text">
                                      {chunk.text}
                                    </p>
                                  </li>
                                ))}
                              </ol>
                            ) : (
                              <p className="clean-copy">
                                No indexed chunks match your filter.
                              </p>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="empty">
              <strong>
                {knowledge.length
                  ? "No references match your filter"
                  : "No references yet"}
              </strong>
            </div>
          )}
        </section>
      </div>

      {previewFile && (
        <DocumentPreviewModal
          localFile={previewFile}
          onClose={() => setPreviewFile(null)}
        />
      )}
    </div>
  );
}
