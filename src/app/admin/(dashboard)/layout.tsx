import { AdminNav } from "@/components/admin/admin-nav";

/**
 * Admin shell. The layout itself renders no data; each page authorizes the
 * request (Auth server + admin allowlist) before loading anything.
 */
export default function AdminLayout({ children }: LayoutProps<"/admin">) {
  return (
    <>
      <AdminNav />
      {children}
    </>
  );
}
