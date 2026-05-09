import {
	KEEP_ALIVE_INTERVAL_MS, SCRAPE_KEEP_ALIVE_ENABLED
} from "./sw_constants.js";

import {
	LOG_STORAGE_KEY, asErrorMessage, appendLog, getFeatureFlags, setFeatureFlags,
	getCapabilityProfileForUrl, upsertCapabilityProfile, getSidebarStateMap,
	setSidebarStateMap, mergeSidebarState, ensureSidebarState, resetTabSessionState,
	cancelActiveRunsForTab, getActiveScrapes, upsertActiveScrape, clearActiveScrape,
	getCheckpoints, upsertCheckpoint, sessionGet, sessionSet, buildRunId,
	extractStartUrls, buildInitialCheckpoint, getRequestKey,
	getUpdateNotice, setUpdateNotice, dismissUpdateNotice, UPDATE_NOTICE_CHANGELOG,
	getLocalDiagnostics, clearLocalDiagnostics
} from "./sw_storage.js";

import {
	runtimeTabId, runtimeReady, ensureRuntimeHost, forwardToRuntime,
	handleRuntimeResponse, resolveTargetTab, openSidePanelForTab,
	getSidebarInitPayload, shouldIgnoreNavigationReset, resolveRuntimeReady,
	rejectRuntimeReady, rejectAllPendingRuntimeRequests,
	clearStalePendingRuntimeRequestsOnBoot, pendingRuntimeRequests
} from "./sw_runtime_host.js";

import {
	handleWizardRestoreTestPage, handleWizardScrapePage, handleWizardScrapeAll,
	handleRunControlMessage, handleModeStartMessage, handleModeCancelMessage,
	handleModeStatusMessage, handleLsDownloadFileMessage, handleManualFrameActivityMessage,
	handleSelectionMessage, handlePaginationMessage, restoreWizardScrapeRunsFromCheckpoints
} from "./sw_guided_modes.js";

import {
	runModeCancelInTab
} from "./sw_injection.js";

async function handleIncomingRequest(message, sender, sendResponse) {
	if (!message || typeof message !== "object") {
		sendResponse(null);
		return false;
	}

	if (message.__ls_manual_frame_activity === true) return handleManualFrameActivityMessage(message, sender, sendResponse);
	if (message.__ls_log_event === true) { await appendLog(message.event, message.payload || {}); sendResponse({ ok: true }); return true; }
	if (message.__ls_get_logs === true || message.logs_get_recent === true) { const logs = await sessionGet(LOG_STORAGE_KEY); sendResponse(logs[LOG_STORAGE_KEY] || []); return true; }
	if (message.logs_clear === true) { await sessionSet({ [LOG_STORAGE_KEY]: [] }); sendResponse({ ok: true }); return true; }
	if (message.__ls_keep_alive === true) { sendResponse({ ok: true, timestamp: Date.now(), activeScrapes: Object.keys(await getActiveScrapes()).length }); return true; }
	if (message.worker_health === true) { sendResponse({ ok: true, workerTimestamp: new Date().toISOString(), runtimeReady: runtimeReady, runtimeTabId: runtimeTabId, pendingRuntimeRequests: pendingRuntimeRequests.size }); return true; }
	if (message.getFeatureFlags === true) { sendResponse({ ok: true, flags: await getFeatureFlags() }); return true; }
	if (message.type === "lsDownloadFile") return handleLsDownloadFileMessage(message, sender, sendResponse);

	if (message.mode_start === true) return handleModeStartMessage(message, sender, sendResponse);
	if (message.mode_cancel === true) return handleModeCancelMessage(message, sender, sendResponse);
	if (message.mode_status === true) return handleModeStatusMessage(message, sender, sendResponse);
	if (message.update_notice_dismiss === true) {
		const notice = await dismissUpdateNotice(message.version || null);
		sendResponse({ ok: true, notice: notice });
		return true;
	}

	if (message.local_diagnostics_clear === true) {
		await clearLocalDiagnostics();
		sendResponse({ ok: true, localDiagnostics: [] });
		return true;
	}

	if (message.sidebar_init === true) {
		const tab = await resolveTargetTab(message, sender);
		if (tab && typeof tab.id === "number") await ensureSidebarState(tab.id, tab.url || null);
		sendResponse(Object.assign({ ok: true }, await getSidebarInitPayload(tab)));
		return true;
	}

	if (message.sidebar_get_state === true) {
		const tab = await resolveTargetTab(message, sender);
		if (!tab || typeof tab.id !== "number") { sendResponse({ ok: false, error: "No target tab available" }); return true; }
		const state = await ensureSidebarState(tab.id, tab.url || null);
		sendResponse({
			ok: true,
			state: state,
			flags: await getFeatureFlags(),
			updateNotice: await getUpdateNotice(),
			localDiagnostics: await getLocalDiagnostics(),
			siteCapabilityProfile: await getCapabilityProfileForUrl(tab.url || null)
		});
		return true;
	}

	if (message.sidebar_subscribe_state === true) {
		sendResponse({ ok: true });
		return true;
	}

	if (message.sidebar_update_state === true) {
		const tab = await resolveTargetTab(message, sender);
		if (!tab || typeof tab.id !== "number") { sendResponse({ ok: false, error: "No target tab available" }); return true; }
		const statePatch = Object.assign({}, message.state || {}, message.statePatch || {});
		const sidebarRequestId = typeof message.sidebarRequestId === "string" ? message.sidebarRequestId : null;
		if (message.featureFlags) statePatch.featureFlags = await setFeatureFlags(message.featureFlags);
		if (message.siteCapabilityProfile) await upsertCapabilityProfile(tab.url || "", message.siteCapabilityProfile);
		const state = await mergeSidebarState(tab.id, statePatch, {
			source: "sidebar_update_state",
			echoRequestId: sidebarRequestId
		});
		sendResponse({ ok: true, state: state, sidebarRequestId: sidebarRequestId });
		return true;
	}

	if (message.selection_start === true) return handleSelectionMessage(message, sender, sendResponse, "selection_start");
	if (message.selection_pick === true) return handleSelectionMessage(message, sender, sendResponse, "selection_pick");
	if (message.selection_preview_matches === true) return handleSelectionMessage(message, sender, sendResponse, "selection_preview_matches");
	if (message.selection_clear === true) return handleSelectionMessage(message, sender, sendResponse, "selection_clear");
	if (message.selection_apply_to_selector === true) return handleSelectionMessage(message, sender, sendResponse, "selection_apply_to_selector");

	if (
		message.pagination_detect === true ||
		message.pagination_advance === true ||
		message.pagination_override === true ||
		message.pagination_reset === true
	) return handlePaginationMessage(message, sender, sendResponse);
	if (message.wizard_restore_test_page === true) return handleWizardRestoreTestPage(message, sender, sendResponse);
	if (message.wizard_scrape_page === true) return handleWizardScrapePage(message, sender, sendResponse);
	if (message.wizard_scrape_all === true) return handleWizardScrapeAll(message, sender, sendResponse);

	if ([message.scrape_pause, message.scrape_resume, message.scrape_cancel, message.scrape_status, message.scrape_get_partial_rows].some(v => v === true)) {
		return handleRunControlMessage(message, sendResponse);
	}

	if (message.pingRuntime === true) {
		await ensureRuntimeHost();
		sendResponse({ ok: true, mode: "ls", workerTimestamp: new Date().toISOString() });
		return true;
	}

	const requestKey = getRequestKey(message);
	let request = message;
	let scrapeRunId = null;

	if (request.scrapeSitemap === true) {
		scrapeRunId = request.lsRunId || buildRunId();
		request = Object.assign({}, request, { lsRunId: scrapeRunId });
		await upsertActiveScrape(scrapeRunId, { runId: scrapeRunId, sitemapId: request.sitemap?._id || null, requestKey: requestKey, startedAt: new Date().toISOString(), tabId: sender?.tab?.id || null, runStatus: "running" });
		await upsertCheckpoint(scrapeRunId, buildInitialCheckpoint(scrapeRunId, request, sender));
		await appendLog("scrape_started", { runId: scrapeRunId, sitemapId: request.sitemap?._id || null, tabId: sender?.tab?.id || null, queueDepth: extractStartUrls(request.sitemap).length, recordCount: 0 });
	}

	forwardToRuntime(request, sender, scrapeRunId).then(async response => {
		if (scrapeRunId) {
			await clearActiveScrape(scrapeRunId);
			await upsertCheckpoint(scrapeRunId, { runStatus: "finished" });
			await appendLog("scrape_finished", { runId: scrapeRunId, sitemapId: request.sitemap?._id || null });
		}
		sendResponse(response);
	}).catch(async error => {
		if (scrapeRunId) {
			await clearActiveScrape(scrapeRunId);
			await upsertCheckpoint(scrapeRunId, { runStatus: "failed" });
		}
		await appendLog("scrape_failed", { runId: scrapeRunId, requestKey: requestKey, error: asErrorMessage(error) });
		sendResponse({ error: asErrorMessage(error) });
	});

	return true;
}

chrome.runtime.onInstalled.addListener(async (details) => {
	await appendLog("worker_boot", { source: "onInstalled", reason: details && details.reason ? details.reason : "unknown" });
	if (chrome.sidePanel?.setPanelBehavior) {
		try {
			await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
		} catch (error) {
			await appendLog("sidepanel_behavior_config_failed", {
				error: asErrorMessage(error)
			});
		}
	}
	try {
		const manifest = chrome.runtime.getManifest();
		const currentVersion = manifest && manifest.version ? String(manifest.version) : "unknown";
		const existingNotice = await getUpdateNotice();
		const isUpdate = details && details.reason === "update";
		if (!existingNotice || existingNotice.version !== currentVersion || isUpdate) {
			await setUpdateNotice({
				version: currentVersion,
				title: isUpdate ? "Location Scraper updated" : "Location Scraper is ready",
				body: isUpdate
					? "This update improves scrape continuity and pagination clarity."
					: "The extension is installed and ready to scrape location data.",
				changelog: UPDATE_NOTICE_CHANGELOG.slice(),
				dismissed: false,
				createdAt: new Date().toISOString()
			});
		}
	} catch (error) {
		await appendLog("update_notice_prepare_failed", {
			error: asErrorMessage(error)
		});
	}
});

chrome.runtime.onStartup.addListener(async () => {
	await appendLog("worker_boot", { source: "onStartup" });
	const flags = await getFeatureFlags();
	if (flags["resume.enabled"]) {
		const restoredCount = await restoreWizardScrapeRunsFromCheckpoints().catch(async function(error) {
			await appendLog("wizard_run_restore_failed", {
				error: asErrorMessage(error)
			});
			return 0;
		});
		if (restoredCount > 0) {
			await appendLog("scrape_resumed", {
				count: restoredCount,
				message: "Recovered paused scrape sessions from checkpoint storage."
			});
		}
	}
});

chrome.runtime.onSuspend.addListener(() => {
	getActiveScrapes().then(active => {
		Object.keys(active).forEach(runId => {
			appendLog("scrape_paused", active[runId]);
			upsertCheckpoint(runId, { runStatus: "paused" });
		});
	}).catch(function(error) {
		appendLog("suspend_checkpoint_failed", {
			error: asErrorMessage(error)
		});
	});
});

chrome.action.onClicked.addListener(async (tab) => {
	if (!tab?.id) return;
	await ensureSidebarState(tab.id, tab.url || null);
	await openSidePanelForTab(tab);
});

clearStalePendingRuntimeRequestsOnBoot().catch(function(error) {
	appendLog("runtime_pending_boot_cleanup_failed", {
		error: asErrorMessage(error)
	});
});

chrome.tabs.onActivated.addListener(async (activeInfo) => {
	try {
		const tab = await chrome.tabs.get(activeInfo.tabId);
		if (tab?.id) await ensureSidebarState(tab.id, tab.url || null);
	} catch (error) {
		await appendLog("active_tab_state_refresh_failed", {
			tabId: activeInfo && typeof activeInfo.tabId === "number" ? activeInfo.tabId : null,
			error: asErrorMessage(error)
		});
	}
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
	if (!tab || typeof tabId !== "number") return;
	const isNav = !!(changeInfo?.url || changeInfo?.status === "loading");
	if (!isNav) return;
	const nextUrl = changeInfo.url || tab.url || null;
	if (await shouldIgnoreNavigationReset(tabId, changeInfo)) {
		await ensureSidebarState(tabId, nextUrl);
		return;
	}
	await runModeCancelInTab(tabId).catch(async function(error) {
		await appendLog("mode_cancel_on_navigation_failed", {
			tabId: tabId,
			error: asErrorMessage(error)
		});
	});
	await cancelActiveRunsForTab(tabId, "tab_navigation_reset", nextUrl);
	await resetTabSessionState(tabId, nextUrl, "tab_navigation_reset");
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
	const stateMap = await getSidebarStateMap();
	if (stateMap[String(tabId)]) {
		delete stateMap[String(tabId)];
		await setSidebarStateMap(stateMap);
	}
	if (tabId === runtimeTabId) {
		rejectRuntimeReady("Runtime host tab closed");
		rejectAllPendingRuntimeRequests("Runtime host tab closed").catch(async function(error) {
			await appendLog("runtime_pending_reject_failed", {
				tabId: tabId,
				error: asErrorMessage(error)
			});
		});
		await appendLog("runtime_host_closed", { tabId });
	}
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
	if (message?.__ls_runtime_ready) {
		resolveRuntimeReady(sender?.tab?.id || runtimeTabId);
		appendLog("runtime_host_ready", { tabId: sender?.tab?.id || runtimeTabId });
		return false;
	}
	if (message?.__ls_runtime_response) {
		handleRuntimeResponse(message);
		return false;
	}
	if (message?.__ls_runtime_request || message?.__ls_runtime_ping || message?.__ls_state_changed) return false;

	handleIncomingRequest(message, sender, sendResponse).catch(error => {
		sendResponse({ ok: false, error: asErrorMessage(error) });
	});
	return true;
});

// When the sidebar panel is closed, its chrome.runtime.connect port disconnects.
// We use this to immediately cancel any active picking or scraping on the page —
// this stops hover highlights, overlay, and selection listeners in the content
// script the moment the panel closes, without relying on unreliable pagehide/unload.
chrome.runtime.onConnect.addListener((port) => {
	if (port.name !== "sidebar_panel") return;
	port.onDisconnect.addListener(async () => {
		try {
			// Identify which tab this sidebar was serving.
			// The port sender is the sidebar document (an extension page), not a tab,
			// so we resolve via the active tab heuristic used elsewhere.
			const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
			const tab = tabs && tabs[0];
			if (!tab || typeof tab.id !== "number") return;
			// Cancel active mode in the page (stops hover, picking, scraping).
			await runModeCancelInTab(tab.id).catch(() => {});
			// Reset sidebar state so next open starts clean.
			await cancelActiveRunsForTab(tab.id, "sidebar_panel_closed", tab.url || null);
			await resetTabSessionState(tab.id, tab.url || null, "sidebar_panel_closed");
		} catch (_) {
			// Swallow all errors — the panel is already gone, there is nothing
			// the user can do about a failure here.
		}
	});
});
