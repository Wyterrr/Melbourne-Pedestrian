"use client";

import { useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { BarChart3, FileText, Map } from "lucide-react";
import { DEFAULT_CITY_ID, resolveCityId } from "@/lib/cities";

const emptySubscribe = () => () => {};

const TABS = [
  { href: "/", label: "Carte 3D", icon: Map },
  { href: "/analytics", label: "Carte Analytique", icon: BarChart3 },
  { href: "/report", label: "Rapport", icon: FileText },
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
      aria-label="Navigation principale"
      className="fixed bottom-4 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1 rounded-xl border-2 border-zinc-900/85 bg-white/94 p-1 shadow-[0_8px_24px_rgba(0,0,0,0.1)] backdrop-blur-md print:hidden"
    >
      {TABS.map(({ href, label, icon: Icon }) => {
        const active =
          href === "/" ? pathname === "/" : pathname.startsWith(href);
        const targetHref =
          city === "melbourne" ? href : `${href}?city=${city}`;
        return (
          <Link
            key={href}
            href={targetHref}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              active
                ? "bg-zinc-900 text-white shadow-xs"
                : "text-zinc-700 hover:bg-zinc-100 hover:text-zinc-900"
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            <span>{label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
