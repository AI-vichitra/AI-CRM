import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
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
  vi.mocked(api.getAuthStatus).mockResolvedValue({ authenticated: false });
});

it("shows a failed sign-in's reason when it has a % in it", async () => {
  openLogin("auth=failure&error=Google+is+100%25+busy%2C+try+again");

  expect(await screen.findByText("Google is 100% busy, try again")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Sign in with Google" })).toBeTruthy();
});
