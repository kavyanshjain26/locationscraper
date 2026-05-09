# Extension Message Contract

This document outlines the standard message schema for the extension.

## Runtime Requests

| request key | sender | expected payload | expected response | async | side effects |
|---|---|---|---|---|---|
| `setCurrentChildURLs` | popup | `{ setCurrentChildURLs: true, urls: object }` | echoes request with normalized fields | yes | updates in-memory child URL cache |
| `getCurrentChildURLs` | popup | `{ getCurrentChildURLs: true }` | `{ getCurrentChildURLs: true, urls: object\|null }` | yes | reads in-memory child URL cache |
| `createSitemap` | popup/devtools | `{ createSitemap: true, sitemap: object }` | created sitemap (with `_rev` when available) | yes | writes sitemap store |
| `saveSitemap` | popup/devtools | `{ saveSitemap: true, sitemap: object }` | updated sitemap object | yes | writes sitemap store |
| `deleteSitemap` | popup/devtools | `{ deleteSitemap: true, sitemap: object }` | implementation-defined success payload | yes | removes sitemap and data |
| `getAllSitemaps` | popup/devtools | `{ getAllSitemaps: true }` | `Array<sitemap>` | yes | reads sitemap store |
| `sitemapExists` | popup/devtools | `{ sitemapExists: true, sitemapId: string }` | `boolean` | yes | none |
| `findSitemap` | popup/devtools | `{ findSitemap: true, sitemapId: string }` | `sitemap \| false` | yes | none |
| `getSitemapData` | popup/devtools | `{ getSitemapData: true, sitemap: object }` | `Array<object>` | yes | reads data store |
| `scrapeSitemap` | devtools | `{ scrapeSitemap: true, sitemap: object, requestInterval, pageLoadDelay, scrollToBottom, distinct, nonEmpty, lsRunId? }` | `{ runId }` or error object | yes | creates scraper run, writes records, shows notification |
| `previewSelectorData` | popup/devtools | `{ previewSelectorData: true, sitemap: object, parentSelectorIds: string[], selectorId: string }` | `Array<object>` | yes | executes extraction on active tab |
| `backgroundScriptCall` | content/devtools | `{ backgroundScriptCall: true, fn: string, request: any }` | function result payload | yes | function-dependent |

## Content-Script Requests

| request key | sender | expected payload | expected response | async | side effects |
|---|---|---|---|---|---|
| `extractData` | background runtime | `{ extractData: true, sitemap: object, parentSelectorId: string }` | `Array<object>` | yes | reads DOM and selectors |
| `previewSelectorData` | background runtime | `{ previewSelectorData: true, sitemap, parentSelectorIds, selectorId }` | `Array<object>` | yes | reads DOM and selectors |
| `contentScriptCall` | background/devtools | `{ contentScriptCall: true, fn: string, request: any }` | function result payload | yes | function-dependent |
| `notice` | background runtime | `{ notice: true, message: string }` | no payload | no | logs notice |
| `pingContentEnv` | worker/tests | `{ pingContentEnv: true }` | `{ ok: true, pageUrl, timestamp }` | yes | health probe only |

## Internal Infrastructure Messages

| request key | sender | purpose |
|---|---|---|
| `__ls_runtime_request` | service worker | forward runtime request to runtime host page |
| `__ls_runtime_response` | runtime host page | resolve pending forwarded request |
| `__ls_runtime_ready` | runtime host page | signal host page boot completion |
| `__ls_runtime_ping` | service worker/tests | runtime host health check |
| `__ls_log_event` | runtime pages | append structured runtime event to worker ring buffer |
| `__ls_get_logs` | tests/debug | fetch current ring buffer |
| `__ls_state_changed` | service worker | push sidebar state updates |
| `__ls_manual_frame_activity` | sidebar runtime (content script) | internal Manual-mode frame-activity hint (`mode`, `isSelecting`, `cardsFound`) for worker frame routing |
| `pingRuntime` | tests/debug | service worker health probe |

## Sidebar Worker APIs

| request key | sender | expected payload | expected response | async | side effects |
|---|---|---|---|---|---|
| `worker_health` | sidebar/tests | `{ worker_health: true }` | runtime readiness and worker timestamp | yes | none |
| `sidebar_init` | sidebar | `{ sidebar_init: true, tabId? }` | `{ state, flags, siteCapabilityProfile }` | yes | ensures per-tab state bootstrap |
| `sidebar_get_state` | sidebar | `{ sidebar_get_state: true, tabId? }` | `{ state, flags, siteCapabilityProfile }` | yes | reads state |
| `sidebar_update_state` | sidebar | `{ sidebar_update_state: true, statePatch?, featureFlags? }` | `{ state }` | yes | updates tab state and/or feature flags |
| `sidebar_subscribe_state` | sidebar | `{ sidebar_subscribe_state: true }` | `{ ok: true }` | yes | subscription is push-based via `__ls_state_changed` |
| `wizard_restore_test_page` | sidebar | `{ wizard_restore_test_page: true, url, tabId? }` | `{ ok, restoredUrl, pageRestored, restoreReason? }` | yes | guarded navigation back to the saved test origin page; for same-URL pagers also restores page-1 state via content runtime |
| `mode_start` | sidebar | `{ mode_start: true, mode: "manual"\|"state_links"\|"drop_links", tabId? }` | `{ ok, mode, state, error? }` | yes | starts selected mode; enforces one active mode per tab |
| `mode_cancel` | sidebar | `{ mode_cancel: true, tabId? }` | `{ ok, state, error? }` | yes | cancels active imported mode runtime and clears mode run state |
| `mode_status` | sidebar | `{ mode_status: true, tabId? }` | `{ ok, activeMode, modeRunStatus, modeLastError }` | yes | reads current mode state for tab |

## Selection and Pagination APIs

| request key | sender | expected payload | expected response | async | side effects |
|---|---|---|---|---|---|
| `selection_start` | sidebar | `{ selection_start: true, allowedElements?, parentSelector?, resetPaginationAssist? }` | `{ selectionState }` | yes | enables page overlay and click capture |
| `selection_pick` | sidebar | `{ selection_pick: true }` | `{ selectionState }` | yes | reads current selected/hovered element refs |
| `selection_preview_matches` | sidebar | `{ selection_preview_matches: true, selector }` | `{ selectionState, lastPreviewData }` | yes | highlights matched elements |
| `selection_clear` | sidebar | `{ selection_clear: true }` | `{ selectionState }` | yes | removes overlay and highlights |
| `selection_apply_to_selector` | sidebar | `{ selection_apply_to_selector: true, selectorConfig }` | `{ selectionState, selectorConfig }` | yes | maps current selection into selector draft |
| `pagination_detect` | sidebar | `{ pagination_detect: true, strategy? }` | `{ detection }` | yes | scores pagination strategies for page |
| `pagination_advance` | sidebar | `{ pagination_advance: true, strategy?, forceAuto?, expectedPage?, recoveryAttempt? }` | `{ advanced, strategy, detection, verification, stopReason, attempts?, paginationProgress?, pageBefore?, pageAfter?, sequenceOk?, jumpDetected?, recovered? }` | yes | executes pagination action and verifies progress (includes `stopReason` values such as `no_pagination`, `last_page_reached`, `no_action`, `no_new_content`; retries click resolution up to 3 attempts with reason tracking; uses adaptive verification windows for slower AJAX pages; returns `{ currentPage, maxPage }` when derivable; in run mode `forceAuto=true` weak verification does not force immediate re-pick; supports sequence metadata and optional recovery targeting for numbered-page integrity) |
| `pagination_override` | sidebar | `{ pagination_override: true, strategy }` | `{ state }` | yes | stores strategy override in sidebar state |
| `pagination_reset` | sidebar | `{ pagination_reset: true }` | `{ state }` | yes | clears pagination detection state |

## Run Control and Logging APIs

| request key | sender | expected payload | expected response | async | side effects |
|---|---|---|---|---|---|
| `scrape_status` | sidebar/tests | `{ scrape_status: true }` | active runs and checkpoint map | yes | none |
| `scrape_pause` | sidebar/tests | `{ scrape_pause: true, runId }` | `{ ok, runStatus }` | yes | marks run paused in active+checkpoint state |
| `scrape_resume` | sidebar/tests | `{ scrape_resume: true, runId }` | `{ ok, runStatus }` | yes | marks run resumed in active+checkpoint state |
| `scrape_cancel` | sidebar/tests | `{ scrape_cancel: true, runId }` | `{ ok, runStatus }` | yes | marks run canceled and stops further page traversal |
| `logs_get_recent` | sidebar/tests | `{ logs_get_recent: true }` | `Array<logEntry>` | yes | none |
| `logs_clear` | sidebar/tests | `{ logs_clear: true }` | `{ ok: true }` | yes | clears worker ring buffer |
| `scrape_get_partial_rows` | sidebar/tests | `{ scrape_get_partial_rows: true, runId?, tabId? }` | `{ ok, runId, rows, rowCount }` | yes | reads session-scoped rows for paused all-pages runs and latest single-page scrape |
| `lsDownloadFile` | imported mode runtime | `{ type: "lsDownloadFile", filename, mimeType, payload(base64) }` | `{ ok, downloadId?, filename?, error? }` | yes | compatibility download bridge for imported state/drop mode runtime |

Wizard scrape additions:
- `wizard_scrape_all` accepts optional `runId` for pause/resume/cancel orchestration and returns `{ runId, rows, pagesScraped, stopReason, autoDefaultUsed }`.
- `wizard_scrape_page` can return extraction metadata: `fieldsCount`, `cardsFound`, `extractionMode`, `autoDefaultUsed`.
- Sidebar `Start scrape` routes automatically: runs `wizard_scrape_all` only when pagination has a saved user-selected button and `noPagination` is false; otherwise runs `wizard_scrape_page`.
- Sidebar pagination testing is user-confirmed after each test attempt via `Did the page move?` (`Yes`/`No`); `Yes` restores the saved pre-test pagination selection context (and resets `lastPageNumber`), while `No` clears saved pagination assist and forces re-pick.
- Restore-to-page-1 uses extended timeout for slow pages and retries once from sidebar before showing failure.
- Wizard all-pages runs append only newly discovered rows for the run (row-signature dedupe across pagination types); run stops with `last_page_reached` after two consecutive no-new-row iterations.
- When no fields are configured and cards exist, wizard extraction uses automatic `name` + `address` columns with row inclusion when either value is present.
- Pagination model fields include `assistLocked`, `noPagination`, `testConfirmed`, `lastPageNumber`, and `maxPageNumber` for user-first lock, single-page mode, post-test confirmation, and bounded page traversal.
- Saved assist refs include control metadata used for target refresh each page: `selector`, `text`, `ariaLabel`, `title`, `href`, `dataNumberPage`, `pagerSelector`, and optional `postback` payload.
- WebForms fallback is supported for pagination controls (`javascript:__doPostBack(...)` / classic pager classes): after a weak/no-movement click signal, a guarded `__doPostBack(target,arg)` fallback may be invoked.
- Worker stop reasons include loop/navigation handling: `pagination_loop_detected` and `tab_navigation_reset`.

## State and Checkpoint Contracts

- Sidebar state object (`stateVersion: 1`) per tab:
`tabId`, `url`, `sitemapId`, `selectorId`, `mode`, `paginationDetection`, `runStatus`, `lastPreviewData`, `selectionState`, `featureFlags`, `activeMode`, `modeRunStatus`, `modeLastError`.
- Selection state object:
`hoveredElementRef`, `selectedElementRef`, `matchedCount`, `selectorTypeDraft`, `isSelecting`, optional `activeFrameId`.
- Checkpoint object (`checkpointVersion: 1`) per run:
`runId`, `sitemapId`, `tabId`, `currentUrl`, `queue`, `visitedSignatures`, `currentSelectorCursor`, `recordBufferCursor`, `paginationStrategy`, `lastPageSignature`, `runStatus`.
- Versioning rule:
unknown future versions are rejected for restore; current worker migrates missing fields for known older payloads during state merge/upsert.
- Navigation reset rule:
user refresh/manual URL changes reset tab wizard session to defaults and clear tab-scoped partial rows/export buffers.



