import Link from "next/link";
import { Button } from "@/components/ui/button";
import { logoutAction } from "@/app/admin/actions";

const LINKS = [
  { href: "/admin", label: "Dashboard" },
  { href: "/admin/voters", label: "Voters" },
  { href: "/admin/participants", label: "Participants" },
  { href: "/admin/codes", label: "Codes" },
  { href: "/admin/results", label: "Results" },
  { href: "/admin/audit", label: "Audit log" },
];

export function AdminNav() {
  return (
    <header className="no-print border-b">
      <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
        <Link href="/admin" className="font-semibold">
          FORTIS 2026 Admin
        </Link>
        <nav aria-label="Admin" className="flex flex-wrap items-center gap-4 text-sm">
          {LINKS.map((link) => (
            <Link key={link.href} href={link.href} prefetch={false} className="underline-offset-4 hover:underline">
              {link.label}
            </Link>
          ))}
          <form action={logoutAction}>
            <Button type="submit" variant="outline" size="sm">
              Sign out
            </Button>
          </form>
        </nav>
      </div>
    </header>
  );
}
