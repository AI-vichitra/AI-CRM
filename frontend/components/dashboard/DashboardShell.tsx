"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  LayoutDashboard,
  Compass,
  Database,
  Settings,
  HelpCircle,
  LogOut,
  Send,
  Calendar,
  Megaphone,
  PhoneOutgoing,
  Inbox,
  Landmark
} from "lucide-react";
import { ThemeToggle } from "../ThemeToggle";
import { api } from "../../lib/api";

interface DashboardShellProps {
  children: React.ReactNode;
  // Called before any sidebar navigation (including Sign Out) actually happens. Returning false
  // cancels it - the page uses this to confirm away unsaved table edits before they're lost.
  onBeforeNavigate?: () => boolean;
}

// Check if email domain is a public/personal email provider
function isWorkEmail(email: string): boolean {
  return true; // Bypass work-email restriction to allow personal Google accounts
}


export default function DashboardShell({ children, onBeforeNavigate }: DashboardShellProps) {
  const guardNav = (e: React.MouseEvent) => {
    if (onBeforeNavigate && !onBeforeNavigate()) e.preventDefault();
  };
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const currentTab = searchParams.get("tab") || "dashboard";
  const [user, setUser] = useState<{ name: string; email: string; picture: string } | null>(null);
  const [loading, setLoading] = useState(true);

  // Google sign-in returns to this page, even when it fails, so the reason has to be passed on from here.
  const getLoginUrl = () => {
    const params = new URLSearchParams();
    const pageParams = new URLSearchParams(searchParams.toString());
    for (const name of ["auth", "error"]) {
      const value = pageParams.get(name);
      if (value) params.set(name, value);
      pageParams.delete(name);
    }
    const query = pageParams.toString();
    params.set("next", query ? `${pathname}?${query}` : pathname);
    return `/login?${params}`;
  };

  useEffect(() => {
    let isRedirecting = false;
    async function checkAuth() {
      try {
        const status = await api.getAuthStatus();
        if (!status.authenticated) {
          isRedirecting = true;
          router.replace(getLoginUrl());
        } else if (status.email && !isWorkEmail(status.email)) {
          isRedirecting = true;
          await api.signOut();
          router.replace("/login?error=work_email_required");
        } else {
          setUser({
            name: status.name || "Authorized User",
            email: status.email || "Google Account",
            picture: status.picture || "https://images.unsplash.com/photo-1494790108377-be9c29b29330?auto=format&fit=crop&w=100&q=80"
          });
        }
      } catch (err) {
        isRedirecting = true;
        router.replace(getLoginUrl());
      } finally {
        // Only stop loading if we are NOT redirecting away
        if (!isRedirecting) {
          setLoading(false);
        }
      }
    }
    checkAuth();
  }, [router]);

  const navigation = [
    { name: "Dashboard", href: "/dashboard?tab=dashboard", icon: LayoutDashboard, key: "dashboard" },
    { name: "Outbound", href: "/dashboard?tab=active_leads", icon: PhoneOutgoing, key: "active_leads" },
    { name: "Inbound", href: "/dashboard?tab=internal_leads", icon: Inbox, key: "internal_leads" },
    { name: "PR", href: "/dashboard?tab=pr_leads", icon: Megaphone, key: "pr_leads" },
    { name: "Government", href: "/dashboard?tab=tenders", icon: Landmark, key: "tenders" },
    // { name: "Proposal Tracker", href: "/dashboard?tab=proposals", icon: Send, key: "proposals" },
    { name: "Data Platform", href: "/dashboard?tab=data", icon: Database, key: "data" },
    { name: "Follow-Ups", href: "/dashboard?tab=followups", icon: Calendar, key: "followups" },
  ];

  const handleSignOut = async () => {
    try {
      await api.signOut();
      router.replace("/login");
    } catch (err) {
      router.replace("/login");
    }
  };

  if (loading) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[#0A0A0F] text-white">
        <div className="flex flex-col items-center gap-4">
          <div className="relative flex h-10 w-10">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
            <span className="relative inline-flex rounded-full h-10 w-10 bg-emerald-500 flex items-center justify-center">
              <svg className="w-5 h-5 text-black" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <circle cx="12" cy="12" r="10" strokeDasharray="3 3" />
                <circle cx="12" cy="12" r="2" fill="currentColor" />
              </svg>
            </span>
          </div>
          <span className="text-xs font-semibold tracking-[0.2em] uppercase text-gray-400">Verifying Workspace...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen bg-white dark:bg-[#0A0A0F] font-sans transition-colors duration-150">
      {/* Sidebar */}
      <aside className="w-56 border-r border-gray-200 dark:border-[rgba(255,255,255,0.06)] bg-gray-50 dark:bg-[#08080C] flex flex-col justify-between shrink-0 transition-colors duration-150">
        <div>
          {/* Brand Logo & Theme Toggle */}
          <div className="p-5 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="w-6 h-6 rounded-full bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
                <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                  <circle cx="12" cy="12" r="10" strokeDasharray="3 3" />
                  <path d="M12 8a4 4 0 1 0 4 4" strokeLinecap="round" />
                  <circle cx="12" cy="12" r="2" fill="currentColor" />
                </svg>
              </div>
              <span className="font-sans text-xs tracking-[0.15em] font-bold text-gray-900 dark:text-white uppercase">
                UNIFYDATA
              </span>
            </div>
            <ThemeToggle />
          </div>

          {/* Nav Items */}
          <nav className="px-3 py-2 space-y-1">
            {navigation.map((item) => {
              const activeParam = searchParams.get("tab");
              const isActive = pathname === "/dashboard" && (
                activeParam === item.key ||
                (item.key === "dashboard" && !activeParam)
              );
              const Icon = item.icon;
              return (
                <Link
                  key={item.name}
                  href={item.href}
                  onClick={guardNav}
                  className={`flex items-center gap-3 px-3 py-2 rounded-lg text-xs font-medium transition-all duration-150 group relative ${
                    isActive
                      ? "text-emerald-700 dark:text-[#3CD395] bg-emerald-50 dark:bg-[#132A21] border border-emerald-200 dark:border-[#1E3F33]/40 shadow-[0_0_15px_rgba(16,185,129,0.02)] font-semibold"
                      : "text-gray-600 dark:text-[#888899] hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-[rgba(255,255,255,0.02)] border border-transparent"
                  }`}
                >
                  <Icon className={`w-4 h-4 transition-transform duration-150 group-hover:scale-105 ${isActive ? "text-emerald-600 dark:text-[#3CD395]" : "text-gray-400 dark:text-[#888899]"}`} />
                  {item.name}
                </Link>
              );
            })}

            <div className="my-4 border-t border-gray-200 dark:border-[rgba(255,255,255,0.06)]" />

            <Link
              href="/settings"
              onClick={guardNav}
              className={`flex items-center gap-3 px-3 py-2 rounded-lg text-xs font-medium transition-all duration-150 group relative ${
                pathname === "/settings"
                  ? "text-emerald-700 dark:text-[#3CD395] bg-emerald-50 dark:bg-[#132A21] border border-emerald-200 dark:border-[#1E3F33]/40 font-semibold"
                  : "text-gray-600 dark:text-[#888899] hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-[rgba(255,255,255,0.02)] border border-transparent"
              }`}
            >
              <Settings className={`w-4 h-4 transition-transform duration-150 group-hover:scale-105 ${pathname === "/settings" ? "text-emerald-600 dark:text-[#3CD395]" : "text-gray-400 dark:text-[#888899]"}`} />
              Settings
            </Link>

            <Link
              href="/dashboard?tab=help"
              onClick={guardNav}
              className={`flex items-center gap-3 px-3 py-2 rounded-lg text-xs font-medium transition-all duration-150 group relative ${
                pathname === "/dashboard" && searchParams.get("tab") === "help"
                  ? "text-emerald-700 dark:text-[#3CD395] bg-emerald-50 dark:bg-[#132A21] border border-emerald-200 dark:border-[#1E3F33]/40 font-semibold"
                  : "text-gray-600 dark:text-[#888899] hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-[rgba(255,255,255,0.02)] border border-transparent"
              }`}
            >
              <HelpCircle className={`w-4 h-4 transition-transform duration-150 group-hover:scale-105 ${pathname === "/dashboard" && searchParams.get("tab") === "help" ? "text-emerald-600 dark:text-[#3CD395]" : "text-gray-400 dark:text-[#888899]"}`} />
              Help
            </Link>
          </nav>
        </div>

        {/* User Profile Card at Bottom */}
        <div className="p-4 border-t border-gray-200 dark:border-[rgba(255,255,255,0.06)] flex items-center justify-between">
          <div className="flex items-center gap-2.5 min-w-0">
            <img 
              src={user?.picture} 
              alt={user?.name} 
              className="w-8 h-8 rounded-full object-cover border border-gray-200 dark:border-[rgba(255,255,255,0.1)]"
            />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-gray-900 dark:text-white truncate leading-tight">{user?.name}</p>
              <p className="text-[10px] text-gray-400 dark:text-[#555566] truncate font-mono mt-0.5">{user?.email}</p>
            </div>
          </div>
          <button
            onClick={() => {
              if (!onBeforeNavigate || onBeforeNavigate()) handleSignOut();
            }}
            className="p-1 rounded text-gray-400 dark:text-[#555566] hover:text-red-400 hover:bg-gray-100 dark:hover:bg-white/5 transition-colors cursor-pointer"
            title="Sign Out"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex-1 flex flex-col min-h-screen overflow-x-hidden">
        {/* Core Layout Page Content */}
        <div className="flex-1 p-6 overflow-y-auto">
          {children}
        </div>
      </main>
    </div>
  );
}
