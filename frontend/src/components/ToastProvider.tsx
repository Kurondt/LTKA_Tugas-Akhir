import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ToastContext } from "../toast";
import type { Notify, ToastTone } from "../toast";

interface Notification {
  id: number;
  text: string;
  tone: ToastTone;
  closing: boolean;
}

function Toast({
  notification,
  dismiss,
  remove,
}: {
  notification: Notification;
  dismiss: (id: number) => void;
  remove: (id: number) => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (notification.closing) {
      const timer = window.setTimeout(() => remove(notification.id), 220);
      return () => window.clearTimeout(timer);
    }
    if (hovered || focused) return;
    const timer = window.setTimeout(
      () => dismiss(notification.id),
      notification.tone === "error" ? 8000 : 5000,
    );
    return () => window.clearTimeout(timer);
  }, [
    dismiss,
    remove,
    notification.id,
    notification.tone,
    notification.closing,
    hovered,
    focused,
  ]);
  return (
    <div
      className={`toast toast-${notification.tone}${notification.closing ? " toast-exiting" : ""}`}
      role={notification.tone === "error" ? "alert" : "status"}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget))
          setFocused(false);
      }}
    >
      <p>{notification.text}</p>
      <button
        type="button"
        className="toast-dismiss"
        aria-label="Dismiss notification"
        disabled={notification.closing}
        onClick={() => dismiss(notification.id)}
      >
        ×
      </button>
    </div>
  );
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const nextId = useRef(0);
  const dismiss = useCallback(
    (id: number) =>
      setNotifications((items) =>
        items.map((item) =>
          item.id === id ? { ...item, closing: true } : item,
        ),
      ),
    [],
  );
  const remove = useCallback(
    (id: number) =>
      setNotifications((items) => items.filter((item) => item.id !== id)),
    [],
  );
  const notify: Notify = useCallback(
    (text, tone = "info") => {
      const id = ++nextId.current;
      setNotifications((items) => [
        ...items.slice(-4),
        { id, text, tone, closing: false },
      ]);
      return () => dismiss(id);
    },
    [dismiss],
  );
  return (
    <ToastContext.Provider value={notify}>
      {children}
      <section className="toast-stack" aria-label="Notifications">
        {notifications.map((notification) => (
          <Toast
            key={notification.id}
            notification={notification}
            dismiss={dismiss}
            remove={remove}
          />
        ))}
      </section>
    </ToastContext.Provider>
  );
}
