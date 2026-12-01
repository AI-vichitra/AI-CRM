"use client";

import React, { useState, Suspense } from "react";
import DashboardShell from "../../components/dashboard/DashboardShell";
import { User, Palette } from "lucide-react";
import { useTheme } from "next-themes";

import { api } from "../../lib/api";

export default function SettingsPage() {
  const [profile, setProfile] = React.useState({
    name: "Loading...",
    email: "Loading...",
    role: "CRM Administrator",
  });

  React.useEffect(() => {
    async function loadProfile() {
      try {
        const status = await api.getAuthStatus();
        if (status.authenticated) {
          setProfile({
            name: status.name || "Authorized User",
            email: status.email || "Google Account",
            role: "CRM Administrator",
          });
        }
      } catch (err) {
        console.error("Failed to load user profile in settings:", err);
      }
    }
    loadProfile();
  }, []);

  const { resolvedTheme, setTheme } = useTheme();
  // The theme is only known in the browser, so the server HTML and the first client render must match.
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => setMounted(true), []);
  const isDark = mounted && resolvedTheme === "dark";

  return (
    <Suspense fallback={
      <div className="flex h-screen w-screen items-center justify-center bg-[#0A0A0F] text-white">
        <div className="text-xs font-semibold tracking-[0.2em] uppercase text-gray-400">Loading Settings...</div>
      </div>
    }>
      <DashboardShell>
      <div className="space-y-8 max-w-3xl mx-auto animate-row-reveal">
        {/* Title */}
        <div>
          <h1 className="font-sans text-3xl text-gray-900 dark:text-white font-bold tracking-tight">System Settings</h1>
          <p className="text-xs text-[#888899] font-mono mt-1">Configure your personal preferences and dashboard interface options</p>
        </div>

        <div className="grid grid-cols-1 gap-6">
          {/* Profile Card */}
          <div className="obsidian-glass rounded-xl p-6 border border-[rgba(255,255,255,0.06)] bg-[#0C0C12]/20 shadow-xl space-y-4">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-indigo-500/10 rounded-lg border border-indigo-500/20 text-indigo-400">
                <User className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-gray-900 dark:text-white tracking-wide">User Profile</h3>
                <p className="text-xs text-[#888899]">Your personal account details</p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
              <div className="space-y-1.5 col-span-1">
                <label className="text-[10px] font-mono uppercase tracking-wider text-[#888899]">Full Name</label>
                <input
                  type="text"
                  value={profile.name}
                  disabled
                  className="w-full px-3.5 py-2 text-xs bg-[rgba(255,255,255,0.01)] border border-[rgba(255,255,255,0.04)] rounded-lg text-[#555566] font-mono outline-none cursor-not-allowed"
                />
              </div>

              <div className="space-y-1.5 col-span-1">
                <label className="text-[10px] font-mono uppercase tracking-wider text-[#888899]">Email Address</label>
                <input
                  type="email"
                  value={profile.email}
                  disabled
                  className="w-full px-3.5 py-2 text-xs bg-[rgba(255,255,255,0.01)] border border-[rgba(255,255,255,0.04)] rounded-lg text-[#555566] font-mono outline-none cursor-not-allowed"
                />
              </div>

              <div className="space-y-1.5 col-span-2">
                <label className="text-[10px] font-mono uppercase tracking-wider text-[#888899]">Access Role</label>
                <input
                  type="text"
                  value={profile.role}
                  disabled
                  className="w-full px-3.5 py-2 text-xs bg-[rgba(255,255,255,0.01)] border border-[rgba(255,255,255,0.04)] rounded-lg text-[#555566] font-mono outline-none cursor-not-allowed"
                />
              </div>
            </div>
          </div>

          {/* Preferences Card */}
          <div className="obsidian-glass rounded-xl p-6 border border-[rgba(255,255,255,0.06)] bg-[#0C0C12]/20 shadow-xl space-y-4">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-indigo-500/10 rounded-lg border border-indigo-500/20 text-indigo-400">
                <Palette className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-gray-900 dark:text-white tracking-wide">Display Options</h3>
                <p className="text-xs text-[#888899]">Choose the dark or light theme</p>
              </div>
            </div>

            <div className="space-y-4 pt-2 font-sans text-xs">
              <div className="flex items-center justify-between py-2">
                <div>
                  <p id="dark-mode-label" className="text-gray-900 dark:text-white font-medium">Dark Mode</p>
                  <p className="text-[10px] text-[#555566]">Switch between the dark and light theme</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={isDark}
                  aria-labelledby="dark-mode-label"
                  onClick={() => setTheme(isDark ? "light" : "dark")}
                  className={`w-8 h-4 rounded-full border relative flex items-center px-0.5 cursor-pointer ${
                    isDark ? "bg-emerald-500/20 border-emerald-500/40 justify-end" : "bg-gray-200 border-gray-300 justify-start"
                  }`}
                >
                  <div className={`w-3.5 h-3.5 rounded-full shadow-md ${isDark ? "bg-[#3CD395]" : "bg-gray-500"}`} />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </DashboardShell>
    </Suspense>
  );
}
