import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { isValidElement, type ReactNode } from "react";

const registration = vi.hoisted(() => ({
  needRefresh: false,
  offlineReady: false,
  setNeedRefresh: vi.fn<(value: boolean) => void>(),
  setOfflineReady: vi.fn<(value: boolean) => void>(),
  updateServiceWorker: vi.fn<(reloadPage?: boolean) => Promise<void>>(),
}));

// The real module only exists inside a Vite build with vite-plugin-pwa.
vi.mock("virtual:pwa-register/react", () => ({
  useRegisterSW: () => ({
    needRefresh: [registration.needRefresh, registration.setNeedRefresh],
    offlineReady: [registration.offlineReady, registration.setOfflineReady],
    updateServiceWorker: registration.updateServiceWorker,
  }),
}));

import { AppUpdateStatus, AppUpdateStatusView, useAppUpdateStatus } from "./AppUpdateStatus";

interface ButtonProps {
  children?: ReactNode;
  onClick?: () => void;
  "aria-label"?: string;
}

/** The text a node renders, for matching a button by its label. */
function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<ButtonProps>(node)) return textOf(node.props.children);
  return "";
}

/** Finds the first button whose text or aria-label is `name` in an element tree. */
function findButton(node: ReactNode, name: string): ButtonProps | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findButton(child, name);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<ButtonProps>(node)) return null;
  if (
    node.type === "button" &&
    (textOf(node.props.children) === name || node.props["aria-label"] === name)
  ) {
    return node.props;
  }
  return findButton(node.props.children, name);
}

/**
 * Renders the status the way the app does, and returns the view's element
 * tree so a test can press its buttons without a DOM.
 */
function renderStatusTree(): ReactNode {
  let tree: ReactNode = null;
  function Probe() {
    tree = AppUpdateStatusView(useAppUpdateStatus());
    return tree;
  }
  renderToStaticMarkup(<Probe />);
  return tree;
}

function press(name: string): void {
  const button = findButton(renderStatusTree(), name);
  expect(button, `${name} button`).not.toBeNull();
  button?.onClick?.();
}

describe("App update status", () => {
  beforeEach(() => {
    registration.needRefresh = false;
    registration.offlineReady = false;
    registration.setNeedRefresh.mockReset();
    registration.setOfflineReady.mockReset();
    registration.updateServiceWorker.mockReset();
    registration.updateServiceWorker.mockResolvedValue(undefined);
  });

  it("shows nothing but an empty live region while there is no news", () => {
    const markup = renderToStaticMarkup(<AppUpdateStatus />);
    expect(markup).toContain('role="status"');
    expect(markup).toContain('aria-live="polite"');
    expect(markup).not.toContain("A new version is ready.");
    expect(markup).not.toContain("Ready to work offline.");
    expect(markup).not.toContain("Dismiss");
  });

  it("offers Reload and Dismiss when a new version is waiting", () => {
    registration.needRefresh = true;
    const markup = renderToStaticMarkup(<AppUpdateStatus />);
    expect(markup).toContain("A new version is ready.");
    expect(markup).toContain(">Reload</button>");
    expect(markup).toContain('aria-label="Dismiss"');
    expect(markup).not.toContain("Ready to work offline.");
  });

  it("says once that the app works offline, with only a Dismiss button", () => {
    registration.offlineReady = true;
    const markup = renderToStaticMarkup(<AppUpdateStatus />);
    expect(markup).toContain("Ready to work offline.");
    expect(markup).toContain('aria-label="Dismiss"');
    expect(markup).not.toContain("Reload");
  });

  it("switches to the waiting version when Reload is pressed", () => {
    registration.needRefresh = true;
    press("Reload");
    expect(registration.updateServiceWorker).toHaveBeenCalledTimes(1);
  });

  it("hides the status when Dismiss is pressed", () => {
    registration.needRefresh = true;
    press("Dismiss");
    expect(registration.setNeedRefresh).toHaveBeenCalledWith(false);
    expect(registration.setOfflineReady).toHaveBeenCalledWith(false);
    expect(registration.updateServiceWorker).not.toHaveBeenCalled();
  });
});
