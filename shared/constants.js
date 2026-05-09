/**
 * shared/constants.js
 * Single source of truth for all constants used across service worker, sidebar, and content scripts.
 *
 * Dual-format module:
 *   - In a service worker (ES module context): import { MODE_MANUAL } from "../shared/constants.js"
 *   - In sidebar (plain <script> tag): access via window.LSConstants.MODE_MANUAL
 */

// ── Mode identifiers ──
var MODE_MANUAL = "manual";
var MODE_STATE_LINKS = "state_links";
var MODE_DROP_LINKS = "drop_links";
var VALID_MODES = [MODE_MANUAL, MODE_STATE_LINKS, MODE_DROP_LINKS];

// ── Mode labels ──
var MODE_LABELS = {
	manual: "Manual Picker",
	state_links: "State Links",
	drop_links: "Dropdown"
};

// ── Wizard step definitions ──
var STEP_ORDER = ["dataSetup", "paginationScroll", "scrape"];
var STEP_LABELS = {
	not_started: "To do",
	in_progress: "Working",
	done: "Done"
};
var DEFAULT_WIZARD_STEPS = {
	dataSetup: "not_started",
	paginationScroll: "not_started",
	scrape: "not_started",
	advanced: "not_started"
};

// ── Pagination strategies ──
var PAGINATION_STRATEGIES = ["nextLink", "clickMore", "numbered"];

// ── State links setup modes ──
var STATE_LINKS_SETUP_AUTOMATIC = "automatic";
var STATE_LINKS_SETUP_MANUAL = "manual";

// ── View modes ──
var VIEW_MODE_HOME = "home";
var VIEW_MODE_DETAIL = "detail";

// ── Mode control action constants ──
var MODE_CONTROL_ACTION_PAUSE_RESUME = "pause_resume";
var MODE_CONTROL_ACTION_CANCEL = "cancel";
var MODE_CONTROL_ACTION_DOWNLOAD_CSV = "download_csv";
var MODE_CONTROL_ACTION_DOWNLOAD_XLSX = "download_xlsx";
var MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_ADD_FIELD = "state_links_manual_add_field";
var MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_RESET_PREVIEW = "state_links_manual_reset_preview";
var MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_DONE_PREVIEW = "state_links_manual_done_preview";
var MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_PICK_NEXT_LEVEL = "state_links_manual_pick_next_level";
var MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_LOCATION_VISIBLE = "state_links_manual_location_visible";

// ── Limits ──
var PREVIEW_LIMIT = 100;
var MANUAL_RUN_MAX_PAGES = 1000;

// ── Default selection state ──
var DEFAULT_SELECTION_STATE = {
	hoveredElementRef: null,
	selectedElementRef: null,
	matchedCount: 0,
	selectorTypeDraft: null,
	isSelecting: false,
	activeFrameId: null
};

// ── Default wizard model factory ──
function buildDefaultWizardModel() {
	return {
		version: 1,
		manualMode: "locations",
		cardPattern: null,
		cardsFound: 0,
		fields: [],
		sampleRows: [],
		pagination: {
			userFirstSelection: true,
			decisionChoice: null,
			preferredStrategy: null,
			assistRef: null,
			assistStrategy: null,
			assistPagerRef: null,
			assistLocked: false,
			noPagination: false,
			testConfirmed: false,
			lastPageNumber: null,
			maxPageNumber: null,
			patternFailCount: 0,
			needsCardRepick: false,
			scrollEnabled: false
		},
		selectionHint: "Select one location card."
	};
}

// ── Helpers ──
function normalizePaginationStrategy(strategy) {
	return PAGINATION_STRATEGIES.indexOf(strategy) >= 0 ? strategy : null;
}

function normalizeStateLinksSetupMode(mode) {
	if (mode === STATE_LINKS_SETUP_AUTOMATIC || mode === STATE_LINKS_SETUP_MANUAL) {
		return mode;
	}
	return STATE_LINKS_SETUP_AUTOMATIC;
}

// ── Collected exports object ──
var _allExports = {
	MODE_MANUAL: MODE_MANUAL,
	MODE_STATE_LINKS: MODE_STATE_LINKS,
	MODE_DROP_LINKS: MODE_DROP_LINKS,
	VALID_MODES: VALID_MODES,
	MODE_LABELS: MODE_LABELS,
	STEP_ORDER: STEP_ORDER,
	STEP_LABELS: STEP_LABELS,
	DEFAULT_WIZARD_STEPS: DEFAULT_WIZARD_STEPS,
	PAGINATION_STRATEGIES: PAGINATION_STRATEGIES,
	STATE_LINKS_SETUP_AUTOMATIC: STATE_LINKS_SETUP_AUTOMATIC,
	STATE_LINKS_SETUP_MANUAL: STATE_LINKS_SETUP_MANUAL,
	VIEW_MODE_HOME: VIEW_MODE_HOME,
	VIEW_MODE_DETAIL: VIEW_MODE_DETAIL,
	MODE_CONTROL_ACTION_PAUSE_RESUME: MODE_CONTROL_ACTION_PAUSE_RESUME,
	MODE_CONTROL_ACTION_CANCEL: MODE_CONTROL_ACTION_CANCEL,
	MODE_CONTROL_ACTION_DOWNLOAD_CSV: MODE_CONTROL_ACTION_DOWNLOAD_CSV,
	MODE_CONTROL_ACTION_DOWNLOAD_XLSX: MODE_CONTROL_ACTION_DOWNLOAD_XLSX,
	MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_ADD_FIELD: MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_ADD_FIELD,
	MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_RESET_PREVIEW: MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_RESET_PREVIEW,
	MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_DONE_PREVIEW: MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_DONE_PREVIEW,
	MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_PICK_NEXT_LEVEL: MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_PICK_NEXT_LEVEL,
	MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_LOCATION_VISIBLE: MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_LOCATION_VISIBLE,
	PREVIEW_LIMIT: PREVIEW_LIMIT,
	MANUAL_RUN_MAX_PAGES: MANUAL_RUN_MAX_PAGES,
	DEFAULT_SELECTION_STATE: DEFAULT_SELECTION_STATE,
	buildDefaultWizardModel: buildDefaultWizardModel,
	normalizePaginationStrategy: normalizePaginationStrategy,
	normalizeStateLinksSetupMode: normalizeStateLinksSetupMode
};

// ── ESM named exports (used by service worker via import) ──
export {
	MODE_MANUAL,
	MODE_STATE_LINKS,
	MODE_DROP_LINKS,
	VALID_MODES,
	MODE_LABELS,
	STEP_ORDER,
	STEP_LABELS,
	DEFAULT_WIZARD_STEPS,
	PAGINATION_STRATEGIES,
	STATE_LINKS_SETUP_AUTOMATIC,
	STATE_LINKS_SETUP_MANUAL,
	VIEW_MODE_HOME,
	VIEW_MODE_DETAIL,
	MODE_CONTROL_ACTION_PAUSE_RESUME,
	MODE_CONTROL_ACTION_CANCEL,
	MODE_CONTROL_ACTION_DOWNLOAD_CSV,
	MODE_CONTROL_ACTION_DOWNLOAD_XLSX,
	MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_ADD_FIELD,
	MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_RESET_PREVIEW,
	MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_DONE_PREVIEW,
	MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_PICK_NEXT_LEVEL,
	MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_LOCATION_VISIBLE,
	PREVIEW_LIMIT,
	MANUAL_RUN_MAX_PAGES,
	DEFAULT_SELECTION_STATE,
	buildDefaultWizardModel,
	normalizePaginationStrategy,
	normalizeStateLinksSetupMode
};

// ── Window global (used by sidebar via plain <script> tag) ──
// When loaded as <script>, `export` is a syntax error, so the sidebar loads
// constants-browser.js instead (see sidebar.html). This block is only reached
// when loaded as an ES module.
if (typeof globalThis !== "undefined") {
	globalThis.LSConstants = _allExports;
}
