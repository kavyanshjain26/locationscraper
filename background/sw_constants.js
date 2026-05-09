// Re-export shared constants for service worker module usage
// These are real ESM imports — no side-effect/globalThis hack needed.
import {
	MODE_MANUAL,
	MODE_STATE_LINKS,
	MODE_DROP_LINKS,
	VALID_MODES,
	DEFAULT_WIZARD_STEPS,
	DEFAULT_SELECTION_STATE,
	buildDefaultWizardModel
} from "../shared/constants.js";

export {
	MODE_MANUAL,
	MODE_STATE_LINKS,
	MODE_DROP_LINKS,
	DEFAULT_WIZARD_STEPS,
	DEFAULT_SELECTION_STATE,
	buildDefaultWizardModel
};

// Convert array to Set for fast lookups in the service worker
export { VALID_MODES };

// ── Injection-specific constants (not shared) ──

export const LOCATION_MODE_RUNTIME_FILES = [
	"assets/xlsx.full.min.js",
	"content_script/location_modes_runtime.js"
];

export const RUNTIME_PAGE_PATH = "background/runtime.html";

export const MODE_START_TIMEOUT_MS = 5000;
export const MODE_CANCEL_TIMEOUT_MS = 5000;
export const REQUEST_TIMEOUT_MS = 180000;
export const TAB_REQUEST_TIMEOUT_MS = 30000;
export const RUNTIME_READY_TIMEOUT_MS = 10000;
export const RESTORE_PAGE_TIMEOUT_MS = 60000;
export const EXTENSION_NAVIGATION_GUARD_TTL_MS = 20000;
export const MANUAL_PAGINATION_NAVIGATION_GUARD_TTL_MS = 45000;
export const MANUAL_ALL_FRAMES_REFRESH_MS = 2500;
export const TAB_EDIT_RETRY_DELAY_MS = 350;
export const CONTENT_SCRIPT_PING_INITIAL_TIMEOUT_MS = 4000;
export const CONTENT_SCRIPT_PING_TIMEOUT_MS = 8000;
export const RUN_PAUSE_MAX_WAIT_MS = 10 * 60 * 1000;
export const WIZARD_ALL_ROWS_DEFAULT_MAX = 20000;
export const WIZARD_ALL_ROWS_HARD_MAX = 100000;
export const WIZARD_PAUSE_POLL_INTERVAL_MS = 2000;
export const WIZARD_PAGINATION_SETTLE_DEFAULT_MS = 1200;
export const WIZARD_PAGINATION_SETTLE_EXTRA_MS = 1500;
export const WIZARD_PAGINATION_SETTLE_MAX_MS = 10000;
export const WORKER_PREVIEW_ROWS_LIMIT = 10;
export const PARTIAL_ROWS_MAX_COUNT = 2000;
export const PARTIAL_ROWS_MAX_BYTES = 2 * 1024 * 1024;

export const CONTENT_SCRIPT_FILES = [
	"assets/xlsx.full.min.js",
	"assets/jquery-3.7.1.min.js",
	"scripts/AsyncTasks.js",
	"assets/css-selector/lib/CssSelector.js",
	"assets/base64.js",
	"scripts/DataFilterSandboxBridge.js",
	"scripts/DataExtractor.js",
	"scripts/ContentSelector.js",
	"scripts/Selector.js",
	"scripts/ElementQuery.js",
	"scripts/UniqueElementList.js",
	"scripts/Selector/SelectorElement.js",
	"scripts/Selector/SelectorGroup.js",
	"scripts/Selector/SelectorLink.js",
	"scripts/Selector/SelectorPopupLink.js",
	"scripts/Selector/SelectorText.js",
	"scripts/Selector/SelectorImage.js",
	"scripts/Selector/SelectorHTML.js",
	"scripts/Selector/SelectorElementAttribute.js",
	"scripts/Selector/SelectorTable.js",
	"scripts/Selector/SelectorElementScroll.js",
	"scripts/Selector/SelectorElementClick.js",
	"scripts/SelectorList.js",
	"scripts/Sitemap.js",
	"scripts/ContentScript.js",
	"scripts/BackgroundScript.js",
	"content_script/content_script.js",
	"content_script/scrollToBottom.js",
	"content_script/sidebar_runtime.js",
	"content_script/location_modes_runtime.js"
];

export const CONTENT_SCRIPT_CSS = [
	"content_script/content_script.css"
];

// ── Service Worker Keep-Alive Constants ──
// MV3 service workers can be terminated after ~5 minutes of idle time.
// Long-running scrapes need periodic keep-alive messages to stay alive.
export const KEEP_ALIVE_INTERVAL_MS = 30000; // 30 seconds - well under 5 minute limit
export const KEEP_ALIVE_MESSAGE = { __ls_keep_alive: true, timestamp: null };
export const SCRAPE_KEEP_ALIVE_ENABLED = true;
