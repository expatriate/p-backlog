import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, type RouteObject } from "react-router";
import { BATCH_TASKS_LIMIT } from "../../core/api/contract";
import { makeTestApp, type TestApp, type TestAppOptions } from "../../server/testing/test-app";
import { AppRouter, routes } from "../app/App";
import { BacklogApiProvider, type BacklogApi, type EventStream } from "../app/backlog-api";
import { createApiClient } from "../api/client";
import { createQueryClient } from "../app/query-client";

export type RenderedApp = TestApp & {
  eventsReady: Promise<void>;
  user: ReturnType<typeof userEvent.setup>;
  router: ReturnType<typeof createMemoryRouter>;
  route: () => string;
};

export type ApiInterceptor = (path: string, init: RequestInit | undefined, passOn: () => Promise<Response>) => Promise<Response>;

export function interceptApi(intercept: ApiInterceptor): (app: TestApp) => void {
  return (app) => {
    const request = app.request;
    app.request = (path, init) => intercept(path, init, () => request(path, init));
  };
}

export const serverUnreachable = (): Promise<never> => Promise.reject(new TypeError("Failed to fetch"));

export const accessDenied = (): Response => Response.json({ errors: ["EACCES: permission denied"] }, { status: 500 });

export type RenderAppOptions = TestAppOptions & { beforeRender?: (app: TestApp) => void | Promise<void>; batchChunkSize?: number };

export async function renderApp(files: Record<string, string>, route = "/", appRoutes: RouteObject[] = routes, options: RenderAppOptions = {}): Promise<RenderedApp> {
  const { beforeRender, batchChunkSize = BATCH_TASKS_LIMIT, ...testAppOptions } = options;
  const backlog = await makeTestApp(files, testAppOptions);
  if (testAppOptions.transcriptsDir !== undefined) {
    await backlog.usage.scanOnce();
  }
  await beforeRender?.(backlog);
  const ready: PromiseWithResolvers<void> = Promise.withResolvers();
  const api: BacklogApi = {
    client: createApiClient((path, init) => backlog.request(path, init)),
    openEvents: serverEvents((path, init) => backlog.request(path, init), ready.resolve),
    batchChunkSize,
  };
  const queryClient = createQueryClient({ retries: 0 });
  const router = createMemoryRouter(appRoutes, { initialEntries: [route] });

  render(
    <QueryClientProvider client={queryClient}>
      <BacklogApiProvider api={api}>
        <AppRouter router={router} />
      </BacklogApiProvider>
    </QueryClientProvider>,
  );

  return {
    ...backlog,
    eventsReady: ready.promise,
    user: userEvent.setup(),
    router,
    route: () => `${router.state.location.pathname}${router.state.location.search}`,
  };
}

type Listener = Parameters<EventStream["addEventListener"]>[1];

function serverEvents(request: TestApp["request"], ready: () => void): () => EventStream {
  return () => {
    const listeners = new Map<string, Set<Listener>>();
    const fire = (type: string, data: unknown = "") => {
      listeners.get(type)?.forEach((listener) => listener(new MessageEvent(type, { data })));
      if (type === "ready") ready();
    };
    const reading = request("/api/events").then((opened) => opened.body?.pipeThrough(new TextDecoderStream()).getReader());
    void reading.then(async (reader) => {
      if (!reader) return;
      let buffered = "";
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
        buffered += chunk.value;
        const messages = buffered.split("\n\n");
        buffered = messages.pop() ?? "";
        for (const message of messages) fireMessage(message, fire);
      }
    });
    return {
      addEventListener: (type, listener) => listeners.set(type, (listeners.get(type) ?? new Set()).add(listener)),
      close: () => void reading.then((reader) => reader?.cancel()),
    };
  };
}

function fireMessage(message: string, fire: (type: string, data: string) => void): void {
  const field = (name: string) =>
    message
      .split("\n")
      .find((line) => line.startsWith(`${name}: `))
      ?.slice(name.length + 2);
  const type = field("event");
  if (type !== undefined) fire(type, field("data") ?? "");
}
