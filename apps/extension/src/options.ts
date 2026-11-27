import { el, pillNode, type PillVariant } from "./dom.js";
import {
  describeExtensionAnswerRoute,
  describeExtensionAppCheckState,
  normalizeDebugTokenInput,
  type ExtensionAppCheckState,
  type OptionsStateResponse,
  type OptionsToBackgroundMessage,
} from "./protocol.js";

const APP_CHECK_VARIANT: Record<ExtensionAppCheckState, PillVariant> = {
  off: "",
  no_token: "warm",
  checking: "warm",
  accepted: "ok",
  rejected: "err",
};

const root = document.getElementById("app");
if (!root) {
  throw new Error("Options mount element #app not found.");
}

let state: OptionsStateResponse | null = null;
let busy = false;
let error = "";

function isOptionsState(value: unknown): value is OptionsStateResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    "ok" in value &&
    value.ok === true &&
    "runtime" in value
  );
}

async function send(message: OptionsToBackgroundMessage): Promise<void> {
  busy = true;
  render();
  try {
    const res: unknown = await chrome.runtime.sendMessage(message);
    if (isOptionsState(res)) {
      state = res;
      error = "";
    } else {
      const reason =
        typeof res === "object" && res !== null && "error" in res && typeof res.error === "string"
          ? res.error
          : "The extension did not answer. Reload it in chrome://extensions.";
      error = reason;
    }
  } catch (err) {
    error = err instanceof Error ? err.message : "The extension did not answer.";
  } finally {
    busy = false;
    render();
  }
}

function render(): void {
  if (!root) return;
  const fragment = document.createDocumentFragment();

  const header = el("header", "header");
  header.append(el("h1", "title", "Grounded Chess"));
  fragment.append(header);

  const section = el("section", "section");
  const label = el("label", "section-label", "App Check debug token");
  label.htmlFor = "app-check-token";
  const input = el("input", "token-input");
  input.id = "app-check-token";
  input.type = "password";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.placeholder = state?.hasToken ? "Saved" : "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx";
  input.disabled = busy;

  const actions = el("div", "action-row");
  const saveBtn = el("button", "btn btn--primary", busy ? "Saving…" : "Save");
  saveBtn.type = "button";
  saveBtn.disabled = busy;
  saveBtn.addEventListener("click", () => {
    const parsed = normalizeDebugTokenInput(input.value);
    if (!parsed.ok) {
      error = parsed.reason;
      render();
      return;
    }
    void send({ type: "OPTIONS_SET_APP_CHECK_TOKEN", token: parsed.token });
  });
  const clearBtn = el("button", "btn btn--subtle", "Clear");
  clearBtn.type = "button";
  clearBtn.disabled = busy || !state?.hasToken;
  clearBtn.addEventListener("click", () => {
    void send({ type: "OPTIONS_SET_APP_CHECK_TOKEN", token: null });
  });
  actions.append(saveBtn, clearBtn);
  section.append(label, input, actions);
  fragment.append(section);

  if (error) {
    fragment.append(el("p", "error-banner", error));
  }

  if (state) {
    const runtime = state.runtime;
    const card = el("section", "status-card");
    const appCheckRow = el("div", "status-row");
    appCheckRow.append(
      el("span", "status-name", "App Check"),
      pillNode(
        describeExtensionAppCheckState(runtime.appCheckState),
        APP_CHECK_VARIANT[runtime.appCheckState],
      ),
    );
    const routeRow = el("div", "status-row");
    routeRow.append(
      el("span", "status-name", "Answers"),
      pillNode(
        describeExtensionAnswerRoute(runtime.answerRoute),
        runtime.answerRoute === "offline_coach" ? "" : "cloud",
      ),
    );
    card.append(appCheckRow, routeRow);
    if (runtime.appCheckDetail && runtime.appCheckState !== "accepted") {
      card.append(el("p", "detail-line", runtime.appCheckDetail));
    }
    fragment.append(card);
  }

  root.replaceChildren(fragment);
}

render();
void send({ type: "OPTIONS_GET_STATE" });
