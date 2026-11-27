import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { snapshotTrainingHistoryAtStartup } from "./training/trainingEvidence";
import "./index.css";
import { App } from "./App";

snapshotTrainingHistoryAtStartup();

const rootElement = document.getElementById("root");
if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
