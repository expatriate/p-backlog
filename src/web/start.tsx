import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter } from "react-router";
import { AppRouter, routes } from "./app/App";
import { BacklogApiProvider, browserApi } from "./app/backlog-api";
import { createQueryClient } from "./app/query-client";
import "./styles/base.css";

export function startApp(): void {
  const root = document.getElementById("root");
  if (!root) throw new Error("root element is missing");

  const queryClient = createQueryClient();
  const router = createBrowserRouter(routes);

  createRoot(root).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <BacklogApiProvider api={browserApi}>
          <AppRouter router={router} />
        </BacklogApiProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
}
