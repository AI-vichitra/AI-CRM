import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRouter } from "next/navigation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LoginPage from "./page";
import { api } from "@/lib/api";

vi.mock("@/lib/api");

const page = vi.hoisted(() => ({ params: new URLSearchParams() }));

vi.mock("next/navigation", () => {
  const router = { replace: vi.fn() };
  return { useRouter: () => router, useSearchParams: () => page.params };
});

function openLogin(search: string) {
  page.params = new URLSearchParams(search);
  render(<LoginPage />);
}

beforeEach(() => {
  vi.mocked(useRouter().replace).mockClear();
  vi.mocked(api.getAuthStatus).mockResolvedValue({ authenticated: false });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("shows a failed sign-in's reason when it has a % in it", async () => {
  openLogin("auth=failure&error=Google+is+100%25+busy%2C+try+again");

  expect(await screen.findByText("Google is 100% busy, try again")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Sign in with Google" })).toBeTruthy();
});

describe.each([
  { next: "/dashboard?tab=proposals", opens: "/dashboard?tab=proposals" },
  { next: "/admin", opens: "/admin" },
  { next: null, opens: "/dashboard" },
  { next: "", opens: "/dashboard" },
  { next: "dashboard?tab=proposals", opens: "/dashboard" },
  { next: "//evil.example", opens: "/dashboard" },
  { next: "/\\evil.example", opens: "/dashboard" },
  { next: "/\t/evil.example", opens: "/dashboard" },
  { next: "/.//evil.example", opens: "/dashboard" },
  { next: "/admin/..//evil.example", opens: "/dashboard" },
  { next: "//localhost:3000/admin", opens: "/dashboard" },
  { next: "//", opens: "/dashboard" },
  { next: "https://evil.example/", opens: "/dashboard" },
  { next: "javascript:alert(1)", opens: "/dashboard" },
])("when the saved screen is $next", ({ next, opens }) => {
  const search = next === null ? "" : new URLSearchParams({ next }).toString();

  it(`opens ${opens} if already signed in`, async () => {
    vi.mocked(api.getAuthStatus).mockResolvedValue({ authenticated: true, email: "asha@example.com" });

    openLogin(search);

    await waitFor(() => expect(useRouter().replace).toHaveBeenCalledTimes(1));
    expect(useRouter().replace).toHaveBeenCalledWith(opens);
  });

  it(`asks Google sign-in to return to ${opens}`, async () => {
    const location = { origin: "http://localhost:3000", href: "" };
    vi.stubGlobal("location", location);

    openLogin(search);
    await userEvent.click(await screen.findByRole("button", { name: "Sign in with Google" }));

    const url = new URL(location.href, location.origin);
    expect(url.pathname).toBe("/api/sheets/auth");
    expect(url.searchParams.get("mode")).toBe("login");
    expect(url.searchParams.get("redirect_url")).toBe(`http://localhost:3000${opens}`);
  });
});
