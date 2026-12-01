import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** Returns the path if it's on this site, or /dashboard if it isn't. */
export function getSafePath(path: string | null): string {
  if (!path?.startsWith("/")) return "/dashboard";
  // Browsers read "\" as "/", drop tabs and resolve "..", so "/\evil.example" and "/..//evil.example"
  // only show as another site ("//evil.example") after parsing.
  const { pathname, search } = new URL(window.location.origin + path);
  return pathname.startsWith("//") ? "/dashboard" : pathname + search;
}
