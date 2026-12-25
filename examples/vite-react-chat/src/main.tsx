import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import "brookmd/styles.css";
import { Chat } from "./Chat";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Chat />
  </StrictMode>,
);
