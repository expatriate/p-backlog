import type { TaskFilter } from "../../core/model/query";
import { useAllTasks } from "../app/all-tasks";
import { useMessages } from "../i18n";
import { MenuOption, MenuOptions } from "../ui/Menu";
import { useClosePopover } from "../ui/Popover";
import type { EpicChoices } from "./epic-choices";
import { EpicCount, EpicLabel } from "./EpicLabel";
import styles from "./EpicPicker.module.css";

type EpicSelection = TaskFilter["epic"];
type EpicOptionsProps = { choices: EpicChoices; selected: EpicSelection; onSelect: (epic: EpicSelection) => void };

export function EpicOptions({ choices, selected, onSelect }: EpicOptionsProps) {
  const { list } = useMessages();
  const { index } = useAllTasks();
  const closePopover = useClosePopover();
  const choose = (epic: EpicSelection) => {
    onSelect(epic);
    closePopover();
  };
  const foreignEpic = typeof selected === "string" && !choices.epics.some((epic) => epic.id === selected) ? selected : undefined;

  return (
    <MenuOptions label={list.epics}>
      <MenuOption pressed={selected === undefined} onChoose={() => choose(undefined)}>
        {list.anyEpic}
      </MenuOption>
      <MenuOption pressed={selected === null} onChoose={() => choose(null)}>
        {list.noEpic} <EpicCount count={choices.withoutEpicCount} />
      </MenuOption>
      {(choices.epics.length > 0 || foreignEpic !== undefined) && (
        <div className={styles.epics}>
          {foreignEpic !== undefined && (
            <MenuOption pressed onChoose={() => choose(foreignEpic)}>
              <EpicLabel id={foreignEpic} title={index.notLoaded.has(foreignEpic) ? list.epicNotLoaded : list.epicNotFound} tone={undefined} />
            </MenuOption>
          )}
          {choices.epics.map((epic) => (
            <MenuOption key={epic.id} pressed={selected === epic.id} onChoose={() => choose(epic.id)}>
              <EpicLabel id={epic.id} title={epic.title} tone={epic.tone} count={epic.taskCount} />
            </MenuOption>
          ))}
        </div>
      )}
    </MenuOptions>
  );
}
