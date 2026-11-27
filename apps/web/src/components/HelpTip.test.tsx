import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { HelpTip } from "./HelpTip";

describe("HelpTip", () => {
  it("is a focusable term whose description screen readers get through aria-describedby", () => {
    const markup = renderToStaticMarkup(
      <HelpTip tip="Depth 16 is how far ahead the engine looked.">Depth 16</HelpTip>,
    );
    const describedBy = /aria-describedby="([^"]+)"/.exec(markup)?.[1];
    expect(describedBy).toBeTruthy();
    expect(markup).toMatch(/^<button type="button"/);
    expect(markup).toContain(">Depth 16</button>");
    // The description is in the page while the bubble is closed, so it is always read.
    expect(markup).toContain(
      `<span id="${describedBy}" class="sr-only">Depth 16 is how far ahead the engine looked.</span>`,
    );
    // No visible bubble until hover, focus or tap.
    expect(markup).not.toContain('role="tooltip"');
  });
});
