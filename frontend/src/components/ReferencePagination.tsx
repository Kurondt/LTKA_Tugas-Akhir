import { useEffect, useRef, useState } from "react";

interface ReferencePaginationProps {
  itemLabel?: string;
  currentPage: number;
  pageCount: number;
  busy: boolean;
  onPageChange: (page: number) => void;
}

function PageJumpDialog({
  pageCount,
  onGo,
  onClose,
}: {
  pageCount: number;
  onGo: (page: number) => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    inputRef.current?.focus();
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="page-jump-dialog"
      aria-labelledby="reference-page-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <h2 id="reference-page-title">Go to page</h2>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const trimmed = value.trim();
          const page = Number(trimmed);
          if (
            !/^\d+$/.test(trimmed) ||
            !Number.isSafeInteger(page) ||
            page < 1 ||
            page > pageCount
          ) {
            setInvalid(true);
            inputRef.current?.focus();
            return;
          }
          onGo(page);
          onClose();
        }}
      >
        <div className="field">
          <label htmlFor="reference-page-number">Page number</label>
          <input
            ref={inputRef}
            id="reference-page-number"
            type="text"
            inputMode="numeric"
            value={value}
            placeholder={`1–${pageCount}`}
            aria-invalid={invalid}
            aria-describedby="reference-page-hint"
            onChange={(event) => {
              setValue(event.target.value);
              setInvalid(false);
            }}
          />
          <span
            id="reference-page-hint"
            className={invalid ? "page-jump-error" : "field-hint"}
          >
            Enter a whole number from 1 to {pageCount}.
          </span>
        </div>
        <div className="ref-actions">
          <button
            type="button"
            className="button secondary compact"
            onClick={onClose}
          >
            Cancel
          </button>
          <button type="submit" className="button primary compact">
            Go
          </button>
        </div>
      </form>
    </dialog>
  );
}

export function ReferencePagination({
  itemLabel = "references",
  currentPage,
  pageCount,
  busy,
  onPageChange,
}: ReferencePaginationProps) {
  const [jumpOpen, setJumpOpen] = useState(false);
  const pages: (number | "earlier" | "later")[] = [];
  if (pageCount <= 7) {
    for (let page = 1; page <= pageCount; page++) pages.push(page);
  } else {
    const start = Math.max(2, Math.min(currentPage - 1, pageCount - 4));
    const end = Math.min(pageCount - 1, Math.max(currentPage + 1, 5));
    pages.push(1);
    if (start === 3) pages.push(2);
    else if (start > 2) pages.push("earlier");
    for (let page = start; page <= end; page++) pages.push(page);
    if (end === pageCount - 2) pages.push(pageCount - 1);
    else if (end < pageCount - 1) pages.push("later");
    pages.push(pageCount);
  }

  return (
    <div className="reference-page-controls">
      <button
        type="button"
        className="button secondary compact"
        aria-label={`Previous ${itemLabel}`}
        disabled={busy || currentPage === 1}
        onClick={() => onPageChange(currentPage - 1)}
      >
        Previous
      </button>
      {pages.map((page) =>
        typeof page === "number" ? (
          <button
            key={page}
            type="button"
            className="button secondary compact page-number"
            aria-label={`Page ${page}`}
            aria-current={page === currentPage ? "page" : undefined}
            disabled={busy}
            onClick={() => onPageChange(page)}
          >
            {page}
          </button>
        ) : (
          <button
            key={page}
            type="button"
            className="button secondary compact page-number"
            aria-label={`Jump to ${page} page`}
            aria-haspopup="dialog"
            disabled={busy}
            onClick={() => setJumpOpen(true)}
          >
            …
          </button>
        ),
      )}
      <button
        type="button"
        className="button secondary compact"
        aria-label={`Next ${itemLabel}`}
        disabled={busy || currentPage === pageCount}
        onClick={() => onPageChange(currentPage + 1)}
      >
        Next
      </button>
      {jumpOpen && (
        <PageJumpDialog
          pageCount={pageCount}
          onGo={onPageChange}
          onClose={() => setJumpOpen(false)}
        />
      )}
    </div>
  );
}
