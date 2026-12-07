import { z } from "zod";
import { storedJson, useStoredValue } from "../ui/use-stored-value";

export const SAVED_VIEW_NAME_LIMIT = 80;
const viewSchema = z.object({ name: z.string().trim().min(1).max(SAVED_VIEW_NAME_LIMIT), search: z.string() });
const savedViewsSchema = storedJson(z.array(viewSchema));

type SavedView = z.output<typeof viewSchema>;
type SaveOutcome = "duplicate" | "storage" | "saved";

export function useSavedViews(scope: string) {
  const key = "p-backlog.list.views:" + scope;
  const [stored, update] = useStoredValue(key, savedViewsSchema, "required");

  const addView = async (view: SavedView): Promise<SaveOutcome> =>
    withStorageLock(
      key,
      () => {
        const result: { outcome: SaveOutcome } = { outcome: "saved" };
        const name = view.name.toLowerCase();
        const saved = update((stored) => {
          if (stored?.some((existing) => existing.name.toLowerCase() === name) === true) {
            result.outcome = "duplicate";
            return undefined;
          }
          return [...(stored ?? []), view];
        });
        return saved ? result.outcome : "storage";
      },
      "storage",
    );

  const removeView = (name: string) => withStorageLock(key, () => update((stored) => stored?.filter((view) => view.name !== name)), false);
  return { views: stored ?? [], addView, removeView };
}

async function withStorageLock<T>(key: string, update: () => T, failed: T): Promise<T> {
  const { locks } = navigator as Partial<Navigator>;
  try {
    return locks === undefined ? update() : await locks.request(key, update);
  } catch (error) {
    if (error instanceof DOMException) return failed;
    throw error;
  }
}
