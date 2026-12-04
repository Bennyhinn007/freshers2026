import Link from "next/link";

/** Simple previous/next links that keep the other query parameters. */
export function Pagination({
  basePath,
  page,
  total,
  pageSize,
  params,
}: {
  basePath: string;
  page: number;
  total: number;
  pageSize: number;
  params: Record<string, string>;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const href = (p: number) => {
    const search = new URLSearchParams({ ...params, page: String(p) });
    return `${basePath}?${search.toString()}`;
  };
  return (
    <nav aria-label="Pagination" className="flex items-center gap-4 text-sm">
      {page > 1 ? (
        <Link href={href(page - 1)} prefetch={false} className="underline">
          Previous
        </Link>
      ) : null}
      <span>
        Page {Math.min(page, pages)} of {pages} ({total} total)
      </span>
      {page < pages ? (
        <Link href={href(page + 1)} prefetch={false} className="underline">
          Next
        </Link>
      ) : null}
    </nav>
  );
}
