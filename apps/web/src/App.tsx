import { AppProvider, useApp } from "./context/AppContext";
import { AppLayout } from "./components/AppLayout";
import { TopNav } from "./components/TopNav";
import { HybridDrawer } from "./components/HybridDrawer";
import { AppUpdateStatus } from "./components/AppUpdateStatus";
import { PieceDefs } from "./components/ChessPiece";
import { LiveAnalysisTab } from "./tabs/LiveAnalysisTab";
import { GameReviewTab } from "./tabs/GameReviewTab";
import { TrainingTab } from "./tabs/TrainingTab";
import { NanoCheckPage } from "./nanoCheck/NanoCheckPage";
import { isNanoCheckRequested } from "./nanoCheck/nanoCheckRoute";

function AppShell() {
  const { activeTab, drawerOpen } = useApp();

  return (
    <AppLayout
      drawerOpen={drawerOpen}
      header={
        <>
          <PieceDefs />
          <TopNav />
        </>
      }
      content={
        <>
          {activeTab === "live" && <LiveAnalysisTab />}
          {activeTab === "review" && <GameReviewTab />}
          {activeTab === "training" && <TrainingTab />}
        </>
      }
      drawer={<HybridDrawer />}
    />
  );
}

export function App() {
  return (
    <AppProvider>
      {isNanoCheckRequested(window.location.search) ? (
        <NanoCheckPage />
      ) : (
        <>
          <AppShell />
          <AppUpdateStatus />
        </>
      )}
    </AppProvider>
  );
}
