# Extension Manual Test Plan

## Boot Tests (Phase 1A)
- Load `extension` as unpacked extension.
- Click toolbar action and confirm side panel opens.
- Confirm side panel shell renders and `Refresh` fetches state.
- Send `{ worker_health: true }` and confirm service worker health payload.

## Content Wiring Tests (Phase 1B)
- Send `{ pingContentEnv: true }` from side panel and confirm content responds.
- Trigger `selection_start` and verify hover/click highlighting appears on page.
- Trigger `selection_clear` and verify overlay classes are removed.

## Contract Tests (Phase 2)
- Run `node tests/contract/validate-message-contract.js`.
- Confirm all frozen message keys are present in runtime handlers.

## Scrape + Pagination Tests (Phase 3)
- Run static-page scrape from devtools and verify records are written.
- Run pagination scrape using `clickOnce` and `clickMore`.
- From side panel run `pagination_detect` and validate scored strategy output.
- Run `pagination_advance` and verify signals:
  - URL changed meaningfully or
  - content signals changed (`itemCount`, edge signature, page indicator, DOM height, child link count).
- Run link-follow scrape and verify child URLs are queued and visited.
- Run with anti-lazyload enabled and verify scroll flow completes.
- Compare baseline parity: field names, page count, child-link count, dedupe outcome, stop reason.

## Advanced + Resume Tests (Phase 4)
- Use a selector `datafilter` expression and verify transformed output.
- Verify Local/Couch/MySQL storage mode behavior.
- Export CSV and image downloads.
- Simulate worker restart during scrape and inspect `scrape_paused`/`scrape_resumed`/`scrape_finished` log sequence.
- Verify checkpoint payload includes:
  - `checkpointVersion`, `runId`, `sitemapId`, `tabId`, `currentUrl`
  - `queue`, `visitedSignatures`, `currentSelectorCursor`, `recordBufferCursor`
  - `paginationStrategy`, `lastPageSignature`, `runStatus`.

## State Links Manual Sidebar Prompt Tests (Phase 5)
- Start State Links in `Manual` setup and pick one level-1 link.
- Verify the level decision appears in sidebar (`Level links visible` / `Location visible`) and not as a page modal.
- Verify `document.querySelector('#location-scraper-confirm-bg') === null` while State Links manual prompts are active.
- Navigate to a deeper level page and/or reload during manual setup; verify prompts remain sidebar-hosted after resume.
- At preview-ready stage, click `Done` and verify scraping starts immediately with no popup prompt.
- Cancel/stop the run and restart State Links manual setup; verify stale prompt state is cleared and no old prompt is shown.
- Regression: Manual Picker behavior stays unchanged.

## State Links Step UX Tests (Phase 6)
- In State Links `Automatic`, click `Select Link`; verify button immediately switches to light armed state (`Selecting links...`) until link-pick instruction is cleared.
- In State Links `Manual`, click `Select Link`; verify the same light armed state is shown before page click.
- After picking level-1 in manual mode, verify Step 2 heading is `Select Inner Links / Location Card`.
- Click `Level links visible`; verify button shows armed click feedback and next step unlocks to `Select Level 3 Links / Location Card`.
- Click `Location visible`; verify location card picking starts, and after preview is ready the current step moves to `Run & Scrape` (step 3 or 4+ based on discovered depth).
- Repeat one more inner level (if available) and verify flow expands dynamically (level 4+ support) while keeping future steps locked until unlocked.
- During manual pick phases (`pickLevel1`, `pickDeeper`, `pickLocationCard`), verify compact status card behavior (detailed metrics/progress hidden).
- In preview, click `Done`; verify action is processed (no dead click) and scraping starts immediately (no confirmation prompt).

## Dropdown Workflow Sidebar UX Tests (Phase 7)
- Open `Dropdown` mode and verify the State-Links-style workflow card is shown in detail view.
- Verify prior `Dropdown Steps` guide and prior run panel are not shown in Dropdown detail view.
- Click `Select Link`; verify button enters light armed state (`Selecting dropdowns...`) until first dropdown is selected.
- Validate dynamic major-phase steps update as setup progresses with merged setup decision step (`Confirm Dropdown Setup`) instead of separate `Add another` and `Need GO/Search` steps.
- Verify `Add another dropdown`, `Need GO/Search`, preview checks, and pagination confirmations render as inline prompt actions in the workflow card.
- At `Preview Check`, click `Yes, cards visible` and verify current step immediately advances to `Select Location Card`.
- Verify no separate step rows are shown for `Add another dropdown?` and `Need GO/Search button?`; both belong to the single `Confirm Dropdown Setup` step.
- Verify no top overlay prompt card is shown for pending Dropdown prompts while in detail workflow view.
- Complete a full Dropdown run and verify `Run & Scrape` transitions to done on completion.
- Cancel and restart Dropdown mode; verify old armed/prompt/step state does not leak into the new run.



