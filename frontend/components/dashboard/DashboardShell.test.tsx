import { render, waitFor } from "@testing-library/react";
import { useRouter } from "next/navigation";
import { beforeEach, expect, it, vi } from "vitest";
import DashboardShell from "./DashboardShell";
import { api } from "@/lib/api";

vi.mock("@/lib/api");

const page = vi.hoisted(() => ({ path: "", search: "" }));

vi.mock("next/navigation", () => {
  const router = { replace: vi.fn() };
  return {
    usePathname: () => page.path,
    useRouter: () => router,
    useSearchParams: () => new URLSearchParams(page.search),
  };
});

beforeEach(() => {
  vi.mocked(api.getAuthStatus).mockResolvedValue({ authenticated: false });
});

/** Opens a page while signed out and returns the address it redirects to. */
async function redirectFrom(path: string, search: string) {
  Object.assign(page, { path, search });
  const { replace } = useRouter();
  vi.mocked(replace).mockClear();
  render(<DashboardShell>Leads</DashboardShell>);
  await waitFor(() => expect(replace).toHaveBeenCalledTimes(1));
  return new URL(vi.mocked(replace).mock.calls[0][0], "http://localhost:3000");
}

it("takes the reason for a failed sign-in to the login page", async () => {
  const url = await redirectFrom("/dashboard", "auth=failure&error=Google+said+100%25+no+%26+stopped.");

  expect(url.pathname).toBe("/login");
  expect(url.searchParams.get("auth")).toBe("failure");
  expect(url.searchParams.get("error")).toBe("Google said 100% no & stopped.");
});

it("keeps the reason when checking for sign-in fails", async () => {
  vi.mocked(api.getAuthStatus).mockRejectedValue(new Error("Network error"));

  const url = await redirectFrom("/dashboard", "auth=failure&error=Sign-in+failed");

  expect(url.pathname).toBe("/login");
  expect(url.searchParams.get("error")).toBe("Sign-in failed");
});

it("doesn't report a failed sign-in when there wasn't one", async () => {
  const url = await redirectFrom("/dashboard", "tab=proposals");

  expect(url.pathname).toBe("/login");
  expect(url.searchParams.has("auth")).toBe(false);
  expect(url.searchParams.has("error")).toBe(false);
});

it.each([
  { path: "/dashboard", search: "tab=proposals", next: "/dashboard?tab=proposals" },
  { path: "/admin", search: "", next: "/admin" },
  { path: "/dashboard", search: "tab=followups&auth=failure&error=Cancelled", next: "/dashboard?tab=followups" },
  { path: "/dashboard", search: "auth=failure&error=Cancelled", next: "/dashboard" },
])("remembers $next for after sign-in", async ({ path, search, next }) => {
  const url = await redirectFrom(path, search);

  expect(url.pathname).toBe("/login");
  expect(url.searchParams.get("next")).toBe(next);
});
