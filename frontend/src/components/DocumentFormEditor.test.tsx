import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import type { ClaimDocument } from "../api";
import { DocumentFormEditor } from "./DocumentFormEditor";

function Harness({ initial = [] }: { initial?: ClaimDocument[] }) {
  const [docs, setDocs] = useState<ClaimDocument[]>(initial);
  return (
    <DocumentFormEditor
      documents={docs}
      onDocumentsChange={(next) => {
        setDocs(next);
      }}
    />
  );
}

test("edits extracted PDF documents, line items, and JSON", async () => {
  const user = userEvent.setup();
  render(
    <Harness
      initial={Array.from({ length: 4 }, (_, i) => ({
        filename: `document-${i + 1}.pdf`,
        document_type: "other",
        currency: "IDR",
        item_amounts: [],
        raw_text: "",
      }))}
    />,
  );
  expect(
    screen.queryByRole("button", { name: "+ Add document" }),
  ).not.toBeInTheDocument();

  // Switch back to first tab and edit fields
  await user.click(screen.getByRole("tab", { name: /document-1\.pdf/ }));
  expect(screen.getByLabelText("Filename")).toHaveAttribute("readonly");
  await user.selectOptions(screen.getByLabelText("Document type"), "receipt");
  await user.type(screen.getByLabelText("Participant ID"), "BPJS-001");
  await user.type(screen.getByLabelText("Provider"), "RS Sentosa");
  await user.type(screen.getByLabelText("Invoice number"), "INV-99");
  await user.type(screen.getByLabelText("Diagnosis"), "J06.9");
  await user.type(screen.getByLabelText("Procedure"), "Consult");
  await user.clear(screen.getByLabelText("Currency (ISO)"));
  await user.type(screen.getByLabelText("Currency (ISO)"), "usd");
  expect(screen.getByLabelText("Currency (ISO)")).toHaveValue("USD");

  // Edit and clear total amount, add and remove line items
  await user.type(screen.getByLabelText("Total amount"), "500");
  await user.click(screen.getByRole("button", { name: "+ Add line item" }));
  await user.clear(screen.getByLabelText("Item 1"));
  await user.type(screen.getByLabelText("Item 1"), "200");
  await user.click(screen.getByRole("button", { name: "Remove line item 1" }));
  await user.clear(screen.getByLabelText("Total amount"));

  await user.click(screen.getByText("Extracted source text"));
  expect(screen.getByLabelText("Source text")).toHaveAttribute("readonly");

  // Remove a document tab
  await user.click(
    screen.getByRole("button", { name: "Remove document-1.pdf" }),
  );
  expect(
    screen.queryByRole("tab", { name: /document-1\.pdf/ }),
  ).not.toBeInTheDocument();
});
