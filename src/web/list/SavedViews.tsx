import { useRef, useState, type SubmitEvent } from "react";
import { useMessages } from "../i18n";
import { Button } from "../ui/Button";
import { FieldError, useFieldError } from "../ui/FieldError";
import { Popover, POPOVER_INITIAL_FOCUS, useClosePopover } from "../ui/Popover";
import { SAVED_VIEW_NAME_LIMIT, useSavedViews } from "./use-saved-views";
import styles from "./SavedViews.module.css";

type SavedViewsProps = { scope: string; search: string; onApply: (search: string) => void };

export function SavedViews(props: SavedViewsProps) {
  const { list } = useMessages();

  return (
    <Popover trigger={list.savedViews}>
      <SavedViewsPanel {...props} />
    </Popover>
  );
}

function SavedViewsPanel({ scope, search, onApply }: SavedViewsProps) {
  const { list } = useMessages();
  const close = useClosePopover();
  const input = useRef<HTMLInputElement>(null);
  const { views, addView, removeView } = useSavedViews(scope);
  const [name, setName] = useState("");
  const [issue, setIssue] = useState<"duplicate" | "storage">();
  const field = useFieldError(issue === "duplicate" ? list.savedViewNameTaken : null);
  const trimmedName = name.trim();

  const save = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (trimmedName === "") return;
    const outcome = await addView({ name: trimmedName, search });
    if (outcome === "saved") close();
    else {
      setIssue(outcome);
      input.current?.focus();
    }
  };

  const remove = async (name: string) => {
    input.current?.focus();
    setIssue((await removeView(name)) ? undefined : "storage");
  };

  return (
    <>
      <form className={styles.form} onSubmit={(event) => void save(event)}>
        <label className={styles.label}>
          {list.savedViewName}
          <input
            ref={input}
            value={name}
            maxLength={SAVED_VIEW_NAME_LIMIT}
            onChange={(event) => {
              setName(event.target.value);
              setIssue(undefined);
            }}
            {...POPOVER_INITIAL_FOCUS}
            {...field.inputProps}
          />
        </label>
        <Button type="submit" variant="primary" unavailable={trimmedName === ""}>
          {list.saveView}
        </Button>
        <FieldError {...field.error} />
        {issue === "storage" && (
          <p className={styles.storageError} role="alert">
            {list.savedViewStorageError}
          </p>
        )}
      </form>
      {views.length > 0 && (
        <ul className={styles.views} data-quiet-scrollbar>
          {views.map((view) => (
            <SavedViewRow key={view.name} name={view.name} onApply={() => onApply(view.search)} onRemove={() => void remove(view.name)} />
          ))}
        </ul>
      )}
    </>
  );
}

type SavedViewRowProps = { name: string; onApply: () => void; onRemove: () => void };

function SavedViewRow({ name, onApply, onRemove }: SavedViewRowProps) {
  const { list } = useMessages();
  const close = useClosePopover();

  const apply = () => {
    onApply();
    close();
  };

  return (
    <li className={styles.row}>
      <Button className={styles.openView} onClick={apply}>
        {name}
      </Button>
      <Button className={styles.removeView} aria-label={list.removeSavedView(name)} onClick={onRemove}>
        {list.removeSavedViewAction}
      </Button>
    </li>
  );
}
