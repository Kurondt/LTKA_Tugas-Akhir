import { Fragment, useMemo, useRef, useState } from "react";
import {
  api,
  deleteKnowledge,
  deleteAllKnowledge,
  fetchKnowledgeDocument,
  fileForm,
  indexSchema,
  knowledgeFileUrl,
} from "../api";
import type { Knowledge, KnowledgeDocument } from "../api";
import {
  appendSelectedFiles,
  formatBytes,
  REF_EXTENSIONS,
  validateFileList,
} from "../helpers";
import { DeleteReferencesDialog } from "./DeleteReferencesDialog";
import { DocumentPreviewModal } from "./DocumentPreviewModal";
import { ReferencePagination } from "./ReferencePagination";
import { useToast } from "../toast";
import { useDebouncedSearch } from "../useDebouncedSearch";

interface KnowledgeBaseViewProps {
  knowledge: Knowledge;
  canManage: boolean;
  busy: boolean;
  run: (work: () => Promise<string | void>) => Promise<void>;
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
  const notify = useToast();
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [previewFile, setPreviewFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(1);
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [expandedFile, setExpandedFile] = useState<string | null>(null);
  const [loadedDocs, setLoadedDocs] = useState<
    Record<string, KnowledgeDocument>
  >({});
  const [loadingFile, setLoadingFile] = useState<string | null>(null);
  const [failedFile, setFailedFile] = useState<string | null>(null);
  const [contentSearch, setContentSearch] = useState("");
  const [pageFilter, setPageFilter] = useState("");
  const referenceFilesRef = useRef<HTMLInputElement>(null);
  const loadRequestRef = useRef(0);
  const debouncedFilter = useDebouncedSearch(filter);
  const debouncedContentSearch = useDebouncedSearch(
    contentSearch,
    expandedFile,
  );

  const filtered = useMemo(() => {
    const q = debouncedFilter.trim().toLowerCase();
    if (!q) return knowledge;
    return knowledge.filter((item) => item.filename.toLowerCase().includes(q));
  }, [knowledge, debouncedFilter]);

  const matchingChunks = useMemo(() => {
    const doc = expandedFile ? loadedDocs[expandedFile] : undefined;
    const query = debouncedContentSearch.trim().toLowerCase();
    return doc
      ? doc.chunks.filter(
          (chunk) =>
            (!pageFilter || String(chunk.page) === pageFilter) &&
            (!query || chunk.text.toLowerCase().includes(query)),
        )
      : [];
  }, [expandedFile, loadedDocs, debouncedContentSearch, pageFilter]);

  const pageSize = 10;
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const offset = (currentPage - 1) * pageSize;
  const visibleReferences = filtered.slice(offset, offset + pageSize);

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
    if (busy) return;
    const next = appendSelectedFiles(selectedFiles, files);
    if (next === selectedFiles) return;
    const validation = validateFileList(next, REF_EXTENSIONS);
    if (validation) {
      notify(validation, "error");
      return;
    }
    setSelectedFiles(next);
  }

  async function loadDocumentContent(filename: string) {
    const requestId = ++loadRequestRef.current;
    setLoadingFile(filename);
    setFailedFile(null);
    try {
      const doc = await fetchKnowledgeDocument(filename);
      if (loadRequestRef.current !== requestId) return;
      setLoadedDocs((prev) => ({ ...prev, [filename]: doc }));
    } catch (err) {
      if (loadRequestRef.current !== requestId) return;
      setFailedFile(filename);
      notify(
        err instanceof Error
          ? err.message
          : "Could not load indexed reference content.",
        "error",
      );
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
    setFailedFile(null);
    if (!loadedDocs[filename]) {
      void loadDocumentContent(filename);
    }
  }

  function handleIndex() {
    const validation = validateFileList(selectedFiles, REF_EXTENSIONS);
    if (validation) {
      notify(validation, "error");
      return;
    }
    void run(async () => {
      const result = await api("/api/knowledge", indexSchema, {
        method: "POST",
        body: fileForm(selectedFiles),
      });
      setLoadedDocs({});
      setExpandedFile(null);
      setPage(1);
      ++loadRequestRef.current;
      setLoadingFile(null);
      await onChanged();
      if (referenceFilesRef.current) referenceFilesRef.current.value = "";
      setSelectedFiles([]);
      return `References indexed. ${result.total_chunks} chunks available.`;
    });
  }

  function handleDelete(filename: string) {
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
    });
  }

  function handleDeleteAll() {
    setConfirmDeleteAll(false);
    void run(async () => {
      const result = await deleteAllKnowledge();
      ++loadRequestRef.current;
      setLoadedDocs({});
      setExpandedFile(null);
      setLoadingFile(null);
      setFailedFile(null);
      setConfirmDelete(null);
      setFilter("");
      setPage(1);
      await onChanged();
      if (result.cleanup_failures) {
        throw new Error(
          `References were removed, but ${result.cleanup_failures} stored PDFs could not be deleted. Check file storage.`,
        );
      }
      return `Deleted all ${result.deleted_files} references (${result.deleted_chunks} chunks removed).`;
    });
  }

  return (
    <div className="view-body">
      <header className="case-header">
        <div className="case-header-copy">
          <h1>Knowledge base</h1>
          <p className="case-meta">
            Guidelines and coverage policies for diagnosis and procedure review.
          </p>
        </div>
      </header>
      <div className="single-column">
        <section className="panel reference-intake">
          <div className="section-intro">
            <h2>Add references</h2>
            <p className="clean-copy">
              Upload clinical guidelines, coverage requirements, and exclusions
              used to review claims. Patient documents belong in Claim review.
            </p>
          </div>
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
                <strong>Upload PDF guidelines</strong>
                <span className="field-hint" id="knowledge-files-hint">
                  Drop files here or browse to add PDFs · up to 10 files per
                  batch · max 10 MB each · up to 20 pages per PDF
                </span>
                <input
                  id="knowledge-files"
                  type="file"
                  hidden
                  disabled={busy}
                  accept=".pdf"
                  aria-describedby="knowledge-files-hint"
                  multiple
                  ref={referenceFilesRef}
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
                    aria-describedby="knowledge-files-hint knowledge-files-count"
                    onClick={() => referenceFilesRef.current?.click()}
                  >
                    Add PDFs
                  </button>
                  <span
                    className="field-hint"
                    id="knowledge-files-count"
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
                            disabled={busy}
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
              <h2 id="indexed-references-title">Indexed references</h2>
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
                  onChange={(e) => {
                    setFilter(e.target.value);
                    setPage(1);
                  }}
                />
                {canManage && (
                  <button
                    type="button"
                    className="button danger compact"
                    disabled={busy}
                    onClick={() => setConfirmDeleteAll(true)}
                  >
                    Delete all
                  </button>
                )}
              </div>
            )}
          </div>
          {filtered.length ? (
            <div className="reference-table-wrap">
              <table
                className="reference-table"
                aria-labelledby="indexed-references-title"
              >
                <thead>
                  <tr>
                    <th scope="col">Document</th>
                    <th scope="col">Pages</th>
                    <th scope="col">Chunks</th>
                    <th scope="col">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleReferences.map((k) => {
                    const isExpanded = expandedFile === k.filename;
                    const doc = loadedDocs[k.filename];
                    const isLoading = loadingFile === k.filename;
                    const errorForDoc = failedFile === k.filename;
                    const availablePages = doc
                      ? Array.from(new Set(doc.chunks.map((c) => c.page))).sort(
                          (a, b) => a - b,
                        )
                      : [];
                    const visibleChunks = isExpanded ? matchingChunks : [];

                    return (
                      <Fragment key={k.filename}>
                        <tr
                          className={
                            isExpanded ? "reference-expanded" : undefined
                          }
                        >
                          <th scope="row" className="ref-name">
                            {k.filename}
                          </th>
                          <td>{k.pages}</td>
                          <td>{k.chunks}</td>
                          <td>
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
                                    className="link-button delete-link"
                                    disabled={busy}
                                    aria-label={`Delete ${k.filename}`}
                                    onClick={() => setConfirmDelete(k.filename)}
                                  >
                                    Delete
                                  </button>
                                ))}
                            </div>
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr>
                            <td colSpan={4} className="reference-content-cell">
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
                                  <div>
                                    <button
                                      type="button"
                                      className="link-button compact-link"
                                      onClick={() =>
                                        void loadDocumentContent(k.filename)
                                      }
                                    >
                                      Retry loading content
                                    </button>
                                  </div>
                                )}
                                {!isLoading && !errorForDoc && doc && (
                                  <>
                                    {doc.file ? (
                                      <>
                                        <p>
                                          <a
                                            className="link-button"
                                            href={knowledgeFileUrl(doc.file.id)}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                          >
                                            Open PDF in new tab
                                          </a>
                                          {" · "}
                                          {formatBytes(doc.file.size_bytes)}
                                        </p>
                                        <iframe
                                          className="preview-frame"
                                          title={`PDF of ${k.filename}`}
                                          src={knowledgeFileUrl(doc.file.id)}
                                        />
                                      </>
                                    ) : (
                                      <p className="clean-copy">
                                        The original PDF was not retained.
                                        Upload this reference again to enable
                                        PDF preview. Indexed text is available
                                        below.
                                      </p>
                                    )}
                                    <h3>Indexed text</h3>
                                    <div className="ref-viewer-bar">
                                      <p className="ref-viewer-summary">
                                        {visibleChunks.length ===
                                        doc.chunks.length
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
                                              <option value="">
                                                All pages
                                              </option>
                                              {availablePages.map((p) => (
                                                <option
                                                  value={String(p)}
                                                  key={p}
                                                >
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
                                          <li
                                            className="ref-chunk"
                                            key={chunk.id}
                                          >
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
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="reference-empty">
              <strong>
                {knowledge.length
                  ? "No references match your filter"
                  : "No references yet"}
              </strong>
              <p>
                {knowledge.length
                  ? "Try another filename or clear the filter."
                  : "Upload a guideline or coverage policy above to start."}
              </p>
            </div>
          )}
          {filtered.length > 0 && (
            <nav className="kb-pagination" aria-label="Reference pagination">
              <span>
                {offset + 1}–{Math.min(offset + pageSize, filtered.length)} of{" "}
                {filtered.length} references · Page {currentPage} of {pageCount}
              </span>
              <ReferencePagination
                currentPage={currentPage}
                pageCount={pageCount}
                busy={busy}
                onPageChange={setPage}
              />
            </nav>
          )}
        </section>
      </div>

      {confirmDeleteAll && canManage && knowledge.length > 0 && (
        <DeleteReferencesDialog
          count={knowledge.length}
          onConfirm={handleDeleteAll}
          onCancel={() => setConfirmDeleteAll(false)}
        />
      )}

      {previewFile && (
        <DocumentPreviewModal
          localFile={previewFile}
          onClose={() => setPreviewFile(null)}
        />
      )}
    </div>
  );
}
