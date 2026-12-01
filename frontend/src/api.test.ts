import { afterEach, expect, test, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { api, documentsSchema, fileForm, post } from "./api";

afterEach(() => vi.unstubAllGlobals());

test("parses response defaults and preserves source text and currency", async () => {
  const source = "<script>synthetic source</script>";
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify([
            { filename: "claim.txt", currency: "USD", raw_text: source },
          ]),
        ),
      ),
    ),
  );
  const docs = await api(
    "/api/extract",
    documentsSchema,
    post({ title: "Synthetic claim" }),
  );
  expect(docs[0]).toMatchObject({
    currency: "USD",
    document_type: "other",
    item_amounts: [],
    raw_text: source,
  });
});

test.each([
  { detail: "AI worker unavailable.", expected: "AI worker unavailable." },
  {
    detail: [{ loc: ["body", "documents"], msg: "Invalid document" }],
    expected: "Invalid document",
  },
])(
  "preserves API errors without returning a successful result: $expected",
  async ({ detail, expected }) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify({ detail }), { status: 422 }),
        ),
      ),
    );
    await expect(api("/api/claims", documentsSchema)).rejects.toThrow(expected);
  },
);

test("rejects unsupported or malformed document response shapes", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify([{ filename: "claim.txt", total_amount: -1 }]),
        ),
      ),
    ),
  );
  await expect(api("/api/extract", documentsSchema)).rejects.toThrow();
});

test("validates upload limits before sending files", async () => {
  expect(() => fileForm(null)).toThrow("Select documents first.");
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  const user = userEvent.setup();
  const file = new File(["synthetic source"], "claim.txt", {
    type: "text/plain",
  });
  await user.upload(input, file);
  expect(fileForm(input.files).getAll("files")).toEqual([file]);
  await user.upload(
    input,
    Array.from({ length: 11 }, (_, i) => new File(["synthetic"], `${i}.txt`)),
  );
  expect(() => fileForm(input.files)).toThrow("Select at most 10 files.");
  await user.upload(
    input,
    new File([new Uint8Array(10 * 1024 * 1024 + 1)], "large.txt"),
  );
  expect(() => fileForm(input.files)).toThrow(
    "Each file must be at most 10 MB.",
  );
});
