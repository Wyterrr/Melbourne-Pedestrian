"use client";

import { useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { BarChart3, FileText, Map } from "lucide-react";
import AppOnboarding from "@/components/AppOnboarding";
import { DEFAULT_CITY_ID, resolveCityId } from "@/lib/cities";

const emptySubscribe = () => () => {};

const TABS = [
  { href: "/", label: "Carte 3D", shortLabel: "3D", icon: Map },
  { href: "/analytics", label: "Carte Analytique", shortLabel: "Analyse", icon: BarChart3 },
  { href: "/report", label: "Rapport", shortLabel: "Rapport", icon: FileText },
];

export default function AppTabNav() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const isClient = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
  const city = isClient
    ? resolveCityId(searchParams.get("city"))
    : DEFAULT_CITY_ID;

  return (
    <nav
      data-onboarding="navigation"
      aria-label="Navigation principale"
      className="fixed bottom-4 left-1/2 z-30 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-0.5 rounded-xl border-2 border-zinc-900/85 bg-white/94 p-1 shadow-[0_8px_24px_rgba(0,0,0,0.1)] backdrop-blur-md sm:gap-1 print:hidden"
    >
      {TABS.map(({ href, label, shortLabel, icon: Icon }) => {
        const active =
          href === "/" ? pathname === "/" : pathname.startsWith(href);
        const targetHref =
          city === "melbourne" ? href : `${href}?city=${city}`;
        return (
          <Link
            key={href}
            href={targetHref}
            aria-label={label}
            aria-current={active ? "page" : undefined}
            className={`inline-flex shrink-0 items-center gap-1 rounded-lg px-1.5 py-1.5 text-xs font-semibold transition sm:gap-1.5 sm:px-3 ${
              active
                ? "bg-zinc-900 text-white shadow-xs"
                : "text-zinc-700 hover:bg-zinc-100 hover:text-zinc-900"
            }`}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden whitespace-nowrap sm:inline">{label}</span>
            <span className="sm:hidden">{shortLabel}</span>
          </Link>
        );
      })}
      <AppOnboarding key={pathname} pathname={pathname} />
    </nav>
  );
}
