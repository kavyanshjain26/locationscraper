import {
	VALID_MODES,
	DEFAULT_WIZARD_STEPS,
	DEFAULT_SELECTION_STATE,
	buildDefaultWizardModel,
	REQUEST_TIMEOUT_MS,
	TAB_REQUEST_TIMEOUT_MS,
	RUNTIME_READY_TIMEOUT_MS,
	RESTORE_PAGE_TIMEOUT_MS,
	RUN_PAUSE_MAX_WAIT_MS,
	WIZARD_ALL_ROWS_DEFAULT_MAX,
	WIZARD_ALL_ROWS_HARD_MAX,
	PARTIAL_ROWS_MAX_COUNT,
	PARTIAL_ROWS_MAX_BYTES,
	WORKER_PREVIEW_ROWS_LIMIT
} from "./sw_constants.js";
export {
	REQUEST_TIMEOUT_MS,
	TAB_REQUEST_TIMEOUT_MS,
	RUNTIME_READY_TIMEOUT_MS,
	RESTORE_PAGE_TIMEOUT_MS,
	RUN_PAUSE_MAX_WAIT_MS,
	WIZARD_ALL_ROWS_DEFAULT_MAX,
	WIZARD_ALL_ROWS_HARD_MAX
};

export const LOG_STORAGE_KEY = "ls_runtime_logs";
export const ACTIVE_SCRAPE_KEY = "ls_active_scrapes";
export const SIDEBAR_STATE_KEY = "ls_sidebar_state_v1";
export const CHECKPOINT_STORAGE_KEY = "ls_scrape_checkpoints_v1";
export const PARTIAL_ROWS_STORAGE_KEY = "ls_partial_rows_v1";
export const PARTIAL_ROWS_DB_NAME = "ls_partial_rows_db_v1";
export const PARTIAL_ROWS_DB_VERSION = 1;
export const PARTIAL_ROWS_STORE_NAME = "partial_rows";
export const PARTIAL_ROWS_TAB_INDEX = "by_tab_id";
export const FEATURE_FLAGS_STORAGE_KEY = "ls_feature_flags_v1";
export const SITE_CAPABILITIES_STORAGE_KEY = "ls_site_capability_profiles_v1";
export const UPDATE_NOTICE_STORAGE_KEY = "ls_update_notice_v1";
export const LOCAL_DIAGNOSTICS_STORAGE_KEY = "ls_local_diagnostics_v1";

export const MAX_LOG_ENTRIES = 500;
export const STATE_VERSION = 1;
export const CHECKPOINT_VERSION = 1;
export const PENDING_RUNTIME_REQUESTS_KEY = "ls_runtime_pending_requests_v1";
export const MAX_LOCAL_DIAGNOSTICS = 250;
export const UPDATE_NOTICE_CHANGELOG = [
	"Long-running manual scrapes now keep progress alive more reliably.",
	"Pagination tests explain why movement failed instead of failing silently.",
	"Mode state cleanup is more resilient after interrupted sessions."
];

export const USER_FACING_EVENTS = new Set([
	"scrape_started",
	"page_advanced",
	"records_found",
	"scrape_finished",
	"scrape_failed",
	"scrape_paused",
	"scrape_resumed"
]);

export const DEFAULT_FEATURE_FLAGS = {
	"pagination.autoDetection": true,
	"pagination.autoAdvance": true,
	"resume.enabled": true,
	"diagnostics.localEnabled": false
};

export let partialRowsDbPromise = null;
export let partialRowsStorageFallback = false;

export async function sleep(ms) {
	return new Promise(resolve => setTimeout(resolve, ms));
}

export function buildRequestId() {
	return "req_" + crypto.randomUUID();
}

export function buildRunId() {
	return "run_" + crypto.randomUUID();
}

export function getRequestKey(request) {
	if (!request || typeof request !== "object") {
		return "unknown";
	}
	const keys = Object.keys(request).filter(function(key) {
		return request[key] === true;
	});
	return keys.length ? keys[0] : "unknown";
}

export function asErrorMessage(error) {
	if (error instanceof Error) {
		return error.message || "Unknown error";
	}
	if (typeof error === "string") {
		return error;
	}
	if (error == null) {
		return "Unknown error";
	}
	try {
		const json = JSON.stringify(error);
		return json && json !== "{}" ? json : String(error);
	} catch (jsonError) {
		return String(error);
	}
}


export function getStorageSessionArea() {
	return chrome.storage && chrome.storage.session ? chrome.storage.session : chrome.storage.local;
}

export function getStorageLocalArea() {
	return chrome.storage.local;
}

export async function sessionGet(key) {
	return getStorageSessionArea().get(key);
}

export async function sessionSet(items) {
	return getStorageSessionArea().set(items);
}

export async function localGet(key) {
	return getStorageLocalArea().get(key);
}

export async function localSet(items) {
	return getStorageLocalArea().set(items);
}

export async function getUpdateNotice() {
	const state = await localGet(UPDATE_NOTICE_STORAGE_KEY);
	return state[UPDATE_NOTICE_STORAGE_KEY] || null;
}

export async function setUpdateNotice(notice) {
	await localSet({ [UPDATE_NOTICE_STORAGE_KEY]: notice || null });
	return notice || null;
}

export async function dismissUpdateNotice(version) {
	const current = await getUpdateNotice();
	if (!current) {
		return null;
	}
	if (version && current.version && current.version !== version) {
		return current;
	}
	const next = Object.assign({}, current, {
		dismissed: true,
		dismissedAt: new Date().toISOString()
	});
	await setUpdateNotice(next);
	return next;
}

export async function getLocalDiagnostics() {
	const state = await localGet(LOCAL_DIAGNOSTICS_STORAGE_KEY);
	return Array.isArray(state[LOCAL_DIAGNOSTICS_STORAGE_KEY])
		? state[LOCAL_DIAGNOSTICS_STORAGE_KEY]
		: [];
}

export async function setLocalDiagnostics(entries) {
	const nextEntries = Array.isArray(entries) ? entries.slice(-MAX_LOCAL_DIAGNOSTICS) : [];
	await localSet({ [LOCAL_DIAGNOSTICS_STORAGE_KEY]: nextEntries });
	return nextEntries;
}

export async function appendLocalDiagnostic(entry) {
	if (!entry || typeof entry !== "object") {
		return null;
	}
	const flags = await getFeatureFlags().catch(function() {
		return DEFAULT_FEATURE_FLAGS;
	});
	if (!flags["diagnostics.localEnabled"]) {
		return null;
	}
	const diagnostics = await getLocalDiagnostics().catch(function() {
		return [];
	});
	diagnostics.push(Object.assign({
		timestamp: new Date().toISOString()
	}, entry));
	await setLocalDiagnostics(diagnostics);
	return diagnostics[diagnostics.length - 1] || null;
}

export async function clearLocalDiagnostics() {
	await setLocalDiagnostics([]);
	return [];
}

export function getLogLevel(event) {
	return USER_FACING_EVENTS.has(event) ? "user" : "debug";
}

export async function appendLog(event, payload) {
	const entry = Object.assign({
		event: event,
		level: getLogLevel(event),
		timestamp: new Date().toISOString()
	}, payload || {});

	if (entry.level === "debug") {
		console.debug("[LS]", entry);
	} else if (entry.level === "user") {
		console.info("[LS]", entry);
	} else {
		console.log("[LS]", entry);
	}

	try {
		const current = await sessionGet(LOG_STORAGE_KEY);
		const logs = current[LOG_STORAGE_KEY] || [];
		logs.push(entry);
		if (logs.length > MAX_LOG_ENTRIES) {
			logs.splice(0, logs.length - MAX_LOG_ENTRIES);
		}
		await sessionSet({ [LOG_STORAGE_KEY]: logs });
	} catch (e) {
		console.warn("[LS] unable to persist log entry", e);
	}

	if (
		entry.level !== "debug" ||
		entry.error ||
		entry.storageWarning ||
		String(event || "").indexOf("failed") >= 0 ||
		String(event || "").indexOf("warning") >= 0
	) {
		await appendLocalDiagnostic({
			event: event,
			level: entry.level,
			tabId: entry.tabId || null,
			runId: entry.runId || null,
			error: entry.error || null,
			message: entry.message || entry.notice || null,
			storageWarning: entry.storageWarning || null,
			payload: entry.level === "debug" ? undefined : entry
		}).catch(function(localDiagError) {
			console.warn("[LS] unable to persist local diagnostic", localDiagError);
		});
	}

	if (entry.runId) {
		await updateCheckpointFromEvent(event, entry);
	}

	if (entry.tabId && entry.selectionState) {
		await mergeSidebarState(entry.tabId, {
			selectionState: entry.selectionState
		}, "runtime_log");
	}
}

export async function getFeatureFlags() {
	const state = await localGet(FEATURE_FLAGS_STORAGE_KEY);
	return Object.assign({}, DEFAULT_FEATURE_FLAGS, state[FEATURE_FLAGS_STORAGE_KEY] || {});
}

export async function setFeatureFlags(flagPatch) {
	const merged = Object.assign({}, await getFeatureFlags(), flagPatch || {});
	await localSet({ [FEATURE_FLAGS_STORAGE_KEY]: merged });
	return merged;
}

export async function getCapabilityProfiles() {
	const state = await localGet(SITE_CAPABILITIES_STORAGE_KEY);
	return state[SITE_CAPABILITIES_STORAGE_KEY] || [];
}

export function matchesHostPattern(hostname, hostPattern) {
	if (!hostPattern || !hostname) {
		return false;
	}
	if (hostPattern === "*") {
		return true;
	}
	if (hostPattern.indexOf("*.") === 0) {
		const suffix = hostPattern.slice(1);
		return hostname.endsWith(suffix);
	}
	return hostname === hostPattern;
}

export async function getCapabilityProfileForUrl(url) {
	if (!url) {
		return null;
	}

	let hostname;
	try {
		hostname = (new URL(url)).hostname;
	} catch (e) {
		return null;
	}

	const profiles = await getCapabilityProfiles();
	for (let i = 0; i < profiles.length; i += 1) {
		const profile = profiles[i];
		if (matchesHostPattern(hostname, profile.hostPattern)) {
			return profile;
		}
	}

	return null;
}

export async function upsertCapabilityProfile(url, profilePatch) {
	if (!url || !profilePatch || typeof profilePatch !== "object") {
		return null;
	}

	let hostname;
	try {
		hostname = (new URL(url)).hostname;
	} catch (e) {
		return null;
	}

	const profiles = await getCapabilityProfiles();
	const nextProfile = Object.assign({
		hostPattern: hostname,
		preferredPaginationMode: null,
		scrollAssistEnabled: true,
		resultContainerHint: "",
		debounceMs: 200,
		lazyloadDelayMs: 800
	}, profilePatch, {
		hostPattern: profilePatch.hostPattern || hostname
	});

	const index = profiles.findIndex(function(profile) {
		return profile.hostPattern === nextProfile.hostPattern;
	});
	if (index >= 0) {
		profiles[index] = Object.assign({}, profiles[index], nextProfile);
	} else {
		profiles.push(nextProfile);
	}

	await localSet({ [SITE_CAPABILITIES_STORAGE_KEY]: profiles });
	return nextProfile;
}

export function buildDefaultSidebarState(tabId, url, flags) {
	return {
		stateVersion: STATE_VERSION,
		tabId: tabId || null,
		url: url || null,
		sitemapId: null,
		selectorId: null,
		mode: "build",
		paginationDetection: null,
		runStatus: "idle",
		lastPreviewData: null,
		storageWarning: null,
		selectionState: Object.assign({}, DEFAULT_SELECTION_STATE),
		featureFlags: Object.assign({}, DEFAULT_FEATURE_FLAGS, flags || {}),
		activeMode: null,
		modeRunStatus: "idle",
		modeLastError: null,
		modePrompt: null,
		modeSessionUi: null,
		stateLinksSetupMode: "automatic",
		wizardSteps: Object.assign({}, DEFAULT_WIZARD_STEPS),
		wizardModel: buildDefaultWizardModel()
	};
}

export async function getSidebarStateMap() {
	const state = await sessionGet(SIDEBAR_STATE_KEY);
	return state[SIDEBAR_STATE_KEY] || {};
}

export async function setSidebarStateMap(nextState) {
	await sessionSet({ [SIDEBAR_STATE_KEY]: nextState });
}

export function mergeSelectionState(current, patch) {
	return Object.assign({}, current || DEFAULT_SELECTION_STATE, patch || {});
}

export function mergeModeSessionUi(current, incoming) {
	if (incoming === null) {
		return null;
	}
	if (!incoming || typeof incoming !== "object") {
		return current || null;
	}
	const base = current && typeof current === "object" ? current : {};
	const next = Object.assign({}, base, incoming);
	if (incoming.status === null) {
		next.status = null;
	} else {
		next.status = Object.assign({}, base.status || {}, incoming.status || {});
	}
	if (incoming.notice === null) {
		next.notice = null;
	} else {
		next.notice = Object.assign({}, base.notice || {}, incoming.notice || {});
	}
	if (incoming.controls === null) {
		next.controls = null;
	} else {
		next.controls = Object.assign({}, base.controls || {}, incoming.controls || {});
	}
	if (incoming.controlRequest === null) {
		next.controlRequest = null;
	} else if (incoming.controlRequest && typeof incoming.controlRequest === "object") {
		next.controlRequest = Object.assign({}, base.controlRequest || {}, incoming.controlRequest);
	} else if (typeof incoming.controlRequest === "undefined") {
		next.controlRequest = base.controlRequest || null;
	}
	if (incoming.controlAck === null) {
		next.controlAck = null;
	} else if (incoming.controlAck && typeof incoming.controlAck === "object") {
		next.controlAck = Object.assign({}, base.controlAck || {}, incoming.controlAck);
	} else if (typeof incoming.controlAck === "undefined") {
		next.controlAck = base.controlAck || null;
	}
	return stripLegacyModeSessionUi(next);
}

export function stripLegacyModeSessionUi(modeSessionUi) {
	if (!modeSessionUi || typeof modeSessionUi !== "object") {
		return modeSessionUi || null;
	}
	const allowedKeys = [
		"sessionId",
		"instructionText",
		"status",
		"notice",
		"controls",
		"controlRequest",
		"controlAck",
		"manualSetup",
		"dropdownSetup"
	];
	const next = {};
	allowedKeys.forEach(function(key) {
		if (Object.prototype.hasOwnProperty.call(modeSessionUi, key)) {
			next[key] = modeSessionUi[key];
		}
	});
	return Object.keys(next).length ? next : null;
}

export function mergeWizardSteps(current, incoming) {
	return Object.assign({}, DEFAULT_WIZARD_STEPS, current || {}, incoming || {});
}

export function mergeWizardModel(current, incoming) {
	const defaults = buildDefaultWizardModel();
	const baseSource = current && typeof current === "object" ? current : {};
	const base = Object.assign({}, defaults, baseSource);
	base.pagination = Object.assign({}, defaults.pagination, baseSource.pagination || {});
	base.fields = Array.isArray(baseSource.fields) ? baseSource.fields.slice() : [];
	base.sampleRows = Array.isArray(baseSource.sampleRows) ? baseSource.sampleRows.slice() : [];

	if (incoming === null) {
		return Object.assign({}, defaults, {
			fields: [],
			sampleRows: [],
			pagination: Object.assign({}, defaults.pagination)
		});
	}
	if (!incoming || typeof incoming !== "object") {
		return base;
	}

	const next = Object.assign({}, defaults, base, incoming);
	next.pagination = Object.assign({}, defaults.pagination, base.pagination || {}, incoming.pagination || {});
	next.fields = Array.isArray(incoming.fields)
		? incoming.fields.slice()
		: base.fields.slice();
	next.sampleRows = Array.isArray(incoming.sampleRows)
		? incoming.sampleRows.slice()
		: base.sampleRows.slice();
	return next;
}

function normalizeSidebarStateChangeOptions(sourceOrOptions) {
	if (sourceOrOptions && typeof sourceOrOptions === "object") {
		return {
			source: typeof sourceOrOptions.source === "string" && sourceOrOptions.source
				? sourceOrOptions.source
				: "worker",
			echoRequestId: typeof sourceOrOptions.echoRequestId === "string" && sourceOrOptions.echoRequestId
				? sourceOrOptions.echoRequestId
				: null
		};
	}
	return {
		source: typeof sourceOrOptions === "string" && sourceOrOptions
			? sourceOrOptions
			: "worker",
		echoRequestId: null
	};
}

export async function notifySidebarStateChanged(tabId, state, sourceOrOptions) {
	const options = normalizeSidebarStateChangeOptions(sourceOrOptions);
	try {
		await chrome.runtime.sendMessage({
			__ls_state_changed: true,
			tabId: tabId,
			state: state,
			source: options.source,
			echoRequestId: options.echoRequestId,
			timestamp: new Date().toISOString()
		});
	} catch (e) {
		// no listeners available
	}
}

export async function mergeSidebarState(tabId, patch, sourceOrOptions) {
	if (typeof tabId !== "number") {
		return null;
	}

	const notifyOptions = normalizeSidebarStateChangeOptions(sourceOrOptions);
	const flags = await getFeatureFlags();
	const stateMap = await getSidebarStateMap();
	const key = String(tabId);
	const current = stateMap[key] || buildDefaultSidebarState(tabId, null, flags);
	const next = Object.assign({}, current, patch || {});
	next.stateVersion = STATE_VERSION;
	next.tabId = tabId;
	next.featureFlags = Object.assign({}, flags, next.featureFlags || {});
	next.selectionState = mergeSelectionState(current.selectionState, patch && patch.selectionState);
	next.wizardSteps = mergeWizardSteps(
		current.wizardSteps,
		patch && Object.prototype.hasOwnProperty.call(patch, "wizardSteps") ? patch.wizardSteps : undefined
	);
	next.wizardModel = mergeWizardModel(
		current.wizardModel,
		patch && Object.prototype.hasOwnProperty.call(patch, "wizardModel") ? patch.wizardModel : undefined
	);
	if (patch && Object.prototype.hasOwnProperty.call(patch, "modeSessionUi")) {
		next.modeSessionUi = mergeModeSessionUi(current.modeSessionUi, patch.modeSessionUi);
	}
	next.modeSessionUi = stripLegacyModeSessionUi(next.modeSessionUi);
	if (next.activeMode !== null && typeof next.activeMode !== "undefined" && !VALID_MODES.includes(next.activeMode)) {
		next.activeMode = null;
		next.modeRunStatus = "idle";
		next.modeLastError = null;
		next.modePrompt = null;
		next.modeSessionUi = null;
	}
	stateMap[key] = next;
	await setSidebarStateMap(stateMap);
	await notifySidebarStateChanged(tabId, next, notifyOptions);
	return next;
}

export async function ensureSidebarState(tabId, url) {
	const flags = await getFeatureFlags();
	const stateMap = await getSidebarStateMap();
	const key = String(tabId);
	let current = stateMap[key];
	if (!current || current.stateVersion !== STATE_VERSION) {
		current = buildDefaultSidebarState(tabId, url, flags);
		stateMap[key] = current;
		await setSidebarStateMap(stateMap);
		await notifySidebarStateChanged(tabId, current, "worker_init");
		return current;
	}

	const patch = {};
	let changed = false;
	if (url && current.url !== url) {
		patch.url = url;
		changed = true;
	}
	if (!current.featureFlags) {
		patch.featureFlags = flags;
		changed = true;
	}
	if (!current.selectionState) {
		patch.selectionState = Object.assign({}, DEFAULT_SELECTION_STATE);
		changed = true;
	} else if (typeof current.selectionState.activeFrameId === "undefined") {
		patch.selectionState = Object.assign({}, current.selectionState, { activeFrameId: null });
		changed = true;
	}
	if (typeof current.activeMode === "undefined") {
		patch.activeMode = null;
		changed = true;
	} else if (current.activeMode !== null && !VALID_MODES.includes(current.activeMode)) {
		patch.activeMode = null;
		patch.modeRunStatus = "idle";
		patch.modeLastError = null;
		patch.modePrompt = null;
		patch.modeSessionUi = null;
		changed = true;
	}
	if (!current.modeRunStatus) {
		patch.modeRunStatus = "idle";
		changed = true;
	}
	if (typeof current.modeLastError === "undefined") {
		patch.modeLastError = null;
		changed = true;
	}
	if (typeof current.modePrompt === "undefined") {
		patch.modePrompt = null;
		changed = true;
	}
	if (typeof current.storageWarning === "undefined") {
		patch.storageWarning = null;
		changed = true;
	}
	if (typeof current.modeSessionUi === "undefined") {
		patch.modeSessionUi = null;
		changed = true;
	} else if (current.modeSessionUi !== null && typeof current.modeSessionUi !== "object") {
		patch.modeSessionUi = null;
		changed = true;
	} else {
		const sanitizedModeSessionUi = stripLegacyModeSessionUi(current.modeSessionUi);
		if (sanitizedModeSessionUi !== current.modeSessionUi) {
			patch.modeSessionUi = sanitizedModeSessionUi;
			changed = true;
		}
	}
	if (current.stateLinksSetupMode !== "automatic" && current.stateLinksSetupMode !== "manual") {
		patch.stateLinksSetupMode = "automatic";
		changed = true;
	}
	if (!current.wizardSteps) {
		patch.wizardSteps = Object.assign({}, DEFAULT_WIZARD_STEPS);
		changed = true;
	}
	if (!current.wizardModel) {
		patch.wizardModel = buildDefaultWizardModel();
		changed = true;
	}
	if (
		current.wizardModel &&
		(
			!current.wizardModel.pagination ||
			typeof current.wizardModel.pagination.testConfirmed !== "boolean" ||
			typeof current.wizardModel.pagination.maxPageNumber === "undefined"
		)
	) {
		const defaults = buildDefaultWizardModel();
		patch.wizardModel = Object.assign({}, defaults, current.wizardModel || {});
		patch.wizardModel.pagination = Object.assign({}, defaults.pagination, (current.wizardModel && current.wizardModel.pagination) || {});
		changed = true;
	}
	if (changed) {
		return mergeSidebarState(tabId, patch, "worker_refresh");
	}
	return current;
}

export async function resetTabSessionState(tabId, url, source) {
	if (typeof tabId !== "number") {
		return null;
	}
	const stateMap = await getSidebarStateMap();
	const key = String(tabId);
	const previous = stateMap[key] || null;
	const flags = await getFeatureFlags();
	const next = buildDefaultSidebarState(tabId, url || null, flags);
	if (previous && (previous.stateLinksSetupMode === "manual" || previous.stateLinksSetupMode === "automatic")) {
		next.stateLinksSetupMode = previous.stateLinksSetupMode;
	}
	stateMap[key] = next;
	await setSidebarStateMap(stateMap);
	await clearPartialRowsForTab(tabId);
	await notifySidebarStateChanged(tabId, next, source || "tab_navigation_reset");
	return next;
}

export async function clearPartialRowsForTab(tabId) {
	if (typeof tabId !== "number") {
		return;
	}
	const idbResult = await withPartialRowsStore("clear_partial_rows_for_tab", "readwrite", function(store) {
		return new Promise(function(resolve, reject) {
			let index = null;
			try {
				index = store.index(PARTIAL_ROWS_TAB_INDEX);
			} catch (error) {
				console.debug("[LS] partial rows tab index missing while clearing by tab", error);
				resolve(true);
				return;
			}
			const request = index.openCursor(IDBKeyRange.only(tabId));
			request.onerror = function() {
				reject(request.error || new Error("Failed to enumerate partial rows by tab"));
			};
			request.onsuccess = function() {
				const cursor = request.result;
				if (!cursor) {
					resolve(true);
					return;
				}
				cursor.delete();
				cursor.continue();
			};
		});
	});
	if (idbResult.ok) {
		return;
	}

	const partialRows = await getPartialRowsMap();
	let changed = false;
	Object.keys(partialRows).forEach(function(runId) {
		const entry = partialRows[runId];
		if (entry && entry.tabId === tabId) {
			delete partialRows[runId];
			changed = true;
		}
	});
	if (changed) {
		await setPartialRowsMap(partialRows);
	}
}

export async function cancelActiveRunsForTab(tabId, stopReason, url) {
	if (typeof tabId !== "number") {
		return;
	}
	const active = await getActiveScrapes();
	let changed = false;
	const nowIso = new Date().toISOString();
	const reason = stopReason || "tab_navigation_reset";
	for (const runId of Object.keys(active)) {
		const run = active[runId];
		if (!run || run.tabId !== tabId || run.runStatus === "canceled") {
			continue;
		}
		active[runId] = Object.assign({}, run, {
			runStatus: "canceled",
			stopReason: reason,
			updatedAt: nowIso
		});
		await upsertCheckpoint(runId, {
			runStatus: "canceled",
			currentUrl: url || run.currentUrl || null
		});
		await appendLog("scrape_failed", {
			runId: runId,
			tabId: tabId,
			url: url || run.currentUrl || null,
			error: reason
		});
		changed = true;
	}
	if (changed) {
		await setActiveScrapes(active);
	}
}

export async function getActiveScrapes() {
	const state = await sessionGet(ACTIVE_SCRAPE_KEY);
	return state[ACTIVE_SCRAPE_KEY] || {};
}

export async function setActiveScrapes(nextState) {
	await sessionSet({ [ACTIVE_SCRAPE_KEY]: nextState });
}

export async function upsertActiveScrape(runId, payload) {
	const active = await getActiveScrapes();
	active[runId] = payload;
	await setActiveScrapes(active);
}

export async function getActiveScrape(runId) {
	const active = await getActiveScrapes();
	return active[runId] || null;
}

export async function mergeActiveScrape(runId, patch) {
	const active = await getActiveScrapes();
	if (!active[runId]) {
		return null;
	}
	active[runId] = Object.assign({}, active[runId], patch || {});
	await setActiveScrapes(active);
	return active[runId];
}

export async function clearActiveScrape(runId) {
	const active = await getActiveScrapes();
	if (active[runId]) {
		delete active[runId];
		await setActiveScrapes(active);
	}
}

export function clampNumber(value, min, max, fallback) {
	const numeric = Number(value);
	if (!Number.isFinite(numeric)) {
		return fallback;
	}
	if (numeric < min) {
		return min;
	}
	if (numeric > max) {
		return max;
	}
	return numeric;
}

export function buildStorageWarning(code, message, extra) {
	return Object.assign({
		code: String(code || "storage_warning"),
		message: String(message || "Storage degraded while saving partial rows."),
		at: new Date().toISOString()
	}, extra || {});
}

export function limitPreviewRows(rows, limit) {
	const sourceRows = Array.isArray(rows) ? rows : [];
	const maxRows = Math.max(1, Math.floor(Number(limit) || WORKER_PREVIEW_ROWS_LIMIT));
	return sourceRows.slice(0, maxRows).map(function(row) {
		return row && typeof row === "object" ? row : {};
	});
}

export function estimateSerializedBytes(value) {
	try {
		const text = JSON.stringify(value);
		if (typeof text !== "string") {
			return 0;
		}
		if (typeof TextEncoder === "function") {
			return new TextEncoder().encode(text).length;
		}
		return text.length;
	} catch (e) {
		return 0;
	}
}

export function compactRowsForSession(rows) {
	const sourceRows = Array.isArray(rows) ? rows : [];
	let compactRows = sourceRows.slice(0);
	let truncated = false;

	if (compactRows.length > PARTIAL_ROWS_MAX_COUNT) {
		compactRows = compactRows.slice(compactRows.length - PARTIAL_ROWS_MAX_COUNT);
		truncated = true;
	}

	let approxBytes = estimateSerializedBytes(compactRows);
	while (compactRows.length > 0 && approxBytes > PARTIAL_ROWS_MAX_BYTES) {
		const trimCount = Math.max(1, Math.ceil(compactRows.length * 0.2));
		compactRows = compactRows.slice(trimCount);
		truncated = true;
		approxBytes = estimateSerializedBytes(compactRows);
	}

	return {
		rows: compactRows,
		rowCount: sourceRows.length,
		truncated: truncated,
		approxBytes: approxBytes
	};
}

export function idbRequestToPromise(request) {
	return new Promise(function(resolve, reject) {
		request.onsuccess = function() {
			resolve(request.result);
		};
		request.onerror = function() {
			reject(request.error || new Error("IndexedDB request failed"));
		};
	});
}

export function idbTransactionToPromise(transaction) {
	return new Promise(function(resolve, reject) {
		var settled = false;
		transaction.oncomplete = function() {
			if (!settled) { settled = true; resolve(); }
		};
		transaction.onerror = function() {
			if (!settled) { settled = true; reject(transaction.error || new Error("IndexedDB transaction failed")); }
		};
		transaction.onabort = function() {
			if (!settled) { settled = true; reject(transaction.error || new Error("IndexedDB transaction aborted")); }
		};
	});
}

export function canUsePartialRowsIndexedDb() {
	return !partialRowsStorageFallback && typeof indexedDB !== "undefined";
}

export async function openPartialRowsDb() {
	if (!canUsePartialRowsIndexedDb()) {
		return null;
	}
	if (partialRowsDbPromise) {
		return partialRowsDbPromise;
	}

	partialRowsDbPromise = new Promise(function(resolve) {
		try {
			const request = indexedDB.open(PARTIAL_ROWS_DB_NAME, PARTIAL_ROWS_DB_VERSION);
			request.onupgradeneeded = function() {
				const db = request.result;
				let store = null;
				if (!db.objectStoreNames.contains(PARTIAL_ROWS_STORE_NAME)) {
					store = db.createObjectStore(PARTIAL_ROWS_STORE_NAME, { keyPath: "runId" });
				} else {
					store = request.transaction.objectStore(PARTIAL_ROWS_STORE_NAME);
				}
				if (!store.indexNames.contains(PARTIAL_ROWS_TAB_INDEX)) {
					store.createIndex(PARTIAL_ROWS_TAB_INDEX, "tabId", { unique: false });
				}
			};
			request.onsuccess = function() {
				const db = request.result;
				db.onversionchange = function() {
					try {
						db.close();
					} catch (error) {
						console.debug("[LS] partial rows db close during versionchange failed", error);
					}
					partialRowsDbPromise = null;
				};
				resolve(db);
			};
			request.onerror = function() {
				partialRowsStorageFallback = true;
				partialRowsDbPromise = null;
				resolve(null);
			};
			request.onblocked = function() {
				partialRowsStorageFallback = true;
				partialRowsDbPromise = null;
				resolve(null);
			};
		} catch (e) {
			partialRowsStorageFallback = true;
			partialRowsDbPromise = null;
			resolve(null);
		}
	});

	return partialRowsDbPromise;
}

export async function withPartialRowsStore(operationName, mode, handler) {
	const db = await openPartialRowsDb();
	if (!db) {
		return { ok: false, reason: "indexeddb_unavailable" };
	}
	try {
		const transaction = db.transaction(PARTIAL_ROWS_STORE_NAME, mode);
		const store = transaction.objectStore(PARTIAL_ROWS_STORE_NAME);
		// Start both concurrently to avoid auto-commit race on microtask boundary
		const handlerPromise = handler(store, transaction);
		const txDone = idbTransactionToPromise(transaction);
		const result = await handlerPromise;
		await txDone;
		return { ok: true, result: result };
	} catch (e) {
		partialRowsStorageFallback = true;
		partialRowsDbPromise = null;
		return { ok: false, error: e };
	}
}

export async function getPartialRowsMap() {
	const state = await sessionGet(PARTIAL_ROWS_STORAGE_KEY);
	return state[PARTIAL_ROWS_STORAGE_KEY] || {};
}

export async function setPartialRowsMap(nextState) {
	await sessionSet({ [PARTIAL_ROWS_STORAGE_KEY]: nextState });
}

export async function upsertPartialRows(runId, tabId, rows) {
	if (!runId) {
		return null;
	}
	const compacted = compactRowsForSession(rows);
	const entry = {
		runId: runId,
		tabId: typeof tabId === "number" ? tabId : null,
		rows: compacted.rows,
		rowCount: compacted.rowCount,
		truncated: compacted.truncated,
		approxBytes: compacted.approxBytes,
		storageWarning: null,
		updatedAt: new Date().toISOString(),
		updatedAtTs: Date.now()
	};
	if (compacted.truncated) {
		entry.storageWarning = buildStorageWarning(
			"partial_rows_truncated",
			"Preview/export buffer was trimmed to stay within extension storage limits.",
			{
				rowCount: compacted.rowCount,
				approxBytes: compacted.approxBytes
			}
		);
	}

	const idbResult = await withPartialRowsStore("upsert_partial_rows", "readwrite", function(store) {
		return idbRequestToPromise(store.put(entry)).then(function() {
			return entry;
		});
	});
	if (idbResult.ok) {
		return entry;
	}
	entry.storageWarning = buildStorageWarning(
		idbResult.reason === "indexeddb_unavailable" ? "indexeddb_unavailable" : "indexeddb_write_failed",
		"IndexedDB storage is unavailable. Falling back to temporary session storage for this run.",
		{
			reason: idbResult.reason || asErrorMessage(idbResult.error)
		}
	);

	const partialRows = await getPartialRowsMap();
	partialRows[runId] = Object.assign({}, entry);
	try {
		await setPartialRowsMap(partialRows);
	} catch (e) {
		// If session quota is reached, degrade storage payload instead of aborting scrape execution.
		partialRows[runId].rows = [];
		partialRows[runId].truncated = true;
		partialRows[runId].approxBytes = 0;
		partialRows[runId].storageWarning = buildStorageWarning(
			"session_quota_exceeded",
			"Temporary storage filled up. Preview rows were dropped, but the run can continue.",
			{
				reason: asErrorMessage(e)
			}
		);
		try {
			await setPartialRowsMap(partialRows);
		} catch (persistError) {
			console.warn("[LS] unable to persist degraded partial rows entry", persistError);
		}
	}
	return partialRows[runId] || entry;
}

export async function getPartialRowsEntry(runId) {
	if (!runId) {
		return null;
	}
	const idbResult = await withPartialRowsStore("get_partial_rows_entry", "readonly", function(store) {
		return idbRequestToPromise(store.get(runId));
	});
	if (idbResult.ok) {
		return idbResult.result || null;
	}
	const partialRows = await getPartialRowsMap();
	return partialRows[runId] || null;
}

export async function getLatestPartialRowsForTab(tabId) {
	if (typeof tabId !== "number") {
		return null;
	}
	const idbResult = await withPartialRowsStore("get_latest_partial_rows_for_tab", "readonly", function(store) {
		return new Promise(function(resolve, reject) {
			let index = null;
			try {
				index = store.index(PARTIAL_ROWS_TAB_INDEX);
			} catch (error) {
				console.debug("[LS] partial rows tab index missing while reading latest by tab", error);
				resolve(null);
				return;
			}
			let latest = null;
			const request = index.openCursor(IDBKeyRange.only(tabId));
			request.onerror = function() {
				reject(request.error || new Error("Failed to read partial rows by tab"));
			};
			request.onsuccess = function() {
				const cursor = request.result;
				if (!cursor) {
					resolve(latest);
					return;
				}
				const value = cursor.value || null;
				if (value) {
					if (!latest) {
						latest = value;
					} else {
						const latestTs = Number(latest.updatedAtTs) || new Date(latest.updatedAt || 0).getTime();
						const valueTs = Number(value.updatedAtTs) || new Date(value.updatedAt || 0).getTime();
						if (valueTs >= latestTs) {
							latest = value;
						}
					}
				}
				cursor.continue();
			};
		});
	});
	if (idbResult.ok) {
		return idbResult.result || null;
	}

	const partialRows = await getPartialRowsMap();
	let selected = null;
	Object.keys(partialRows).forEach(function(runId) {
		const entry = partialRows[runId];
		if (!entry || entry.tabId !== tabId) {
			return;
		}
		if (!selected) {
			selected = entry;
			return;
		}
		const selectedTs = new Date(selected.updatedAt || 0).getTime();
		const entryTs = new Date(entry.updatedAt || 0).getTime();
		if (entryTs >= selectedTs) {
			selected = entry;
		}
	});
	return selected;
}

export async function getCheckpoints() {
	const state = await localGet(CHECKPOINT_STORAGE_KEY);
	const raw = state[CHECKPOINT_STORAGE_KEY] || {};
	const normalized = {};
	Object.keys(raw).forEach(function(runId) {
		const checkpoint = raw[runId];
		if (!checkpoint || typeof checkpoint !== "object") {
			return;
		}
		if (typeof checkpoint.checkpointVersion === "number" && checkpoint.checkpointVersion > CHECKPOINT_VERSION) {
			return;
		}
		normalized[runId] = Object.assign({}, checkpoint, {
			checkpointVersion: CHECKPOINT_VERSION
		});
	});
	return normalized;
}

export async function setCheckpoints(nextState) {
	await localSet({ [CHECKPOINT_STORAGE_KEY]: nextState });
}

export async function getCheckpoint(runId) {
	const checkpoints = await getCheckpoints();
	return checkpoints[runId] || null;
}

export function extractStartUrls(sitemap) {
	if (!sitemap) {
		return [];
	}

	if (Array.isArray(sitemap.startUrl)) {
		return sitemap.startUrl.filter(Boolean);
	}

	if (Array.isArray(sitemap.startUrls)) {
		return sitemap.startUrls.filter(Boolean);
	}

	if (typeof sitemap.startUrl === "string") {
		return sitemap.startUrl
			.split(/[\n,]/)
			.map(function(item) {
				return item.trim();
			})
			.filter(Boolean);
	}

	return [];
}

export function buildInitialCheckpoint(runId, request, sender) {
	const startUrls = extractStartUrls(request && request.sitemap);
	const currentUrl = startUrls.length ? startUrls[0] : (sender && sender.url ? sender.url : null);
	return {
		checkpointVersion: CHECKPOINT_VERSION,
		runId: runId,
		sitemapId: request && request.sitemap ? request.sitemap._id || null : null,
		tabId: sender && sender.tab ? sender.tab.id : null,
		currentUrl: currentUrl,
		queue: startUrls,
		visitedSignatures: [],
		currentSelectorCursor: "_root",
		recordBufferCursor: 0,
		paginationStrategy: null,
		lastPageSignature: null,
		runStatus: "running",
		updatedAt: new Date().toISOString()
	};
}

export async function upsertCheckpoint(runId, patch) {
	const checkpoints = await getCheckpoints();
	const current = checkpoints[runId] || {
		checkpointVersion: CHECKPOINT_VERSION,
		runId: runId,
		sitemapId: null,
		tabId: null,
		currentUrl: null,
		queue: [],
		visitedSignatures: [],
		currentSelectorCursor: "_root",
		recordBufferCursor: 0,
		paginationStrategy: null,
		lastPageSignature: null,
		runStatus: "idle",
		updatedAt: new Date().toISOString()
	};

	const next = Object.assign({}, current, patch || {});
	next.checkpointVersion = CHECKPOINT_VERSION;
	next.updatedAt = new Date().toISOString();

	if (!Array.isArray(next.queue)) {
		next.queue = [];
	}
	if (!Array.isArray(next.visitedSignatures)) {
		next.visitedSignatures = [];
	}

	checkpoints[runId] = next;
	await setCheckpoints(checkpoints);
	return next;
}

export function normalizeSignature(value) {
	if (!value) {
		return null;
	}
	if (typeof value === "string") {
		return value;
	}
	try {
		return JSON.stringify(value);
	} catch (e) {
		return null;
	}
}

export async function updateCheckpointFromEvent(event, payload) {
	if (!payload || !payload.runId) {
		return;
	}

	const runId = payload.runId;
	const current = await getCheckpoint(runId) || {
		runId: runId,
		checkpointVersion: CHECKPOINT_VERSION,
		queue: [],
		visitedSignatures: []
	};

	const patch = {};

	if (payload.sitemapId) {
		patch.sitemapId = payload.sitemapId;
	}
	if (typeof payload.tabId === "number") {
		patch.tabId = payload.tabId;
	}
	if (payload.url) {
		patch.currentUrl = payload.url;
	}
	if (payload.selectorId) {
		patch.currentSelectorCursor = payload.selectorId;
	}
	if (typeof payload.recordCount === "number") {
		patch.recordBufferCursor = Math.max(current.recordBufferCursor || 0, payload.recordCount);
	}

	if (event === "child_urls_found" && payload.url) {
		const queue = (current.queue || []).slice(0);
		if (queue.indexOf(payload.url) === -1) {
			queue.push(payload.url);
		}
		patch.queue = queue;
	}

	if (event === "page_advanced") {
		const signature = normalizeSignature(payload.url || payload.pageSignature || payload.lastPageSignature);
		if (signature) {
			const visited = (current.visitedSignatures || []).slice(0);
			if (visited.indexOf(signature) === -1) {
				visited.push(signature);
			}
			patch.visitedSignatures = visited.slice(-500);
			patch.lastPageSignature = signature;
		}
	}

	if (event === "pagination_strategy_selected" && payload.strategy) {
		patch.paginationStrategy = payload.strategy;
	}

	if (event === "scrape_started") {
		patch.runStatus = "running";
	}
	if (event === "scrape_paused") {
		patch.runStatus = "paused";
	}
	if (event === "scrape_resumed") {
		patch.runStatus = "running";
	}
	if (event === "scrape_finished") {
		patch.runStatus = "finished";
	}
	if (event === "scrape_failed") {
		patch.runStatus = "failed";
	}

	await upsertCheckpoint(runId, patch);

	if (USER_FACING_EVENTS.has(event) && payload.tabId) {
		try {
			chrome.runtime.sendMessage({
				__ls_scrape_status: true,
				tabId: payload.tabId,
				status: {
					runId: runId,
					pagesScraped: typeof payload.recordCount === "number" ? undefined : (patch.recordBufferCursor || current.recordBufferCursor || 0),
					rowsCollected: typeof payload.recordCount === "number" ? payload.recordCount : (current.recordBufferCursor || 0),
					status: patch.runStatus || current.runStatus || "running",
					currentUrl: patch.currentUrl || current.currentUrl || null,
					maxPages: patch.maxPages || current.maxPages || null,
					startedAt: patch.startedAt || current.startedAt || null
				}
			}).catch(function(error) {
				console.debug("[LS] scrape status push failed", error);
			});
		} catch (error) {
			console.debug("[LS] scrape status push threw", error);
		}
	}
}
