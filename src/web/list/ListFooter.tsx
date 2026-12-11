import type { RefObject } from "react";
import { BatchNotice } from "./BatchNotice";
import { BulkActions } from "./BulkActions";
import { useBatchResult } from "./use-batch-result";
import { useScrollSpaceFor } from "../ui/use-scroll-space";
import type { TaskSelection } from "./use-task-selection";
import styles from "./ListFooter.module.css";

export function ListFooter({ selection, ref }: { selection: TaskSelection; ref: RefObject<HTMLDivElement | null> }) {
  const batchResult = useBatchResult();
  useScrollSpaceFor(ref, "--list-footer-height");

  return (
    <div ref={ref} className={styles.footer}>
      <BatchNotice result={batchResult.result} noticeId={batchResult.noticeId} onResult={batchResult.show} />
      <BulkActions
        selection={selection}
        onDone={(result) => {
          selection.clear();
          batchResult.show(result);
        }}
      />
    </div>
  );
}
