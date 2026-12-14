import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { KnowledgeBaseView } from "./KnowledgeBaseView";
import { NewClaimPanel } from "./NewClaimPanel";
import { ToastProvider } from "./ToastProvider";

afterEach(() => vi.unstubAllGlobals());

const uploaders = [
  {
    kind: "references",
    label: "Reference documents",
    action: "Index references",
  },
  {
    kind: "claim",
    label: "Documents for one claim",
    action: "Extract documents",
  },
] as const;

function renderUploader(kind: "references" | "claim") {
  const run = async (work: () => Promise<string | void>) => {
    await work();
  };
  return render(
    kind === "references" ? (
      <KnowledgeBaseView
        knowledge={[]}
        canManage={true}
        busy={false}
        run={run}
        onChanged={vi.fn()}
      />
    ) : (
      <NewClaimPanel
        busy={false}
        run={run}
        onCreated={vi.fn()}
        onClose={vi.fn()}
      />
    ),
    { wrapper: ToastProvider },
  );
}

test.each(uploaders)(
  "$kind keeps earlier PDFs when adding by picker or drop, ignores duplicates and cancellation, and submits the remaining selection",
  async ({ kind, label, action }) => {
    const submitted: string[][] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, options?: RequestInit) => {
        if (!(options?.body instanceof FormData)) {
          throw new Error("Expected a multipart upload.");
        }
        submitted.push(
          options.body.getAll("files").map((file) => {
            if (typeof file === "string") throw new Error("Expected a file.");
            return file.name;
          }),
        );
        return Promise.resolve(
          new Response(
            JSON.stringify({
              total_chunks: 3,
              documents: [
                { filename: "first.pdf", raw_text: "Medical report" },
              ],
              message: "Extracted documents.",
            }),
            { headers: { "Content-Type": "application/json" } },
          ),
        );
      }),
    );
    const user = userEvent.setup();
    renderUploader(kind);
    const input = screen.getByLabelText(label);
    expect(input).not.toBeVisible();
    expect(screen.getByRole("button", { name: "Add PDFs" })).toBeVisible();
    expect(screen.getByText("No PDFs selected")).toBeVisible();
    const first = new File(["%PDF-1.7 first"], "first.pdf", {
      type: "application/pdf",
    });
    const second = new File(["%PDF-1.7 second"], "second.pdf", {
      type: "application/pdf",
    });
    await user.upload(input, first);
    expect(screen.getByText("1 PDF selected")).toBeVisible();
    await user.upload(input, second);
    expect(screen.getByText("2 PDFs selected")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Remove first.pdf" }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Remove second.pdf" }),
    ).toBeVisible();
    fireEvent.change(input, { target: { files: [] } });
    fireEvent.drop(input, {
      dataTransfer: {
        files: [first, new File(["%PDF-1.7 third"], "third.pdf")],
      },
    });
    expect(screen.getAllByRole("button", { name: /^Remove / })).toHaveLength(3);
    expect(screen.getByText("3 PDFs selected")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Remove second.pdf" }));
    expect(screen.getByText("2 PDFs selected")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Remove second.pdf" }),
    ).toBeNull();
    await user.upload(input, second);
    await user.click(screen.getByRole("button", { name: action }));
    await waitFor(() =>
      expect(submitted).toEqual([["first.pdf", "third.pdf", "second.pdf"]]),
    );
  },
);

test.each(uploaders)(
  "$kind rejects additions beyond the batch limit and invalid files without losing staged PDFs",
  async ({ kind, label }) => {
    const user = userEvent.setup({ applyAccept: false });
    renderUploader(kind);
    const input = screen.getByLabelText(label);
    await user.upload(
      input,
      Array.from(
        { length: 9 },
        (_, index) =>
          new File(["%PDF-1.7"], `report-${index}.pdf`, {
            type: "application/pdf",
          }),
      ),
    );
    await user.upload(input, [
      new File(["%PDF-1.7"], "extra-1.pdf", { type: "application/pdf" }),
      new File(["%PDF-1.7"], "extra-2.pdf", { type: "application/pdf" }),
    ]);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Upload up to 10 files per batch.",
    );
    expect(screen.getAllByRole("button", { name: /^Remove / })).toHaveLength(9);
    for (const invalid of [
      new File(["text"], "notes.txt", { type: "text/plain" }),
      new File([new Uint8Array(10 * 1024 * 1024 + 1)], "large.pdf", {
        type: "application/pdf",
      }),
    ]) {
      await user.upload(input, invalid);
      expect(
        screen.queryByRole("button", { name: `Remove ${invalid.name}` }),
      ).toBeNull();
      expect(screen.getAllByRole("button", { name: /^Remove / })).toHaveLength(
        9,
      );
    }
    await user.upload(
      input,
      new File(["%PDF-1.7"], "tenth.pdf", { type: "application/pdf" }),
    );
    expect(screen.getAllByRole("button", { name: /^Remove / })).toHaveLength(
      10,
    );
  },
);
