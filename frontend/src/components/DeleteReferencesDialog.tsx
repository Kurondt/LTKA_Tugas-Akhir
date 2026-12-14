import { useEffect, useRef, useState } from "react";

interface DeleteReferencesDialogProps {
  count: number;
  onConfirm: () => void;
  onCancel: () => void;
}

export function DeleteReferencesDialog({
  count,
  onConfirm,
  onCancel,
}: DeleteReferencesDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [confirmation, setConfirmation] = useState("");

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    cancelRef.current?.focus();
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="kb-delete-dialog"
      role="alertdialog"
      aria-labelledby="delete-references-title"
      aria-describedby="delete-references-description"
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      <h2 id="delete-references-title">Delete all references?</h2>
      <p id="delete-references-description">
        Delete all {count} indexed references and their stored PDFs? This
        includes references on every page and outside the current filter. Saved
        claim reports will remain available. This action cannot be undone.
      </p>
      <div className="field">
        <label htmlFor="delete-references-confirmation">
          Type DELETE to confirm
        </label>
        <input
          id="delete-references-confirmation"
          autoComplete="off"
          value={confirmation}
          onChange={(event) => setConfirmation(event.target.value)}
        />
      </div>
      <div className="ref-actions">
        <button
          ref={cancelRef}
          type="button"
          className="button secondary compact"
          onClick={onCancel}
        >
          Cancel
        </button>
        <button
          type="button"
          className="button danger compact"
          disabled={confirmation !== "DELETE"}
          onClick={onConfirm}
        >
          Confirm delete all
        </button>
      </div>
    </dialog>
  );
}
