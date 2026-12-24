import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { loadWorkspace } from "./startup";
import { initializeTheme } from "./theme";
import "./themes.css";
import "./styles.css";
import "./mobile.css";

const startup = loadWorkspace();
initializeTheme();
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App startup={startup} />
  </React.StrictMode>,
);
