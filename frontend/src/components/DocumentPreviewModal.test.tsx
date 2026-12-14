import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import type { ClaimFile } from "../api";
import { DocumentPreviewModal } from "./DocumentPreviewModal";
import { ToastProvider } from "./ToastProvider";

afterEach(() => vi.unstubAllGlobals());

const baseFile: ClaimFile = {
  id: "f1",
  filename: "scan.png",
  content_type: "image/png",
  size_bytes: 2048,
  sha256: "abc",
  created_at: "2026-12-11T09:00:00Z",
};

test("renders image, pdf, fallback, and text error previews and closes on backdrop click", async () => {
  const user = userEvent.setup();
  const onClose = vi.fn();

  const { rerender } = render(
    <DocumentPreviewModal claimId="c1" file={baseFile} onClose={onClose} />,
    { wrapper: ToastProvider },
  );
  expect(screen.getByRole("img", { name: "scan.png" })).toHaveAttribute(
    "src",
    "/api/claims/c1/files/f1",
  );
  expect(screen.getByText(/2\.0 KB/)).toBeInTheDocument();

  rerender(
    <DocumentPreviewModal
      claimId="c1"
      file={{
        ...baseFile,
        id: "f2",
        filename: "bill.pdf",
        content_type: "application/pdf",
        size_bytes: 2 * 1024 * 1024,
      }}
      onClose={onClose}
    />,
  );
  expect(screen.getByTitle("Preview of bill.pdf")).toBeInTheDocument();
  expect(screen.getByText(/2\.0 MB/)).toBeInTheDocument();

  rerender(
    <DocumentPreviewModal
      claimId="c1"
      file={{
        ...baseFile,
        id: "f3",
        filename: "archive.bin",
        content_type: "application/octet-stream",
        size_bytes: 400,
      }}
      onClose={onClose}
    />,
  );
  expect(
    screen.getByText(/Inline preview is not available/),
  ).toBeInTheDocument();

  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve(new Response("Not found", { status: 404 }))),
  );
  rerender(
    <DocumentPreviewModal
      claimId="c1"
      file={{
        ...baseFile,
        id: "f4",
        filename: "missing.txt",
        content_type: "text/plain",
      }}
      onClose={onClose}
    />,
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Could not load document preview.",
  );

  await user.click(screen.getByRole("presentation"));
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("previews local uploaded text, markdown, image, and pdf files and revokes object URLs", async () => {
  const createUrl = vi.fn(() => "blob:local-preview-url");
  const revokeUrl = vi.fn();
  vi.stubGlobal("URL", {
    ...URL,
    createObjectURL: createUrl,
    revokeObjectURL: revokeUrl,
  });

  const mdFile = new File(
    ["<script>alert(1)</script>Guideline note"],
    "notes.md",
    { type: "" },
  );
  const { rerender, unmount } = render(
    <DocumentPreviewModal localFile={mdFile} onClose={vi.fn()} />,
    { wrapper: ToastProvider },
  );
  expect(
    await screen.findByText("<script>alert(1)</script>Guideline note"),
  ).toBeInTheDocument();
  expect(screen.getByText(/text\/markdown/)).toBeInTheDocument();
  expect(document.querySelector("script")).toBeNull();

  const imgFile = new File([new Uint8Array([1, 2, 3])], "scan.png", {
    type: "image/png",
  });
  rerender(<DocumentPreviewModal localFile={imgFile} onClose={vi.fn()} />);
  expect(await screen.findByRole("img", { name: "scan.png" })).toHaveAttribute(
    "src",
    "blob:local-preview-url",
  );

  const pdfFile = new File(["%PDF-1.4"], "claim.pdf", {
    type: "application/pdf",
  });
  rerender(<DocumentPreviewModal localFile={pdfFile} onClose={vi.fn()} />);
  expect(await screen.findByTitle("Preview of claim.pdf")).toHaveAttribute(
    "src",
    "blob:local-preview-url",
  );

  unmount();
  expect(revokeUrl).toHaveBeenCalledWith("blob:local-preview-url");
});
