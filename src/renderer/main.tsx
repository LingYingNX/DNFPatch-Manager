import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { applyPerformanceProfile } from "./workspace/performance-profile";

applyPerformanceProfile();

function mount(): void {
  const rootElement = document.getElementById("root");
  if (rootElement === null) {
    document.body.textContent = "无法加载 DNF 补丁管理器界面。";
    return;
  }
  createRoot(rootElement).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", mount, { once: true });
} else {
  mount();
}
