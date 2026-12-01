import { act, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import "./test-utils";
import DashboardPage from "./page";
import { useRouter } from "next/navigation";
import { Toaster } from "sonner";

// The real API module runs, and only the server's replies are replaced.
vi.mock("@/lib/api", { spy: true });

async function openWhileSignedOut(dataStatus: number) {
  vi.stubGlobal("fetch", async (url: string) =>
    url === "/api/sheets/auth-status"
      ? Response.json({ authenticated: false })
      : Response.json({ detail: "Reply from the server" }, { status: dataStatus })
  );
  render(
    <>
      <DashboardPage />
      <Toaster />
    </>
  );
  await waitFor(() => expect(useRouter().replace).toHaveBeenCalledWith(expect.stringMatching(/^\/login\b/)));
  // Give an error message time to appear.
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
}

it("goes to the login page without an error message when signed out", async () => {
  await openWhileSignedOut(401);

  expect(screen.queryByText(/Reply from the server/)).toBeNull();
});

it("still shows other loading errors", async () => {
  await openWhileSignedOut(500);

  expect(screen.getByText(/Reply from the server/)).toBeTruthy();
});
