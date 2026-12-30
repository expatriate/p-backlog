import { useEffect, useState } from "react";
import { checklistItems, toggleChecklistItem, type ChecklistItem } from "../../core/model/checklist";
import type { TaskChangesRequest } from "../../core/api/contract";
import { asError } from "../../core/errors";
import type { Task } from "../../core/model/types";
import { ApiError, apiErrorKind } from "../api/client";
import { useUpdateTask, type BodyEdit, type TaskChange, type UpdateTaskVariables } from "../app/task-saves";
import { useMessages } from "../i18n";
import type { SaveOutcome } from "../ui/save-outcome";
import { useLeaveGuard } from "../ui/use-leave-guard";
import { saveErrorText } from "../app/save-error";
import { useFieldDrafts } from "./use-field-drafts";

type SaveFailure = (error: Error) => SaveOutcome;

type BodyDraft = { text: string; from: BodyEdit };

type BodyEditor = { phase: "closed" } | { phase: "editing"; draft: BodyDraft; error: Error | null } | { phase: "saving"; draft: BodyDraft };

export type BodyEditorView = { phase: "closed" } | { phase: "editing" | "saving"; text: string; save: () => Promise<SaveOutcome> };

type LastSave = { kind: "idle" | "failed" } | { kind: "saved"; at: number };

type SaveStatus = LastSave | { kind: "saving" };

const CLOSED: BodyEditor = { phase: "closed" };

const SAVING: SaveStatus = { kind: "saving" };

const IDLE: LastSave = { kind: "idle" };

const FAILED = { kind: "failed" } as const;

const isConflict = (error: Error) => apiErrorKind(error) === "conflict";

export function useTaskSaving(task: Task) {
  const { app, task: taskMessages } = useMessages();
  const updateTask = useUpdateTask();
  const [bodyEditor, setBodyEditor] = useState<BodyEditor>(CLOSED);
  const [cardError, setCardError] = useState<Error | null>(null);
  const [savesInFlight, setSavesInFlight] = useState(0);
  const [lastSave, setLastSave] = useState<LastSave>(IDLE);
  const errorText = (error: Error) => saveErrorText(error, app, taskMessages);

  const cardFailure: SaveFailure = (error) => {
    setCardError(error);
    return FAILED;
  };
  const refsFailure: SaveFailure = (error) => (isConflict(error) ? cardFailure(error) : { kind: "fieldError", message: errorText(error) });
  const bodyFailure: SaveFailure = (error) => {
    setBodyEditor((editor) => failedBodySave(editor, error));
    return FAILED;
  };

  const saveFrom = async (onFailure: SaveFailure, variables: Omit<UpdateTaskVariables, "id">, onSaved?: (saved: Task) => void): Promise<SaveOutcome> => {
    setCardError(null);
    setLastSave(IDLE);
    setSavesInFlight((count) => count + 1);
    try {
      const { saved } = await updateTask.save({ id: task.id, ...variables });
      onSaved?.(saved);
      setLastSave(unlessFailed({ kind: "saved", at: Date.now() }));
      return { kind: "saved" };
    } catch (error) {
      setLastSave(FAILED);
      return onFailure(asError(error));
    } finally {
      setSavesInFlight((count) => count - 1);
    }
  };

  const taskOrigin: BodyEdit = { version: task.version, body: task.body };
  const editBody = (text: string) => setBodyEditor((editor) => withBodyText(editor, text, taskOrigin));

  const saveBody = (draft: BodyDraft): Promise<SaveOutcome> => {
    const { from, text } = draft;
    setBodyEditor({ phase: "saving", draft });
    return saveFrom(bodyFailure, { change: () => ({ body: text }), bodyEdit: from }, (saved) => setBodyEditor((editor) => editorAfterSave(editor, text, saved)));
  };

  const editor: BodyEditorView = bodyEditor.phase === "closed" ? bodyEditor : { phase: bodyEditor.phase, text: bodyEditor.draft.text, save: () => saveBody(bodyEditor.draft) };
  const bodyErrorText = (error: Error) => (isConflict(error) ? taskMessages.draftConflict : errorText(error));
  const bodyError = bodyEditor.phase === "editing" ? bodyEditor.error : null;
  const bodyAlert = bodyError === null ? null : bodyErrorText(bodyError);
  const saving = savesInFlight > 0;

  const { fields, refDrafts } = useTaskDrafts(task, bodyEditor, { saving, saveFailed: lastSave.kind === "failed" });

  return {
    fields,
    refDrafts,
    saveCheck: (item: ChecklistItem, checked: boolean) => saveFrom(cardFailure, { change: checkItem({ body: task.body, item, checked, conflict: taskMessages.taskConflict }) }),
    saveFields: (changes: TaskChangesRequest) => saveFrom(cardFailure, { change: () => changes }),
    saveRefs: (change: TaskChange) => saveFrom(refsFailure, { change }),
    body: { editor, edit: editBody, close: () => setBodyEditor(CLOSED) },
    alerts: distinctTexts([bodyAlert, cardError === null ? null : errorText(cardError), ...fields.alerts]),
    lastSave: saving ? SAVING : lastSave,
  };
}

function checkItem({ body, item, checked, conflict }: { body: string; item: ChecklistItem; checked: boolean; conflict: string }): TaskChange {
  return (fresh) => {
    const current = checklistItems(fresh.body);
    const target = current.find((candidate) => candidate.line === item.line);
    if (target?.text !== item.text || (body !== fresh.body && withoutChecks(body) !== withoutChecks(fresh.body))) throw new Error(conflict);
    return { body: target.checked === checked ? fresh.body : toggleChecklistItem(fresh.body, item.line) };
  };
}

function withoutChecks(body: string): string {
  const lines = body.split("\n");
  for (const { line, checked } of checklistItems(body)) if (checked) lines[line] = (lines[line] ?? "").replace(/\[[xX]\]/, "[ ]");
  return lines.join("\n");
}

function unlessFailed(saved: LastSave): (current: LastSave) => LastSave {
  return (current) => (current.kind === "failed" ? current : saved);
}

function withBodyText(editor: BodyEditor, text: string, taskOrigin: BodyEdit): BodyEditor {
  if (editor.phase === "closed") return { phase: "editing", draft: { text, from: taskOrigin }, error: null };
  return { ...editor, draft: { ...editor.draft, text } };
}

function editorAfterSave(editor: BodyEditor, sentText: string, { version, body }: BodyEdit): BodyEditor {
  if (editor.phase === "closed" || editor.draft.text === sentText) return CLOSED;
  return { phase: "editing", draft: { text: editor.draft.text, from: { version, body } }, error: null };
}

function failedBodySave(editor: BodyEditor, error: Error): BodyEditor {
  if (editor.phase === "closed") return editor;
  const current = error instanceof ApiError ? error.current : undefined;
  const from = current === undefined ? editor.draft.from : { version: current.version, body: current.body };
  return { phase: "editing", draft: { ...editor.draft, from }, error };
}

const SAVED_NOTE_MS = 2000;

export function useSaveNote(lastSave: SaveStatus): string {
  const { task: taskMessages } = useMessages();
  const [fadedAt, setFadedAt] = useState<number | null>(null);
  const savedAt = lastSave.kind === "saved" ? lastSave.at : null;

  useEffect(() => {
    if (savedAt === null) return;
    const timer = setTimeout(() => setFadedAt(savedAt), SAVED_NOTE_MS);
    return () => clearTimeout(timer);
  }, [savedAt]);

  if (lastSave.kind === "saving") return taskMessages.saving;
  return savedAt !== null && savedAt !== fadedAt ? taskMessages.saved : "";
}

function useTaskDrafts(task: Task, bodyEditor: BodyEditor, status: { saving: boolean; saveFailed: boolean }) {
  const { task: taskMessages } = useMessages();
  const fields = useFieldDrafts(task);
  const refDrafts = useRefDrafts();
  const bodyEditing = bodyEditor.phase !== "closed";
  useLeaveGuard(
    { unsaved: bodyEditing || fields.unsaved || refDrafts.unsaved, ...status },
    { ifUnsaved: bodyEditing ? taskMessages.leaveWithDraft : taskMessages.leaveWithFieldEdits, ifStillSaving: taskMessages.leaveWhileSaving },
  );
  return { fields, refDrafts };
}

function useRefDrafts() {
  const [blockedBy, setBlockedBy] = useState("");
  const [related, setRelated] = useState("");
  return {
    blockedBy: { draft: blockedBy, setDraft: setBlockedBy },
    related: { draft: related, setDraft: setRelated },
    unsaved: blockedBy.trim() !== "" || related.trim() !== "",
  };
}

function distinctTexts(texts: (string | null)[]): string[] {
  return [...new Set(texts.filter((text) => text !== null))];
}
