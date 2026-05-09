/**
 * build.js — build status for Location Scraper extension.
 *
 * There is no build step. All runtime files are edited and shipped directly:
 *
 *   content_script/location_modes_runtime.js   (content script, ~15k lines)
 *   content_script/sidebar_runtime.js
 *   content_script/content_script.js
 *   content_script/scrollToBottom.js
 *   sidebar/sidebar.js                         (side panel UI)
 *   background/service_worker.js + sw_*.js     (MV3 service worker, native ES modules)
 *
 * Historical note: earlier revisions kept factored source modules under
 *   content_script/src/                 (dropdown-mode.js, state-links-mode.js, etc.)
 *   sidebar/src/                        (render.js, state.js, events.js)
 * with the intent of bundling them via esbuild into the runtime files above.
 * Those source files drifted out of sync with the runtime (hand-edits were
 * applied to the bundle, not the sources), and the required entry.js files
 * never existed in this tree — so the build was never actually runnable.
 *
 * The src/ trees have been removed to stop misleading future work. If you
 * want to reintroduce a build pipeline, the runtime files above are the
 * canonical source of truth — start by factoring them back out.
 */
"use strict";

console.log("No build step — extension files are edited in place.");
console.log("Canonical runtime sources:");
console.log("  content_script/location_modes_runtime.js");
console.log("  content_script/sidebar_runtime.js");
console.log("  sidebar/sidebar.js");
console.log("  background/*.js");
