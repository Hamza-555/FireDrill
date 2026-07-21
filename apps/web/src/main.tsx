import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { router } from "./app/router";
import { AuthProvider } from "./lib/auth";
import { OrgProvider } from "./lib/org";
import "./index.css";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Live data comes over Realtime, so aggressive refetching just adds
      // noise and burns Supabase quota.
      refetchOnWindowFocus: false,
      staleTime: 30_000,
    },
  },
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <OrgProvider>
          <RouterProvider router={router} />
        </OrgProvider>
      </AuthProvider>
    </QueryClientProvider>
  </StrictMode>,
);
