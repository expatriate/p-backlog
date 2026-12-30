import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { useMessages } from "../i18n";
import { Button } from "../ui/Button";
import { cx } from "../ui/cx";
import { focusDropped } from "../ui/focus-dropped";
import { useNoticeLifetime } from "./use-notice-lifetime";
import footer from "./FooterPanel.module.css";

type UndoNoticeProps = {
  ref?: RefObject<HTMLDivElement | null>;
  className?: string | undefined;
  content: object | null;
  noticeId?: number;
  headline: string | null;
  busy: boolean;
  onUndo: (() => void) | undefined;
  onDismiss: () => void;
  failure: ReactNode;
  children?: ReactNode;
};

export function UndoNotice({ ref, className, content, noticeId, headline, busy, onUndo, onDismiss, failure, children }: UndoNoticeProps) {
  const { list } = useMessages();
  const localNotice = useRef<HTMLDivElement>(null);
  const notice = ref ?? localNotice;
  const summary = useRef<HTMLParagraphElement>(null);
  const undoButton = useRef<HTMLButtonElement>(null);
  useNoticeLifetime(notice, { content, paused: busy, expire: onDismiss });
  useEffect(() => {
    if (content !== null && focusDropped()) (undoButton.current ?? summary.current)?.focus({ preventScroll: true });
  }, [content]);

  return (
    <div ref={notice} className={content !== null ? cx(footer.panel, className) : "visually-hidden"}>
      <div role="status" className={footer.announcement}>
        {headline !== null && (
          <>
            <p key={noticeId} ref={summary} tabIndex={-1} className={footer.headline}>
              {headline}
            </p>
            {children}
            {onUndo && (
              <Button ref={undoButton} busy={busy} onClick={onUndo}>
                {list.undo}
              </Button>
            )}
          </>
        )}
      </div>
      {failure}
    </div>
  );
}
