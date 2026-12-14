import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { KnowledgeBaseView } from "./KnowledgeBaseView";
import { ToastProvider } from "./ToastProvider";

const references = Array.from({ length: 130 }, (_, index) => ({
  filename: `policy-${String(index + 1).padStart(3, "0")}.pdf`,
  pages: 2,
  chunks: 3,
}));
const props = {
  canManage: false,
  busy: false,
  run: vi.fn(),
  onChanged: vi.fn(),
};

test("updates the reference search input immediately but filters only after the final 300 ms pause", async () => {
  vi.useFakeTimers();
  const { unmount } = render(
    <KnowledgeBaseView {...props} knowledge={references} />,
    {
      wrapper: ToastProvider,
    },
  );
  try {
    fireEvent.click(screen.getByRole("button", { name: "Page 3" }));
    const input = screen.getByLabelText("Filter references");
    fireEvent.change(input, { target: { value: "policy-001" } });
    expect(input).toHaveValue("policy-001");
    await act(() => vi.advanceTimersByTimeAsync(299));
    expect(screen.getByRole("button", { name: "Page 13" })).toBeVisible();
    fireEvent.change(input, { target: { value: "policy-013" } });
    await act(() => vi.advanceTimersByTimeAsync(299));
    expect(screen.getByRole("button", { name: "Page 13" })).toBeVisible();
    await act(() => vi.advanceTimersByTimeAsync(1));
    const table = screen.getByRole("table", { name: "Indexed references" });
    expect(within(table).getAllByRole("row")).toHaveLength(2);
    expect(
      within(table).getByRole("rowheader", { name: "policy-013.pdf" }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Page 1" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    fireEvent.change(input, { target: { value: "" } });
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(within(table).getAllByRole("row")).toHaveLength(11);
  } finally {
    unmount();
    vi.useRealTimers();
  }
});

test("navigates reference table pages by number and ellipsis with validated page input", async () => {
  const user = userEvent.setup();
  render(<KnowledgeBaseView {...props} knowledge={references} />, {
    wrapper: ToastProvider,
  });
  const navigation = screen.getByRole("navigation", {
    name: "Reference pagination",
  });
  expect(
    within(navigation).getByRole("button", { name: "Page 1" }),
  ).toHaveAttribute("aria-current", "page");
  await user.click(within(navigation).getByRole("button", { name: "Page 3" }));
  expect(
    screen.getByRole("rowheader", { name: "policy-021.pdf" }),
  ).toBeVisible();
  await user.click(
    within(navigation).getByRole("button", { name: "Jump to later page" }),
  );
  const dialog = screen.getByRole("dialog", { name: "Go to page" });
  const input = within(dialog).getByLabelText("Page number");
  expect(input).toHaveFocus();
  for (const value of [
    "",
    "0",
    "-1",
    "14",
    "1.5",
    "1e1",
    "abc",
    "9999999999999999999999",
  ]) {
    await user.clear(input);
    if (value) await user.type(input, value);
    await user.click(within(dialog).getByRole("button", { name: "Go" }));
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(dialog).toHaveTextContent("Enter a whole number from 1 to 13.");
    expect(
      screen.getByRole("rowheader", { name: "policy-021.pdf" }),
    ).toBeInTheDocument();
  }
  await user.clear(input);
  await user.type(input, "8{Enter}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(
    screen.getByRole("rowheader", { name: "policy-071.pdf" }),
  ).toBeVisible();
  expect(
    within(navigation).getByRole("button", { name: "Page 8" }),
  ).toHaveAttribute("aria-current", "page");
  expect(
    within(navigation).getByRole("button", { name: "Jump to earlier page" }),
  ).toBeVisible();
  expect(
    within(navigation).getByRole("button", { name: "Jump to later page" }),
  ).toBeVisible();
  await user.click(within(navigation).getByRole("button", { name: "Page 13" }));
  expect(
    screen.getByRole("rowheader", { name: "policy-121.pdf" }),
  ).toBeVisible();
  expect(
    within(navigation).getByRole("button", { name: "Next references" }),
  ).toBeDisabled();
  await user.type(screen.getByLabelText("Filter references"), "policy-001");
  expect(
    within(navigation).getByRole("button", { name: "Page 1" }),
  ).toHaveAttribute("aria-current", "page");
  await waitFor(() =>
    expect(
      within(navigation).queryByRole("button", { name: "Page 13" }),
    ).not.toBeInTheDocument(),
  );
});

test("cancels a page jump without navigating and checks the current page limit", async () => {
  const user = userEvent.setup();
  const { rerender } = render(
    <KnowledgeBaseView {...props} knowledge={references} />,
    { wrapper: ToastProvider },
  );
  await user.click(screen.getByRole("button", { name: "Jump to later page" }));
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }),
  );
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Jump to later page" }));
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  );
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Jump to later page" }));
  await user.type(screen.getByLabelText("Page number"), "13");
  rerender(
    <KnowledgeBaseView {...props} knowledge={references.slice(0, 80)} />,
  );
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Go",
    }),
  );
  expect(screen.getByLabelText("Page number")).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  expect(screen.getByRole("dialog")).toHaveTextContent(
    "Enter a whole number from 1 to 8.",
  );
});
