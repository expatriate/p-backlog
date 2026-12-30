import { act, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { SaveOutcome } from "./save-outcome";
import { useDraft } from "./use-draft";

const SAVED: SaveOutcome = { kind: "saved" };
const FAILED: SaveOutcome = { kind: "failed" };

function Field({ serverValue }: { serverValue: string }) {
  const { ref, value, set } = useDraft(serverValue, (text) => text.trim());
  return <input ref={ref} aria-label="поле" value={value} onChange={(event) => set(event.target.value)} />;
}

describe("useDraft", () => {
  it("подхватывает новое значение с сервера, пока поле не в фокусе", async () => {
    const { rerender } = render(<Field serverValue="Первое" />);
    const field = screen.getByRole("textbox", { name: "поле" });
    expect(field).toHaveProperty("value", "Первое");

    rerender(<Field serverValue="Второе" />);

    expect(field).toHaveProperty("value", "Второе");
  });

  it("не затирает то, что пользователь печатает прямо сейчас", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Field serverValue="Первое" />);
    const field = screen.getByRole("textbox", { name: "поле" });

    await user.clear(field);
    await user.type(field, "Черновик");
    rerender(<Field serverValue="Второе" />);

    expect(field).toHaveProperty("value", "Черновик");
  });

  it("после двух упавших сохранений подряд повтор отправляет последний текст, а не выдаёт ложный конфликт", async () => {
    const answers: ((saved: boolean) => void)[] = [];
    const sent: string[] = [];
    const save = (text: string) => {
      sent.push(text);
      return new Promise<SaveOutcome>((resolve) => answers.push((saved) => resolve(saved ? SAVED : FAILED)));
    };
    const { result } = renderHook(() => useDraft("исходное"));

    act(() => result.current.set("x"));
    act(() => result.current.commit(save));
    act(() => result.current.set("y"));
    act(() => result.current.commit(save));
    await act(async () => answers.forEach((answer) => answer(false)));
    act(() => result.current.commit(save));

    expect(sent).toEqual(["x", "y", "y"]);
    expect(result.current.conflicted).toBe(false);
  });

  it("правка x → y → x: упавшее первое сохранение «x» не принимается за последнее, и после успеха третьего поле сохранено", async () => {
    const answers: ((saved: boolean) => void)[] = [];
    const sent: string[] = [];
    const save = (text: string) => {
      sent.push(text);
      return new Promise<SaveOutcome>((resolve) => answers.push((saved) => resolve(saved ? SAVED : FAILED)));
    };
    const { result } = renderHook(() => useDraft("исходное"));

    for (const text of ["x", "y", "x"]) {
      act(() => result.current.set(text));
      act(() => result.current.commit(save));
    }
    await act(async () => answers[0]?.(false));
    await act(async () => answers[1]?.(true));
    await act(async () => answers[2]?.(true));

    expect(sent).toEqual(["x", "y", "x"]);
    expect([result.current.unsaved, result.current.failed]).toEqual([false, false]);
  });
});
