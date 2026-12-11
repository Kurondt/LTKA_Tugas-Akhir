import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import type { ClaimDocument } from "../api";
import { DocumentFormEditor } from "./DocumentFormEditor";

function Harness({ initial = [] }: { initial?: ClaimDocument[] }) {
  const [docs, setDocs] = useState<ClaimDocument[]>(initial);
  const [json, setJson] = useState(
    initial.length ? JSON.stringify(initial, null, 2) : "",
  );
  return (
    <DocumentFormEditor
      documents={docs}
      documentJSON={json}
      onDocumentsChange={(next) => {
        setDocs(next);
        setJson(JSON.stringify(next, null, 2));
      }}
      onJsonChange={setJson}
    />
  );
}

test("adds, edits, switches, and removes documents, line items, and JSON", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  expect(screen.getByText(/Extract uploaded files above/)).toBeInTheDocument();

  // Add 4 documents to exercise all default doc types
  await user.click(screen.getByRole("button", { name: "+ Add document" }));
  await user.click(screen.getByRole("button", { name: "+ Add document" }));
  await user.click(screen.getByRole("button", { name: "+ Add document" }));
  await user.click(screen.getByRole("button", { name: "+ Add document" }));

  // Switch back to first tab and edit fields
  await user.click(screen.getByRole("tab", { name: /document-1\.pdf/ }));
  await user.clear(screen.getByLabelText("Filename"));
  await user.type(screen.getByLabelText("Filename"), "form-1.pdf");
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

  // Edit extracted source text & advanced JSON
  await user.click(screen.getByText("Extracted source text"));
  await user.type(screen.getByLabelText("Source text"), "Raw OCR transcript");
  await user.click(screen.getByText("Advanced JSON"));
  const jsonInput = screen.getByLabelText("Review and correct structured data");
  expect((jsonInput as HTMLTextAreaElement).value).toContain(
    "Raw OCR transcript",
  );

  // Remove a document tab
  await user.click(screen.getByRole("button", { name: "Remove form-1.pdf" }));
  expect(
    screen.queryByRole("tab", { name: /form-1\.pdf/ }),
  ).not.toBeInTheDocument();
});
