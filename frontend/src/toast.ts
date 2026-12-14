import { createContext, useContext } from "react";

export type ToastTone = "success" | "error" | "info";
export type Notify = (text: string, tone?: ToastTone) => () => void;
export const ToastContext = createContext<Notify | null>(null);

export function useToast(): Notify {
  const notify = useContext(ToastContext);
  if (!notify) throw new Error("Notifications require ToastProvider.");
  return notify;
}
