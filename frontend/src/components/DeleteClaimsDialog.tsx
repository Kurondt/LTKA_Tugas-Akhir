import { useEffect, useRef, useState } from "react";

interface DeleteClaimsDialogProps {
  title?: string;
  allWorkspaceClaims: boolean;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function DeleteClaimsDialog({
  title,
  allWorkspaceClaims,
  busy,
  onConfirm,
  onCancel,
}: DeleteClaimsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [confirmation, setConfirmation] = useState("");
  const all = title === undefined;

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
      aria-labelledby="delete-claims-title"
      aria-describedby="delete-claims-description"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
    >
      <h2 id="delete-claims-title">
        {all ? "Delete all claims?" : "Delete this claim?"}
      </h2>
      <p id="delete-claims-description">
        {all
          ? allWorkspaceClaims
            ? "Delete all claims in the workspace, including claims on other pages and outside the current filters?"
            : "Delete all your claims, including claims on other pages and outside the current filters? Other users' claims will remain."
          : `Delete "${title}"?`}{" "}
        Uploaded PDFs and reviewer notes will also be deleted. References will
        remain. Deleted claims will no longer be used for future history
        comparisons. This action cannot be undone.
      </p>
      <div className="field">
        <label htmlFor="delete-claims-confirmation">
          Type DELETE to confirm
        </label>
        <input
          id="delete-claims-confirmation"
          autoComplete="off"
          value={confirmation}
          disabled={busy}
          onChange={(event) => setConfirmation(event.target.value)}
        />
      </div>
      <div className="ref-actions">
        <button
          ref={cancelRef}
          type="button"
          className="button secondary compact"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </button>
        <button
          type="button"
          className="button danger compact"
          disabled={busy || confirmation !== "DELETE"}
          onClick={onConfirm}
        >
          {busy
            ? "Deleting..."
            : all
              ? "Confirm delete all"
              : "Confirm delete claim"}
        </button>
      </div>
    </dialog>
  );
}
