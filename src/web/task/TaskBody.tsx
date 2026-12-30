import { Children, createContext, isValidElement, useContext, useMemo, useRef, type ComponentProps, type KeyboardEvent, type ReactElement, type ReactNode } from "react";
import Markdown, { type Components, type ExtraProps } from "react-markdown";
import { Link } from "react-router";
import remarkGfm from "remark-gfm";
import { checklistItems, type ChecklistItem } from "../../core/model/checklist";
import { useMessages } from "../i18n";
import { Button } from "../ui/Button";
import { cx } from "../ui/cx";
import type { SaveOutcome } from "../ui/save-outcome";
import { useRestoreFocus } from "../ui/use-restore-focus";
import { usePendingValue } from "./use-pending-value";
import type { BodyEditorView } from "./use-task-saving";
import styles from "./TaskBody.module.css";

export type TaskBodyProps = {
  body: string;
  editor: BodyEditorView;
  onEdit: (draft: string) => void;
  onCloseEditor: () => void;
  onCheck: (item: ChecklistItem, checked: boolean) => Promise<SaveOutcome>;
};

type Checklist = { items: ChecklistItem[]; onCheck: TaskBodyProps["onCheck"] };

const EDITOR_ROWS = 16;

const ChecklistContext = createContext<Checklist>({ items: [], onCheck: () => Promise.resolve({ kind: "failed" }) });

const InsideCodeBlock = createContext(false);

const MARKDOWN_COMPONENTS: Components = { a: MarkdownLink, table: MarkdownTable, li: MarkdownItem, pre: MarkdownPre, code: MarkdownCode };

const MARKDOWN_BLOCK_TYPES = new Set<ReactElement["type"]>(["p", "ul", "ol", "blockquote", "hr", "h1", "h2", "h3", "h4", "h5", "h6", MarkdownPre, MarkdownTable]);

const WEB_PATH = /^\/(?!\/)/;
const SERVER_PATH = /^\/(?:api|assets)(?:[/?#]|$)|^\/[^?#]*\.[\w-]+(?:[?#]|$)/;
const HTTP_URL = /^https?:/i;
const ANCHOR_OR_MAILTO = /^(#|mailto:)/i;

export function TaskBody({ body, editor, onEdit, onCloseEditor, onCheck }: TaskBodyProps) {
  const { ui, task: taskMessages } = useMessages();
  const items = useMemo(() => checklistItems(body), [body]);
  const markdown = useMemo(
    () => (
      <Markdown
        remarkPlugins={[remarkGfm]}
        remarkRehypeOptions={{
          footnoteLabel: taskMessages.footnotes,
          footnoteLabelProperties: { className: ["visually-hidden"] },
          footnoteBackLabel: (index, repeat) => taskMessages.footnoteBack(String(index + 1) + (repeat > 1 ? "-" + repeat : "")),
        }}
        components={MARKDOWN_COMPONENTS}
      >
        {body}
      </Markdown>
    ),
    [body, taskMessages],
  );
  const editButton = useRef<HTMLButtonElement>(null);
  const editorBox = useRef<HTMLDivElement>(null);
  const restoreFocusOnClose = useRestoreFocus(editButton, editorBox, editor.phase !== "closed");

  const closeEditor = () => {
    restoreFocusOnClose();
    onCloseEditor();
  };

  if (editor.phase !== "closed") {
    const save = async () => {
      if ((await editor.save()).kind === "saved") restoreFocusOnClose();
    };
    const saving = editor.phase === "saving";
    return (
      <div ref={editorBox} className={styles.editor}>
        <textarea autoFocus value={editor.text} aria-busy={saving} rows={EDITOR_ROWS} aria-label={taskMessages.description} onChange={(event) => onEdit(event.target.value)} />
        <div className={styles.editorActions}>
          <Button variant="primary" busy={saving} onClick={() => void save()}>
            {saving ? taskMessages.saving : taskMessages.save}
          </Button>
          <Button busy={saving} onClick={closeEditor}>
            {ui.cancel}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.body}>
      <div className={styles.markdown}>
        <ChecklistContext value={{ items, onCheck }}>{markdown}</ChecklistContext>
      </div>
      <Button ref={editButton} className={styles.edit} onClick={() => onEdit(body)}>
        {taskMessages.editDescription}
      </Button>
    </div>
  );
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- node must not reach the DOM as an attribute
function MarkdownLink({ node, href = "", ...props }: ComponentProps<"a"> & ExtraProps) {
  if (WEB_PATH.test(href)) return SERVER_PATH.test(href) ? <a {...props} href={href} /> : <Link {...props} to={href} />;
  if (HTTP_URL.test(href)) return <a {...props} href={href} target="_blank" rel="noreferrer" />;
  if (ANCHOR_OR_MAILTO.test(href)) return <a {...props} href={href} />;
  return <>{props.children}</>;
}

const HORIZONTAL_SCROLL_STEP = 40;

function scrollDescription(event: KeyboardEvent<HTMLElement>) {
  const area = event.currentTarget;
  if (event.target !== area || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || area.scrollWidth <= area.clientWidth) return;
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  event.preventDefault();
  area.scrollBy({ left: event.key === "ArrowLeft" ? -HORIZONTAL_SCROLL_STEP : HORIZONTAL_SCROLL_STEP });
}

function MarkdownTable({ children }: { children?: ReactNode }) {
  const { task } = useMessages();
  return (
    <div className={styles.tableScroll} data-quiet-scrollbar tabIndex={0} role="region" aria-label={task.descriptionTable} onKeyDown={scrollDescription}>
      <table>{children}</table>
    </div>
  );
}

function MarkdownPre({ children }: ComponentProps<"pre">) {
  const { task } = useMessages();
  return (
    <pre data-quiet-scrollbar tabIndex={0} role="region" aria-label={task.codeBlock} onKeyDown={scrollDescription}>
      <InsideCodeBlock value={true}>{children}</InsideCodeBlock>
    </pre>
  );
}

function MarkdownCode({ className, children }: ComponentProps<"code">) {
  const inBlock = useContext(InsideCodeBlock);
  return <code className={cx(!inBlock && "inline-code", className)}>{children}</code>;
}

function MarkdownItem({ node, children, id }: ComponentProps<"li"> & ExtraProps) {
  const { items, onCheck } = useContext(ChecklistContext);
  const line = (node?.position?.start.line ?? 0) - 1;
  const item = items.find((candidate) => candidate.line === line);
  if (!item) return <li id={id}>{children}</li>;
  return (
    <ChecklistRow key={item.line + ":" + item.text} item={item} onCheck={onCheck}>
      {children}
    </ChecklistRow>
  );
}

function ChecklistRow({ item, onCheck, children }: { item: ChecklistItem; onCheck: TaskBodyProps["onCheck"]; children: ReactNode }) {
  const mark = usePendingValue(item.checked, (checked) => onCheck(item, checked));
  const { label, continuation } = checkItemParts(children);
  return (
    <li className={styles.checkItem}>
      <label>
        <input type="checkbox" checked={mark.value} aria-label={hasMarkdownContent(label) ? undefined : item.text} onChange={(event) => void mark.change(event.target.checked)} />
        <span>{label}</span>
      </label>
      {hasMarkdownContent(continuation) && <div className={styles.continuation}>{continuation}</div>}
    </li>
  );
}

function hasMarkdownContent(parts: readonly ReactNode[]): boolean {
  return parts.some((part) => typeof part !== "string" || part.trim().length > 0);
}

function checkItemParts(children: ReactNode): { label: ReactNode[]; continuation: ReactNode[] } {
  const parts = Children.toArray(children);
  const blockIndex = parts.findIndex((part) => isValidElement(part) && MARKDOWN_BLOCK_TYPES.has(part.type));
  const inlineEnd = blockIndex === -1 ? parts.length : blockIndex;
  const firstBlock = parts[inlineEnd];
  const wrappedLabel = isValidElement<{ children?: ReactNode }>(firstBlock) && firstBlock.type === "p";
  return {
    label: withoutGfmCheckbox(wrappedLabel ? firstBlock.props.children : parts.slice(0, inlineEnd)),
    continuation: parts.slice(wrappedLabel ? inlineEnd + 1 : inlineEnd),
  };
}

function withoutGfmCheckbox(children: ReactNode): ReactNode[] {
  return Children.toArray(children).filter((child) => !(isValidElement(child) && child.type === "input"));
}
