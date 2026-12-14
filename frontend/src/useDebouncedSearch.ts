import { useEffect, useState } from "react";

export function useDebouncedSearch(value: string, scope: string | null = null) {
  const [settled, setSettled] = useState({ value, scope });

  useEffect(() => {
    const timer = window.setTimeout(() => setSettled({ value, scope }), 300);
    return () => window.clearTimeout(timer);
  }, [value, scope]);

  return settled.scope === scope ? settled.value : "";
}
