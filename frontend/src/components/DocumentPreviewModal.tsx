import { useEffect, useState } from "react";
import { claimFileUrl } from "../api";
import type { ClaimFile } from "../api";
import { formatBytes } from "../helpers";
import { useToast } from "../toast";

type DocumentPreviewModalProps =
  | {
      claimId: string;
      file: ClaimFile;
      localFile?: undefined;
      onClose: () => void;
    }
  | {
      localFile: File;
      claimId?: undefined;
      file?: undefined;
      onClose: () => void;
    };

const EXTENSION_CONTENT_TYPES: Record<string, string> = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".txt": "text/plain",
  ".md": "text/markdown",
};

function inferContentType(filename: string, rawType: string): string {
  const trimmed = rawType.trim();
  if (trimmed && trimmed !== "application/octet-stream") {
    return trimmed;
  }
  const lower = filename.toLowerCase();
  const dot = lower.lastIndexOf(".");
  if (dot >= 0) {
    const ext = lower.slice(dot);
    if (EXTENSION_CONTENT_TYPES[ext]) {
      return EXTENSION_CONTENT_TYPES[ext];
    }
  }
  return trimmed || "application/octet-stream";
}

function readLocalText(file: File): Promise<string> {
  if (typeof file.text === "function") {
    return file.text();
  }
  return new Response(file).text();
}

export function DocumentPreviewModal(props: DocumentPreviewModalProps) {
  const notify = useToast();
  const { onClose, localFile } = props;
  const remoteUrl = localFile
    ? null
    : claimFileUrl(props.claimId, props.file.id);
  const filename = localFile ? localFile.name : props.file.filename;
  const sizeBytes = localFile ? localFile.size : props.file.size_bytes;
  const contentType = localFile
    ? inferContentType(localFile.name, localFile.type)
    : props.file.content_type;

  const isImage = contentType.startsWith("image/");
  const isPdf = contentType.startsWith("application/pdf");
  const isText = contentType.startsWith("text/");

  const [localUrlState, setLocalUrlState] = useState<{
    file: File;
    url: string;
  } | null>(null);

  const [previewState, setPreviewState] = useState<{
    key: string | File;
    content: string | null;
    error: string | null;
  }>({ key: "", content: null, error: null });

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  useEffect(() => {
    if (!localFile || typeof URL.createObjectURL !== "function") return;
    let active = true;
    const objectUrl = URL.createObjectURL(localFile);
    void Promise.resolve().then(() => {
      if (active) setLocalUrlState({ file: localFile, url: objectUrl });
    });
    return () => {
      active = false;
      URL.revokeObjectURL(objectUrl);
    };
  }, [localFile]);

  useEffect(() => {
    if (!isText) return;
    let active = true;
    const key: string | File = localFile ?? remoteUrl ?? "";

    const loadText = localFile
      ? readLocalText(localFile)
      : fetch(remoteUrl ?? "", { credentials: "same-origin" }).then(
          async (res) => {
            if (!res.ok) throw new Error("Could not load document preview.");
            return res.text();
          },
        );

    void loadText
      .then((content) => {
        if (active) setPreviewState({ key, content, error: null });
      })
      .catch((err) => {
        if (active) {
          notify(
            err instanceof Error
              ? err.message
              : "Could not load document preview.",
            "error",
          );
          setPreviewState({
            key,
            content: null,
            error:
              err instanceof Error
                ? err.message
                : "Could not load document preview.",
          });
        }
      });

    return () => {
      active = false;
    };
  }, [isText, localFile, remoteUrl, notify]);

  const activeKey: string | File = localFile ?? remoteUrl ?? "";
  const previewUrl = localFile
    ? localUrlState?.file === localFile
      ? localUrlState.url
      : null
    : remoteUrl;
  const textContent =
    previewState.key === activeKey ? previewState.content : null;
  const textError = previewState.key === activeKey ? previewState.error : null;

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="preview-modal-title"
      >
        <header className="modal-header">
          <div className="modal-title-wrap">
            <h2 id="preview-modal-title">{filename}</h2>
            <p className="case-meta">
              {contentType} · {formatBytes(sizeBytes)}
            </p>
          </div>
          <div className="modal-actions">
            {previewUrl && (
              <a
                className="button secondary compact"
                href={previewUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                Open in new tab
              </a>
            )}
            <button
              type="button"
              className="button secondary compact"
              onClick={onClose}
            >
              Close
            </button>
          </div>
        </header>

        <div className="modal-body">
          {isImage && previewUrl && (
            <img className="preview-image" src={previewUrl} alt={filename} />
          )}
          {isPdf && previewUrl && (
            <iframe
              className="preview-frame"
              title={`Preview of ${filename}`}
              src={previewUrl}
            />
          )}
          {isText &&
            (textError ? (
              <p className="clean-copy">Document preview is unavailable.</p>
            ) : textContent === null ? (
              <p className="clean-copy">Loading document text…</p>
            ) : (
              <pre className="preview-text">{textContent}</pre>
            ))}
          {!isImage && !isPdf && !isText && (
            <p className="clean-copy">
              Inline preview is not available for this file type. Use “Open in
              new tab” to inspect the file.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
