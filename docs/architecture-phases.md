# Architecture Boot Phases (Sidebar-First)

## Phase 1A: Runtime Boot + Sidebar Shell
- Manifest includes `side_panel`, service worker background, and side panel entry.
- Worker health endpoint, runtime host bootstrap, and side panel open flow are wired.
- Exit gate:
  - Extension loads unpacked.
  - Service worker responds to `worker_health`.
  - Side panel opens and renders.

## Phase 1B: Active Tab + Content Wiring
- Active tab access and content injection flow are wired with timeout handling.
- Worker to content and sidebar round-trip messaging path is available.
- Exit gate:
  - Active tab access succeeds.
  - Content responds to `pingContentEnv`.
  - Selection and pagination probe messages round-trip.

## Phase 2: Message Contract Parity
- Runtime message schema is stable and forwarded unchanged.
- `backgroundScriptCall` and `contentScriptCall` compatibility behavior is maintained.
- Exit gate:
  - `tests/contract/validate-message-contract.js` passes.
  - Preview selector flow still works from popup/devtools paths.

## Phase 3: Scrape + Pagination Parity
- Queue/job/scraper traversal is retained with logging and checkpoints.
- Auto-pagination detect/advance and fallback override flow are available in sidebar runtime.
- Exit gate:
  - Field names match baseline output.
  - Traversed page count and child-link count match baseline.
  - Dedupe and stop-reason behavior match baseline.
  - Row count exact on deterministic fixtures, within +/-5% on dynamic fixtures.

## Phase 4: Advanced + Resume Hardening
- Datafilter sandbox bridge, Couch/MySQL, and export/download behavior remain compatible.
- Versioned checkpoint/resume state is available with lifecycle logging.
- Exit gate:
  - Advanced parity tests pass.
  - Restart/resume avoids duplicate pages and records.
