import {
	PENDING_RUNTIME_REQUESTS_KEY,
	sessionGet, sessionSet, localGet, localSet, appendLog,
	buildRequestId, getRequestKey, asErrorMessage, sleep,
	getSidebarStateMap,
	ensureSidebarState, getCapabilityProfileForUrl, getUpdateNotice,
	getLocalDiagnostics
} from "./sw_storage.js";
import {
	RUNTIME_PAGE_PATH,
	REQUEST_TIMEOUT_MS,
	RUNTIME_READY_TIMEOUT_MS,
	MODE_MANUAL,
	MODE_STATE_LINKS,
	MODE_DROP_LINKS,
	CONTENT_SCRIPT_FILES, CONTENT_SCRIPT_CSS,
	EXTENSION_NAVIGATION_GUARD_TTL_MS,
	MANUAL_ALL_FRAMES_REFRESH_MS,
	TAB_REQUEST_TIMEOUT_MS,
	TAB_EDIT_RETRY_DELAY_MS
} from "./sw_constants.js";

export const pendingRuntimeRequests = new Map();

export let runtimeTabId = null;
export let runtimeReady = false;
export let runtimeBootPromise = null;
export let runtimeReadyWaiters = [];
export const extensionNavigationGuards = new Map();
export const manualAllFramesRefreshByTab = new Map();

export async function persistPendingRuntimeRequestsSnapshot() {
	const snapshot = {};
	pendingRuntimeRequests.forEach(function(entry, requestId) {
		snapshot[requestId] = {
			startedAt: entry && entry.startedAt ? entry.startedAt : Date.now(),
			requestKey: entry && entry.requestKey ? entry.requestKey : null,
			scrapeRunId: entry && entry.scrapeRunId ? entry.scrapeRunId : null
		};
	});
	await sessionSet({ [PENDING_RUNTIME_REQUESTS_KEY]: snapshot });
}

export async function clearStalePendingRuntimeRequestsOnBoot() {
	try {
		const state = await sessionGet(PENDING_RUNTIME_REQUESTS_KEY);
		const snapshot = state[PENDING_RUNTIME_REQUESTS_KEY] || {};
		const requestIds = Object.keys(snapshot);
		if (requestIds.length > 0) {
			await appendLog("runtime_pending_requests_cleared", {
				count: requestIds.length,
				reason: "service_worker_restart"
			});
		}
		await sessionSet({ [PENDING_RUNTIME_REQUESTS_KEY]: {} });
	} catch (e) {
		await appendLog("runtime_pending_requests_clear_failed", {
			error: asErrorMessage(e)
		});
	}
}

export async function rejectAllPendingRuntimeRequests(errorMessage) {
	const pending = Array.from(pendingRuntimeRequests.values());
	pendingRuntimeRequests.clear();
	for (let i = 0; i < pending.length; i += 1) {
		const entry = pending[i];
		if (!entry) {
			continue;
		}
		try {
			if (entry.timeout) {
				clearTimeout(entry.timeout);
			}
			entry.reject(new Error(errorMessage || "Runtime host unavailable"));
		} catch (e) {
			await appendLog("runtime_pending_request_reject_failed", {
				requestKey: entry.requestKey || null,
				error: asErrorMessage(e)
			});
		}
	}
	await persistPendingRuntimeRequestsSnapshot().catch(async function(error) {
		await appendLog("runtime_pending_snapshot_persist_failed", {
			error: asErrorMessage(error)
		});
	});
}

export function markExtensionNavigationGuard(tabId, ttlMs) {
	if (typeof tabId !== "number") {
		return;
	}
	const ttl = Math.max(1000, ttlMs || EXTENSION_NAVIGATION_GUARD_TTL_MS);
	extensionNavigationGuards.set(tabId, {
		until: Date.now() + ttl,
		seenLoading: false
	});
}

export function clearExtensionNavigationGuard(tabId) {
	if (typeof tabId !== "number") {
		return;
	}
	extensionNavigationGuards.delete(tabId);
}

export function shouldRefreshManualAllFrames(tabId) {
	if (typeof tabId !== "number") {
		return false;
	}
	const now = Date.now();
	const last = manualAllFramesRefreshByTab.get(tabId) || 0;
	if (now - last < MANUAL_ALL_FRAMES_REFRESH_MS) {
		return false;
	}
	manualAllFramesRefreshByTab.set(tabId, now);
	return true;
}

export function hasExtensionNavigationGuard(tabId, changeInfo) {
	if (typeof tabId !== "number") {
		return false;
	}
	const guard = extensionNavigationGuards.get(tabId);
	if (!guard || typeof guard.until !== "number") {
		return false;
	}
	if (guard.until <= Date.now()) {
		extensionNavigationGuards.delete(tabId);
		return false;
	}
	const hasUrlUpdate = !!(changeInfo && typeof changeInfo.url === "string");
	const isLoading = !!(changeInfo && changeInfo.status === "loading");
	const isComplete = !!(changeInfo && changeInfo.status === "complete");

	if (hasUrlUpdate || isLoading) {
		guard.seenLoading = true;
		extensionNavigationGuards.set(tabId, guard);
		return true;
	}

	if (isComplete) {
		if (guard.seenLoading) {
			extensionNavigationGuards.delete(tabId);
		}
		return true;
	}

	extensionNavigationGuards.set(tabId, guard);
	return true;
}

export async function shouldIgnoreNavigationReset(tabId, changeInfo) {
	if (hasExtensionNavigationGuard(tabId, changeInfo)) {
		return true;
	}
	const isNavigationSignal = !!(
		changeInfo &&
		(
			typeof changeInfo.url === "string" ||
			changeInfo.status === "loading" ||
			changeInfo.status === "complete"
		)
	);
	if (!isNavigationSignal) {
		return false;
	}
	try {
		const stateMap = await getSidebarStateMap();
		const state = stateMap[String(tabId)] || null;
		if (!state || (
			state.activeMode !== MODE_STATE_LINKS &&
			state.activeMode !== MODE_DROP_LINKS
		)) {
			return false;
		}
		const modeSessionUi = state.modeSessionUi && typeof state.modeSessionUi === "object"
			? state.modeSessionUi
			: null;
		const instructionText = modeSessionUi && typeof modeSessionUi.instructionText === "string"
			? String(modeSessionUi.instructionText || "").trim()
			: "";
		const manualSetup = modeSessionUi && modeSessionUi.manualSetup && typeof modeSessionUi.manualSetup === "object"
			? modeSessionUi.manualSetup
			: null;
		const dropdownSetup = modeSessionUi && modeSessionUi.dropdownSetup && typeof modeSessionUi.dropdownSetup === "object"
			? modeSessionUi.dropdownSetup
			: null;
		const manualPhase = manualSetup && typeof manualSetup.phase === "string"
			? String(manualSetup.phase || "")
			: "";
		const dropdownPhase = dropdownSetup && typeof dropdownSetup.phase === "string"
			? String(dropdownSetup.phase || "")
			: "";
		const manualSetupActive = !!manualSetup && (
			manualPhase === "pickLevel1" ||
			manualPhase === "pickDeeper" ||
			manualPhase === "pickLocationCard" ||
			manualPhase === "previewReady" ||
			manualPhase === "scraping"
		);
		const dropdownSetupActive = !!dropdownSetup && dropdownPhase !== "completed";
		const hasActiveSession = !!(modeSessionUi && modeSessionUi.sessionId);
		const hasInstruction = !!instructionText;
		const isModeRunning = state.modeRunStatus === "running" || state.modeRunStatus === "canceling";
		if (hasActiveSession || hasInstruction || manualSetupActive || dropdownSetupActive || isModeRunning) {
			return true;
		}
	} catch (e) {
		await appendLog("navigation_reset_guard_check_failed", {
			tabId: tabId,
			error: asErrorMessage(e)
		});
	}
	return false;
}

export function isRetryableTabEditError(error) {
	const message = asErrorMessage(error).toLowerCase();
	return message.indexOf("tabs cannot be edited right now") >= 0 ||
		message.indexOf("dragging a tab") >= 0 ||
		message.indexOf("tab is being dragged") >= 0;
}

export async function withTabEditRetry(operation, options) {
	const config = Object.assign({
		attempts: 4,
		delayMs: TAB_EDIT_RETRY_DELAY_MS
	}, options || {});
	let lastError = null;
	for (let attempt = 1; attempt <= config.attempts; attempt += 1) {
		try {
			return await operation();
		} catch (e) {
			lastError = e;
			if (!isRetryableTabEditError(e) || attempt === config.attempts) {
				throw e;
			}
			await sleep(config.delayMs * attempt);
		}
	}
	throw lastError || new Error("Tab edit retry failed");
}

export function resolveRuntimeReady(tabId) {
	runtimeTabId = tabId || runtimeTabId;
	runtimeReady = true;
	const waiters = runtimeReadyWaiters.slice(0);
	runtimeReadyWaiters = [];
	waiters.forEach(function(waiter) {
		clearTimeout(waiter.timeout);
		waiter.resolve();
	});
}

export function rejectRuntimeReady(errorMessage) {
	const waiters = runtimeReadyWaiters.slice(0);
	runtimeReadyWaiters = [];
	waiters.forEach(function(waiter) {
		clearTimeout(waiter.timeout);
		waiter.reject(new Error(errorMessage || "Runtime host failed to initialize"));
	});
}

export function waitForRuntimeReady() {
	return new Promise(function(resolve, reject) {
		const timeout = setTimeout(function() {
			reject(new Error("Runtime host ready timeout"));
		}, RUNTIME_READY_TIMEOUT_MS);

		runtimeReadyWaiters.push({
			resolve: resolve,
			reject: reject,
			timeout: timeout
		});
	});
}

export function sendRuntimePing() {
	return new Promise(function(resolve) {
		chrome.runtime.sendMessage({ __ls_runtime_ping: true }, function(response) {
			if (chrome.runtime.lastError) {
				resolve(false);
				return;
			}
			resolve(!!(response && response.ok));
		});
	});
}

export async function queryRuntimeTabByUrl() {
	const runtimeUrl = chrome.runtime.getURL(RUNTIME_PAGE_PATH);
	const tabs = await chrome.tabs.query({ url: runtimeUrl });
	return tabs && tabs.length ? tabs[0] : null;
}

export async function createRuntimeHostWindow() {
	const runtimeUrl = chrome.runtime.getURL(RUNTIME_PAGE_PATH);
	const normalWindows = await chrome.windows.getAll({
		populate: false,
		windowTypes: ["normal"]
	});

	if (normalWindows && normalWindows.length > 0) {
		const targetWindow = normalWindows.find(function(win) {
			return !!win.focused;
		}) || normalWindows[0];

		const createdTab = await withTabEditRetry(function() {
			return chrome.tabs.create({
				windowId: targetWindow.id,
				url: runtimeUrl,
				active: false
			});
		}, {
			attempts: 5,
			delayMs: 300
		});

		if (!createdTab || typeof createdTab.id !== "number") {
			throw new Error("Failed to create runtime host tab");
		}

		runtimeTabId = createdTab.id;
		runtimeReady = false;
		await appendLog("runtime_host_created", { tabId: runtimeTabId, hostType: "tab" });
		return;
	}

	const createdWindow = await chrome.windows.create({
		url: runtimeUrl,
		type: "popup",
		focused: false
	});

	if (!createdWindow || !createdWindow.tabs || !createdWindow.tabs.length) {
		throw new Error("Failed to create runtime host window");
	}

	runtimeTabId = createdWindow.tabs[0].id;
	runtimeReady = false;
	await appendLog("runtime_host_created", { tabId: runtimeTabId, hostType: "window" });
}

export async function ensureRuntimeHost() {
	if (runtimeReady && runtimeTabId !== null) {
		try {
			await chrome.tabs.get(runtimeTabId);
			return;
		} catch (e) {
			runtimeReady = false;
			runtimeTabId = null;
		}
	}

	if (runtimeBootPromise) {
		return runtimeBootPromise;
	}

	runtimeBootPromise = (async function() {
		const existingTab = await queryRuntimeTabByUrl();
		if (existingTab) {
			runtimeTabId = existingTab.id;
			runtimeReady = false;
			const pingOk = await sendRuntimePing();
			if (pingOk) {
				resolveRuntimeReady(runtimeTabId);
				return;
			}
			try {
				await withTabEditRetry(function() {
					return chrome.tabs.reload(runtimeTabId);
				}, {
					attempts: 5,
					delayMs: 300
				});
			} catch (e) {
				runtimeTabId = null;
			}
			if (runtimeTabId !== null) {
				await waitForRuntimeReady();
				return;
			}
		} else {
			await createRuntimeHostWindow();
		}

		await waitForRuntimeReady();
	})().finally(function() {
		runtimeBootPromise = null;
	});

	return runtimeBootPromise;
}

export async function getActiveTab() {
	const tabs = await chrome.tabs.query({
		active: true,
		currentWindow: true
	});
	return tabs && tabs.length ? tabs[0] : null;
}

export async function resolveTargetTab(message, sender) {
	if (message && typeof message.tabId === "number") {
		try {
			return await chrome.tabs.get(message.tabId);
		} catch (e) {
			// continue
		}
	}

	if (sender && sender.tab && typeof sender.tab.id === "number") {
		try {
			return await chrome.tabs.get(sender.tab.id);
		} catch (e) {
			// continue
		}
	}

	return getActiveTab();
}

export function normalizeUrlForCompare(url) {
	if (!url || typeof url !== "string") {
		return "";
	}
	try {
		const parsed = new URL(url);
		parsed.hash = "";
		return parsed.toString();
	} catch (e) {
		return url;
	}
}

export function urlsMatchForNavigation(urlA, urlB) {
	return normalizeUrlForCompare(urlA) === normalizeUrlForCompare(urlB);
}

export function waitForTabNavigationComplete(tabId, expectedUrl, timeoutMs) {
	const timeout = Math.max(1000, timeoutMs || TAB_REQUEST_TIMEOUT_MS);
	return new Promise(function(resolve, reject) {
		let settled = false;
		const normalizedExpected = expectedUrl ? normalizeUrlForCompare(expectedUrl) : null;

		const finish = function(error, tab) {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timer);
			chrome.tabs.onUpdated.removeListener(onUpdated);
			if (error) {
				reject(error);
				return;
			}
			resolve(tab || null);
		};

		const onUpdated = function(updatedTabId, changeInfo, tab) {
			if (updatedTabId !== tabId || !changeInfo || changeInfo.status !== "complete") {
				return;
			}
			finish(null, tab || null);
		};

		const timer = setTimeout(function() {
			finish(new Error("Tab navigation timeout"));
		}, timeout);

		chrome.tabs.onUpdated.addListener(onUpdated);
		chrome.tabs.get(tabId).then(function(tab) {
			if (!tab || tab.status !== "complete") {
				return;
			}
			if (normalizedExpected && tab.url && !urlsMatchForNavigation(tab.url, normalizedExpected)) {
				return;
			}
			finish(null, tab);
		}).catch(async function(error) {
			await appendLog("tab_navigation_prefetch_failed", {
				tabId: tabId,
				error: asErrorMessage(error)
			});
		});
	});
}

export async function frameExistsInTab(tabId, frameId) {
	const normalizedFrameId = normalizeFrameId(frameId);
	if (typeof tabId !== "number" || normalizedFrameId === null) {
		return false;
	}
	if (normalizedFrameId === 0) {
		return true;
	}
	if (!chrome.webNavigation || typeof chrome.webNavigation.getAllFrames !== "function") {
		return true;
	}
	try {
		const frames = await chrome.webNavigation.getAllFrames({ tabId: tabId });
		return Array.isArray(frames) && frames.some(function(frame) {
			return normalizeFrameId(frame && frame.frameId) === normalizedFrameId;
		});
	} catch (error) {
		await appendLog("frame_validation_failed", {
			tabId: tabId,
			frameId: normalizedFrameId,
			error: asErrorMessage(error)
		});
		return true;
	}
}

export function isFrameHintRecoverableError(error) {
	const message = asErrorMessage(error).toLowerCase();
	return (
		isHardNavigationMessageError(error) ||
		message.indexOf("could not establish connection") >= 0 ||
		message.indexOf("receiving end does not exist") >= 0 ||
		(
			message.indexOf("frame") >= 0 &&
			(
				message.indexOf("not found") >= 0 ||
				message.indexOf("does not exist") >= 0 ||
				message.indexOf("invalid") >= 0 ||
				message.indexOf("removed") >= 0
			)
		)
	);
}

export function getActiveManualFrameIdFromState(state) {
	const frameId = normalizeFrameId(
		state &&
		state.selectionState &&
		state.selectionState.activeFrameId
	);
	return frameId;
}

export async function sendManualMessageWithFrameFallback(tabId, message, timeoutMs, options) {
	const preferredFrameId = normalizeFrameId(options && options.preferredFrameId);
	if (preferredFrameId === null) {
		return {
			response: await sendTabMessageWithTimeout(tabId, message, timeoutMs),
			usedFrameId: null,
			usedFallback: false
		};
	}
	if (!(await frameExistsInTab(tabId, preferredFrameId))) {
		const invalidFrameError = new Error("Preferred frame is no longer available.");
		if (options && typeof options.onInvalidFrame === "function") {
			await options.onInvalidFrame(invalidFrameError);
		}
		return {
			response: await sendTabMessageWithTimeout(tabId, message, timeoutMs),
			usedFrameId: null,
			usedFallback: true
		};
	}
	try {
		return {
			response: await sendTabMessageWithTimeout(tabId, message, timeoutMs, { frameId: preferredFrameId }),
			usedFrameId: preferredFrameId,
			usedFallback: false
		};
	} catch (error) {
		if (!isFrameHintRecoverableError(error)) {
			throw error;
		}
		if (options && typeof options.onInvalidFrame === "function") {
			await options.onInvalidFrame(error);
		}
		return {
			response: await sendTabMessageWithTimeout(tabId, message, timeoutMs),
			usedFrameId: null,
			usedFallback: true
		};
	}
}

import {
	ensureContentScriptInjected as ensureContentScriptInjectedModule
} from "./sw_injection.js";

export async function ensureContentScriptInjected(tabId, options) {
	return ensureContentScriptInjectedModule(tabId, Object.assign({
		sendTabMessageWithTimeout: sendTabMessageWithTimeout,
		contentScriptCss: CONTENT_SCRIPT_CSS,
		contentScriptFiles: CONTENT_SCRIPT_FILES,
		asErrorMessage: asErrorMessage
	}, options || {}));
}

export async function openSidePanelForTab(tab) {
	if (!chrome.sidePanel || !tab) return false;
	try {
		await ensureContentScriptInjected(tab.id).catch(error => {
			appendLog("content_script_prepare_failed", { tabId: tab.id, error: asErrorMessage(error) });
		});
		await chrome.sidePanel.setOptions({ tabId: tab.id, path: "sidebar/sidebar.html", enabled: true });
		if (chrome.sidePanel.open) await chrome.sidePanel.open({ tabId: tab.id });
		return true;
	} catch (e) {
		await appendLog("sidebar_open_failed", { tabId: tab.id, error: asErrorMessage(e) });
		return false;
	}
}

export async function getSidebarInitPayload(tab) {
	const flags = await getFeatureFlags();
	const profile = await getCapabilityProfileForUrl(tab ? tab.url : null);
	const state = tab ? await ensureSidebarState(tab.id, tab.url || null) : null;
	return {
		state: state,
		flags: flags,
		siteCapabilityProfile: profile,
		updateNotice: await getUpdateNotice(),
		localDiagnostics: await getLocalDiagnostics(),
		workerTimestamp: new Date().toISOString(),
		runtimeReady: runtimeReady,
		runtimeTabId: runtimeTabId
	};
}

export function normalizeFrameId(value) {
	const numberValue = Number(value);
	if (!Number.isFinite(numberValue) || numberValue < 0) {
		return null;
	}
	return Math.floor(numberValue);
}

export function ensureRelayTabResponse(tabResponse, actionLabel) {
	const actionName = actionLabel || "tab action";
	if (!tabResponse || typeof tabResponse !== "object") {
		throw new Error(actionName + " failed: empty response from tab runtime.");
	}
	if (tabResponse.ok === false) {
		throw new Error(tabResponse.error || (actionName + " failed in tab runtime."));
	}
	return tabResponse;
}

export function sendTabMessageWithTimeout(tabId, message, timeoutMs, messageOptions) {
	const timeoutValue = typeof timeoutMs === "number" ? timeoutMs : TAB_REQUEST_TIMEOUT_MS;
	const targetOptions = {};
	const frameId = normalizeFrameId(messageOptions && messageOptions.frameId);
	if (frameId !== null) {
		targetOptions.frameId = frameId;
	}
	return new Promise(function(resolve, reject) {
		let settled = false;
		const timeout = setTimeout(function() {
			if (settled) {
				return;
			}
			settled = true;
			reject(new Error("Tab request timeout"));
		}, timeoutValue);

		const callback = function(response) {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timeout);
			if (chrome.runtime.lastError) {
				reject(new Error(chrome.runtime.lastError.message));
				return;
			}
			resolve(response);
		};
		if (frameId !== null) {
			chrome.tabs.sendMessage(tabId, message, targetOptions, callback);
			return;
		}
		chrome.tabs.sendMessage(tabId, message, callback);
	});
}

export async function forwardToRuntime(request, sender, scrapeRunId) {
	await ensureRuntimeHost();

	const requestId = buildRequestId();
	const startedAt = Date.now();

	return new Promise(function(resolve, reject) {
		const timeout = setTimeout(function() {
			pendingRuntimeRequests.delete(requestId);
			persistPendingRuntimeRequestsSnapshot().catch(async function(error) {
				await appendLog("runtime_pending_snapshot_persist_failed", {
					error: asErrorMessage(error)
				});
			});
			reject(new Error("Runtime request timed out"));
		}, REQUEST_TIMEOUT_MS);

		pendingRuntimeRequests.set(requestId, {
			resolve: resolve,
			reject: reject,
			timeout: timeout,
			startedAt: startedAt,
			requestKey: getRequestKey(request),
			scrapeRunId: scrapeRunId || null
		});
		persistPendingRuntimeRequestsSnapshot().catch(async function(error) {
			await appendLog("runtime_pending_snapshot_persist_failed", {
				error: asErrorMessage(error)
			});
		});

		chrome.runtime.sendMessage({
			__ls_runtime_request: true,
			requestId: requestId,
			request: request,
			senderContext: {
				tabId: sender && sender.tab ? sender.tab.id : null,
				url: sender && sender.url ? sender.url : null
			},
			scrapeRunId: scrapeRunId || null
		});
	});
}

export async function handleRuntimeResponse(message) {
	const requestId = message.requestId;
	const pending = pendingRuntimeRequests.get(requestId);
	if (!pending) {
		return;
	}

	pendingRuntimeRequests.delete(requestId);
	persistPendingRuntimeRequestsSnapshot().catch(async function(error) {
		await appendLog("runtime_pending_snapshot_persist_failed", {
			error: asErrorMessage(error)
		});
	});
	clearTimeout(pending.timeout);

	const durationMs = Date.now() - pending.startedAt;
	await appendLog("request_completed", {
		requestKey: pending.requestKey,
		runId: pending.scrapeRunId,
		durationMs: durationMs
	});

	if (message.ok) {
		pending.resolve(message.response);
	} else {
		pending.reject(new Error(message.error || "Unknown runtime host error"));
	}
}
