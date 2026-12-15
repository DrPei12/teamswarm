import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./app/App";
import { installPreloadRecovery } from "./app/ViewBoundary";
import { relayChatGPTSignIn } from "./features/models/chatgpt-return";
import "@fontsource-variable/noto-sans-sc";
import "@fontsource-variable/source-serif-4";
import "@fontsource-variable/source-serif-4/wght-italic.css";
import "./app/styles.css";
import "./app/product.css";
if (window.teamswarmDesktop) document.documentElement.classList.add("desktop");
installPreloadRecovery();
relayChatGPTSignIn();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
import "./app/integration.css";
import "./app/visuals.css";
import "./features/conversation/conversation.css";
import "./design-system/tokens.css";
import "./design-system/workspace.css";

import "./features/settings/appearance.css";
import "./design-system/elevation.css";
import "./design-system/sidebars.css";
