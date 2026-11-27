import type { ReactNode } from "react";

interface AppLayoutProps {
  drawerOpen: boolean;
  header: ReactNode;
  content: ReactNode;
  drawer: ReactNode;
}

/**
 * The page and the Hybrid AI drawer. While the drawer is open it covers the
 * page, so the page is `inert` (nothing under the drawer can be clicked or
 * focused, and Chrome drops it from the accessibility tree) and `aria-hidden`
 * (for tools that read the DOM rather than that tree). Without this, a click
 * aimed at a covered control (for example "Scout again", which sits under the
 * drawer) landed on the drawer and silently did nothing.
 */
export function AppLayout({ drawerOpen, header, content, drawer }: AppLayoutProps) {
  return (
    <div className="min-h-screen text-[var(--ink)] flex flex-col">
      <div
        className="flex-1 flex flex-col"
        inert={drawerOpen}
        aria-hidden={drawerOpen || undefined}
      >
        {header}
        <main className="flex-1 pb-10">{content}</main>
      </div>
      {drawer}
    </div>
  );
}
