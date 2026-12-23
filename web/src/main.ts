import "./styles.css";
import { startApp } from "./app";
import { registerWorker } from "./offline/register";

const app = startApp(document, document.getElementById("map")!, document.getElementById("panel")!, document.getElementById("sheet-handle")!,
  document.getElementById("tabs")!);
(window as unknown as { backcountry: typeof app }).backcountry = app;  // for debugging a route by hand from the console
if (import.meta.env.PROD) registerWorker((apply) => app.actions.updateReady(apply));
