import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { goToScreen, lead, openDashboard } from "./test-utils";
import DashboardPage from "./page";
import { useRouter } from "next/navigation";
import { Toaster } from "sonner";
import { api } from "@/lib/api";

// The real API module runs, and only the server's replies are replaced.
vi.mock("@/lib/api", { spy: true });

function replyAsSignedOut(dataStatus: number) {
  vi.stubGlobal("fetch", async (url: string) =>
    url === "/api/sheets/auth-status"
      ? Response.json({ authenticated: false })
      : Response.json({ detail: "Reply from the server" }, { status: dataStatus })
  );
}

async function openWhileSignedOut(dataStatus: number) {
  replyAsSignedOut(dataStatus);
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

describe("when the session ends after leads have loaded", () => {
  const sheets = { "Active Leads": [lead({ Company: "Acme" })] };

  beforeEach(() => {
    // Vitest restores the real API before each test, and openDashboard needs spies to set the first replies.
    (Object.keys(api) as (keyof typeof api)[]).forEach((name) => vi.spyOn(api, name));
  });

  async function openThenEndSession() {
    render(<Toaster />);
    const user = await openDashboard("active_leads", sheets);
    expect(screen.getByRole("button", { name: "Acme" })).toBeTruthy();
    expect(screen.queryByText(/API error 401/)).toBeNull();
    // From here on, the real API runs again and the server refuses it.
    vi.restoreAllMocks();
    replyAsSignedOut(401);
    return user;
  }

  it("shows the error after clicking Sync Now", async () => {
    const user = await openThenEndSession();

    await user.click(screen.getByRole("button", { name: "Sync Now" }));

    expect(await screen.findByText(/API error 401/)).toBeTruthy();
  });

  it("shows the error after changing screens", async () => {
    await openThenEndSession();

    await goToScreen("internal_leads");

    expect(await screen.findByText(/API error 401/)).toBeTruthy();
  });

  it("shows the error when it comes from a load that started before the leads appeared", async () => {
    render(<Toaster />);
    let endSession = () => {};
    vi.mocked(api.getDashboardSummary).mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          endSession = () => reject(Object.assign(new Error("API error 401: signed out"), { status: 401 }));
        })
    );
    const opened = openDashboard("internal_leads", sheets);
    await goToScreen("active_leads");
    await opened;
    expect(screen.getByRole("button", { name: "Acme" })).toBeTruthy();
    expect(screen.queryByText(/API error 401/)).toBeNull();

    endSession();

    expect(await screen.findByText(/API error 401/)).toBeTruthy();
  });
});
