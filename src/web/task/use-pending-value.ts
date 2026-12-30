import { useState } from "react";
import type { SaveOutcome } from "../ui/save-outcome";

export function usePendingValue<T>(value: T, save: (next: T) => Promise<SaveOutcome>) {
  const [pending, setPending] = useState<{ value: T }>();
  const change = async (next: T) => {
    const sent = { value: next };
    setPending(sent);
    try {
      await save(next);
    } finally {
      setPending((current) => (current === sent ? undefined : current));
    }
  };
  return { value: pending ? pending.value : value, change };
}
