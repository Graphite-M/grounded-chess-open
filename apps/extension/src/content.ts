import {
  canonicalLiveSnapshot,
  captureChessComBoard,
  detectChessComGameOver,
  resolveLiveAssistPolicy,
  type BoardSnapshot,
  type LiveAssistPolicy,
  type SpeedProfileId,
} from "@grounded-chess/chess-core";
import type { CoachModeOverride } from "@grounded-chess/hybrid-ai";
import {
  buildBlockedPolicyView,
  DEFAULT_MODE_OVERRIDE,
  DEFAULT_SPEED_PROFILE,
  overlayCarriesEngineOutput,
  type BackgroundToContentMessage,
  type ContentToBackgroundMessage,
  type OverlayView,
} from "./protocol.js";
import {
  createTriptychPanel,
  type TriptychPanelHandle,
} from "./triptych-panel.js";

const SETTLE_DEBOUNCE_MS = 140;
const POLL_INTERVAL_MS = 220;
const HEARTBEAT_RESEND_MS = 3500;

interface GroundedContentController {
  attach: (profile?: SpeedProfileId, mode?: CoachModeOverride) => void;
  detach: () => void;
  showPanel: () => void;
}

declare global {
  interface Window {
    __groundedChessContentController?: GroundedContentController;
  }
}

interface DockRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

if (!window.__groundedChessContentController) {
  let active = false;
  let panelHidden = false;
  let speedProfile: SpeedProfileId = DEFAULT_SPEED_PROFILE;
  let modeOverride: CoachModeOverride = DEFAULT_MODE_OVERRIDE;

  let panel: TriptychPanelHandle | null = null;
  let piecesSpritePromise: Promise<string | null> | null = null;

  let observedBoard: Element | null = null;
  let observedList: Element | null = null;
  let mutationObserver: MutationObserver | null = null;
  let resizeObserver: ResizeObserver | null = null;

  let pollTimer: number | null = null;
  let settleTimer: number | null = null;
  let layoutFrame: number | null = null;

  let snapshotSeq = 0;
  // "Review game" applies to one finished game: a path change or the result
  // disappearing from the page resets it.
  let reviewRequested = false;
  let reviewPath = "";
  let currentPolicy: LiveAssistPolicy = resolveLiveAssistPolicy(
    window.location.pathname,
    { gameOver: false },
  );
  let candidateSignature = "";
  let candidateAt = 0;
  let lastSentSignature = "";
  let lastSentAt = 0;
  let lastView: OverlayView = {
    key: "init",
    status: "pending",
    orientation: "w",
    speedProfile,
    modeOverride,
  };

  function sendToBackground<T = unknown>(
    message: ContentToBackgroundMessage,
  ): Promise<T | null> {
    return chrome.runtime.sendMessage(message).catch(() => null) as Promise<T | null>;
  }

  function loadPiecesSprite(): Promise<string | null> {
    if (!piecesSpritePromise) {
      piecesSpritePromise = fetch(chrome.runtime.getURL("pieces.svg"))
        .then((res) => (res.ok ? res.text() : null))
        .catch(() => null);
    }
    return piecesSpritePromise;
  }

  function findMainBoard(snapshot: BoardSnapshot | null): Element | null {
    const boards = [...document.querySelectorAll("wc-chess-board, chess-board")];
    if (snapshot?.boardId) {
      const byId = boards.find((b) => b.id === snapshot.boardId);
      if (byId) return byId;
    }
    return (
      boards.find((b) => Boolean(b.closest("#board-layout-chessboard"))) ??
      (boards.length === 1 ? boards[0] : null)
    );
  }

  function findMoveList(board: Element | null): Element | null {
    const lists = [
      ...document.querySelectorAll("wc-move-list, .vertical-move-list, .move-list"),
    ];
    if (board?.id) {
      const bound = lists.find((el) => el.getAttribute("board-id") === board.id);
      if (bound) return bound;
    }
    const unbound = lists.filter((el) => !el.getAttribute("board-id"));
    return unbound.length === 1 ? unbound[0] : lists[0] ?? null;
  }

  function ensurePanel(): TriptychPanelHandle {
    if (panel) return panel;
    panel = createTriptychPanel({
      doc: document,
      onClose() {
        panelHidden = true;
        syncPanelVisibility();
      },
      onRetry() {
        void sendToBackground({ type: "RETRY_ANALYSIS" });
      },
      onReview() {
        if (currentPolicy.mode !== "review_offer") return;
        reviewRequested = true;
        reviewPath = window.location.pathname;
        lastSentSignature = "";
        candidateSignature = "";
        pollBoard();
      },
      onProfileChange(nextProfile) {
        speedProfile = nextProfile;
        renderView({ ...lastView, speedProfile });
        void sendToBackground({ type: "SET_SPEED_PROFILE", profile: nextProfile });
      },
    });
    document.body.append(panel.host);
    void loadPiecesSprite().then((svg) => {
      if (svg && panel) {
        panel.setPiecesSprite(svg);
      }
    });
    syncPanelVisibility();
    return panel;
  }

  function syncPanelVisibility(): void {
    if (!panel) return;
    const visible = active && !panelHidden;
    panel.host.hidden = !visible;
    panel.host.style.display = visible ? "block" : "none";
  }

  function renderView(view: OverlayView): void {
    lastView = view;
    if (!active) return;
    ensurePanel().render(view);
    scheduleLayout();
  }

  function intersects(a: DockRect, b: DOMRect): boolean {
    return (
      b.width > 0 &&
      b.height > 0 &&
      a.left < b.right &&
      a.right > b.left &&
      a.top < b.bottom &&
      a.bottom > b.top
    );
  }

  function clearArea(
    left: number,
    top: number,
    width: number,
    height: number,
    board: Element,
    host: HTMLElement,
  ): boolean {
    if (!document.elementsFromPoint) return false;
    for (let y = top + 2; y < top + height; y += 28) {
      for (let x = left + 2; x < left + width; x += 28) {
        const hits = document.elementsFromPoint(x, y);
        const blocked = hits.some(
          (node) =>
            node !== document.documentElement &&
            node !== document.body &&
            !node.contains(board) &&
            !host.contains(node) &&
            !node.contains(host),
        );
        if (blocked) return false;
      }
    }
    return true;
  }

  function computeSidebarDock(board: Element, boardRect: DOMRect): DockRect | null {
    const sidebar = document.querySelector("#board-layout-sidebar");
    const controller = sidebar?.querySelector(".play-controller-component");
    const controls = controller?.querySelector(
      ".game-controls-controller-component",
    );
    if (
      !sidebar ||
      !controller ||
      !controls ||
      controller.closest('[hidden], [aria-hidden="true"]')
    ) {
      return null;
    }

    const controllerStyle = window.getComputedStyle(controller);
    if (
      controllerStyle.display === "none" ||
      controllerStyle.visibility === "hidden"
    ) {
      return null;
    }

    const sidebarRect = sidebar.getBoundingClientRect();
    const controllerRect = controller.getBoundingClientRect();
    const controlsRect = controls.getBoundingClientRect();

    if (
      sidebarRect.width < 244 ||
      sidebarRect.height <= 0 ||
      controllerRect.width < 244 ||
      controllerRect.height <= 0 ||
      controlsRect.width <= 0 ||
      controlsRect.height <= 0 ||
      sidebarRect.left < boardRect.right ||
      boardRect.width <= 0 ||
      boardRect.height <= 0 ||
      boardRect.bottom <= 16 ||
      boardRect.top >= window.innerHeight - 16 ||
      controlsRect.top < sidebarRect.top ||
      controlsRect.bottom > sidebarRect.bottom + 1
    ) {
      return null;
    }

    const coachMenu = sidebar.querySelector(".coach-selection-controller-main");
    if (coachMenu) {
      const menuRect = coachMenu.getBoundingClientRect();
      if (menuRect.width > 0 && menuRect.height > 0) return null;
    }

    const width = sidebarRect.width;
    const left = sidebarRect.left;
    const top = Math.max(16, sidebarRect.top);
    const bottom = Math.min(
      sidebarRect.bottom,
      controlsRect.top - 8,
      window.innerHeight - 16,
    );
    const dock: DockRect = {
      left,
      top,
      right: left + width,
      bottom,
      width,
      height: Math.floor(bottom - top),
    };

    if (dock.height < 460 || left < 16 || dock.right > window.innerWidth - 16) {
      return null;
    }

    const protectedNodes = [
      board,
      board.closest("#board-layout-main"),
      ...document.querySelectorAll(
        "#board-layout-player-top, #board-layout-player-bottom, #board-layout-controls, .clock, .clock-component, .clock-clock, .game-controls-controller-component",
      ),
    ].filter((n): n is Element => Boolean(n));

    if (protectedNodes.some((node) => intersects(dock, node.getBoundingClientRect()))) {
      return null;
    }
    return dock;
  }

  function resetDockStyle(host: HTMLElement): void {
    host.style.removeProperty("--gc-board-max");
    host.style.removeProperty("--gc-thumb-max");
    Object.assign(host.style, {
      height: "",
      maxHeight: "",
      overflow: "",
      background: "",
      borderRadius: "",
      boxSizing: "",
    });
  }

  function placePanel(): void {
    layoutFrame = null;
    if (!active || !panel || panelHidden) return;

    const host = panel.host;
    const board = observedBoard ?? findMainBoard(null);
    if (!board?.isConnected || board.contains(host)) {
      if (host.parentElement !== document.body) {
        document.body.append(host);
      }
      resetDockStyle(host);
      Object.assign(host.style, {
        position: "fixed",
        right: "16px",
        top: "16px",
        left: "",
        width: `${Math.min(344, window.innerWidth - 32)}px`,
        maxWidth: "344px",
        margin: "0",
        zIndex: "100",
        gridColumn: "",
      });
      host.dataset.placement = "floating";
      return;
    }

    const rect = board.getBoundingClientRect();
    const dock = computeSidebarDock(board, rect);
    if (dock) {
      if (host.parentElement !== document.body) {
        document.body.append(host);
      }
      const big = Math.min(224, Math.max(138, Math.floor(((dock.height - 290) * 2) / 3)));
      const thumb = Math.min(114, Math.max(68, Math.floor((dock.height - 290) / 3)));
      host.style.setProperty("--gc-board-max", `${big}px`);
      host.style.setProperty("--gc-thumb-max", `${thumb}px`);
      Object.assign(host.style, {
        position: "fixed",
        left: `${dock.left}px`,
        right: "",
        top: `${dock.top}px`,
        width: `${dock.width}px`,
        height: `${dock.height}px`,
        maxHeight: `${dock.height}px`,
        overflow: "auto",
        background: "#18191C",
        borderRadius: "10px",
        boxSizing: "border-box",
        maxWidth: "none",
        margin: "0",
        zIndex: "100",
        gridColumn: "",
      });
      host.dataset.placement = "sidebar";
      return;
    }

    resetDockStyle(host);
    const width = Math.min(344, window.innerWidth - 32);
    const height = Math.max(140, host.getBoundingClientRect().height);
    const top = Math.max(16, rect.top);
    const candidates = [rect.right + 16, rect.left - width - 16];
    const left = candidates.find(
      (x) =>
        rect.bottom > 16 &&
        rect.top < window.innerHeight - 16 &&
        x >= 16 &&
        x + width <= window.innerWidth - 16 &&
        top + height <= window.innerHeight - 16 &&
        clearArea(x, top, width, height, board, host),
    );

    if (left !== undefined && rect.width > 0) {
      if (host.parentElement !== document.body) {
        document.body.append(host);
      }
      Object.assign(host.style, {
        position: "fixed",
        left: `${left}px`,
        right: "",
        top: `${top}px`,
        width: `${width}px`,
        maxWidth: "344px",
        margin: "0",
        zIndex: "100",
        gridColumn: "",
      });
      host.dataset.placement = "adjacent";
      return;
    }

    // Non-destructive normal-flow fallback below the board container
    const anchor =
      board.closest("#board-layout-main, .board-layout-main, main, #board-layout") ||
      [...document.body.children].find(
        (node) => node !== host && node.contains(board),
      ) ||
      board;
    if (anchor.nextElementSibling !== host) {
      anchor.after(host);
    }
    Object.assign(host.style, {
      position: "relative",
      left: "",
      right: "",
      top: "",
      width: "min(344px, 100%)",
      maxWidth: "344px",
      margin: "16px auto",
      zIndex: "auto",
      gridColumn: "1 / -1",
    });
    host.dataset.placement = "below";
  }

  function scheduleLayout(): void {
    if (active && layoutFrame === null) {
      layoutFrame = window.requestAnimationFrame(placePanel);
    }
  }

  function rebindObservers(board: Element | null, list: Element | null): boolean {
    const changed = board !== observedBoard || list !== observedList;
    if (!changed) return false;

    mutationObserver?.disconnect();
    resizeObserver?.disconnect();
    mutationObserver = null;
    resizeObserver = null;
    observedBoard = board;
    observedList = list;

    if (board || list) {
      mutationObserver = new MutationObserver(() => {
        pollBoard();
      });
      if (board) {
        mutationObserver.observe(board, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ["class", "style", "data-fen", "fen", "orientation"],
        });
      }
      if (list) {
        mutationObserver.observe(list, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ["class", "data-node"],
        });
      }
    }

    if (typeof ResizeObserver !== "undefined" && board) {
      resizeObserver = new ResizeObserver(scheduleLayout);
      resizeObserver.observe(board);
    }

    return true;
  }

  /**
   * Fair play (https://www.chess.com/legal/fair-play): the policy is decided from
   * the path and DOM game-over evidence before anything else. During a game
   * against a person the board is not read and nothing is sent for analysis.
   */
  function currentAssistPolicy(path: string): LiveAssistPolicy {
    if (path !== reviewPath) {
      reviewRequested = false;
      reviewPath = path;
    }
    const gameOver = detectChessComGameOver(document).over;
    // A new game on the same URL clears the result; the next review needs a new click.
    if (!gameOver) {
      reviewRequested = false;
    }
    return resolveLiveAssistPolicy(path, { gameOver, reviewRequested });
  }

  function pollBoard(): void {
    if (!active) return;

    const path = window.location.pathname;
    const policy = currentAssistPolicy(path);
    currentPolicy = policy;

    if (!policy.allowed) {
      // Keep watching the board and move list only to notice when the game ends.
      const watchedBoard = findMainBoard(null);
      rebindObservers(watchedBoard, findMoveList(watchedBoard));
      const sig = JSON.stringify({ blocked: policy.mode, path });
      if (sig !== lastSentSignature) {
        lastSentSignature = sig;
        candidateSignature = sig;
        lastSentAt = Date.now();
        renderView(buildBlockedPolicyView(policy, path, speedProfile, modeOverride));
        void sendToBackground({
          type: "BOARD_SNAPSHOT",
          snapshot: null,
          error: policy.message ?? undefined,
          path,
          seq: ++snapshotSeq,
          gameOver: policy.mode === "review_offer",
          reviewRequested: false,
        });
      }
      scheduleLayout();
      return;
    }

    const capture = captureChessComBoard(document);
    const board = findMainBoard(capture.ok ? capture : null);
    const list = findMoveList(board);
    const domChanged = rebindObservers(board, list);
    const gameOver =
      policy.mode === "review" || (capture.ok && capture.metadata.result !== null);

    const nextSig = capture.ok
      ? canonicalLiveSnapshot(capture, path)
      : JSON.stringify({ error: capture.error, path });

    const now = Date.now();
    if (nextSig !== candidateSignature || domChanged) {
      candidateSignature = nextSig;
      candidateAt = now;
      if (settleTimer !== null) window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(pollBoard, SETTLE_DEBOUNCE_MS);
      return;
    }

    const elapsed = now - candidateAt;
    if (elapsed < SETTLE_DEBOUNCE_MS) {
      if (settleTimer !== null) window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(
        pollBoard,
        Math.max(1, SETTLE_DEBOUNCE_MS - elapsed),
      );
      return;
    }

    const shouldSend =
      nextSig !== lastSentSignature || now - lastSentAt > HEARTBEAT_RESEND_MS;

    if (shouldSend) {
      lastSentSignature = nextSig;
      lastSentAt = now;
      if (!capture.ok) {
        renderView({
          key: `unavailable:${snapshotSeq}`,
          status: "unavailable",
          orientation: lastView.orientation,
          speedProfile,
          modeOverride,
          message: capture.error,
        });
        void sendToBackground({
          type: "BOARD_SNAPSHOT",
          snapshot: null,
          error: capture.error,
          path,
          seq: ++snapshotSeq,
          gameOver,
          reviewRequested,
        });
      } else {
        void sendToBackground({
          type: "BOARD_SNAPSHOT",
          snapshot: capture,
          path,
          seq: ++snapshotSeq,
          gameOver,
          reviewRequested,
        });
      }
    }

    scheduleLayout();
  }

  function attach(
    nextProfile: SpeedProfileId = speedProfile,
    nextMode: CoachModeOverride = modeOverride,
  ): void {
    speedProfile = nextProfile;
    modeOverride = nextMode;
    panelHidden = false;

    if (active) {
      syncPanelVisibility();
      renderView({ ...lastView, speedProfile, modeOverride });
      pollBoard();
      return;
    }

    active = true;
    candidateSignature = "";
    lastSentSignature = "";
    lastSentAt = 0;
    candidateAt = 0;

    ensurePanel();
    syncPanelVisibility();
    renderView({
      key: "attaching",
      status: "pending",
      orientation: "w",
      speedProfile,
      modeOverride,
      message: "Reading Chess.com board…",
    });

    pollTimer = window.setInterval(pollBoard, POLL_INTERVAL_MS);
    window.addEventListener("resize", scheduleLayout);
    window.addEventListener("scroll", scheduleLayout, { passive: true });
    pollBoard();
  }

  function detach(): void {
    if (!active && !panel) return;
    active = false;
    panelHidden = false;
    if (pollTimer !== null) window.clearInterval(pollTimer);
    if (settleTimer !== null) window.clearTimeout(settleTimer);
    if (layoutFrame !== null) window.cancelAnimationFrame(layoutFrame);
    pollTimer = null;
    settleTimer = null;
    layoutFrame = null;

    mutationObserver?.disconnect();
    resizeObserver?.disconnect();
    mutationObserver = null;
    resizeObserver = null;
    observedBoard = null;
    observedList = null;

    window.removeEventListener("resize", scheduleLayout);
    window.removeEventListener("scroll", scheduleLayout);

    panel?.destroy();
    panel = null;
    candidateSignature = "";
    lastSentSignature = "";
  }

  function showPanel(): void {
    if (!active) return;
    panelHidden = false;
    ensurePanel();
    syncPanelVisibility();
    panel?.render(lastView);
    scheduleLayout();
    panel?.host.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }

  /** Last line of defence: engine output never renders where help is not allowed. */
  function renderIfAllowed(view: OverlayView): void {
    const path = window.location.pathname;
    const policy = currentAssistPolicy(path);
    currentPolicy = policy;
    if (!policy.allowed && overlayCarriesEngineOutput(view)) {
      renderView(buildBlockedPolicyView(policy, path, speedProfile, modeOverride));
      return;
    }
    renderView(view);
  }

  chrome.runtime.onMessage.addListener(
    (message: BackgroundToContentMessage, sender, sendResponse) => {
      if (!message || typeof message !== "object") return;
      switch (message.type) {
        case "EXT_ATTACH":
          attach(message.speedProfile, message.modeOverride);
          sendResponse({ ok: true });
          break;
        case "EXT_DETACH":
          detach();
          sendResponse({ ok: true });
          break;
        case "EXT_SHOW_PANEL":
          showPanel();
          sendResponse({ ok: true });
          break;
        case "EXT_CONFIG_SYNC":
          speedProfile = message.speedProfile;
          modeOverride = message.modeOverride;
          if (active) {
            renderView({ ...lastView, speedProfile, modeOverride });
          }
          sendResponse({ ok: true });
          break;
        case "OVERLAY_UPDATE":
          if (active) {
            renderIfAllowed(message.view);
          }
          sendResponse({ ok: true });
          break;
      }
    },
  );

  window.addEventListener("pagehide", detach, { once: true });

  window.__groundedChessContentController = { attach, detach, showPanel };

  // Ask background if this tab is currently attached (handles page reloads seamlessly).
  void sendToBackground<{
    connected?: boolean;
    speedProfile?: SpeedProfileId;
    modeOverride?: CoachModeOverride;
    overlayView?: OverlayView | null;
  }>({ type: "CONTENT_READY", path: window.location.pathname }).then((res) => {
    if (res?.connected) {
      attach(
        res.speedProfile ?? DEFAULT_SPEED_PROFILE,
        res.modeOverride ?? DEFAULT_MODE_OVERRIDE,
      );
      if (res.overlayView) {
        renderIfAllowed(res.overlayView);
      }
    }
  });
}
