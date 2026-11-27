import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AppLayout } from "./AppLayout";

function layout(drawerOpen: boolean): string {
  return renderToStaticMarkup(
    <AppLayout
      drawerOpen={drawerOpen}
      header={<nav>Grounded Chess</nav>}
      content={<button type="button">Scout again</button>}
      drawer={<aside aria-label="Hybrid Telemetry and Controls">Route log</aside>}
    />,
  );
}

/** The markup of the element that carries `inert`, or null when nothing is inert. */
function inertPart(markup: string): string | null {
  const start = markup.indexOf(" inert=");
  if (start === -1) return null;
  const open = markup.lastIndexOf("<div", start);
  const close = markup.indexOf("</main></div>", start);
  return markup.slice(open, close + "</main></div>".length);
}

describe("The page behind the Hybrid AI drawer", () => {
  it("is inert while the drawer is open, so a covered Scout again cannot swallow a click", () => {
    const covered = inertPart(layout(true));
    expect(covered).not.toBeNull();
    expect(covered).toContain('aria-hidden="true"');
    expect(covered).toContain("Scout again");
    expect(covered).toContain("Grounded Chess");
    // The drawer itself stays usable.
    expect(covered).not.toContain("Route log");
    expect(layout(true)).toContain("Route log");
  });

  it("is not inert while the drawer is closed", () => {
    expect(inertPart(layout(false))).toBeNull();
    expect(layout(false)).not.toContain("aria-hidden");
    expect(layout(false)).toContain("Scout again");
  });
});
