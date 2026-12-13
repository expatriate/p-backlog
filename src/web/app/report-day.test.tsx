import type { TasksResponse } from "../../core/api/contract";
import { focusManager } from "@tanstack/react-query";
import { act, screen, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { projectFile, taskFile } from "../../core/store/testing/temp-dirs";
import { interceptApi, renderApp } from "../testing/render-app";

it.each(["полночь", "возврат после сна"])("%s обновляет отчёт и сигналы без правок в беклоге", async (event) => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date(2026, 8, 20, 23, 59, 45) });
  onTestFinished(() => {
    focusManager.setFocused(undefined);
    vi.useRealTimers();
  });
  const files = {
    "spa/project.md": projectFile("SPA"),
    "spa/SPA-1.md": taskFile("SPA-1", { created: "2026-09-20T12:00:00+03:00" }),
  };
  let reports = 0;
  let signals = 0;
  const wakingUp = event === "возврат после сна";
  const connect: PromiseWithResolvers<void> = Promise.withResolvers();
  const app = await renderApp(files, "/stats", undefined, {
    now: () => new Date(),
    beforeRender: interceptApi(async (path, _init, passOn) => {
      if (wakingUp && path === "/api/events") await connect.promise;
      if (path === "/api/stats") reports++;
      if (path === "/api/stats/signals") signals++;
      return passOn();
    }),
  });
  const today = await screen.findByRole("group", { name: "Задачи сегодня" });
  expect(today.textContent).toContain("+1");
  if (wakingUp) {
    await act(async () => {
      focusManager.setFocused(false);
      vi.setSystemTime(new Date(2026, 8, 21, 0, 0, 5));
      focusManager.setFocused(true);
      connect.resolve();
      await app.eventsReady;
    });
  } else {
    await app.eventsReady;
    await act(() => vi.advanceTimersByTimeAsync(16_000));
  }
  await waitFor(() => expect(today.textContent).toContain("+0"));
  expect(reports).toBe(2);
  expect(signals).toBe(2);
});

it("повторное подключение сразу после ночного обновления «Кода» не загружает его второй раз", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date(2026, 8, 20, 23, 59, 45) });
  onTestFinished(() => void vi.useRealTimers());
  const events = new TransformStream<Uint8Array>();
  const writer = events.writable.getWriter();
  let reports = 0;
  let projects = 0;
  const app = await renderApp({ "spa/project.md": projectFile("SPA"), "spa/SPA-1.md": taskFile("SPA-1") }, "/stats/code", undefined, {
    now: () => new Date(),
    beforeRender: interceptApi(async (path, _init, passOn) => {
      if (path === "/api/events") return new Response(events.readable);
      if (path === "/api/stats/code") reports++;
      if (path === "/api/projects") projects++;
      return passOn();
    }),
  });
  const { revision } = (await (await app.request("/api/tasks")).json()) as TasksResponse;
  const ready = () => writer.write(new TextEncoder().encode(`event: ready\ndata: ${JSON.stringify(revision)}\n\n`));
  await ready();
  await app.eventsReady;
  await screen.findByText("Долг не лежит в коде, который меняли за 90 дней");
  await act(() => vi.advanceTimersByTimeAsync(16_000));
  await waitFor(() => expect(reports).toBe(2));
  const before = projects;
  await ready();
  await waitFor(() => expect(projects).toBeGreaterThan(before));
  expect(reports).toBe(2);
  await writer.close();
});
