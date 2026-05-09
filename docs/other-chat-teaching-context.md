# Other Chat Teaching Context

Use this file when you want another chat/model to learn from this extension and apply the same patterns to another extension mode.

## Copy-Paste Prompt

You are helping me work on a Chrome Manifest V3 extension called "Location Scraper".

I want you to study the attached/current files and reuse the same architecture, message patterns, UI state patterns, and scraping/runtime behavior for another extension mode. Do not invent a new architecture unless the existing files clearly cannot support the task.

Important facts:

- This is a Manifest V3 Chrome extension.
- The side panel is the primary UI: `sidebar/sidebar.html`, `sidebar/sidebar.css`, `sidebar/sidebar.js`.
- The service worker is the main router/coordinator: `background/service_worker.js`.
- Service worker helper modules live in `background/sw_*.js`.
- Shared mode constants live in `shared/constants.js` and `shared/constants-browser.js`.
- Page/content behavior lives in `content_script/`.
- The canonical runtime files are edited directly. `build.js` says there is no real build step and no separate source tree to modify.
- Existing modes are:
  - `manual`
  - `state_links`
  - `drop_links`
- Message contracts are documented in `docs/message-contract.md`.
- Architecture phases are documented in `docs/architecture-phases.md`.

When changing or creating another mode, follow these rules:

1. Use the existing message schema style from `docs/message-contract.md`.
2. Route side panel requests through `background/service_worker.js`.
3. Put service worker mode orchestration in `background/sw_guided_modes.js` or a similarly scoped helper.
4. Use `shared/constants.js` for mode names, labels, and cross-context constants.
5. Keep content-page runtime behavior in `content_script/`.
6. Keep side panel state/rendering in `sidebar/sidebar.js`.
7. Respect the current storage/checkpoint/logging patterns in `background/sw_storage.js`.
8. Preserve pause, resume, cancel, partial-row export, and diagnostic logging behavior where the new mode performs scraping.
9. Preserve MV3 constraints: no remote code, service worker can suspend, content scripts need explicit injection, and sandboxed eval must stay isolated.
10. Before making changes, explain which files you will touch and why.

My target task is:

`[DESCRIBE THE OTHER MODE OR FEATURE HERE]`

Please first summarize the relevant architecture from the files I provide, then give a focused implementation plan, then implement the smallest safe change.

## Files To Provide First

Give the other chat these files first:

- `manifest.json`
- `build.js`
- `docs/message-contract.md`
- `docs/architecture-phases.md`
- `shared/constants.js`
- `shared/constants-browser.js`
- `background/service_worker.js`
- `background/sw_constants.js`
- `background/sw_guided_modes.js`
- `background/sw_injection.js`
- `background/sw_runtime_host.js`
- `background/sw_storage.js`
- `sidebar/sidebar.html`
- `sidebar/sidebar.css`
- `sidebar/sidebar.js`
- `content_script/sidebar_runtime.js`
- `content_script/location_modes_runtime.js`
- `content_script/content_script.js`

If the other mode needs old scraper compatibility, also provide:

- `scripts/Scraper.js`
- `scripts/Sitemap.js`
- `scripts/Selector.js`
- `scripts/SelectorList.js`
- `scripts/DataExtractor.js`
- `scripts/ContentSelector.js`
- `scripts/BackgroundScript.js`
- `scripts/ContentScript.js`
- `scripts/Selector/*.js`

If the other mode touches settings, provide:

- `options_page/options.html`
- `options_page/options.css`
- `options_page/options_page.js`
- `scripts/Config.js`
- `scripts/Store.js`

If the other mode touches JS filtering, provide:

- `sandbox/datafilter-evaluator.html`
- `sandbox/datafilter-evaluator.js`
- `scripts/DataFilterSandboxBridge.js`

## Architecture Summary

The extension is a sidebar-first MV3 scraper.

The side panel owns the user workflow. It renders modes, wizard steps, preview tables, pagination controls, scrape controls, and export controls. It sends messages through `chrome.runtime.sendMessage`.

The service worker receives almost all messages. `background/service_worker.js` works as the top-level request router. It handles worker health, sidebar state, mode start/cancel/status, selection, pagination, wizard scraping, run control, logs, feature flags, update notices, and compatibility forwarding to the runtime host.

The service worker delegates most guided-mode behavior to helper files:

- `sw_guided_modes.js`: mode lifecycle, manual selection, pagination, wizard scrape page/all, pause/resume/cancel, partial rows.
- `sw_injection.js`: injects content/runtime scripts and starts or cancels imported modes in the tab.
- `sw_runtime_host.js`: manages the hidden runtime host page, tab resolution, request forwarding, content script injection, and tab messaging.
- `sw_storage.js`: session/local storage, sidebar state, feature flags, logs, checkpoints, active scrapes, partial rows, capability profiles.
- `sw_constants.js`: timeout values, runtime file lists, content script file lists, and shared constants re-exported from `shared/constants.js`.

Content scripts run inside target pages.

- `content_script/sidebar_runtime.js` powers manual picker behavior, element selection, previews, pagination detection/advance, address/name extraction heuristics, overlays, and popup blocking.
- `content_script/location_modes_runtime.js` contains imported guided modes for state-links and dropdown flows.
- `content_script/content_script.js` and files under `scripts/` preserve the older Web Scraper style sitemap/selector extraction runtime.

The hidden runtime host exists because MV3 service workers cannot safely hold all long-running legacy runtime behavior. Requests that use the older `backgroundScriptCall`, `contentScriptCall`, sitemap store, selector preview, and scrape paths can be forwarded to `background/runtime.html` and `background/runtime.js`.

## Mode Pattern To Copy

A mode usually needs changes in these places:

- Add or update constants in `shared/constants.js` and `shared/constants-browser.js`.
- Make sure service worker routing recognizes the mode in `background/service_worker.js`.
- Implement start/cancel/status behavior in `background/sw_guided_modes.js`.
- Inject any required runtime files through `background/sw_injection.js` or constants in `background/sw_constants.js`.
- Add UI selection, prompts, buttons, and rendering in `sidebar/sidebar.js` and `sidebar/sidebar.html`.
- Add page-level runtime behavior in `content_script/`.
- Document new messages in `docs/message-contract.md`.
- Add or update contract/manual tests when the public message contract changes.

## Verification Commands

Use these checks after edits:

```bash
npm test
node tests/contract/validate-message-contract.js
npm run build
```

Note: `npm run build` only prints status because runtime files are edited directly.

## Cautions

- Do not modify removed/nonexistent `src/` folders. They are not the source of truth in this copy.
- Do not split runtime files unless you also create a real build pipeline.
- Do not bypass the service worker for UI-to-page orchestration.
- Do not add remote scripts or eval outside the declared sandbox.
- Do not break current message keys documented in `docs/message-contract.md`.
- Do not remove checkpoint, partial-row, or run-control behavior from long-running scrape flows.
