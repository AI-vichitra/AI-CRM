import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "next-themes";
import { beforeEach, expect, it, vi } from "vitest";
import SettingsPage from "./page";
import { api } from "@/lib/api";

vi.mock("@/lib/api");
vi.mock("../../components/dashboard/DashboardShell", () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

beforeEach(() => {
  localStorage.clear();
  document.documentElement.className = "";
  vi.mocked(api.getAuthStatus).mockResolvedValue({ authenticated: true, name: "Asha Rao", email: "asha@example.com" });
});

function renderSettings(theme: "dark" | "light") {
  render(
    <ThemeProvider attribute="class" defaultTheme={theme} enableSystem={false}>
      <SettingsPage />
    </ThemeProvider>,
  );
  return screen.findByRole("switch", { name: /dark mode/i });
}

it("shows the current theme on the Dark Mode switch and changes it on click", async () => {
  const toggle = await renderSettings("light");
  expect(toggle.getAttribute("aria-checked")).toBe("false");

  await userEvent.click(toggle);
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(document.documentElement.classList.contains("dark")).toBe(true);

  await userEvent.click(toggle);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(document.documentElement.classList.contains("dark")).toBe(false);
});

it("starts on when the theme is dark, and works from the keyboard", async () => {
  const toggle = await renderSettings("dark");
  expect(toggle.getAttribute("aria-checked")).toBe("true");

  await userEvent.tab({ shift: true });
  while (document.activeElement !== toggle) await userEvent.tab();
  await userEvent.keyboard(" ");
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  await userEvent.keyboard("{Enter}");
  expect(toggle.getAttribute("aria-checked")).toBe("true");
});
