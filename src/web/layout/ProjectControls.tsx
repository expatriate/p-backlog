import { useRef, useState } from "react";
import type { Project } from "../../core/model/types";
import { useDeleteProject, useSetProjectActive } from "../app/queries";
import { ActionFailure } from "../app/RequestFailure";
import { useMessages } from "../i18n";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { IconButton } from "../ui/IconButton";
import styles from "./ProjectControls.module.css";

export function ProjectCheckbox({ project }: { project: Project }) {
  const { layout } = useMessages();
  const setActive = useSetProjectActive();

  return (
    <>
      <label className={styles.checkbox}>
        <input
          type="checkbox"
          checked={setActive.isPending ? setActive.variables.active : project.active}
          aria-busy={setActive.isPending || undefined}
          aria-disabled={setActive.isPending || undefined}
          aria-label={layout.checkboxLabel(project.name)}
          onChange={(event) => {
            if (!setActive.isPending) setActive.mutate({ id: project.id, active: event.target.checked });
          }}
        />
      </label>
      <ActionFailure className={styles.error} action={layout.setActiveFailed(setActive.variables?.active ?? false)} error={setActive.error} />
    </>
  );
}

export type ProjectDeleteButtonProps = { project: Project; taskCount: number | undefined; onDeleted: () => void };

export function ProjectDeleteButton({ project, taskCount, onDeleted }: ProjectDeleteButtonProps) {
  const { layout } = useMessages();
  const [confirming, setConfirming] = useState(false);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const deleteProject = useDeleteProject();

  return (
    <>
      <IconButton
        ref={deleteButton}
        label={layout.deleteButtonLabel(project.name)}
        aria-busy={deleteProject.isPending || undefined}
        aria-disabled={deleteProject.isPending || undefined}
        tone="danger"
        className={styles.delete}
        title={deleteProject.isPending ? layout.deletingProject(project.name) : layout.deleteButtonTitle}
        onClick={() => {
          if (!deleteProject.isPending) setConfirming(true);
        }}
      >
        {deleteProject.isPending ? (
          "…"
        ) : (
          <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.2h5.8l.6-8.2" />
          </svg>
        )}
      </IconButton>
      <ActionFailure className={styles.error} action={layout.deleteFailed} error={deleteProject.error} />
      <ConfirmDialog
        open={confirming}
        returnFocusTo={deleteButton}
        title={layout.deleteDialogTitle(project.name)}
        description={taskCount === undefined ? layout.deleteDialogDescriptionUnknown : layout.deleteDialogDescription(taskCount)}
        fieldLabel={layout.confirmWordLabel(project.id)}
        canConfirm={(typed) => typed === project.id}
        confirmLabel={layout.confirmLabel}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          deleteProject.mutate({ id: project.id, confirm: project.id }, { onSuccess: onDeleted });
        }}
      />
    </>
  );
}
