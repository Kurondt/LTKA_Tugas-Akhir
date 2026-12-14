import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useToast } from "../toast";
import { ToastProvider } from "./ToastProvider";

function Actions() {
  const notify = useToast();
  return (
    <>
      <button onClick={() => notify("Saved successfully.", "success")}>
        Save
      </button>
      <button
        onClick={() => notify("<script>untrusted error</script>", "error")}
      >
        Fail
      </button>
      <button onClick={() => notify("Reference list updated.")}>Inform</button>
    </>
  );
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test("announces results, renders source strings safely, expires success messages, and dismisses errors", async () => {
  render(
    <ToastProvider>
      <Actions />
    </ToastProvider>,
  );
  fireEvent.click(screen.getByText("Save"));
  fireEvent.click(screen.getByText("Fail"));
  expect(screen.getByRole("status")).toHaveTextContent("Saved successfully.");
  const error = screen.getByRole("alert");
  expect(error).toHaveTextContent("<script>untrusted error</script>");
  expect(document.querySelector("script")).toBeNull();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(screen.getByRole("status")).toHaveClass("toast-exiting");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(220);
  });
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  expect(error).toBeVisible();
  fireEvent.click(
    within(error).getByRole("button", { name: "Dismiss notification" }),
  );
  expect(error).toHaveClass("toast-exiting");
  expect(within(error).getByRole("button")).toBeDisabled();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(219);
  });
  expect(error).toBeInTheDocument();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("keeps a toast available while hovered or focused and resumes expiry after both leave", async () => {
  render(
    <ToastProvider>
      <Actions />
    </ToastProvider>,
  );
  fireEvent.click(screen.getByText("Save"));
  const toast = screen.getByRole("status");
  const close = within(toast).getByRole("button");
  fireEvent.mouseEnter(toast);
  fireEvent.focus(close);
  fireEvent.mouseLeave(toast);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15000);
  });
  expect(toast).toBeInTheDocument();
  fireEvent.blur(close);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(220);
  });
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
});

test("expires information after five seconds and errors after eight seconds", async () => {
  render(
    <ToastProvider>
      <Actions />
    </ToastProvider>,
  );
  fireEvent.click(screen.getByText("Inform"));
  fireEvent.click(screen.getByText("Fail"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(4999);
  });
  expect(screen.getByRole("status")).toHaveTextContent(
    "Reference list updated.",
  );
  expect(screen.getByRole("alert")).toBeVisible();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(screen.getByRole("status")).toHaveClass("toast-exiting");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(220);
  });
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2779);
  });
  expect(screen.getByRole("alert")).toBeVisible();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(screen.getByRole("alert")).toHaveClass("toast-exiting");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(220);
  });
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
