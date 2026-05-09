import {
	MODE_STATE_LINKS, MODE_DROP_LINKS, MODE_MANUAL, VALID_MODES,
	LOCATION_MODE_RUNTIME_FILES, MODE_START_TIMEOUT_MS, CONTENT_SCRIPT_FILES,
	CONTENT_SCRIPT_CSS, DEFAULT_WIZARD_STEPS, buildDefaultWizardModel,
	WIZARD_ALL_ROWS_DEFAULT_MAX, WIZARD_ALL_ROWS_HARD_MAX, RUN_PAUSE_MAX_WAIT_MS,
	KEEP_ALIVE_INTERVAL_MS, SCRAPE_KEEP_ALIVE_ENABLED,
	WIZARD_PAUSE_POLL_INTERVAL_MS,
	WIZARD_PAGINATION_SETTLE_DEFAULT_MS,
	WIZARD_PAGINATION_SETTLE_EXTRA_MS,
	WIZARD_PAGINATION_SETTLE_MAX_MS,
	WORKER_PREVIEW_ROWS_LIMIT,
	RESTORE_PAGE_TIMEOUT_MS,
	TAB_REQUEST_TIMEOUT_MS,
	MANUAL_PAGINATION_NAVIGATION_GUARD_TTL_MS
} from "./sw_constants.js";
import {
	asErrorMessage, appendLog, mergeSidebarState, ensureSidebarState, buildRequestId,
	buildRunId, clearPartialRowsForTab, upsertPartialRows, upsertActiveScrape,
	mergeActiveScrape, upsertCheckpoint, getActiveScrapes, setActiveScrapes, getCheckpoints,
	getPartialRowsEntry, getLatestPartialRowsForTab, clearActiveScrape,
	clampNumber, sleep, getCapabilityProfileForUrl, getCheckpoint,
	limitPreviewRows
} from "./sw_storage.js";
import {
	resolveTargetTab, sendManualMessageWithFrameFallback, getActiveManualFrameIdFromState,
	sendTabMessageWithTimeout, markExtensionNavigationGuard,
	withTabEditRetry, waitForTabNavigationComplete, urlsMatchForNavigation,
	ensureRelayTabResponse, ensureContentScriptInjected
} from "./sw_runtime_host.js";
import {
	ensureLocationModesRuntimeInjected, runModeStartInTab,
	runModeCancelInTab
} from "./sw_injection.js";


export function parsePageNumberFromUrl(url) {
	if (!url || typeof url !== "string") {
		return null;
	}
	try {
		const parsed = new URL(url);
		const keys = [
			"page", "index", "p", "pg", "pageindex", "pageno", "page_no",
			"pageNumber", "pageNo", "offset", "start"
		];
		for (let i = 0; i < keys.length; i += 1) {
			const raw = parsed.searchParams.get(keys[i]);
			if (!raw) {
				continue;
			}
			const match = String(raw).match(/\d+/);
			if (!match) {
				continue;
			}
			const value = parseInt(match[0], 10);
			if (Number.isFinite(value)) {
				if ((keys[i] === "offset" || keys[i] === "start") && value <= 0) {
					continue;
				}
				return value;
			}
		}
	} catch (e) {
		// ignore parse errors
	}
	return null;
}

export function mapModeToRuntimeAlias(mode) {
	if (mode === MODE_STATE_LINKS) return "stateLinks";
	if (mode === MODE_DROP_LINKS) return "dropdown";
	if (mode === MODE_MANUAL) return "select";
	return null;
}

export function sanitizeFilenamePart(value, fallback) {
	const raw = String(value || "").trim();
	const cleaned = raw
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "_")
		.replace(/^_+|_+$/g, "")
		.slice(0, 90);
	return cleaned || (fallback || "website");
}

export function getUrlTokenForFilename(url) {
	if (!url || typeof url !== "string") {
		return "website";
	}
	try {
		const parsed = new URL(url);
		const source = (parsed.hostname || "") + (parsed.pathname || "");
		return sanitizeFilenamePart(source, "website");
	} catch (e) {
		return sanitizeFilenamePart(url, "website");
	}
}

export function parseExportCountFromFilename(filename) {
	const text = String(filename || "");
	const match = text.match(/_locations_(\d{1,9})/i);
	if (!match) return 0;
	const value = parseInt(match[1], 10);
	return Number.isFinite(value) ? value : 0;
}

export function inferDownloadExtension(filename, mimeType) {
	const name = String(filename || "").toLowerCase();
	if (name.endsWith(".xlsx")) return "xlsx";
	if (name.endsWith(".csv")) return "csv";
	const mime = String(mimeType || "").toLowerCase();
	if (mime.indexOf("sheet") >= 0 || mime.indexOf("xlsx") >= 0) return "xlsx";
	return "csv";
}

export function buildModeDownloadFilename(pageUrl, requestedFilename, mimeType) {
	const token = getUrlTokenForFilename(pageUrl);
	const count = parseExportCountFromFilename(requestedFilename);
	const ext = inferDownloadExtension(requestedFilename, mimeType);
	return token + "_locations_" + count + "." + ext;
}

export async function handleModeStartMessage(message, sender, sendResponse) {
	try {
		const tab = await resolveTargetTab(message, sender);
		if (!tab || typeof tab.id !== "number") {
			sendResponse({ ok: false, error: "No target tab available" });
			return true;
		}

		const requestedMode = typeof message.mode === "string" ? message.mode : "";
		if (!VALID_MODES.includes(requestedMode)) {
			sendResponse({ ok: false, error: "Unsupported mode." });
			return true;
		}

		let state = await ensureSidebarState(tab.id, tab.url || null);
		let stateLinksSetupModeHint = null;
		if (requestedMode === MODE_STATE_LINKS) {
			const requestedSetupMode = typeof message.stateLinksSetupMode === "string"
				? String(message.stateLinksSetupMode || "").toLowerCase()
				: "";
			if (requestedSetupMode === "manual" || requestedSetupMode === "automatic") {
				state = await mergeSidebarState(tab.id, {
					stateLinksSetupMode: requestedSetupMode
				}, "mode_start_setup_mode");
				stateLinksSetupModeHint = requestedSetupMode;
			} else {
				stateLinksSetupModeHint = state.stateLinksSetupMode === "manual" ? "manual" : "automatic";
			}
		}
		const currentlyRunningMode = state.modeRunStatus === "running" ? state.activeMode : null;
		if (currentlyRunningMode && currentlyRunningMode === requestedMode && requestedMode !== MODE_MANUAL) {
			sendResponse({ ok: true, tabId: tab.id, mode: requestedMode, state: state });
			return true;
		}
		if (currentlyRunningMode && currentlyRunningMode !== requestedMode) {
			try {
				await runModeCancelInTab(tab.id);
			} catch (cancelError) {
				await appendLog("mode_auto_cancel_failed", {
					tabId: tab.id,
					activeMode: currentlyRunningMode,
					error: asErrorMessage(cancelError)
				});
			}
			state = await mergeSidebarState(tab.id, {
				activeMode: null, modeRunStatus: "idle", modeLastError: null,
				modePrompt: null, modeSessionUi: null
			}, "mode_switch_cancel");
		}

		if (requestedMode === MODE_MANUAL) {
			state = await mergeSidebarState(tab.id, {
				activeMode: MODE_MANUAL, modeRunStatus: "idle", modeLastError: null,
				modePrompt: null, modeSessionUi: null
			}, "mode_start_manual");
			sendResponse({ ok: true, tabId: tab.id, mode: requestedMode, state: state });
			return true;
		}

		await ensureContentScriptInjected(tab.id);
		await ensureLocationModesRuntimeInjected(tab.id, LOCATION_MODE_RUNTIME_FILES);
		await runModeStartInTab(tab.id, requestedMode, stateLinksSetupModeHint, {
			mapModeToRuntimeAlias: mapModeToRuntimeAlias
		});

		state = await mergeSidebarState(tab.id, {
			activeMode: requestedMode, modeRunStatus: "running", modeLastError: null,
			modePrompt: null, modeSessionUi: null
		}, "mode_start");

		sendResponse({ ok: true, tabId: tab.id, mode: requestedMode, state: state });
	} catch (e) {
		let tab = null;
		try {
			tab = await resolveTargetTab(message, sender);
		} catch (resolveError) {
			await appendLog("mode_start_target_tab_resolve_failed", {
				error: asErrorMessage(resolveError)
			});
		}
		if (tab && typeof tab.id === "number") {
			await mergeSidebarState(tab.id, {
				modeRunStatus: "error", modeLastError: asErrorMessage(e),
				modePrompt: null, modeSessionUi: null
			}, "mode_start_failed");
		}
		sendResponse({ ok: false, error: "Could not start this mode on the current page: " + asErrorMessage(e) });
	}
	return true;
}

export async function handleModeCancelMessage(message, sender, sendResponse) {
	try {
		const tab = await resolveTargetTab(message, sender);
		if (!tab || typeof tab.id !== "number") {
			sendResponse({ ok: false, error: "No target tab available" });
			return true;
		}
		await runModeCancelInTab(tab.id);
		const state = await mergeSidebarState(tab.id, {
			activeMode: null, modeRunStatus: "idle", modeLastError: null,
			modePrompt: null, modeSessionUi: null
		}, "mode_cancel");
		sendResponse({ ok: true, tabId: tab.id, state: state });
	} catch (e) {
		sendResponse({ ok: false, error: asErrorMessage(e) });
	}
	return true;
}

export async function handleModeStatusMessage(message, sender, sendResponse) {
	try {
		const tab = await resolveTargetTab(message, sender);
		if (!tab || typeof tab.id !== "number") {
			sendResponse({ ok: false, error: "No target tab available" });
			return true;
		}
		const state = await ensureSidebarState(tab.id, tab.url || null);
		sendResponse({ ok: true, tabId: tab.id, state: state });
	} catch (e) {
		sendResponse({ ok: false, error: asErrorMessage(e) });
	}
	return true;
}

export async function handleLsDownloadFileMessage(message, sender, sendResponse) {
	try {
		const tabUrl = sender && sender.tab && sender.tab.url ? sender.tab.url : null;
		const payload = String(message && message.payload ? message.payload : "");
		if (!payload) {
			sendResponse({ ok: false, error: "Missing file payload." });
			return true;
		}
		const mimeType = String(message && message.mimeType ? message.mimeType : "application/octet-stream");
		const filename = buildModeDownloadFilename(tabUrl, message && message.filename ? message.filename : "", mimeType);
		const dataUrl = "data:" + mimeType + ";base64," + payload;
		const downloadId = await chrome.downloads.download({
			url: dataUrl, filename: filename, conflictAction: "uniquify", saveAs: false
		});
		sendResponse({
			ok: Number.isFinite(downloadId),
			downloadId: Number.isFinite(downloadId) ? downloadId : null,
			filename: filename
		});
	} catch (e) {
		sendResponse({ ok: false, error: asErrorMessage(e) });
	}
	return true;
}

export async function handleManualFrameActivityMessage(message, sender, sendResponse) {
	try {
		const tabId = sender && sender.tab && typeof sender.tab.id === "number" ? sender.tab.id : null;
		if (tabId === null) {
			sendResponse({ ok: false, error: "No target tab available" });
			return true;
		}
		const frameId = normalizeFrameId(sender && sender.frameId);
		if (frameId === null) {
			sendResponse({ ok: false, error: "No valid frame id" });
			return true;
		}
		const mode = message && typeof message.mode === "string" ? message.mode : "";
		const validMode = mode === "card" || mode === "field" || mode === "paginationAssist";
		const isSelecting = !!(message && message.isSelecting);
		if (!validMode || !isSelecting) {
			sendResponse({ ok: true, ignored: true });
			return true;
		}
		const state = await ensureSidebarState(tabId, sender && sender.tab ? sender.tab.url || null : null);
		if (state && state.activeMode && state.activeMode !== MODE_MANUAL) {
			sendResponse({ ok: true, ignored: true });
			return true;
		}
		const currentFrameId = getActiveManualFrameIdFromState(state);
		if (currentFrameId === frameId) {
			sendResponse({ ok: true, tabId: tabId, activeFrameId: frameId });
			return true;
		}
		await mergeSidebarState(tabId, {
			selectionState: Object.assign({}, state.selectionState || {}, { activeFrameId: frameId })
		}, "manual_frame_activity");
		sendResponse({ ok: true, tabId: tabId, activeFrameId: frameId });
	} catch (e) {
		sendResponse({ ok: false, error: asErrorMessage(e) });
	}
	return true;
}

export async function handleSelectionMessage(message, sender, sendResponse, actionKey) {
	try {
		const tab = await resolveTargetTab(message, sender);
		if (!tab || typeof tab.id !== "number") {
			sendResponse({ ok: false, error: "No target tab available" });
			return true;
		}
		const currentState = await ensureSidebarState(tab.id, tab.url || null);
		const selectionMode = message && typeof message.selectionMode === "string" ? message.selectionMode : "";
		const isFreshInteractiveSelection = actionKey === "selection_start" && (
			selectionMode === "card" ||
			selectionMode === "paginationAssist"
		);
		const isClearSelection = actionKey === "selection_clear";
		let manualFrameId = getActiveManualFrameIdFromState(currentState);
		if (isFreshInteractiveSelection || isClearSelection) {
			manualFrameId = null;
		}
		const shouldUseAllFramesInjection = manualFrameId !== null || isFreshInteractiveSelection || isClearSelection;
		await ensureContentScriptInjected(tab.id, shouldUseAllFramesInjection ? { allFrames: true } : undefined);

		const tabMessage = Object.assign({}, message, {
			type: "LS_SELECTION_REQUEST",
			requestId: buildRequestId(),
			tabId: tab.id,
			action: actionKey
		});

		const routed = await sendManualMessageWithFrameFallback(
			tab.id,
			tabMessage,
			TAB_REQUEST_TIMEOUT_MS,
			{
				preferredFrameId: manualFrameId,
				onInvalidFrame: async function(error) {
					await appendLog("selection_message_frame_hint_cleared", {
						tabId: tab.id,
						error: asErrorMessage(error)
					});
					await mergeSidebarState(tab.id, {
						selectionState: { activeFrameId: null }
					}, "selection_message_frame_hint_invalid");
				}
			}
		);

		const tabResponse = ensureRelayTabResponse(routed.response, "selection_message");
		const statePatch = {};
		if (!isClearSelection && tabResponse.lastPreviewData) {
			statePatch.lastPreviewData = tabResponse.lastPreviewData;
		}
		if (isFreshInteractiveSelection || isClearSelection) {
			statePatch.selectionState = Object.assign({}, currentState.selectionState || {}, {
				activeFrameId: null
			});
		} else if (typeof routed.usedFrameId === "number") {
			statePatch.selectionState = Object.assign({}, currentState.selectionState || {}, {
				activeFrameId: routed.usedFrameId
			});
		}
		if (Object.keys(statePatch).length > 0) {
			await mergeSidebarState(tab.id, statePatch, "selection_message");
		}

		sendResponse({ ok: true, tabId: tab.id, response: tabResponse });
	} catch (error) {
		sendResponse({ ok: false, error: asErrorMessage(error) });
	}
	return true;
}

export async function handlePaginationMessage(message, sender, sendResponse) {
	try {
		const tab = await resolveTargetTab(message, sender);
		if (!tab || typeof tab.id !== "number") {
			sendResponse({ ok: false, error: "No target tab available" });
			return true;
		}

		const currentState = await ensureSidebarState(tab.id, tab.url || null);
		if (message.pagination_override === true || message.pagination_reset === true) {
			const defaultPagination = buildDefaultWizardModel().pagination || {};
			const nextPagination = message.pagination_reset === true
				? Object.assign({}, defaultPagination)
				: Object.assign({}, currentState.wizardModel && currentState.wizardModel.pagination ? currentState.wizardModel.pagination : {}, {
					preferredStrategy: typeof message.strategy === "string" ? message.strategy : null
				});
			const state = await mergeSidebarState(tab.id, {
				wizardModel: {
					pagination: nextPagination
				}
			}, message.pagination_reset === true ? "pagination_reset" : "pagination_override");
			sendResponse({ ok: true, tabId: tab.id, state: state });
			return true;
		}

		const manualFrameId = getActiveManualFrameIdFromState(currentState);
		await ensureContentScriptInjected(tab.id, manualFrameId !== null ? { allFrames: true } : undefined);
		const shouldGuardNavigation = !!(
			message &&
			message.pagination_advance === true &&
			currentState &&
			currentState.activeMode === MODE_MANUAL
		);
		if (shouldGuardNavigation) {
			markExtensionNavigationGuard(tab.id, MANUAL_PAGINATION_NAVIGATION_GUARD_TTL_MS);
		}

		const tabMessage = Object.assign({}, message, {
			type: "LS_PAGINATION_REQUEST",
			requestId: buildRequestId(),
			tabId: tab.id
		});

		const routed = await sendManualMessageWithFrameFallback(
			tab.id,
			tabMessage,
			TAB_REQUEST_TIMEOUT_MS,
			{
				preferredFrameId: manualFrameId,
				onInvalidFrame: async function(error) {
					await mergeSidebarState(tab.id, {
						selectionState: { activeFrameId: null }
					}, "pagination_message_frame_hint_invalid");
				}
			}
		);

		const tabResponse = ensureRelayTabResponse(routed.response, "pagination_message");
		const statePatch = {};
		if (typeof routed.usedFrameId === "number") {
			statePatch.selectionState = Object.assign({}, currentState.selectionState || {}, {
				activeFrameId: routed.usedFrameId
			});
		}
		if (Object.keys(statePatch).length > 0) {
			await mergeSidebarState(tab.id, statePatch, "pagination_message");
		}

		sendResponse({ ok: true, tabId: tab.id, response: tabResponse });
	} catch (error) {
		sendResponse({ ok: false, error: asErrorMessage(error) });
	}
	return true;
}

export async function handleWizardRestoreTestPage(message, sender, sendResponse) {
	try {
		const tab = await resolveTargetTab(message, sender);
		if (!tab || typeof tab.id !== "number") {
			sendResponse({ ok: false, error: "No target tab available" });
			return true;
		}
		const url = typeof message.url === "string" ? message.url : "";
		if (!url) {
			sendResponse({ ok: false, error: "Missing test page URL" });
			return true;
		}

		const tabId = tab.id;
		const targetUrl = url;
		const currentTabUrl = tab.url || "";

		// Mark the navigation guard BEFORE touching the tab so the
		// chrome.tabs.onUpdated handler does not call resetTabSessionState
		// and wipe the wizard model during restore.
		await markExtensionNavigationGuard(tabId, MANUAL_PAGINATION_NAVIGATION_GUARD_TTL_MS);

		// Decide: navigate to a new URL, or reload the current page.
		// When pagination is Ajax-based the URL never changes, so
		// tabs.update with the same URL is a no-op — reload instead.
		const needsReload = !!currentTabUrl && urlsMatchForNavigation(currentTabUrl, targetUrl);

		// NOTE: withTabEditRetry takes a zero-arg function as its first
		// argument — not (tabId, fn).  The earlier (tabId, fn) form caused
		// the whole restore flow to fail silently because withTabEditRetry
		// tried to call tabId() (a number), throwing before chrome.tabs.update
		// was ever invoked.
		if (needsReload) {
			await withTabEditRetry(function() {
				return chrome.tabs.reload(tabId);
			});
		} else {
			await withTabEditRetry(function() {
				return chrome.tabs.update(tabId, { url: targetUrl });
			});
		}

		// PERMANENT FIX: Do NOT block on waitForTabNavigationComplete.
		//
		// The original code waited up to 60 s for status==="complete" from
		// chrome.tabs.onUpdated.  This caused two classes of failure:
		//
		// 1. The listener resolved on an intermediate "complete" event
		//    (e.g. from an XHR-triggered soft navigation or filter load)
		//    before the real page 1 had rendered.  sendResponse fired, the
		//    sidebar advanced to step 3, and the tab finished loading page 2
		//    instead of page 1 — so the user saw the wrong page.
		//
		// 2. On slow sites the navigation guard (45 s TTL) could expire before
		//    the page loaded, causing resetTabSessionState to wipe state mid-way.
		//
		// Solution: call chrome.tabs.update / reload (which starts navigation
		// immediately and reliably), wait a short moment so the browser has
		// committed the navigation, then respond to the sidebar.  The tab will
		// continue loading page 1 in the background while the sidebar shows
		// step 3.  A deferred re-injection ensures the content script is
		// present once the page finishes loading.
		await sleep(600);

		// Deferred content-script injection: the page is still loading but we
		// schedule a second attempt 3 s later to cover slow sites.
		ensureContentScriptInjected(tabId).catch(function() {});
		setTimeout(function() {
			markExtensionNavigationGuard(tabId, MANUAL_PAGINATION_NAVIGATION_GUARD_TTL_MS);
			ensureContentScriptInjected(tabId).catch(function() {});
		}, 3000);

		const state = await ensureSidebarState(tabId, targetUrl);

		sendResponse({
			ok: true,
			tabId: tabId,
			state: state,
			restoredUrl: targetUrl,
			reloaded: needsReload
		});
	} catch (error) {
		sendResponse({ ok: false, error: asErrorMessage(error) });
	}
	return true;
}
export function resolvePaginationSettleDelayMs(profile, needsExtraSettle, message) {
	const baseDelay = (profile && profile.paginationSettleMs) || WIZARD_PAGINATION_SETTLE_DEFAULT_MS;
	const userOverride = Number(message && message.settleDelayMs);
	if (Number.isFinite(userOverride) && userOverride >= 0) {
		return userOverride;
	}
	if (needsExtraSettle) {
		return Math.min(WIZARD_PAGINATION_SETTLE_MAX_MS, baseDelay + WIZARD_PAGINATION_SETTLE_EXTRA_MS);
	}
	return baseDelay;
}

export async function handleWizardScrapePage(message, sender, sendResponse) {
	try {
		const tab = await resolveTargetTab(message, sender);
		if (!tab || typeof tab.id !== "number") {
			sendResponse({ ok: false, error: "No target tab available" });
			return true;
		}

		const currentState = await ensureSidebarState(tab.id, tab.url || null);
		const manualFrameId = getActiveManualFrameIdFromState(currentState);
		await ensureContentScriptInjected(tab.id, manualFrameId !== null ? { allFrames: true } : undefined);

		const tabMessage = Object.assign({}, message, {
			type: "WIZARD_SCRAPE_PAGE",
			requestId: buildRequestId(),
			tabId: tab.id,
			wizardModel: currentState.wizardModel || buildDefaultWizardModel()
		});

		const preferredFrameId = getActiveManualFrameIdFromState(currentState);
		const routed = await sendManualMessageWithFrameFallback(
			tab.id,
			tabMessage,
			TAB_REQUEST_TIMEOUT_MS,
			{
				preferredFrameId: preferredFrameId,
				onInvalidFrame: async function(error) {
					await appendLog("wizard_scrape_page_frame_hint_cleared", {
						tabId: tab.id,
						error: asErrorMessage(error)
					});
					await mergeSidebarState(tab.id, {
						selectionState: { activeFrameId: null }
					}, "wizard_scrape_page_frame_hint_invalid");
				}
			}
		);

		const tabResponse = ensureRelayTabResponse(routed.response, "wizard_scrape_page");
		const rawRows = Array.isArray(tabResponse.rows) ? tabResponse.rows : [];
		const responseRows = limitPreviewRows(rawRows, WORKER_PREVIEW_ROWS_LIMIT);
		const statePatch = {};
		if (tabResponse.lastPreviewData) {
			statePatch.lastPreviewData = {
				rows: limitPreviewRows(tabResponse.lastPreviewData.rows, WORKER_PREVIEW_ROWS_LIMIT)
			};
		}
		if (typeof routed.usedFrameId === "number") {
			statePatch.selectionState = Object.assign({}, currentState.selectionState || {}, {
				activeFrameId: routed.usedFrameId
			});
		}
		if (Object.keys(statePatch).length > 0) {
			await mergeSidebarState(tab.id, statePatch, "wizard_scrape_page");
		}

		sendResponse({
			ok: true,
			tabId: tab.id,
			response: Object.assign({}, tabResponse, {
				rows: responseRows,
				rowCount: rawRows.length,
				lastPreviewData: {
					rows: limitPreviewRows(rawRows, WORKER_PREVIEW_ROWS_LIMIT)
				}
			})
		});
	} catch (error) {
		sendResponse({ ok: false, error: asErrorMessage(error) });
	}
	return true;
}

export function buildRowSignature(row) {
	if (!row || typeof row !== "object") {
		return "";
	}
	const normalizedEntries = [];
	const seenKeys = new Set();
	const priorityGroups = [
		["name", "store", "title", "dealer", "location"],
		["address", "complete address", "street", "locality"],
		["phone", "telephone", "mobile", "contact"],
		["email"],
		["url", "website", "link", "hyperlink"],
		["latitude", "longitude", "lat", "lng"]
	];
	const sourceEntries = Object.keys(row).map(function(key) {
		return {
			rawKey: key,
			key: String(key || "").trim().toLowerCase(),
			value: row[key]
		};
	}).filter(function(entry) {
		return entry.key && !entry.key.startsWith("_") && entry.key !== "rowid";
	});
	const pushEntry = function(entry) {
		if (!entry || seenKeys.has(entry.key)) {
			return;
		}
		const value = typeof entry.value === "string"
			? entry.value.trim().toLowerCase()
			: entry.value;
		if (value == null || value === "") {
			return;
		}
		seenKeys.add(entry.key);
		normalizedEntries.push(entry.key + ":" + String(value));
	};
	priorityGroups.forEach(function(group) {
		sourceEntries.forEach(function(entry) {
			if (group.some(function(token) { return entry.key === token || entry.key.indexOf(token) >= 0; })) {
				pushEntry(entry);
			}
		});
	});
	sourceEntries.forEach(function(entry) {
		if (normalizedEntries.length >= 6) {
			return;
		}
		pushEntry(entry);
	});
	return normalizedEntries.join("|");
}

export function compactRowSignature(row) {
	if (!row || typeof row !== "object") return "";
	try {
		return JSON.stringify(row).slice(0, 500);
	} catch (e) {
		return String(row).slice(0, 500);
	}
}

export function buildPageFingerprint(url, rows, wizardModel) {
	const list = Array.isArray(rows) ? rows : [];
	const first = list.length ? compactRowSignature(list[0]) : "";
	const last = list.length ? compactRowSignature(list[list.length - 1]) : "";
	const pageIndicator = wizardModel && wizardModel.pagination ? (wizardModel.pagination.lastPageNumber || "") : "";
	return [url || "", pageIndicator, list.length, first, last].join("|");
}

export function buildContentFingerprint(rows) {
	const list = Array.isArray(rows) ? rows : [];
	const signatures = list.map(buildRowSignature).sort();
	return signatures.join("||");
}

export function startScrapeKeepAlive(runId, tabId) {
	if (!SCRAPE_KEEP_ALIVE_ENABLED) {
		return function() {};
	}
	const timer = setInterval(function() {
		chrome.runtime.sendMessage({
			__ls_keep_alive: true,
			runId: runId || null,
			tabId: typeof tabId === "number" ? tabId : null,
			timestamp: Date.now()
		}).catch(function(error) {
			console.debug("[LS] keep-alive ping failed", error);
		});
	}, KEEP_ALIVE_INTERVAL_MS);
	return function() {
		clearInterval(timer);
	};
}

export function buildPaginationFailureDetail(stopReason, paginationResponse) {
	const reason = String(stopReason || "");
	const verification = paginationResponse && paginationResponse.verification ? paginationResponse.verification : null;
	const attempts = paginationResponse && Array.isArray(paginationResponse.attempts) ? paginationResponse.attempts : [];
	const actionReason = paginationResponse && paginationResponse.actionReason ? paginationResponse.actionReason : "";
	if (reason === "pagination_not_available" || reason === "no_pagination") {
		return "No pagination was configured for this page.";
	}
	if (reason === "pagination_out_of_sequence") {
		return "Pagination moved, but the page number did not advance in the expected order.";
	}
	if (reason === "page_loop_detected" || reason === "content_loop_detected") {
		return "Pagination kept returning the same page content, so the run stopped to avoid a loop.";
	}
	if (reason === "no_new_rows_detected") {
		return "The page kept changing without producing any new rows.";
	}
	if (actionReason === "not_found") {
		return "The saved pagination control could not be found on the page.";
	}
	if (actionReason === "hidden" || actionReason === "disabled") {
		return "The saved pagination control was present but not clickable.";
	}
	if (verification && verification.success === false) {
		if (verification.contentChanged === false) {
			return "The pagination control clicked, but the content did not change.";
		}
		if (verification.urlChanged === false && verification.domMutated === false) {
			return "No movement was detected after clicking the pagination control.";
		}
	}
	if (attempts.length > 0) {
		return "Pagination tried " + attempts.length + " candidate actions but none produced a usable next page.";
	}
	return "";
}

export async function handleWizardScrapeAll(message, sender, sendResponse) {
	let runId = message && message.runId ? message.runId : buildRunId();
	let tab = null;
	let stopKeepAlive = function() {};
	try {
		tab = await resolveTargetTab(message, sender);
		if (!tab || typeof tab.id !== "number") {
			sendResponse({ ok: false, error: "No target tab available" });
			return true;
		}

		let currentState = await ensureSidebarState(tab.id, tab.url || null);
		let manualFrameId = getActiveManualFrameIdFromState(currentState);
		await ensureContentScriptInjected(tab.id, manualFrameId !== null ? { allFrames: true } : undefined);
		const existingCheckpoint = await getCheckpoint(runId);
		const shouldResume = !!(
			existingCheckpoint &&
			existingCheckpoint.requestKey === "wizard_scrape_all" &&
			message &&
			message.resumeFromCheckpoint === true
		);
		const partialRowsEntry = shouldResume ? await getPartialRowsEntry(runId) : null;
		if (!shouldResume) {
			await clearPartialRowsForTab(tab.id);
			await upsertPartialRows(runId, tab.id, []);
		}

		const allRows = Array.isArray(partialRowsEntry && partialRowsEntry.rows) ? partialRowsEntry.rows.slice(0) : [];
		const maxPages = Math.max(1, Math.min(parseInt(message.maxPages, 10) || 20, 100));
		const maxRows = clampNumber(
			message && message.maxRows,
			100,
			WIZARD_ALL_ROWS_HARD_MAX,
			WIZARD_ALL_ROWS_DEFAULT_MAX
		);
		const maxPauseWaitMs = clampNumber(
			message && message.maxPauseWaitMs,
			30000,
			24 * 60 * 60 * 1000,
			RUN_PAUSE_MAX_WAIT_MS
		);
		let pagesScraped = shouldResume && Number.isFinite(Number(existingCheckpoint && existingCheckpoint.pagesScraped))
			? Math.max(0, Math.floor(Number(existingCheckpoint.pagesScraped)))
			: 0;
		let stopReason = "completed";
		let autoDefaultUsed = false;
		let noCardsCount = 0;
		let consecutiveNoNewRows = 0;
		const seenRunRowSignatures = new Set(allRows.map(buildRowSignature).filter(Boolean));
		const pageFingerprintCounts = new Map();
		const contentFingerprintCounts = new Map();
		let lastPaginationResponse = null;
		stopKeepAlive = startScrapeKeepAlive(runId, tab.id);

		await upsertActiveScrape(runId, {
			runId: runId,
			requestKey: "wizard_scrape_all",
			sitemapId: currentState.sitemapId || null,
			tabId: tab.id,
			startedAt: shouldResume && existingCheckpoint && existingCheckpoint.startedAt
				? existingCheckpoint.startedAt
				: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
			runStatus: "running",
			pausedAt: null,
			pagesScraped: pagesScraped,
			rowsCollected: allRows.length,
			maxPages: maxPages,
			maxRows: maxRows,
			currentUrl: tab.url || null,
			resumeFromCheckpoint: false
		});
		await upsertCheckpoint(runId, {
			runId: runId,
			requestKey: "wizard_scrape_all",
			sitemapId: currentState.sitemapId || null,
			tabId: tab.id,
			currentUrl: tab.url || null,
			queue: [],
			visitedSignatures: [],
			currentSelectorCursor: "_wizard",
			recordBufferCursor: allRows.length,
			pagesScraped: pagesScraped,
			startedAt: shouldResume && existingCheckpoint && existingCheckpoint.startedAt
				? existingCheckpoint.startedAt
				: new Date().toISOString(),
			maxPages: maxPages,
			maxRows: maxRows,
			paginationStrategy: message.strategy || (
				currentState.wizardModel && currentState.wizardModel.pagination
					? (currentState.wizardModel.pagination.assistStrategy || currentState.wizardModel.pagination.preferredStrategy || null)
					: null
			),
			lastPageSignature: null,
			runStatus: "running"
		});

		await mergeSidebarState(tab.id, {
			modeRunStatus: "running",
			modeLastError: null,
			storageWarning: partialRowsEntry && partialRowsEntry.storageWarning ? partialRowsEntry.storageWarning : null
		}, "wizard_scrape_all_start");

		for (let p = pagesScraped; p < maxPages; p++) {
			let loopState = await ensureSidebarState(tab.id);
			let activeScrapes = await getActiveScrapes();
			if (!activeScrapes[runId]) {
				stopReason = "run_missing";
				break;
			}
			if (activeScrapes[runId].runStatus === "canceled") {
				stopReason = "canceled";
				break;
			}
			if (activeScrapes[runId].runStatus === "paused") {
				const startWait = Date.now();
				let resumed = false;
				while (Date.now() - startWait < maxPauseWaitMs) {
					await sleep(WIZARD_PAUSE_POLL_INTERVAL_MS);
					activeScrapes = await getActiveScrapes();
					if (!activeScrapes[runId] || activeScrapes[runId].runStatus === "canceled") break;
					if (activeScrapes[runId].runStatus === "running") {
						resumed = true;
						break;
					}
				}
				if (!resumed) {
					stopReason = "paused_timeout";
					break;
				}
				loopState = await ensureSidebarState(tab.id);
			}

			const currentUrl = tab.url || "";
			const pageFingerprint = buildPageFingerprint(currentUrl, allRows, loopState.wizardModel);
			const pageSeenCount = (pageFingerprintCounts.get(pageFingerprint) || 0) + 1;
			pageFingerprintCounts.set(pageFingerprint, pageSeenCount);
			if (pageSeenCount > 2) {
				stopReason = "page_loop_detected";
				break;
			}

			const scrapeMessage = {
				type: "WIZARD_SCRAPE_PAGE",
				wizard_scrape_page: true,
				requestId: buildRequestId(),
				tabId: tab.id,
				wizardModel: loopState.wizardModel || buildDefaultWizardModel()
			};
			const currentFrameId = getActiveManualFrameIdFromState(loopState);
			const scrapeRouted = await sendManualMessageWithFrameFallback(
				tab.id,
				scrapeMessage,
				TAB_REQUEST_TIMEOUT_MS,
				{
					preferredFrameId: currentFrameId,
					onInvalidFrame: async function() {
						await mergeSidebarState(tab.id, {
							selectionState: { activeFrameId: null }
						}, "wizard_scrape_all_frame_hint_invalid");
					}
				}
			);
			const scrapeResponse = ensureRelayTabResponse(scrapeRouted.response, "wizard_scrape_all_page");

			const pageRows = Array.isArray(scrapeResponse.rows) ? scrapeResponse.rows : [];
			const contentFingerprint = buildContentFingerprint(pageRows);
			const contentSeenCount = (contentFingerprintCounts.get(contentFingerprint) || 0) + 1;
			contentFingerprintCounts.set(contentFingerprint, contentSeenCount);
			if (contentSeenCount > 2) {
				stopReason = "content_loop_detected";
				break;
			}

			let newRowsOnPage = 0;
			pageRows.forEach(function(row) {
				const sig = buildRowSignature(row);
				if (!seenRunRowSignatures.has(sig)) {
					seenRunRowSignatures.add(sig);
					allRows.push(row);
					newRowsOnPage++;
				}
			});

			if (newRowsOnPage === 0) {
				consecutiveNoNewRows++;
			} else {
				consecutiveNoNewRows = 0;
			}
			if (consecutiveNoNewRows >= 2) {
				stopReason = "no_new_rows_detected";
				break;
			}

			if (pageRows.length === 0) {
				noCardsCount++;
			} else {
				noCardsCount = 0;
			}
			if (noCardsCount >= 2) {
				stopReason = "no_cards_found";
				break;
			}

			pagesScraped++;
			// Use mergeActiveScrape (not upsertActiveScrape) so we only PATCH
			// the progress fields.  upsertActiveScrape does a full replacement —
			// it would wipe requestKey, tabId, runStatus, startedAt, etc. from
			// the initial record.  pickActiveWizardRun filters on requestKey and
			// tabId, so after the first upsert the sidebar can no longer find the
			// run and displays "0 locations scraped" even while scraping normally.
			await mergeActiveScrape(runId, {
				pagesScraped: pagesScraped,
				rowsCollected: allRows.length,
				currentUrl: currentUrl,
				updatedAt: new Date().toISOString()
			});
			// Push an immediate progress update to the sidebar so the pages/
			// locations counters advance smoothly (one update per page) instead
			// of waiting for the next sidebar poll tick.  The sidebar's
			// __ls_scrape_status listener patches activeWizardRunProgress in
			// place and re-renders without triggering another storage read.
			try {
				chrome.runtime.sendMessage({
					__ls_scrape_status: true,
					tabId: tab.id,
					status: {
						runId: runId,
						pagesScraped: pagesScraped,
						rowsCollected: allRows.length,
						currentUrl: currentUrl,
						maxPages: maxPages,
						status: "running"
					}
				}).catch(function(error) {
					console.debug("[LS] scrape progress push failed", error);
				});
			} catch (error) {
				console.debug("[LS] scrape progress push threw", error);
			}
			const partialRowsState = await upsertPartialRows(runId, tab.id, allRows);
			await upsertCheckpoint(runId, {
				currentUrl: currentUrl,
				recordBufferCursor: allRows.length,
				pagesScraped: pagesScraped,
				runStatus: "running"
			});
			await mergeSidebarState(tab.id, {
				storageWarning: partialRowsState && partialRowsState.storageWarning ? partialRowsState.storageWarning : null
			}, "wizard_scrape_all_storage_state");
			if (partialRowsState && partialRowsState.storageWarning) {
				await appendLog("partial_rows_storage_warning", {
					runId: runId,
					tabId: tab.id,
					storageWarning: partialRowsState.storageWarning
				});
			}

			if (allRows.length >= maxRows) {
				stopReason = "row_limit_reached";
				break;
			}
			if (pagesScraped >= maxPages) {
				stopReason = "page_limit_reached";
				break;
			}

			const paginationMessage = {
				type: "WIZARD_ADVANCE_PAGE",
				pagination_advance: true,
				requestId: buildRequestId(),
				tabId: tab.id,
				wizardModel: loopState.wizardModel || buildDefaultWizardModel(),
				strategy: message.strategy || null
			};
			// Mark the navigation guard BEFORE dispatching the click — the
			// content script clicks next inside the pagination_advance handler
			// which triggers immediate tab navigation.  If the guard is set
			// afterward (as it was), chrome.tabs.onUpdated can fire and
			// resetTabSessionState can wipe the wizard model before the guard
			// is installed.
			await markExtensionNavigationGuard(tab.id, MANUAL_PAGINATION_NAVIGATION_GUARD_TTL_MS);
			const paginationRouted = await sendManualMessageWithFrameFallback(
				tab.id,
				paginationMessage,
				TAB_REQUEST_TIMEOUT_MS,
				{ preferredFrameId: currentFrameId }
			);
			const paginationResponse = ensureRelayTabResponse(paginationRouted.response, "wizard_scrape_all_pagination");
			lastPaginationResponse = paginationResponse;

			if (paginationResponse.advanced === false) {
				stopReason = paginationResponse.stopReason || paginationResponse.reason || "pagination_not_available";
				break;
			}

			const expectedPage = paginationResponse.expectedPageNumber;
			autoDefaultUsed = !!paginationResponse.autoDefaultUsed;
			const sequenceDetectable = Number.isFinite(expectedPage);

			const prevUrl = tab.url;
			// Guard is already active from above — just wait for nav.
			tab = await waitForTabNavigationComplete(tab.id, null, RESTORE_PAGE_TIMEOUT_MS);
			if (!tab) {
				stopReason = "tab_lost";
				break;
			}

			// Re-inject the content script on the freshly-navigated page.
			// The manifest has no content_scripts declaration, so each new page
			// starts with NO content script until we inject it explicitly.
			// Without this, the next iteration's scrapeMessage would hit an empty
			// tab and return no rows — causing "no_cards_found" and the whole
			// scrape to silently stop after page 1.
			try {
				await ensureContentScriptInjected(tab.id, currentFrameId !== null ? { allFrames: true } : undefined);
			} catch (injectError) {
				await appendLog("scrape_loop_content_script_inject_failed", {
					runId: runId,
					tabId: tab.id,
					url: tab.url || null,
					error: asErrorMessage(injectError)
				});
			}

			// CRITICAL: Re-mark the navigation guard so that any late
			// chrome.tabs.onUpdated events (from sub-resources, deferred
			// scripts, lazy-loaded iframes, or the real "complete" event
			// arriving after waitForTabNavigationComplete already resolved
			// on an intermediate event) do NOT trigger resetTabSessionState.
			// resetTabSessionState wipes the entire wizardModel — cardPattern,
			// fields, pagination — causing the next scrape iteration to find
			// 0 cards and the whole loop to stop with "no_cards_found".
			// This single missing re-mark was the root cause of
			// "Start collection not working with pagination".
			await markExtensionNavigationGuard(tab.id, MANUAL_PAGINATION_NAVIGATION_GUARD_TTL_MS);

			const recoveredPage = parsePageNumberFromUrl(tab.url);
			const jumpDetected = sequenceDetectable && Number.isFinite(recoveredPage) && Math.abs(recoveredPage - expectedPage) > 1;

			if (jumpDetected) {
				await appendLog("pagination_jump_detected", {
					runId: runId,
					tabId: tab.id,
					url: tab.url,
					expectedPage: expectedPage,
					recoveredPage: recoveredPage
				});
			}

			if (sequenceDetectable && paginationResponse.sequenceOk === false && !jumpDetected) {
				stopReason = "pagination_out_of_sequence";
				break;
			}

			const needsExtraSettle = !paginationResponse || !paginationResponse.verification || !paginationResponse.verification.success;
			const capabilityProfile = await getCapabilityProfileForUrl(tab.url);
			await sleep(resolvePaginationSettleDelayMs(capabilityProfile, needsExtraSettle, message));
		}

		const finalRunStatus = ["canceled", "run_missing", "tab_navigation_reset", "paused_timeout"].indexOf(stopReason) >= 0
			? "canceled"
			: "finished";
		const previewRows = limitPreviewRows(allRows, WORKER_PREVIEW_ROWS_LIMIT);
		const failureDetail = buildPaginationFailureDetail(stopReason, lastPaginationResponse);
		await clearActiveScrape(runId);
		await upsertCheckpoint(runId, {
			runStatus: finalRunStatus,
			recordBufferCursor: allRows.length,
			currentUrl: tab.url || null,
			pagesScraped: pagesScraped,
			stopReason: stopReason,
			failureDetail: failureDetail || null
		});
		await mergeSidebarState(tab.id, {
			modeRunStatus: finalRunStatus === "finished" ? "idle" : "idle",
			lastPreviewData: { rows: previewRows }
		}, "wizard_scrape_all_finish");
		await appendLog("scrape_finished", {
			runId: runId,
			tabId: tab.id,
			url: tab.url || null,
			recordCount: allRows.length,
			queueDepth: pagesScraped,
			stopReason: stopReason,
			message: failureDetail || null
		});
		stopKeepAlive();

		sendResponse({
			ok: true,
			tabId: tab.id,
			response: {
				runId: runId,
				rows: previewRows,
				rowCount: allRows.length,
				maxRows: maxRows,
				truncated: stopReason === "row_limit_reached",
				pagesScraped: pagesScraped,
				stopReason: stopReason,
				autoDefaultUsed: autoDefaultUsed,
				noCardsCount: noCardsCount,
				failureDetail: failureDetail || null,
				lastPreviewData: { rows: previewRows }
			}
		});
	} catch (e) {
		stopKeepAlive();
		await clearActiveScrape(runId);
		await upsertCheckpoint(runId, { runStatus: "failed" });
		await appendLog("scrape_failed", {
			runId: runId,
			tabId: tab && typeof tab.id === "number" ? tab.id : null,
			error: asErrorMessage(e)
		});
		sendResponse({ ok: false, error: asErrorMessage(e) });
	}
	return true;
}

export async function restoreWizardScrapeRunsFromCheckpoints() {
	const checkpoints = await getCheckpoints();
	const active = await getActiveScrapes();
	let restoredCount = 0;
	let changed = false;
	for (const runId of Object.keys(checkpoints)) {
		const checkpoint = checkpoints[runId];
		if (!checkpoint || checkpoint.requestKey !== "wizard_scrape_all") {
			continue;
		}
		if (checkpoint.runStatus !== "running" && checkpoint.runStatus !== "paused") {
			continue;
		}
		if (active[runId] || typeof checkpoint.tabId !== "number") {
			continue;
		}
		active[runId] = {
			runId: runId,
			requestKey: "wizard_scrape_all",
			sitemapId: checkpoint.sitemapId || null,
			tabId: checkpoint.tabId,
			startedAt: checkpoint.startedAt || checkpoint.updatedAt || new Date().toISOString(),
			updatedAt: new Date().toISOString(),
			runStatus: "paused",
			pausedAt: new Date().toISOString(),
			pagesScraped: Number.isFinite(Number(checkpoint.pagesScraped)) ? Math.max(0, Math.floor(Number(checkpoint.pagesScraped))) : 0,
			rowsCollected: Number.isFinite(Number(checkpoint.recordBufferCursor)) ? Math.max(0, Math.floor(Number(checkpoint.recordBufferCursor))) : 0,
			maxPages: Number.isFinite(Number(checkpoint.maxPages)) ? Math.max(1, Math.floor(Number(checkpoint.maxPages))) : 20,
			maxRows: Number.isFinite(Number(checkpoint.maxRows)) ? Math.max(100, Math.floor(Number(checkpoint.maxRows))) : WIZARD_ALL_ROWS_DEFAULT_MAX,
			currentUrl: checkpoint.currentUrl || null,
			paginationStrategy: checkpoint.paginationStrategy || null,
			resumeFromCheckpoint: true
		};
		restoredCount += 1;
		changed = true;
	}
	if (changed) {
		await setActiveScrapes(active);
		await appendLog("wizard_runs_restored", {
			count: restoredCount
		});
	}
	return restoredCount;
}

export async function handleRunControlMessage(message, sendResponse) {
	const active = await getActiveScrapes();

	if (message.scrape_status === true) {
		const checkpoints = await getCheckpoints();
		sendResponse({
			ok: true,
			activeScrapes: active,
			checkpoints: checkpoints
		});
		return true;
	}

	if (message.scrape_get_partial_rows === true) {
		let entry = null;
		if (message.runId) entry = await getPartialRowsEntry(message.runId);
		if (!entry && typeof message.tabId === "number") entry = await getLatestPartialRowsForTab(message.tabId);
		if (!entry) {
			sendResponse({
				ok: true,
				runId: message.runId || null,
				tabId: typeof message.tabId === "number" ? message.tabId : null,
				rows: [],
				rowCount: 0
			});
			return true;
		}
		sendResponse({
			ok: true,
			runId: entry.runId,
			tabId: entry.tabId,
			rows: Array.isArray(entry.rows) ? entry.rows : [],
			rowCount: Number.isFinite(entry.rowCount) ? entry.rowCount : (Array.isArray(entry.rows) ? entry.rows.length : 0),
			truncated: !!entry.truncated,
			approxBytes: Number.isFinite(entry.approxBytes) ? entry.approxBytes : null,
			updatedAt: entry.updatedAt || null,
			storageWarning: entry.storageWarning || null
		});
		return true;
	}

	const runId = message.runId;
	if (!runId || !active[runId]) {
		if (message.scrape_pause || message.scrape_resume || message.scrape_cancel) {
			sendResponse({ ok: false, error: "Run not found" });
			return true;
		}
	}

	if (message.scrape_pause === true) {
		active[runId].runStatus = "paused";
		active[runId].pausedAt = new Date().toISOString();
		active[runId].updatedAt = new Date().toISOString();
		await setActiveScrapes(active);
		await upsertCheckpoint(runId, { runStatus: "paused" });
		await appendLog("scrape_paused", {
			runId: runId,
			tabId: active[runId].tabId || null,
			sitemapId: active[runId].sitemapId || null
		});
		sendResponse({ ok: true, runId: runId, runStatus: "paused" });
		return true;
	}

	if (message.scrape_resume === true) {
		const resumeFromCheckpoint = !!(
			active[runId] &&
			active[runId].requestKey === "wizard_scrape_all" &&
			active[runId].resumeFromCheckpoint === true
		);
		active[runId].runStatus = "running";
		active[runId].pausedAt = null;
		active[runId].updatedAt = new Date().toISOString();
		await setActiveScrapes(active);
		await upsertCheckpoint(runId, { runStatus: "running" });
		await appendLog("scrape_resumed", {
			runId: runId,
			tabId: active[runId].tabId || null,
			sitemapId: active[runId].sitemapId || null
		});
		sendResponse({
			ok: true,
			runId: runId,
			runStatus: "running",
			resumeFromCheckpoint: resumeFromCheckpoint
		});
		if (resumeFromCheckpoint) {
			await handleWizardScrapeAll({
				wizard_scrape_all: true,
				runId: runId,
				tabId: active[runId].tabId || null,
				maxPages: active[runId].maxPages || 20,
				maxRows: active[runId].maxRows || WIZARD_ALL_ROWS_DEFAULT_MAX,
				strategy: active[runId].paginationStrategy || null,
				resumeFromCheckpoint: true
			}, null, function() {});
		}
		return true;
	}

	if (message.scrape_cancel === true) {
		active[runId].runStatus = "canceled";
		active[runId].pausedAt = null;
		active[runId].updatedAt = new Date().toISOString();
		await setActiveScrapes(active);
		await upsertCheckpoint(runId, { runStatus: "canceled" });
		await appendLog("scrape_failed", {
			runId: runId,
			tabId: active[runId].tabId || null,
			sitemapId: active[runId].sitemapId || null,
			error: "Canceled by user"
		});
		sendResponse({ ok: true, runId: runId, runStatus: "canceled" });
		return true;
	}

	sendResponse({ ok: false, error: "Unknown run control request" });
	return true;
}
