// Builds Teams and the production panel against a fake worker, with opt-in test drivers.
// Run `npm run build` first. Generate the report harness if it isn't already present.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { build } from "esbuild";

const here = new URL(".", import.meta.url).pathname;
if (!existsSync(`${here}fixtures.js`) || !existsSync(`${here}run-harness.html`)) await import("./build-harness.mjs");
await build({ entryPoints: [`${here}teams-harness.tsx`], outfile: `${here}teams.js`, bundle: true, platform: "browser", format: "iife", jsx: "automatic", target: "es2022", define: { "process.env.NODE_ENV": '"development"' }, logLevel: "warning" });
const panel = readFileSync(`${here}../dist/panel.html`, "utf8");
const css = panel.match(/<style>([\s\S]*?)<\/style>/)[1];
writeFileSync(`${here}teams-harness.html`, `<!doctype html>\n<html><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root"></div><script src="teams.js"></script></body></html>\n`);
const host = '<script src="fixtures.js"></script><script src="fake-orca.js" data-run="outcome-active"></script>';
const root = '<div id="root"></div>';
const panelMount = `${root}<script>`;
if (!panel.includes(panelMount)) throw new Error("Cannot locate the built panel's mount script.");
writeFileSync(`${here}panel-harness.html`, panel.replace("<head>", `<head>${host}`)
  .replace(panelMount, `${root}<script src="teams.js"></script><script>if (!window.__panelDriverMounted) {\n`)
  .replace("</script></body>", "\n}</script></body>"));
console.log("harness ready: dev/teams-harness.html, dev/panel-harness.html");
