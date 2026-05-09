(function() {
	// ── Import shared constants from window.LSConstants (loaded via shared/constants-browser.js) ──
	var _C = window.LSConstants || {};
	var STEP_ORDER = _C.STEP_ORDER || ["dataSetup", "paginationScroll", "scrape"];
	var STEP_LABELS = _C.STEP_LABELS || { not_started: "To do", in_progress: "Working", done: "Done" };
	var DEFAULT_STEPS = _C.DEFAULT_WIZARD_STEPS || { dataSetup: "not_started", paginationScroll: "not_started", scrape: "not_started", advanced: "not_started" };
	var MODE_MANUAL = _C.MODE_MANUAL || "manual";
	var MODE_STATE_LINKS = _C.MODE_STATE_LINKS || "state_links";
	var MODE_DROP_LINKS = _C.MODE_DROP_LINKS || "drop_links";
	var STATE_LINKS_SETUP_AUTOMATIC = _C.STATE_LINKS_SETUP_AUTOMATIC || "automatic";
	var STATE_LINKS_SETUP_MANUAL = _C.STATE_LINKS_SETUP_MANUAL || "manual";
	var MODE_LABELS = _C.MODE_LABELS || { manual: "Manual Picker", state_links: "State Links", drop_links: "Dropdown" };
	var VIEW_MODE_HOME = _C.VIEW_MODE_HOME || "home";
	var VIEW_MODE_DETAIL = _C.VIEW_MODE_DETAIL || "detail";
	var MODE_CONTROL_ACTION_PAUSE_RESUME = _C.MODE_CONTROL_ACTION_PAUSE_RESUME || "pause_resume";
	var MODE_CONTROL_ACTION_CANCEL = _C.MODE_CONTROL_ACTION_CANCEL || "cancel";
	var MODE_CONTROL_ACTION_DOWNLOAD_CSV = _C.MODE_CONTROL_ACTION_DOWNLOAD_CSV || "download_csv";
	var MODE_CONTROL_ACTION_DOWNLOAD_XLSX = _C.MODE_CONTROL_ACTION_DOWNLOAD_XLSX || "download_xlsx";
	var MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_ADD_FIELD = _C.MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_ADD_FIELD || "state_links_manual_add_field";
	var MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_RESET_PREVIEW = _C.MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_RESET_PREVIEW || "state_links_manual_reset_preview";
	var MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_DONE_PREVIEW = _C.MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_DONE_PREVIEW || "state_links_manual_done_preview";
	var MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_PICK_NEXT_LEVEL = _C.MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_PICK_NEXT_LEVEL || "state_links_manual_pick_next_level";
	var MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_LOCATION_VISIBLE = _C.MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_LOCATION_VISIBLE || "state_links_manual_location_visible";
	var PAGINATION_STRATEGIES = _C.PAGINATION_STRATEGIES || ["nextLink", "clickMore", "numbered"];
	var PREVIEW_LIMIT = _C.PREVIEW_LIMIT || 100;
	var MANUAL_RUN_MAX_PAGES = _C.MANUAL_RUN_MAX_PAGES || 1000;
	var normalizePaginationStrategy = _C.normalizePaginationStrategy || function(s) { return PAGINATION_STRATEGIES.indexOf(s) >= 0 ? s : null; };
	var normalizeStateLinksSetupMode = _C.normalizeStateLinksSetupMode || function(m) { return m === "automatic" || m === "manual" ? m : "automatic"; };
	var defaultWizardModel = _C.buildDefaultWizardModel || function() { return { version: 1, manualMode: "locations", cardPattern: null, cardsFound: 0, fields: [], sampleRows: [], pagination: { userFirstSelection: true, decisionChoice: null, preferredStrategy: null, assistRef: null, assistStrategy: null, assistPagerRef: null, assistLocked: false, noPagination: false, testConfirmed: false, lastPageNumber: null, maxPageNumber: null, patternFailCount: 0, needsCardRepick: false, scrollEnabled: false }, selectionHint: "Select one location card." }; };

	let currentState = null;
	let selectedPaginationStrategy = null;
	let selectionPollTimer = null;
	let lastPolledFieldCount = 0;
	let currentPollPurpose = null;
	let paginationAssistBaselineSelector = null;
	let scrapeRunPollTimer = null;
	let pendingRenderAllFrame = null;
	let activeWizardRunId = null;
	let activeWizardRunStatus = null;
	let activeWizardRunProgress = {
		pagesScraped: 0,
		rowsCollected: 0,
		currentUrl: "",
		maxPages: 0,
		startedAt: null
	};
	let scrapeAllInFlight = false;
	let exportInFlight = false;
	let lastExportRunId = null;
	let lastExportRowCount = 0;
	let lastRunPagesScraped = 0;
	let lastCompletedDurationSeconds = null;
	let paginationTestAttemptSeq = 0;
	let pendingPaginationTest = null;
	let selectedMode = MODE_MANUAL;
	// Cached rows for the manual picker pause preview (populated async when paused)
	let manualPausePreviewRows = [];
	let manualPausePreviewTotal = 0;
	let modePromptActionInFlight = false;
	let pendingModeControlRequestId = null;
	let pendingModeControlSessionId = null;
	let pendingModeControlAction = null;
	let manualDecisionArmedAction = null;
	let sidebarViewMode = VIEW_MODE_HOME;
	let isCardSelectionArmed = false;
	let isPaginationSelectionArmed = false;
	let isStateLinksSelectionArmed = false;
	let isDropdownSelectionArmed = false;
	let manualAddFieldPromptOpen = false;
	let manualAddFieldDraftName = "";
	let manualAddFieldPromptError = "";
	let activeTabUrlHint = "";
	let currentUpdateNotice = null;
	let currentFeatureFlags = {};
	let activeTabContextRefreshTimer = null;
	let manualPaginationLifecycle = createManualPaginationLifecycleState();
	const sidebarStateRequestTracker = new Map();

	function scheduleRenderAll() {
		if (pendingRenderAllFrame !== null) {
			return;
		}
		pendingRenderAllFrame = requestAnimationFrame(function() {
			pendingRenderAllFrame = null;
			try {
				renderAll();
			} catch (e) {
				console.debug("[LS] renderAll during scheduled frame failed:", e && e.message ? e.message : String(e));
			}
		});
	}

	function byId(id) {
		return document.getElementById(id);
	}

	function sendMessage(payload) {
		return new Promise(function(resolve, reject) {
			chrome.runtime.sendMessage(payload, function(response) {
				if (chrome.runtime.lastError) {
					reject(new Error(chrome.runtime.lastError.message));
					return;
				}
				resolve(response);
			});
		});
	}

	function delay(ms) {
		return new Promise(function(resolve) {
			setTimeout(resolve, ms);
		});
	}

	function createManualPaginationLifecycleState() {
		return {
			testing: false,
			confirmationPending: false,
			restoring: false
		};
	}

	function setManualPaginationLifecycle(patch) {
		manualPaginationLifecycle = Object.assign(
			createManualPaginationLifecycleState(),
			manualPaginationLifecycle || {},
			patch || {}
		);
	}

	function resetManualPaginationLifecycle() {
		manualPaginationLifecycle = createManualPaginationLifecycleState();
	}

	function isManualPaginationLifecycleActive() {
		if (selectedMode !== MODE_MANUAL) {
			return false;
		}
		return !!(
			manualPaginationLifecycle.testing ||
			manualPaginationLifecycle.confirmationPending ||
			manualPaginationLifecycle.restoring
		);
	}

	function shouldSuppressCurrentTabRefresh(tabId) {
		if (!isManualPaginationLifecycleActive()) {
			return false;
		}
		if (!currentState || typeof currentState.tabId !== "number") {
			return true;
		}
		if (typeof tabId !== "number") {
			return true;
		}
		return currentState.tabId === tabId;
	}

	function buildSidebarStateRequestId() {
		return "sidebar_state_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
	}

	function pruneSidebarStateRequestTracker() {
		const now = Date.now();
		sidebarStateRequestTracker.forEach(function(entry, requestId) {
			if (!entry || entry.expiresAt <= now) {
				sidebarStateRequestTracker.delete(requestId);
			}
		});
	}

	function beginSidebarStateRequest(requestId) {
		if (!requestId) {
			return;
		}
		pruneSidebarStateRequestTracker();
		sidebarStateRequestTracker.set(requestId, {
			status: "inflight",
			expiresAt: Date.now() + 15000
		});
	}

	function getSidebarStateRequestEntry(requestId) {
		if (!requestId) {
			return null;
		}
		pruneSidebarStateRequestTracker();
		return sidebarStateRequestTracker.get(requestId) || null;
	}

	function markSidebarStateRequestHandled(requestId, status) {
		if (!requestId) {
			return;
		}
		const entry = getSidebarStateRequestEntry(requestId);
		if (!entry) {
			return;
		}
		entry.status = status;
		entry.expiresAt = Date.now() + 15000;
		sidebarStateRequestTracker.set(requestId, entry);
	}

	function clearSidebarStateRequest(requestId) {
		if (!requestId) {
			return;
		}
		sidebarStateRequestTracker.delete(requestId);
	}

	function getActiveTabUrlHint() {
		return new Promise(function(resolve) {
			try {
				chrome.tabs.query({ active: true, currentWindow: true }, function(tabs) {
					if (chrome.runtime.lastError) {
						resolve("");
						return;
					}
					const firstTab = Array.isArray(tabs) && tabs.length ? tabs[0] : null;
					resolve(firstTab && firstTab.url ? String(firstTab.url) : "");
				});
			} catch (e) {
				resolve("");
			}
		});
	}

	function normalizeModePrompt(prompt) {
		if (!prompt || typeof prompt !== "object") {
			return null;
		}
		if (!prompt.id || typeof prompt.id !== "string") {
			return null;
		}
		return {
			id: prompt.id,
			status: prompt.status === "resolved" ? "resolved" : "pending",
			eyebrow: String(prompt.eyebrow || "Location Scraper"),
			title: String(prompt.title || "Please confirm"),
			message: String(prompt.message || ""),
			okText: String(prompt.okText || "Continue"),
			cancelText: String(prompt.cancelText || "Cancel"),
			choice: prompt.choice === true,
			createdAt: prompt.createdAt || null,
			resolvedAt: prompt.resolvedAt || null
		};
	}

	function normalizeModeSessionUi(modeSessionUi) {
		if (!modeSessionUi || typeof modeSessionUi !== "object") {
			return null;
		}
		const status = modeSessionUi.status && typeof modeSessionUi.status === "object"
			? modeSessionUi.status
			: {};
		const notice = modeSessionUi.notice && typeof modeSessionUi.notice === "object"
			? modeSessionUi.notice
			: {};
		const controls = modeSessionUi.controls && typeof modeSessionUi.controls === "object"
			? modeSessionUi.controls
			: {};
		const controlRequest = modeSessionUi.controlRequest && typeof modeSessionUi.controlRequest === "object"
			? modeSessionUi.controlRequest
			: null;
		const controlAck = modeSessionUi.controlAck && typeof modeSessionUi.controlAck === "object"
			? modeSessionUi.controlAck
			: null;
		const manualSetup = modeSessionUi.manualSetup && typeof modeSessionUi.manualSetup === "object"
			? modeSessionUi.manualSetup
			: null;
		const manualSetupFields = manualSetup && Array.isArray(manualSetup.fields)
			? manualSetup.fields
			: [];
		const manualSetupRows = manualSetup && Array.isArray(manualSetup.sampleRows)
			? manualSetup.sampleRows
			: [];
		const dropdownSetup = modeSessionUi.dropdownSetup && typeof modeSessionUi.dropdownSetup === "object"
			? modeSessionUi.dropdownSetup
			: null;
		const dropdownSetupSteps = dropdownSetup && Array.isArray(dropdownSetup.steps)
			? dropdownSetup.steps
			: [];

		return {
			sessionId: typeof modeSessionUi.sessionId === "string" ? modeSessionUi.sessionId : null,
			instructionText: typeof modeSessionUi.instructionText === "string" ? modeSessionUi.instructionText : "",
			status: {
				badge: typeof status.badge === "string" ? status.badge : "",
				progressPct: Number.isFinite(Number(status.progressPct)) ? Number(status.progressPct) : null,
				mainLine: typeof status.mainLine === "string" ? status.mainLine : "",
				subLine: typeof status.subLine === "string" ? status.subLine : "",
				liveDetail: typeof status.liveDetail === "string" ? status.liveDetail : "",
				isPaused: status.isPaused === true,
				linksIdentified: Number.isFinite(Number(status.linksIdentified)) ? Math.max(0, Math.floor(Number(status.linksIdentified))) : null,
				locationsCollected: Number.isFinite(Number(status.locationsCollected)) ? Math.max(0, Math.floor(Number(status.locationsCollected))) : null
			},
			notice: {
				tone: typeof notice.tone === "string" ? notice.tone : "",
				text: typeof notice.text === "string" ? notice.text : "",
				at: notice.at || null
			},
			controls: {
				canPause: controls.canPause === true,
				canCancel: controls.canCancel === true,
				canDownload: controls.canDownload === true,
				hasRows: controls.hasRows === true
			},
			controlRequest: controlRequest ? {
				requestId: typeof controlRequest.requestId === "string" ? controlRequest.requestId : null,
				action: typeof controlRequest.action === "string" ? controlRequest.action : "",
				requestedAt: controlRequest.requestedAt || null
			} : null,
			controlAck: controlAck ? {
				requestId: typeof controlAck.requestId === "string" ? controlAck.requestId : null,
				action: typeof controlAck.action === "string" ? controlAck.action : "",
				ok: controlAck.ok !== false,
				error: typeof controlAck.error === "string" ? controlAck.error : "",
				at: controlAck.at || null
			} : null,
			manualSetup: manualSetup ? {
				phase: typeof manualSetup.phase === "string" ? manualSetup.phase : "",
				stageLabel: typeof manualSetup.stageLabel === "string" ? manualSetup.stageLabel : "",
				linksIdentified: Number.isFinite(Number(manualSetup.linksIdentified)) ? Math.max(0, Math.floor(Number(manualSetup.linksIdentified))) : null,
				cardsFound: Number.isFinite(Number(manualSetup.cardsFound)) ? Math.max(0, Math.floor(Number(manualSetup.cardsFound))) : 0,
				currentLevel: Number.isFinite(Number(manualSetup.currentLevel)) ? Math.max(1, Math.floor(Number(manualSetup.currentLevel))) : null,
				nextLevel: Number.isFinite(Number(manualSetup.nextLevel)) ? Math.max(2, Math.floor(Number(manualSetup.nextLevel))) : null,
				flowStep: Number.isFinite(Number(manualSetup.flowStep)) ? Math.max(1, Math.floor(Number(manualSetup.flowStep))) : null,
				runStep: Number.isFinite(Number(manualSetup.runStep)) ? Math.max(3, Math.floor(Number(manualSetup.runStep))) : null,
				fields: manualSetupFields.map(function(field, index) {
					const fieldObj = field && typeof field === "object" ? field : {};
					const fallbackId = "field_" + (index + 1);
					return {
						id: typeof fieldObj.id === "string" ? fieldObj.id : fallbackId,
						name: typeof fieldObj.name === "string" && fieldObj.name.trim() ? fieldObj.name.trim() : fallbackId,
						selector: typeof fieldObj.selector === "string" ? fieldObj.selector : "",
						type: typeof fieldObj.type === "string" ? fieldObj.type : "text",
						builtin: fieldObj.builtin === true
					};
				}),
				sampleRows: manualSetupRows.slice(0, PREVIEW_LIMIT).map(function(row) {
					return row && typeof row === "object" ? row : {};
				})
			} : null,
			dropdownSetup: dropdownSetup ? {
				phase: typeof dropdownSetup.phase === "string" ? dropdownSetup.phase : "",
				dropdownCount: Number.isFinite(Number(dropdownSetup.dropdownCount)) ? Math.max(0, Math.floor(Number(dropdownSetup.dropdownCount))) : 0,
				needsSubmitButton: dropdownSetup.needsSubmitButton === true ? true : (dropdownSetup.needsSubmitButton === false ? false : null),
				hasPagination: dropdownSetup.hasPagination === true ? true : (dropdownSetup.hasPagination === false ? false : null),
				steps: dropdownSetupSteps.map(function(step, index) {
					const stepObj = step && typeof step === "object" ? step : {};
					const rawState = String(stepObj.state || "").toLowerCase();
					let stateValue = "locked";
					if (rawState === "done" || rawState === "current" || rawState === "locked") {
						stateValue = rawState;
					}
					return {
						index: Number.isFinite(Number(stepObj.index)) ? Math.max(1, Math.floor(Number(stepObj.index))) : (index + 1),
						title: typeof stepObj.title === "string" ? stepObj.title : "",
						state: stateValue
					};
				})
			} : null,
			pausePreviewRows: Array.isArray(modeSessionUi.pausePreviewRows)
				? modeSessionUi.pausePreviewRows.slice(0, 10).filter(function(r) { return r && typeof r === "object"; })
				: [],
			pausePreviewTotal: Number.isFinite(Number(modeSessionUi.pausePreviewTotal))
				? Math.max(0, Math.floor(Number(modeSessionUi.pausePreviewTotal)))
				: 0
		};
	}

	function ensureStateShape(state) {
		const next = Object.assign({}, state || {});
		if (typeof next.activeMode === "undefined") {
			next.activeMode = null;
		}
		if (!next.modeRunStatus) {
			next.modeRunStatus = "idle";
		}
		if (typeof next.modeLastError === "undefined") {
			next.modeLastError = null;
		}
		next.wizardSteps = mergeWizardStepsState(null, next.wizardSteps);
		next.wizardModel = mergeWizardModelState(null, next.wizardModel);
		if (!Array.isArray(next.wizardModel.fields)) {
			next.wizardModel.fields = [];
		}
		if (!Array.isArray(next.wizardModel.sampleRows)) {
			next.wizardModel.sampleRows = [];
		}
		next.modePrompt = normalizeModePrompt(next.modePrompt);
		next.modeSessionUi = normalizeModeSessionUi(next.modeSessionUi);
		next.stateLinksSetupMode = normalizeStateLinksSetupMode(next.stateLinksSetupMode);
		next.storageWarning = next.storageWarning && typeof next.storageWarning === "object"
			? next.storageWarning
			: null;
		return next;
	}

	function mergeWizardStepsState(current, incoming) {
		return Object.assign({}, DEFAULT_STEPS, current || {}, incoming || {});
	}

	function mergeWizardModelState(current, incoming) {
		const defaults = defaultWizardModel();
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
		next.fields = Array.isArray(incoming.fields) ? incoming.fields.slice() : base.fields.slice();
		next.sampleRows = Array.isArray(incoming.sampleRows) ? incoming.sampleRows.slice() : base.sampleRows.slice();
		return next;
	}

	function hasManualCardSeed(model) {
		const source = model && typeof model === "object" ? model : {};
		const cardsFound = Number(source.cardsFound || 0);
		const fields = Array.isArray(source.fields) ? source.fields.length : 0;
		const rows = Array.isArray(source.sampleRows) ? source.sampleRows.length : 0;
		return !!source.cardPattern || cardsFound > 0 || fields > 0 || rows > 0;
	}

	function hasManualPaginationSeed(model) {
		const pagination = model && model.pagination ? model.pagination : {};
		return !!(
			pagination.assistRef ||
			pagination.assistStrategy ||
			pagination.preferredStrategy ||
			pagination.noPagination ||
			pagination.testConfirmed ||
			Number.isFinite(pagination.lastPageNumber) ||
			Number.isFinite(pagination.maxPageNumber)
		);
	}

	function hasMeaningfulManualWizardState(steps, model) {
		const wizardSteps = steps || {};
		const stepProgress = STEP_ORDER.some(function(stepId) {
			return (wizardSteps[stepId] || "not_started") !== "not_started";
		});
		return stepProgress || hasManualCardSeed(model) || hasManualPaginationSeed(model);
	}

	function getStepStatusRank(status) {
		if (status === "done") {
			return 2;
		}
		if (status === "in_progress") {
			return 1;
		}
		return 0;
	}

	function keepMoreAdvancedStepStatus(localStatus, incomingStatus) {
		return getStepStatusRank(localStatus) > getStepStatusRank(incomingStatus)
			? (localStatus || "not_started")
			: (incomingStatus || "not_started");
	}

	function hasManualPaginationContinuityHold(nextState, source) {
		if (!currentState || selectedMode !== MODE_MANUAL || source === "tab_navigation_reset") {
			return false;
		}
		if (!isManualPaginationLifecycleActive()) {
			return false;
		}
		const nextModel = nextState.wizardModel || {};
		const nextPagination = nextModel.pagination || {};
		if (nextPagination.needsCardRepick) {
			return false;
		}
		const localSteps = currentState.wizardSteps || {};
		const localModel = currentState.wizardModel || {};
		return hasMeaningfulManualWizardState(localSteps, localModel);
	}

	function mergeManualWizardContinuityState(nextState, source) {
		if (!hasManualPaginationContinuityHold(nextState, source)) {
			return nextState;
		}
		const localSteps = currentState && currentState.wizardSteps ? currentState.wizardSteps : {};
		const localModel = currentState && currentState.wizardModel ? currentState.wizardModel : defaultWizardModel();
		const localPagination = localModel.pagination || {};
		const mergedSteps = mergeWizardStepsState(nextState.wizardSteps, {});
		mergedSteps.dataSetup = keepMoreAdvancedStepStatus(localSteps.dataSetup, mergedSteps.dataSetup);
		mergedSteps.paginationScroll = keepMoreAdvancedStepStatus(localSteps.paginationScroll, mergedSteps.paginationScroll);
		mergedSteps.scrape = keepMoreAdvancedStepStatus(localSteps.scrape, mergedSteps.scrape);
		if (hasManualCardSeed(localModel) && mergedSteps.dataSetup === "not_started") {
			mergedSteps.dataSetup = "done";
		}
		if (mergedSteps.paginationScroll === "not_started") {
			mergedSteps.paginationScroll = "in_progress";
		}

		const mergedModel = mergeWizardModelState(localModel, nextState.wizardModel);
		const mergedPagination = mergedModel.pagination || {};
		if (!mergedPagination.assistRef && localPagination.assistRef) {
			mergedPagination.assistRef = cloneJsonSafe(localPagination.assistRef);
		}
		if (!mergedPagination.assistPagerRef && localPagination.assistPagerRef) {
			mergedPagination.assistPagerRef = cloneJsonSafe(localPagination.assistPagerRef);
		}
		if (!mergedPagination.assistStrategy && localPagination.assistStrategy) {
			mergedPagination.assistStrategy = localPagination.assistStrategy;
		}
		if (!mergedPagination.preferredStrategy && localPagination.preferredStrategy) {
			mergedPagination.preferredStrategy = localPagination.preferredStrategy;
		}
		if (!mergedPagination.assistLocked && localPagination.assistLocked) {
			mergedPagination.assistLocked = true;
		}
		if (!mergedPagination.testConfirmed && localPagination.testConfirmed) {
			mergedPagination.testConfirmed = true;
		}
		if (!mergedPagination.noPagination && localPagination.noPagination) {
			mergedPagination.noPagination = true;
		}
		if ((mergedPagination.lastPageNumber == null) && localPagination.lastPageNumber != null) {
			mergedPagination.lastPageNumber = localPagination.lastPageNumber;
		}
		if ((mergedPagination.maxPageNumber == null) && localPagination.maxPageNumber != null) {
			mergedPagination.maxPageNumber = localPagination.maxPageNumber;
		}
		if ((!Array.isArray(mergedModel.sampleRows) || !mergedModel.sampleRows.length) && Array.isArray(localModel.sampleRows) && localModel.sampleRows.length) {
			mergedModel.sampleRows = localModel.sampleRows.slice();
		}

		nextState.wizardSteps = mergedSteps;
		nextState.wizardModel = mergedModel;
		if ((!nextState.lastPreviewData || !Array.isArray(nextState.lastPreviewData.rows) || !nextState.lastPreviewData.rows.length) && currentState && currentState.lastPreviewData) {
			nextState.lastPreviewData = currentState.lastPreviewData;
		}
		return nextState;
	}

	function applyIncomingSidebarState(state, source) {
		const next = ensureStateShape(state || null);
		// In manual mode, prevent any non-reset push from regressing step status
		// below what the user has already reached locally. Without this, a stale
		// push arriving after the pagination-lifecycle has been reset (e.g. a
		// "worker_refresh" push from a navigation guard) can overwrite
		// wizardSteps.paginationScroll from "done" back to "in_progress".
		if (selectedMode === MODE_MANUAL &&
			source !== "tab_navigation_reset" &&
			source !== "worker_init" &&
			currentState && currentState.wizardSteps && next.wizardSteps) {
			next.wizardSteps = {
				dataSetup: keepMoreAdvancedStepStatus(currentState.wizardSteps.dataSetup, next.wizardSteps.dataSetup),
				paginationScroll: keepMoreAdvancedStepStatus(currentState.wizardSteps.paginationScroll, next.wizardSteps.paginationScroll),
				scrape: keepMoreAdvancedStepStatus(currentState.wizardSteps.scrape, next.wizardSteps.scrape),
				advanced: next.wizardSteps.advanced || "not_started"
			};
			// Also guard against regression of pagination.testConfirmed
			if (next.wizardModel && next.wizardModel.pagination &&
				currentState.wizardModel && currentState.wizardModel.pagination &&
				currentState.wizardModel.pagination.testConfirmed === true) {
				next.wizardModel.pagination.testConfirmed = true;
			}
			// Guard assistRef from being wiped by a stale delayed push.
			// After confirmPaginationMoveYes calls resetManualPaginationLifecycle(),
			// mergeManualWizardContinuityState no longer runs (lifecycle inactive).
			// A navigation-guard notification enqueued before the final
			// persistWizardState can then arrive with assistRef=null and silently
			// null the selector — so hasPaginationConfigured() returns false and
			// "Start collection" bounces back to step 2 instead of scraping.
			if (next.wizardModel && next.wizardModel.pagination &&
				currentState.wizardModel && currentState.wizardModel.pagination) {
				const localAssist = currentState.wizardModel.pagination.assistRef;
				const localStepDone = currentState.wizardSteps &&
					currentState.wizardSteps.paginationScroll === "done";
				if (localAssist && localAssist.selector && localStepDone &&
					!(next.wizardModel.pagination.assistRef && next.wizardModel.pagination.assistRef.selector)) {
					next.wizardModel.pagination.assistRef = localAssist;
				}
			}
		}
		currentState = mergeManualWizardContinuityState(next, source);
	}

	function applySidebarBootstrapPayload(response) {
		const payload = response && typeof response === "object" ? response : {};
		applyIncomingSidebarState(payload.state || null, payload.source || "bootstrap");
		if (Object.prototype.hasOwnProperty.call(payload, "updateNotice")) {
			currentUpdateNotice = payload.updateNotice || null;
		}
		currentFeatureFlags = payload.flags && typeof payload.flags === "object"
			? Object.assign({}, payload.flags)
			: currentState && currentState.featureFlags && typeof currentState.featureFlags === "object"
				? Object.assign({}, currentState.featureFlags)
				: Object.assign({}, currentFeatureFlags || {});
		activeTabUrlHint = currentState && currentState.url
			? String(currentState.url || "")
			: String(activeTabUrlHint || "");
		selectedPaginationStrategy = normalizePaginationStrategy(
			currentState && currentState.wizardModel && currentState.wizardModel.pagination
				? currentState.wizardModel.pagination.preferredStrategy || null
				: null
		);
	}

	function openStep(stepId) {
		if (selectedMode !== MODE_MANUAL) {
			return;
		}
		const targetStep = document.querySelector(".step[data-step='" + stepId + "']");
		if (targetStep && targetStep.classList.contains("step-muted")) {
			return;
		}
		document.querySelectorAll(".step").forEach(function(stepEl) {
			stepEl.classList.toggle("open", stepEl.dataset.step === stepId);
		});
	}

	function getAssistSelector(model) {
		const source = model || (currentState && currentState.wizardModel) || {};
		const pagination = source.pagination || {};
		return pagination.assistRef && pagination.assistRef.selector ? pagination.assistRef.selector : null;
	}

	function cloneJsonSafe(value) {
		if (value == null) {
			return value;
		}
		try {
			return JSON.parse(JSON.stringify(value));
		} catch (e) {
			return value;
		}
	}

	function buildPaginationSnapshotFromModel(model) {
		const pagination = model && model.pagination ? model.pagination : {};
		return {
			assistRef: cloneJsonSafe(pagination.assistRef || null),
			assistPagerRef: cloneJsonSafe(pagination.assistPagerRef || null),
			assistStrategy: pagination.assistStrategy || null,
			preferredStrategy: pagination.preferredStrategy || null,
			assistLocked: !!pagination.assistLocked,
			noPagination: !!pagination.noPagination,
			testConfirmed: !!pagination.testConfirmed,
			lastPageNumber: pagination.lastPageNumber == null ? null : pagination.lastPageNumber,
			maxPageNumber: pagination.maxPageNumber == null ? null : pagination.maxPageNumber
		};
	}

	function applyPaginationSnapshot(snapshot, options) {
		if (!snapshot || !currentState || !currentState.wizardModel || !currentState.wizardModel.pagination) {
			return false;
		}
		const config = options || {};
		const pagination = currentState.wizardModel.pagination;
		pagination.assistRef = cloneJsonSafe(snapshot.assistRef || null);
		pagination.assistPagerRef = cloneJsonSafe(snapshot.assistPagerRef || null);
		pagination.assistStrategy = snapshot.assistStrategy || null;
		pagination.preferredStrategy = snapshot.preferredStrategy || null;
		pagination.assistLocked = !!snapshot.assistLocked;
		pagination.noPagination = !!snapshot.noPagination;
		pagination.testConfirmed = !!snapshot.testConfirmed;
		pagination.lastPageNumber = config.resetLastPageNumber ? null : (snapshot.lastPageNumber == null ? null : snapshot.lastPageNumber);
		pagination.maxPageNumber = snapshot.maxPageNumber == null ? null : snapshot.maxPageNumber;
		selectedPaginationStrategy = normalizePaginationStrategy(pagination.preferredStrategy || pagination.assistStrategy || null);
		return true;
	}

	function clearPaginationAssistLocalState(keepPreferredStrategy) {
		if (!currentState || !currentState.wizardModel || !currentState.wizardModel.pagination) {
			return;
		}
		setPaginationSelectionArmed(false);
		const pagination = currentState.wizardModel.pagination;
		pagination.assistRef = null;
		pagination.assistStrategy = null;
		pagination.assistPagerRef = null;
		pagination.assistLocked = false;
		pagination.lastPageNumber = null;
		pagination.maxPageNumber = null;
		pagination.noPagination = false;
		pagination.testConfirmed = false;
		if (!keepPreferredStrategy) {
			pagination.preferredStrategy = null;
		}
	}

	function resolveEffectivePaginationStrategy(testContext) {
		const pagination = currentState && currentState.wizardModel ? (currentState.wizardModel.pagination || {}) : {};
		const lastPayload = testContext && testContext.lastTestPayload ? testContext.lastTestPayload : {};
		const ordered = [
			pagination.assistStrategy || null,
			pagination.preferredStrategy || null,
			selectedPaginationStrategy || null,
			lastPayload.strategy || null,
			lastPayload && lastPayload.detection ? (lastPayload.detection.strategy || null) : null
		];
		for (let i = 0; i < ordered.length; i += 1) {
			const normalized = normalizePaginationStrategy(ordered[i]);
			if (normalized) {
				return normalized;
			}
		}
		return null;
	}

	function isNonRewindPaginationStrategy(strategy) {
		return strategy === "clickMore";
	}

	function getPaginationStrategyLabel(strategy) {
		if (strategy === "nextLink") {
			return "Next Link";
		}
		if (strategy === "clickMore") {
			return "Click More";
		}
		if (strategy === "numbered") {
			return "Numbered";
		}
		return "Unknown";
	}

	function getPreviewCountText(cardsFound) {
		const total = Number(cardsFound || 0);
		if (total <= 0) {
			return "Showing 0 records";
		}
		if (total > PREVIEW_LIMIT) {
			return "Showing " + PREVIEW_LIMIT + " of " + total + " records";
		}
		return "Showing " + total + " records";
	}

	function getLimitedPreviewCountText(totalCount, visibleCount) {
		const total = Number(totalCount || 0);
		const visible = Math.max(0, Math.floor(Number(visibleCount || 0)));
		if (total <= 0 || visible <= 0) {
			return "Showing 0 records";
		}
		if (visible < total) {
			return "Showing " + visible + " of " + total + " records";
		}
		return "Showing " + total + " records";
	}

	function normalizeFieldDraftName(value) {
		return String(value || "")
			.replace(/\s+/g, " ")
			.trim();
	}

	function clearManualAddFieldPromptState() {
		manualAddFieldPromptOpen = false;
		manualAddFieldDraftName = "";
		manualAddFieldPromptError = "";
	}

	function focusManualAddFieldInput() {
		setTimeout(function() {
			const input = byId("addFieldNameInput");
			if (!input || input.offsetParent === null) {
				return;
			}
			try {
				input.focus();
				const len = input.value ? input.value.length : 0;
				input.setSelectionRange(len, len);
			} catch (e) {
				// ignore focus failures
			}
		}, 0);
	}

	function resolveUniqueManualFieldName(rawName, fields) {
		const baseName = normalizeFieldDraftName(rawName);
		if (!baseName) {
			return "";
		}
		const usedNames = new Set(["name", "address"]);
		(fields || []).forEach(function(field) {
			const existingName = normalizeFieldDraftName(field && field.name ? field.name : "");
			if (existingName) {
				usedNames.add(existingName.toLowerCase());
			}
		});
		if (!usedNames.has(baseName.toLowerCase())) {
			return baseName;
		}
		let suffix = 2;
		while (suffix < 1000) {
			const candidate = baseName + " " + suffix;
			if (!usedNames.has(candidate.toLowerCase())) {
				return candidate;
			}
			suffix += 1;
		}
		return baseName + " " + Date.now();
	}

	function openManualAddFieldPrompt() {
		const model = currentState && currentState.wizardModel ? currentState.wizardModel : null;
		const cardsFound = model && Number.isFinite(model.cardsFound) ? model.cardsFound : 0;
		if (cardsFound <= 0) {
			return;
		}
		manualAddFieldPromptOpen = true;
		manualAddFieldPromptError = "";
		renderDataSetup();
		focusManualAddFieldInput();
	}

	function closeManualAddFieldPrompt() {
		clearManualAddFieldPromptState();
		renderDataSetup();
	}

	async function confirmManualAddFieldPrompt() {
		const model = currentState && currentState.wizardModel ? currentState.wizardModel : defaultWizardModel();
		const cardsFound = Number.isFinite(model.cardsFound) ? model.cardsFound : 0;
		if (cardsFound <= 0) {
			manualAddFieldPromptOpen = false;
			manualAddFieldPromptError = "";
			renderDataSetup();
			throw new Error("Select one location card first.");
		}
		const requestedName = normalizeFieldDraftName(manualAddFieldDraftName);
		if (!requestedName) {
			manualAddFieldPromptOpen = true;
			manualAddFieldPromptError = "Please enter a column name first.";
			renderDataSetup();
			focusManualAddFieldInput();
			return;
		}
		const uniqueName = resolveUniqueManualFieldName(requestedName, model.fields || []);
		manualAddFieldDraftName = uniqueName;
		manualAddFieldPromptError = "";
		manualAddFieldPromptOpen = false;
		renderDataSetup();
		await startSelectionMode("field", {
			fieldDraftName: uniqueName
		});
		manualAddFieldDraftName = "";
	}

	function getScrapeProgressMaxPages() {
		const pagination = currentState && currentState.wizardModel ? (currentState.wizardModel.pagination || {}) : {};
		if (pagination.noPagination) {
			return 1;
		}
		const detectedMax = Number(pagination.maxPageNumber);
		if (Number.isFinite(detectedMax) && detectedMax > 0) {
			return detectedMax;
		}
		return MANUAL_RUN_MAX_PAGES;
	}

	function stepAfter(stepId) {
		const index = STEP_ORDER.indexOf(stepId);
		if (index < 0 || index + 1 >= STEP_ORDER.length) {
			return null;
		}
		return STEP_ORDER[index + 1];
	}

	function setStepStatus(stepId, status) {
		if (!currentState) {
			return;
		}
		currentState.wizardSteps[stepId] = status;
		renderStepStatus();
	}

	function renderStepStatus() {
		const steps = currentState && currentState.wizardSteps ? currentState.wizardSteps : DEFAULT_STEPS;
		const model = currentState && currentState.wizardModel ? currentState.wizardModel : defaultWizardModel();
		const pagination = model && model.pagination ? model.pagination : {};
		const paginationLifecycleHold = isManualPaginationLifecycleActive() && !pagination.needsCardRepick;
		const dataSetupDone = steps.dataSetup === "done" || (
			(steps.dataSetup === "not_started" || paginationLifecycleHold) &&
			!pagination.needsCardRepick &&
			hasManualCardSeed(model)
		);
		const paginationDone = !paginationLifecycleHold && (
			steps.paginationScroll === "done" || (
				(steps.paginationScroll === "not_started" || steps.paginationScroll === "in_progress") &&
				!pagination.needsCardRepick &&
				(pagination.noPagination || pagination.testConfirmed === true)
			)
		);
		const scrapeDone = steps.scrape === "done";

		STEP_ORDER.forEach(function(stepId) {
			const stepEl = document.querySelector(".step[data-step='" + stepId + "']");
			const rawStatus = steps[stepId] || "not_started";
			const labelEl = byId("state-" + stepId);
			let label = STEP_LABELS[rawStatus] || STEP_LABELS.not_started;

			if (stepEl) {
				stepEl.classList.remove("done", "in-progress", "step-muted", "seed-done");
			}

			if (selectedMode !== MODE_MANUAL) {
				if (stepEl) {
					stepEl.classList.add("step-muted");
					stepEl.classList.remove("open");
				}
			} else if (!dataSetupDone) {
				if (stepId === "dataSetup") {
					if (stepEl) {
						stepEl.classList.add("in-progress", "open");
					}
					label = STEP_LABELS.in_progress;
				} else {
					if (stepEl) {
						stepEl.classList.add("step-muted");
						stepEl.classList.remove("open");
					}
				}
			} else if (!paginationDone) {
				if (stepId === "dataSetup") {
					if (stepEl) {
						stepEl.classList.add("done");
					}
					label = STEP_LABELS.done;
				} else if (stepId === "paginationScroll") {
					if (stepEl) {
						stepEl.classList.add("in-progress", "open");
					}
					label = STEP_LABELS.in_progress;
				} else {
					if (stepEl) {
						stepEl.classList.add("step-muted");
						stepEl.classList.remove("open");
					}
				}
			} else {
				if (stepId === "dataSetup" || stepId === "paginationScroll") {
					if (stepEl) {
						stepEl.classList.add("done");
					}
					label = STEP_LABELS.done;
				} else {
					if (scrapeDone) {
						if (stepEl) {
							stepEl.classList.add("done");
						}
						label = STEP_LABELS.done;
					} else {
						if (stepEl) {
							stepEl.classList.add("in-progress");
						}
						label = STEP_LABELS.in_progress;
					}
					if (rawStatus === "in_progress" && stepEl) {
						stepEl.classList.add("in-progress");
					}
				}
			}

			if (labelEl) {
				labelEl.textContent = label;
			}
		});

		if (selectedMode === MODE_MANUAL) {
			const hasOpenUnlockedStep = STEP_ORDER.some(function(stepId) {
				const stepEl = document.querySelector(".step[data-step='" + stepId + "']");
				return !!(stepEl && stepEl.classList.contains("open") && !stepEl.classList.contains("step-muted"));
			});
			if (!hasOpenUnlockedStep) {
				let fallbackOpenStep = "dataSetup";
				if (dataSetupDone && (!paginationDone || paginationLifecycleHold)) {
					fallbackOpenStep = "paginationScroll";
				} else if (paginationDone && !scrapeDone) {
					fallbackOpenStep = "scrape";
				} else if (scrapeDone) {
					fallbackOpenStep = "scrape";
				}
				const fallbackStepEl = document.querySelector(".step[data-step='" + fallbackOpenStep + "']");
				if (fallbackStepEl && !fallbackStepEl.classList.contains("step-muted")) {
					fallbackStepEl.classList.add("open");
				}
			}
		}
	}

	function hasManualProgress() {
		if (!currentState) {
			return false;
		}
		const steps = currentState.wizardSteps || {};
		const model = currentState.wizardModel || {};
		const pagination = model.pagination || {};
		const hasStepProgress = STEP_ORDER.some(function(stepId) {
			return (steps[stepId] || "not_started") !== "not_started";
		});
		const cardsFound = Number(model.cardsFound || 0);
		const fieldCount = Array.isArray(model.fields) ? model.fields.length : 0;
		const sampleCount = Array.isArray(model.sampleRows) ? model.sampleRows.length : 0;
		const hasPaginationSelection = !!(
			pagination.preferredStrategy ||
			pagination.assistStrategy ||
			pagination.assistRef ||
			pagination.noPagination ||
			pagination.testConfirmed
		);
		return hasStepProgress || cardsFound > 0 || fieldCount > 0 || sampleCount > 0 || hasPaginationSelection;
	}

	function normalizeMode(mode) {
		if (mode === MODE_MANUAL || mode === MODE_STATE_LINKS || mode === MODE_DROP_LINKS) {
			return mode;
		}
		return null;
	}

	function getModeTitle(mode) {
		return MODE_LABELS[mode] || "Mode";
	}

	function getRunnerHintForMode(mode) {
		if (mode === MODE_STATE_LINKS) {
			return "This mode follows state, city, or location links automatically and collects rows from each destination page.";
		}
		if (mode === MODE_DROP_LINKS) {
			return "This mode works through dropdown filters for you, then runs the same clean extraction flow on the results.";
		}
		return "";
	}

	function syncSelectedModeFromState() {
		const fromState = normalizeMode(currentState && currentState.activeMode ? currentState.activeMode : null);
		if (fromState) {
			selectedMode = fromState;
			return;
		}
		if (!normalizeMode(selectedMode)) {
			selectedMode = MODE_MANUAL;
		}
	}

	function renderModeSelector() {
		document.querySelectorAll(".mode-chip").forEach(function(chip) {
			chip.classList.toggle("active", chip.dataset.mode === selectedMode);
			chip.setAttribute("aria-pressed", chip.dataset.mode === selectedMode ? "true" : "false");
		});
	}

	function renderHomeCards() {
		document.querySelectorAll(".home-mode-card").forEach(function(card) {
			const mode = card.dataset.homeMode || "";
			card.classList.toggle("is-selected", mode === selectedMode);
		});
	}

	function getStateLinksSetupMode() {
		return normalizeStateLinksSetupMode(currentState && currentState.stateLinksSetupMode);
	}

	function getStateLinksSetupModeFromUi() {
		const activeTab = document.querySelector(".state-links-setup-tab.active") ||
			document.querySelector('.state-links-setup-tab[aria-selected="true"]');
		if (activeTab && activeTab.dataset && activeTab.dataset.stateLinksSetupMode) {
			return normalizeStateLinksSetupMode(activeTab.dataset.stateLinksSetupMode);
		}
		return getStateLinksSetupMode();
	}

	function isStateLinksFocusedDetailView() {
		return sidebarViewMode === VIEW_MODE_DETAIL && selectedMode === MODE_STATE_LINKS;
	}

	function getHomeTargetHostname() {
		const rawUrl = currentState && currentState.url
			? String(currentState.url).trim()
			: String(activeTabUrlHint || "").trim();
		if (!rawUrl) {
			return "No active website";
		}
		try {
			const parsed = new URL(rawUrl);
			if (parsed.hostname) {
				return parsed.hostname;
			}
		} catch (e) {
			// continue with fallback parsing
		}
		const fallbackHost = rawUrl
			.replace(/^[a-z]+:\/\//i, "")
			.split(/[/?#]/)[0]
			.trim();
		return fallbackHost || "No active website";
	}

	function renderHomeTarget() {
		const hostEl = byId("homeTargetHost");
		if (!hostEl) {
			return;
		}
		const hostname = getHomeTargetHostname();
		hostEl.textContent = hostname;
		hostEl.title = hostname;
	}

	function renderModeLoading() {
		const card = byId("modeLoadingState");
		if (card) {
			card.classList.add("hidden");
		}
	}

	function beginModeSwitchLoading(text) {
		void text;
	}

	function endModeSwitchLoading() {
		renderModeLoading();
	}

	function renderUpdateNotice() {
		// Update notice permanently removed — the card no longer exists in the HTML.
	}

	function setCardSelectionArmed(isArmed) {
		isCardSelectionArmed = !!isArmed;
		const selectCardBtn = byId("selectCardBtn");
		if (!selectCardBtn) {
			return;
		}
		selectCardBtn.classList.toggle("is-armed", isCardSelectionArmed);
		if (isCardSelectionArmed) {
			selectCardBtn.textContent = "Selecting on page...";
		} else {
			const isGen = currentState && currentState.wizardModel && currentState.wizardModel.manualMode === "general";
			selectCardBtn.textContent = isGen ? "Select element" : "Select location card";
		}
	}

	function setPaginationSelectionArmed(isArmed) {
		isPaginationSelectionArmed = !!isArmed;
		const selectPaginationBtn = byId("selectPaginationBtn");
		if (!selectPaginationBtn) {
			return;
		}
		selectPaginationBtn.classList.toggle("is-armed", isPaginationSelectionArmed);
		selectPaginationBtn.textContent = isPaginationSelectionArmed ? "Selecting on page..." : "Select from page";
	}

	function setStateLinksSelectionArmed(isArmed) {
		isStateLinksSelectionArmed = !!isArmed;
		const selectBtn = byId("stateLinksSelectBtn");
		if (!selectBtn || selectedMode !== MODE_STATE_LINKS) {
			return;
		}
		if (isStateLinksSelectionArmed) {
			selectBtn.classList.add("is-armed");
			selectBtn.classList.remove("is-running");
			selectBtn.textContent = "Selecting links...";
			return;
		}
		selectBtn.classList.remove("is-armed");
		selectBtn.textContent = "Select Link";
	}

	function setDropdownSelectionArmed(isArmed) {
		isDropdownSelectionArmed = !!isArmed;
		const selectBtn = byId("stateLinksSelectBtn");
		if (!selectBtn || selectedMode !== MODE_DROP_LINKS) {
			return;
		}
		if (isDropdownSelectionArmed) {
			selectBtn.classList.add("is-armed");
			selectBtn.classList.remove("is-running");
			selectBtn.textContent = "Selecting dropdowns...";
			return;
		}
		selectBtn.classList.remove("is-armed");
		// Dropdown mode: idle label is "Select Dropdown", not "Select Link"
		selectBtn.textContent = "Select Dropdown";
	}

	function setManualDecisionArmedAction(action) {
		const normalized = String(action || "");
		if (normalized === MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_PICK_NEXT_LEVEL ||
			normalized === MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_LOCATION_VISIBLE) {
			manualDecisionArmedAction = normalized;
			return;
		}
		manualDecisionArmedAction = null;
	}

	function renderModeGuides() {
		const showDetail = sidebarViewMode === VIEW_MODE_DETAIL;
		const stateGuide = byId("stateLinksGuide");
		const dropdownGuide = byId("dropdownGuide");
		if (stateGuide) {
			stateGuide.classList.toggle("hidden", !(showDetail && (selectedMode === MODE_STATE_LINKS || selectedMode === MODE_DROP_LINKS)));
		}
		if (dropdownGuide) {
			dropdownGuide.classList.add("hidden");
		}
	}

	function renderStateLinksFocusedChrome() {
		const setupTabs = byId("stateLinksSetupTabs");
		const autoTab = byId("stateLinksTabAutomatic");
		const manualTab = byId("stateLinksTabManual");
		const isFocused = isStateLinksFocusedDetailView();
		const setupMode = getStateLinksSetupMode();
		if (setupTabs) {
			setupTabs.classList.toggle("hidden", !isFocused);
		}

		if (autoTab) {
			const isActive = isFocused && setupMode === STATE_LINKS_SETUP_AUTOMATIC;
			autoTab.classList.toggle("active", isActive);
			autoTab.setAttribute("aria-selected", isActive ? "true" : "false");
		}
		if (manualTab) {
			const isActive = isFocused && setupMode === STATE_LINKS_SETUP_MANUAL;
			manualTab.classList.toggle("active", isActive);
			manualTab.setAttribute("aria-selected", isActive ? "true" : "false");
		}
	}

	function toSafeNonNegativeInt(value) {
		const numeric = Number(value);
		if (!Number.isFinite(numeric)) {
			return null;
		}
		return Math.max(0, Math.floor(numeric));
	}

	function collectStateLinksStatusLines(status) {
		return [
			status && status.mainLine ? status.mainLine : "",
			status && status.subLine ? status.subLine : "",
			status && status.liveDetail ? status.liveDetail : ""
		].filter(function(line) {
			return !!String(line || "").trim();
		});
	}

	function extractCountFromLines(lines, patterns) {
		for (let pIndex = 0; pIndex < patterns.length; pIndex += 1) {
			const pattern = patterns[pIndex];
			for (let i = 0; i < lines.length; i += 1) {
				const line = String(lines[i] || "");
				const match = line.match(pattern);
				if (!match || typeof match[1] === "undefined") {
					continue;
				}
				const parsed = toSafeNonNegativeInt(match[1]);
				if (parsed != null) {
					return parsed;
				}
			}
		}
		return 0;
	}

	function deriveStateLinksIdentifiedCount(status) {
		const explicitCount = toSafeNonNegativeInt(status && status.linksIdentified);
		if (explicitCount != null) {
			return explicitCount;
		}
		const lines = collectStateLinksStatusLines(status);
		return extractCountFromLines(lines, [
			/found\s+(\d+)\s+top[-\s]?level\s+links?/i,
			/\bstate\s+\d+\s*\/\s*(\d+)\b/i,
			/\b(\d+)\s+top[-\s]?level\s+links?/i
		]);
	}

	function deriveStateLinksLocationsCount(status) {
		const explicitCount = toSafeNonNegativeInt(status && status.locationsCollected);
		if (explicitCount != null) {
			return explicitCount;
		}
		const lines = collectStateLinksStatusLines(status);
		return extractCountFromLines(lines, [
			/locations?\s*(?:so\s*far|collected)?\s*[:=]\s*(\d+)/i,
			/\b(\d+)\s+locations?\b/i
		]);
	}

	function stripLocationsSoFarFragment(text) {
		const raw = String(text || "").trim();
		if (!raw) {
			return "";
		}
		const cleaned = raw
			.replace(/\s*\|\s*Locations\s+so\s+far\s*:\s*\d+\s*/gi, " ")
			.replace(/Locations\s+so\s+far\s*:\s*\d+\s*/gi, " ")
			.replace(/\s*\|\s*\|\s*/g, " | ")
			.replace(/\s{2,}/g, " ")
			.replace(/^\s*\|\s*/, "")
			.replace(/\s*\|\s*$/, "")
			.trim();
		return cleaned;
	}

	function deriveStateLinksManualNextLevel(manualSetup) {
		if (!manualSetup || typeof manualSetup !== "object") {
			return 2;
		}
		const stageLabel = String(manualSetup.stageLabel || "");
		const stageMatch = stageLabel.match(/level\s+(\d+)\s+link\s+check/i);
		if (stageMatch && Number.isFinite(Number(stageMatch[1]))) {
			return Math.max(2, Math.floor(Number(stageMatch[1])));
		}
		const explicit = toSafeNonNegativeInt(manualSetup.nextLevel);
		if (explicit != null && explicit >= 2) {
			return explicit;
		}
		return 2;
	}

	function deriveStateLinksManualCurrentLevel(manualSetup) {
		if (!manualSetup || typeof manualSetup !== "object") {
			return 1;
		}
		const explicit = toSafeNonNegativeInt(manualSetup.currentLevel);
		if (explicit != null && explicit >= 1) {
			return explicit;
		}
		const stageLabel = String(manualSetup.stageLabel || "");
		const stageMatch = stageLabel.match(/level\s+(\d+)/i);
		if (stageMatch && Number.isFinite(Number(stageMatch[1]))) {
			return Math.max(1, Math.floor(Number(stageMatch[1])));
		}
		return Math.max(1, deriveStateLinksManualNextLevel(manualSetup) - 1);
	}

	function deriveStateLinksManualRunStep(manualSetup) {
		if (!manualSetup || typeof manualSetup !== "object") {
			return 3;
		}
		const explicit = toSafeNonNegativeInt(manualSetup.runStep);
		if (explicit != null && explicit >= 3) {
			return explicit;
		}
		const currentLevel = deriveStateLinksManualCurrentLevel(manualSetup);
		return Math.max(3, currentLevel + 2);
	}

	function deriveStateLinksManualFlowStep(manualSetup) {
		if (!manualSetup || typeof manualSetup !== "object") {
			return 1;
		}
		const explicit = toSafeNonNegativeInt(manualSetup.flowStep);
		if (explicit != null && explicit >= 1) {
			return explicit;
		}
		const phase = String(manualSetup.phase || "");
		const currentLevel = deriveStateLinksManualCurrentLevel(manualSetup);
		if (phase === "pickLevel1") {
			return 1;
		}
		if (phase === "pickDeeper" || phase === "pickLocationCard") {
			return Math.max(2, currentLevel + 1);
		}
		if (phase === "previewReady" || phase === "scraping") {
			return deriveStateLinksManualRunStep(manualSetup);
		}
		return 1;
	}

	function renderStateLinksFlowSteps(container, steps) {
		if (!container) {
			return;
		}
		container.innerHTML = "";
		const safeSteps = Array.isArray(steps) ? steps : [];
		if (!safeSteps.length) {
			container.classList.add("hidden");
			return;
		}
		safeSteps.forEach(function(step) {
			const row = document.createElement("div");
			row.className = "state-links-flow-step";
			const state = String(step && step.state ? step.state : "locked");
			if (state === "done") {
				row.classList.add("is-done");
			} else if (state === "current") {
				row.classList.add("is-current");
			} else {
				row.classList.add("is-locked");
			}

			const indexChip = document.createElement("span");
			indexChip.className = "state-links-flow-step-index";
			indexChip.textContent = String(step && step.index != null ? step.index : "");

			const title = document.createElement("span");
			title.className = "state-links-flow-step-title";
			title.textContent = String(step && step.title ? step.title : "");

			row.appendChild(indexChip);
			row.appendChild(title);
			container.appendChild(row);
		});
		container.classList.remove("hidden");
	}

	function normalizeFlowStepState(value) {
		const raw = String(value || "").toLowerCase();
		if (raw === "done" || raw === "current" || raw === "locked") {
			return raw;
		}
		return "locked";
	}

	function deriveDropdownFallbackFlowSteps(dropdownSetup, isRunningCurrent, isCancelingCurrent, instructionText) {
		const setup = dropdownSetup && typeof dropdownSetup === "object" ? dropdownSetup : {};
		const phase = String(setup.phase || "");
		const dropdownCount = Math.max(0, Number(setup.dropdownCount) || 0);
		const needsSubmitButton = setup.needsSubmitButton === true ? true : (setup.needsSubmitButton === false ? false : null);
		const hasPagination = setup.hasPagination === true ? true : (setup.hasPagination === false ? false : null);
		const phaseOrder = [
			"pickDropdown",
			"confirmAddDropdown",
			"confirmSubmitNeed",
			"pickSubmitButton",
			"previewCheck",
			"pickLocationCard",
			"paginationCheck",
			"pickPagination",
			"scraping",
			"completed"
		];
		const phaseIndex = phaseOrder.indexOf(phase);
		const reached = function(targetPhase) {
			const targetIndex = phaseOrder.indexOf(targetPhase);
			if (targetIndex < 0 || phaseIndex < 0) {
				return false;
			}
			return phaseIndex >= targetIndex;
		};
		const steps = [];
		const hasSetupSignal = dropdownCount > 0 || !!phase || isRunningCurrent || isCancelingCurrent || !!instructionText;
		if (!hasSetupSignal) {
			return [
				{ index: 1, title: "Select Dropdown 1", state: "current" },
				{ index: 2, title: "Run & Scrape", state: "locked" }
			];
		}

		const activePickIndex = Math.max(1, dropdownCount + (phase === "pickDropdown" ? 1 : 0));
		for (let index = 1; index <= activePickIndex; index += 1) {
			let stateValue = "locked";
			if (phase === "pickDropdown") {
				if (index < activePickIndex) {
					stateValue = "done";
				} else if (index === activePickIndex) {
					stateValue = "current";
				}
			} else if (index <= dropdownCount) {
				stateValue = "done";
			}
			steps.push({
				index: steps.length + 1,
				title: "Select Dropdown " + index,
				state: stateValue
			});
		}

		const isSetupDecisionPhase = phase === "confirmAddDropdown" || phase === "confirmSubmitNeed";
		steps.push({
			index: steps.length + 1,
			title: "Confirm Dropdown Setup",
			state: isSetupDecisionPhase ? "current" : (reached("pickSubmitButton") || reached("previewCheck") ? "done" : "locked")
		});

		const shouldShowPickSubmitStep = needsSubmitButton === true || phase === "pickSubmitButton" || reached("previewCheck");
		if (shouldShowPickSubmitStep) {
			steps.push({
				index: steps.length + 1,
				title: "Select GO/Search Button",
				state: phase === "pickSubmitButton" ? "current" : (reached("previewCheck") ? "done" : "locked")
			});
		}

		steps.push({
			index: steps.length + 1,
			title: "Preview Check",
			state: phase === "previewCheck" ? "current" : (reached("pickLocationCard") ? "done" : "locked")
		});
		steps.push({
			index: steps.length + 1,
			title: "Select Location Card",
			state: phase === "pickLocationCard" ? "current" : (reached("paginationCheck") ? "done" : "locked")
		});
		steps.push({
			index: steps.length + 1,
			title: "Confirm Pagination",
			state: phase === "paginationCheck" ? "current" : (reached("scraping") || reached("completed") ? "done" : "locked")
		});

		const shouldShowPickPaginationStep = hasPagination === true || phase === "pickPagination" || reached("scraping");
		if (shouldShowPickPaginationStep) {
			steps.push({
				index: steps.length + 1,
				title: "Select Pagination Controls",
				state: phase === "pickPagination" ? "current" : (reached("scraping") || reached("completed") ? "done" : "locked")
			});
		}

		steps.push({
			index: steps.length + 1,
			title: "Run & Scrape",
			state: phase === "completed" ? "done" : ((phase === "scraping" || isRunningCurrent || isCancelingCurrent) ? "current" : "locked")
		});

		if (!steps.some(function(step) { return step.state === "current"; })) {
			const firstLocked = steps.findIndex(function(step) {
				return step.state === "locked";
			});
			if (firstLocked >= 0) {
				steps[firstLocked].state = "current";
			} else if (steps.length) {
				steps[steps.length - 1].state = "current";
			}
		}
		return steps;
	}

	function deriveDropdownFlowSteps(dropdownSetup, isRunningCurrent, isCancelingCurrent, instructionText) {
		const setup = dropdownSetup && typeof dropdownSetup === "object" ? dropdownSetup : null;
		if (setup && Array.isArray(setup.steps) && setup.steps.length) {
			const normalized = setup.steps.map(function(step, index) {
				const stepObj = step && typeof step === "object" ? step : {};
				return {
					index: Number.isFinite(Number(stepObj.index)) ? Math.max(1, Math.floor(Number(stepObj.index))) : (index + 1),
					title: String(stepObj.title || ""),
					state: normalizeFlowStepState(stepObj.state)
				};
			});
			if (!normalized.some(function(step) { return step.state === "current"; }) && normalized.length) {
				const firstLocked = normalized.findIndex(function(step) {
					return step.state === "locked";
				});
				if (firstLocked >= 0) {
					normalized[firstLocked].state = "current";
				}
			}
			return normalized;
		}
		return deriveDropdownFallbackFlowSteps(dropdownSetup, isRunningCurrent, isCancelingCurrent, instructionText);
	}

	function renderStateLinksWorkflow() {
		const workflowGuide = byId("stateLinksGuide");
		const sourceLabel = byId("stateLinksSourceLabel");
		const sourceCopy = document.querySelector(".state-links-source-copy");
		const selectBtn = byId("stateLinksSelectBtn");
		const stepOneSection = byId("stateLinksStepOneSection");
		const stepOneTitleEl = byId("stateLinksStepOneTitle");
		const stepTwoTitleEl = byId("stateLinksStepTwoTitle");
		const flowStepsEl = byId("stateLinksFlowSteps");
		const statusCard = document.querySelector(".state-links-status-card");
		const statusEyebrow = byId("stateLinksStatusEyebrow");
		const stageText = byId("stateLinksStageText");
		const manualDecisionBlock = byId("stateLinksManualDecisionBlock");
		const manualDecisionQuestion = byId("stateLinksManualDecisionQuestion");
		const manualNextLevelBtn = byId("stateLinksManualNextLevelBtn");
		const manualLocationVisibleBtn = byId("stateLinksManualLocationVisibleBtn");
		const dropdownInlinePromptBlock = byId("dropdownInlinePromptBlock");
		const dropdownInlinePromptEyebrow = byId("dropdownInlinePromptEyebrow");
		const dropdownInlinePromptTitle = byId("dropdownInlinePromptTitle");
		const dropdownInlinePromptMessage = byId("dropdownInlinePromptMessage");
		const dropdownInlinePromptCancelBtn = byId("dropdownInlinePromptCancelBtn");
		const dropdownInlinePromptOkBtn = byId("dropdownInlinePromptOkBtn");
		const metricLabelPrimary = byId("stateLinksMetricLabelPrimary");
		const metricLabelSecondary = byId("stateLinksMetricLabelSecondary");
		const linksCountEl = byId("stateLinksLinksCount");
		const progressFill = byId("stateLinksProgressFill");
		const locationsCountEl = byId("stateLinksLocationsCount");
		const statusMain = byId("stateLinksStatusMain");
		const statusSub = byId("stateLinksStatusSub");
		const statusLive = byId("stateLinksStatusLive");
		const manualPreviewBox = byId("stateLinksManualPreview");
		const previewCountLabel = byId("stateLinksPreviewCountLabel");
		const addFieldBtn = byId("stateLinksAddFieldBtn");
		const previewResetBtn = byId("stateLinksPreviewTryAgainBtn");
		const previewDoneBtn = byId("stateLinksPreviewDoneBtn");
		const pauseResumeBtn = byId("stateLinksPauseResumeBtn");
		const cancelBtn = byId("stateLinksCancelBtn");
		const statusActions = statusCard ? statusCard.querySelector(".state-links-status-actions") : null;
		const downloadActions = byId("stateLinksDownloadActions");
		const downloadCsvBtn = byId("stateLinksDownloadCsvBtn");
		const downloadXlsxBtn = byId("stateLinksDownloadXlsxBtn");
		if (!sourceCopy || !selectBtn || !statusCard || !statusEyebrow || !stageText || !manualDecisionBlock ||
			!manualDecisionQuestion || !manualNextLevelBtn || !manualLocationVisibleBtn || !linksCountEl ||
			!progressFill || !locationsCountEl || !statusMain || !statusSub || !statusLive || !manualPreviewBox ||
			!previewCountLabel || !addFieldBtn || !previewResetBtn || !previewDoneBtn || !pauseResumeBtn ||
			!cancelBtn || !statusActions || !downloadActions || !downloadCsvBtn || !downloadXlsxBtn ||
			!dropdownInlinePromptBlock || !dropdownInlinePromptEyebrow || !dropdownInlinePromptTitle ||
			!dropdownInlinePromptMessage || !dropdownInlinePromptCancelBtn || !dropdownInlinePromptOkBtn) {
			return;
		}

		const isWorkflowMode = selectedMode === MODE_STATE_LINKS || selectedMode === MODE_DROP_LINKS;
		if (workflowGuide) {
			workflowGuide.classList.toggle("hidden", !(sidebarViewMode === VIEW_MODE_DETAIL && isWorkflowMode));
		}
		if (!isWorkflowMode) {
			return;
		}

		const isDropdownMode = selectedMode === MODE_DROP_LINKS;
		const state = currentState || {};
		const isRunningCurrent = state.modeRunStatus === "running" && state.activeMode === selectedMode;
		const isCancelingCurrent = state.modeRunStatus === "canceling" && state.activeMode === selectedMode;
		const hasError = state.modeRunStatus === "error" && state.activeMode === selectedMode && !!state.modeLastError;
		const setupMode = getStateLinksSetupMode();
		const modeSessionUi = getModeSessionUi();
		const sessionStatus = modeSessionUi && modeSessionUi.status ? modeSessionUi.status : {};
		const sessionControls = modeSessionUi && modeSessionUi.controls ? modeSessionUi.controls : {};
		const manualSetup = modeSessionUi && modeSessionUi.manualSetup ? modeSessionUi.manualSetup : null;
		const dropdownSetup = modeSessionUi && modeSessionUi.dropdownSetup ? modeSessionUi.dropdownSetup : null;
		const instructionText = modeSessionUi && modeSessionUi.instructionText
			? String(modeSessionUi.instructionText || "").trim()
			: "";
		const pendingPrompt = currentState && currentState.modePrompt ? currentState.modePrompt : null;
		const showInlineDropdownPrompt = isDropdownMode && !!(pendingPrompt && pendingPrompt.status === "pending");
		const manualPhase = manualSetup && manualSetup.phase ? String(manualSetup.phase) : "";
		const dropdownPhase = dropdownSetup && dropdownSetup.phase ? String(dropdownSetup.phase) : "";
		const dropdownCount = dropdownSetup ? Math.max(0, Number(dropdownSetup.dropdownCount) || 0) : 0;
		const isManualPickPhase = setupMode === STATE_LINKS_SETUP_MANUAL &&
			(manualPhase === "pickLevel1" || manualPhase === "pickDeeper" || manualPhase === "pickLocationCard");
		let hasPendingRequest = modeControlRequestInFlight(modeSessionUi);
		if (modeSessionUi && modeSessionUi.controlAck && modeSessionUi.controlAck.requestId === pendingModeControlRequestId) {
			clearPendingModeControl();
			hasPendingRequest = false;
		}

		if (sourceLabel) {
			sourceLabel.textContent = isDropdownMode ? "Setup Action" : "Source Identifier";
		}
		sourceCopy.textContent = isDropdownMode
			? "Manual dropdown setup: select filters, confirm visibility, then run scrape."
			: (setupMode === STATE_LINKS_SETUP_MANUAL
				? "Manual setup: steps unlock as you progress through level links and sample location card selection."
				: "Identify the parent container holding the geographic state directory links.");
		const stageLabel = setupMode === STATE_LINKS_SETUP_MANUAL && manualSetup && manualSetup.stageLabel
			? String(manualSetup.stageLabel)
			: "";
		stageText.textContent = isDropdownMode ? "" : stageLabel;
		stageText.classList.toggle("hidden", isDropdownMode || !stageLabel);
		const showManualDepthDecision = !isDropdownMode && setupMode === STATE_LINKS_SETUP_MANUAL &&
			manualSetup &&
			manualSetup.phase === "pickDeeper";
		manualDecisionBlock.classList.toggle("hidden", !showManualDepthDecision);
		if (showManualDepthDecision) {
			const nextLevel = deriveStateLinksManualNextLevel(manualSetup);
			manualDecisionQuestion.textContent = "Are level " + nextLevel + " links visible, or are location cards visible now?";
		}

		dropdownInlinePromptBlock.classList.toggle("hidden", !showInlineDropdownPrompt);
		if (showInlineDropdownPrompt) {
			dropdownInlinePromptEyebrow.textContent = pendingPrompt.eyebrow || "Dropdown mode";
			dropdownInlinePromptTitle.textContent = pendingPrompt.title || "Please confirm";
			dropdownInlinePromptMessage.textContent = pendingPrompt.message || "";
			dropdownInlinePromptCancelBtn.textContent = pendingPrompt.cancelText || "Cancel";
			dropdownInlinePromptOkBtn.textContent = pendingPrompt.okText || "Continue";
			dropdownInlinePromptCancelBtn.disabled = modePromptActionInFlight;
			dropdownInlinePromptOkBtn.disabled = modePromptActionInFlight;
		}

		statusCard.classList.toggle("is-manual-setup", isManualPickPhase);

		let badgeText = String(sessionStatus.badge || "").trim();
		if (!badgeText) {
			if (isCancelingCurrent) {
				badgeText = "Stopping";
			} else if (isRunningCurrent) {
				badgeText = "Running";
			} else if (hasError) {
				badgeText = "Needs attention";
			} else {
				badgeText = "Ready";
			}
		}
		const badgeSlug = badgeText.toLowerCase();
		statusEyebrow.textContent = badgeText;
		statusCard.classList.remove("is-ready", "is-running", "is-paused", "is-warning", "is-completed", "is-danger");
		if (badgeSlug.indexOf("pause") >= 0) {
			statusCard.classList.add("is-paused");
		} else if (badgeSlug.indexOf("complete") >= 0) {
			statusCard.classList.add("is-completed");
		} else if (badgeSlug.indexOf("stop") >= 0) {
			statusCard.classList.add("is-warning");
		} else if (badgeSlug.indexOf("danger") >= 0 || badgeSlug.indexOf("error") >= 0 || badgeSlug.indexOf("attention") >= 0) {
			statusCard.classList.add("is-danger");
		} else if (badgeSlug.indexOf("run") >= 0) {
			statusCard.classList.add("is-running");
		} else {
			statusCard.classList.add("is-ready");
		}

		if (metricLabelPrimary) {
			metricLabelPrimary.textContent = isDropdownMode ? "Dropdowns selected" : "Links identified";
		}
		if (metricLabelSecondary) {
			metricLabelSecondary.textContent = "Locations collected";
		}

		const linksIdentifiedCount = isDropdownMode
			? dropdownCount
			: (setupMode === STATE_LINKS_SETUP_MANUAL && manualSetup && toSafeNonNegativeInt(manualSetup.linksIdentified) != null
				? toSafeNonNegativeInt(manualSetup.linksIdentified)
				: deriveStateLinksIdentifiedCount(sessionStatus));
		const locationsCollectedCount = deriveStateLinksLocationsCount(sessionStatus);
		const progressPct = Number.isFinite(Number(sessionStatus.progressPct))
			? Math.max(0, Math.min(100, Number(sessionStatus.progressPct)))
			: 0;
		linksCountEl.textContent = String(linksIdentifiedCount);
		locationsCountEl.textContent = String(locationsCollectedCount);
		progressFill.style.width = progressPct.toFixed(1) + "%";
		const hasInitialLinkSelected = isDropdownMode
			? (dropdownCount > 0 || (dropdownPhase && dropdownPhase !== "pickDropdown"))
			: (setupMode === STATE_LINKS_SETUP_MANUAL
				? !!(manualSetup && manualPhase && manualPhase !== "pickLevel1")
				: (
					linksIdentifiedCount > 0 ||
					locationsCollectedCount > 0 ||
					(isRunningCurrent && !instructionText && isStateLinksSelectionArmed) ||
					(isRunningCurrent &&
						!instructionText &&
						(progressPct > 0 ||
							/\b(opening|discover|crawl|scrap|running|state\s+\d+\/\d+)\b/i.test(String(sessionStatus.mainLine || ""))))
				));
		if (stepOneSection) {
			stepOneSection.classList.toggle("hidden", hasInitialLinkSelected);
		}
		if (hasInitialLinkSelected) {
			if (isDropdownMode) {
				isDropdownSelectionArmed = false;
			} else {
				isStateLinksSelectionArmed = false;
			}
		}

		const flowSteps = [];
		if (isDropdownMode) {
			const dropdownFlowSteps = deriveDropdownFlowSteps(dropdownSetup, isRunningCurrent, isCancelingCurrent, instructionText);
			dropdownFlowSteps.forEach(function(step) {
				flowSteps.push(step);
			});
			if (stepOneTitleEl) {
				const firstStep = flowSteps[0] || null;
				stepOneTitleEl.textContent = firstStep
					? (String(firstStep.index) + ". " + String(firstStep.title || "Select Dropdown 1"))
					: "1. Select Dropdown 1";
			}
			if (stepTwoTitleEl) {
				const headingStep = flowSteps.find(function(step) {
					return step.state === "current" && step.index >= 2;
				}) || flowSteps.find(function(step) {
					return step.index >= 2;
				}) || flowSteps[0] || null;
				if (headingStep) {
					stepTwoTitleEl.textContent = String(headingStep.index) + ". " + String(headingStep.title || "");
				}
			}
		} else if (setupMode === STATE_LINKS_SETUP_MANUAL) {
			const flowStep = deriveStateLinksManualFlowStep(manualSetup);
			const runStep = deriveStateLinksManualRunStep(manualSetup);
			const currentStep = Math.max(1, Math.min(runStep, flowStep));
			for (let index = 1; index <= runStep; index += 1) {
				let title = "";
				if (index === 1) {
					title = "Select Level 1 Links";
				} else if (index === runStep) {
					title = "Run & Scrape";
				} else if (index === 2) {
					title = "Select Inner Links / Location Card";
				} else {
					title = "Select Level " + index + " Links / Location Card";
				}
				const stateValue = index < currentStep ? "done" : (index === currentStep ? "current" : "locked");
				flowSteps.push({
					index: index,
					title: title,
					state: stateValue
				});
			}
			if (stepOneTitleEl) {
				stepOneTitleEl.textContent = "1. Select Level 1 Links";
			}
			if (stepTwoTitleEl) {
				const headingStepIndex = Math.max(2, Math.min(runStep, currentStep));
				const headingStep = flowSteps.find(function(step) {
					return step.index === headingStepIndex;
				}) || flowSteps[Math.min(flowSteps.length - 1, 1)] || null;
				if (headingStep) {
					stepTwoTitleEl.textContent = String(headingStep.index) + ". " + String(headingStep.title || "");
				}
			}
		} else {
			const hasStarted = isRunningCurrent || isCancelingCurrent || linksIdentifiedCount > 0 || !!instructionText;
			const currentStep = (!hasStarted || isStateLinksSelectionArmed || !!instructionText) ? 1 : 2;
			flowSteps.push({
				index: 1,
				title: "Select Links",
				state: currentStep > 1 ? "done" : "current"
			});
			flowSteps.push({
				index: 2,
				title: "Run & Scrape",
				state: currentStep === 2 ? "current" : "locked"
			});
			if (stepOneTitleEl) {
				stepOneTitleEl.textContent = "1. Select Links";
			}
			if (stepTwoTitleEl) {
				stepTwoTitleEl.textContent = "2. Run & Scrape";
			}
		}
		renderStateLinksFlowSteps(flowStepsEl, flowSteps);

		if (sessionStatus.mainLine) {
			statusMain.textContent = sessionStatus.mainLine;
		} else if (isDropdownMode && isRunningCurrent) {
			statusMain.textContent = "Configuring dropdown filters and scraping location results.";
		} else if (isDropdownMode && isCancelingCurrent) {
			statusMain.textContent = "Stopping current dropdown run...";
		} else if (isDropdownMode && hasError) {
			statusMain.textContent = state.modeLastError || "Dropdown run ended with an error.";
		} else if (isDropdownMode) {
			statusMain.textContent = "Select Dropdown to start dropdown setup.";
		} else if (setupMode === STATE_LINKS_SETUP_MANUAL && manualSetup && manualSetup.phase === "previewReady") {
			statusMain.textContent = "Location card selected. Review preview, then click Done.";
		} else if (isRunningCurrent) {
			statusMain.textContent = "Discovering and following links on this page.";
		} else if (isCancelingCurrent) {
			statusMain.textContent = "Stopping current run...";
		} else if (hasError) {
			statusMain.textContent = state.modeLastError || "Run ended with an error.";
		} else {
			statusMain.textContent = "Select Link to begin state link discovery.";
		}
		const cleanedSub = stripLocationsSoFarFragment(sessionStatus.subLine || "");
		if (cleanedSub) {
			statusSub.textContent = cleanedSub;
			statusSub.classList.remove("hidden");
		} else if (!isDropdownMode && stageLabel) {
			statusSub.textContent = stageLabel;
			statusSub.classList.remove("hidden");
		} else if (!isRunningCurrent && !isCancelingCurrent && !hasError) {
			if (isDropdownMode) {
				statusSub.textContent = "Dropdown setup guides each step in the sidebar workflow.";
			} else {
				statusSub.textContent = setupMode === STATE_LINKS_SETUP_MANUAL
					? "Manual setup will guide each level after selection."
					: "Automatic setup will crawl nested levels after selection.";
			}
			statusSub.classList.remove("hidden");
		} else {
			statusSub.textContent = "";
			statusSub.classList.add("hidden");
		}
		if (sessionStatus.liveDetail) {
			const cleanedLive = stripLocationsSoFarFragment(sessionStatus.liveDetail);
			statusLive.textContent = cleanedLive;
			statusLive.classList.toggle("hidden", !cleanedLive);
		} else {
			statusLive.textContent = "";
			statusLive.classList.add("hidden");
		}
		const showManualPreview = !isDropdownMode && setupMode === STATE_LINKS_SETUP_MANUAL &&
			manualSetup &&
			manualSetup.phase === "previewReady";
		const previewRows = showManualPreview && Array.isArray(manualSetup.sampleRows)
			? manualSetup.sampleRows.slice(0, PREVIEW_LIMIT)
			: [];
		const previewCardsFound = showManualPreview
			? Math.max(0, Number(manualSetup.cardsFound) || previewRows.length)
			: 0;
		manualPreviewBox.classList.toggle("hidden", !showManualPreview);
		const hideStatusActionsForManualSetup = !isDropdownMode && setupMode === STATE_LINKS_SETUP_MANUAL &&
			(manualPhase === "pickLevel1" || manualPhase === "pickDeeper" || manualPhase === "pickLocationCard");
		const hideStatusActionsForInlinePrompt = isDropdownMode && showInlineDropdownPrompt;
		statusActions.classList.toggle("hidden", !!showManualPreview || hideStatusActionsForManualSetup || hideStatusActionsForInlinePrompt);
		if (showManualPreview) {
			previewCountLabel.textContent = getPreviewCountText(previewCardsFound);
			renderPreviewTableInto(
				"stateLinksPreviewHead",
				"stateLinksPreviewBody",
				previewRows,
				"No preview rows yet. Select a sample location card again."
			);
		}

		const canPause = sessionControls.canPause === true;
		const canCancel = sessionControls.canCancel === true;
		const canDownload = sessionControls.canDownload === true && sessionControls.hasRows === true;
		pauseResumeBtn.textContent = sessionStatus.isPaused ? "Resume" : "Pause";
		pauseResumeBtn.disabled = !canPause || hasPendingRequest;
		cancelBtn.disabled = !canCancel || hasPendingRequest;
		downloadActions.classList.toggle("hidden", !canDownload || !!showManualPreview);
		downloadCsvBtn.disabled = !canDownload || hasPendingRequest;
		downloadXlsxBtn.disabled = !canDownload || hasPendingRequest;
		addFieldBtn.disabled = !showManualPreview || hasPendingRequest;
		previewResetBtn.disabled = !showManualPreview || hasPendingRequest;
		previewDoneBtn.disabled = !showManualPreview || hasPendingRequest;

		// Pause preview — shows the last 10 collected records while paused
		const pausePreviewPanel = byId("stateLinksPausePreview");
		const pausePreviewLabel = byId("stateLinksPausePreviewLabel");
		const showPausePreview = sessionStatus.isPaused && !showManualPreview &&
			Array.isArray(modeSessionUi && modeSessionUi.pausePreviewRows) &&
			(modeSessionUi.pausePreviewRows || []).length > 0;
		if (pausePreviewPanel) {
			pausePreviewPanel.classList.toggle("hidden", !showPausePreview);
		}
		if (showPausePreview) {
			const total = (modeSessionUi && modeSessionUi.pausePreviewTotal) || 0;
			const rows = modeSessionUi.pausePreviewRows || [];
			if (pausePreviewLabel) {
				pausePreviewLabel.textContent = total > rows.length
					? "First " + rows.length + " of " + total + " collected"
					: rows.length + " record" + (rows.length === 1 ? "" : "s") + " collected";
			}
			renderPreviewTableInto("stateLinksPausePreviewHead", "stateLinksPausePreviewBody",
				rows, "No records yet.");
		}
		const disableManualDecisionActions = !showManualDepthDecision || hasPendingRequest || isCancelingCurrent;
		manualNextLevelBtn.disabled = disableManualDecisionActions;
		manualLocationVisibleBtn.disabled = disableManualDecisionActions;
		if (!isDropdownMode) {
			if (manualDecisionArmedAction === MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_PICK_NEXT_LEVEL) {
				const keepNextLevelArmed = manualPhase === "pickDeeper" && (hasPendingRequest || !!instructionText);
				if (!keepNextLevelArmed) {
					manualDecisionArmedAction = null;
				}
			} else if (manualDecisionArmedAction === MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_LOCATION_VISIBLE) {
				const keepLocationArmed = manualPhase === "pickDeeper" && hasPendingRequest;
				if (!keepLocationArmed) {
					manualDecisionArmedAction = null;
				}
			}
		} else {
			manualDecisionArmedAction = null;
		}
		const nextLevelArmed = manualDecisionArmedAction === MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_PICK_NEXT_LEVEL ||
			(hasPendingRequest && pendingModeControlAction === MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_PICK_NEXT_LEVEL);
		const locationVisibleArmed = manualDecisionArmedAction === MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_LOCATION_VISIBLE ||
			(hasPendingRequest && pendingModeControlAction === MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_LOCATION_VISIBLE);
		manualNextLevelBtn.classList.toggle("is-armed", nextLevelArmed);
		manualLocationVisibleBtn.classList.toggle("is-armed", locationVisibleArmed);

		let currentSelectionArmed = isDropdownMode ? isDropdownSelectionArmed : isStateLinksSelectionArmed;
		// Keep the armed state alive while the button was just clicked (currentSelectionArmed
		// is true) OR while there is an active instruction / pick phase / pending request.
		// Without including currentSelectionArmed here, the render triggered by startSelectedModeRun
		// fires before mode_start responds, sees isRunningCurrent=false, and immediately clears
		// the armed flag — making "Selecting links..." / "Selecting dropdowns..." invisible.
		const shouldKeepArmed = currentSelectionArmed || !!instructionText || (isDropdownMode ? (dropdownPhase === "pickDropdown") : isManualPickPhase) || hasPendingRequest;
		const shouldClearArmedForProgress = isRunningCurrent && !shouldKeepArmed &&
			(progressPct > 0.5 || linksIdentifiedCount > 0 || /\b(opening|scraping|discovering|crawl|running)\b/i.test(String(sessionStatus.mainLine || "")));
		if (isCancelingCurrent || shouldClearArmedForProgress || (!isRunningCurrent && !shouldKeepArmed && !showManualPreview)) {
			if (isDropdownMode) {
				isDropdownSelectionArmed = false;
			} else {
				isStateLinksSelectionArmed = false;
			}
			currentSelectionArmed = false;
		}
		selectBtn.disabled = isRunningCurrent || isCancelingCurrent;
		selectBtn.classList.toggle("is-running", isRunningCurrent && !currentSelectionArmed);
		selectBtn.classList.toggle("is-armed", !isCancelingCurrent && currentSelectionArmed);
		if (currentSelectionArmed) {
			selectBtn.textContent = isDropdownMode ? "Selecting dropdowns..." : "Selecting links...";
		} else if (isRunningCurrent) {
			selectBtn.textContent = "Running...";
		} else {
			selectBtn.textContent = isDropdownMode ? "Select Dropdown" : "Select Link";
		}
	}

	function renderSidebarViewMode() {
		const home = byId("homeScreen");
		const detail = byId("detailView");
		const shell = document.querySelector(".app-shell");
		const isDetail = sidebarViewMode === VIEW_MODE_DETAIL;
		if (home) {
			home.classList.toggle("hidden", isDetail);
		}
		if (detail) {
			detail.classList.toggle("hidden", !isDetail);
		}
		if (shell) {
			shell.classList.toggle("view-home", !isDetail);
			shell.classList.toggle("view-detail", isDetail);
		}
		renderHomeCards();
		renderModeGuides();
		renderStateLinksFocusedChrome();
	}

	function renderModeRunnerPanel() {
		const panel = byId("autoModePanel");
		const title = byId("autoModeTitle");
		const hint = byId("modeRunnerHint");
		const status = byId("modeRunnerStatus");
		const badge = byId("modeRunnerBadge");
		const dropdownRunControls = byId("dropdownRunControls");
		const dropdownRunBtn = byId("dropdownRunBtn");
		const dropdownStopBtn = byId("dropdownStopBtn");
		const manualRoot = byId("manualWizardRoot");
		const state = currentState || {};
		const isRunningCurrent = state.modeRunStatus === "running" && state.activeMode === selectedMode;
		const isCancelingCurrent = state.modeRunStatus === "canceling" && state.activeMode === selectedMode;
		const hasError = state.modeRunStatus === "error" && state.activeMode === selectedMode && !!state.modeLastError;
		const showAutoPanel = selectedMode !== MODE_MANUAL &&
			selectedMode !== MODE_STATE_LINKS &&
			selectedMode !== MODE_DROP_LINKS;

		if (manualRoot) {
			manualRoot.classList.toggle("hidden", selectedMode !== MODE_MANUAL);
		}
		if (panel) {
			panel.classList.toggle("hidden", !showAutoPanel);
		}

		if (selectedMode === MODE_MANUAL) {
			clearPendingModeControl();
			return;
		}

		if (dropdownRunControls) {
			dropdownRunControls.classList.toggle("hidden", !showAutoPanel);
		}
		if (!showAutoPanel) {
			return;
		}

		if (title) {
			title.textContent = getModeTitle(selectedMode) + " mode";
		}
		if (hint) {
			hint.textContent = getRunnerHintForMode(selectedMode);
		}
		if (status) {
			if (isRunningCurrent) {
				status.textContent = "Working on this tab now.";
			} else if (isCancelingCurrent) {
				status.textContent = "Stopping the current run...";
			} else if (hasError) {
				status.textContent = state.modeLastError;
			} else {
				status.textContent = "Ready to run on this page.";
			}
			const modeSessionUi = getModeSessionUi();
			if (modeSessionUi && modeSessionUi.controlAck && modeSessionUi.controlAck.ok === false) {
				status.textContent = modeSessionUi.controlAck.error || "Could not complete the requested action.";
			}
		}
		if (badge) {
			badge.className = "mode-runner-badge";
			if (isRunningCurrent) {
				badge.textContent = "Running";
				badge.classList.add("is-running");
			} else if (isCancelingCurrent) {
				badge.textContent = "Stopping";
				badge.classList.add("is-warning");
			} else if (hasError) {
				badge.textContent = "Needs attention";
				badge.classList.add("is-danger");
			} else {
				badge.textContent = "Ready";
			}
		}
		if (dropdownRunBtn) {
			const idleLabel = "Start collection";
			dropdownRunBtn.textContent = (isRunningCurrent || isCancelingCurrent) ? "Running..." : idleLabel;
			dropdownRunBtn.disabled = isRunningCurrent || isCancelingCurrent;
		}
		if (dropdownStopBtn) {
			dropdownStopBtn.textContent = isCancelingCurrent ? "Cancelling..." : "Cancel";
			dropdownStopBtn.disabled = !(isRunningCurrent || isCancelingCurrent);
		}
		renderModeSessionUi();
	}

	function renderModePrompt() {
		const card = byId("modePromptCard");
		const eyebrow = byId("modePromptEyebrow");
		const title = byId("modePromptTitle");
		const message = byId("modePromptMessage");
		const cancelBtn = byId("modePromptCancelBtn");
		const okBtn = byId("modePromptOkBtn");
		const prompt = currentState && currentState.modePrompt ? currentState.modePrompt : null;
		const isPending = !!(prompt && prompt.status === "pending");
		const suppressTopPrompt = sidebarViewMode === VIEW_MODE_DETAIL && selectedMode === MODE_DROP_LINKS;

		if (card) {
			card.classList.toggle("hidden", !isPending || suppressTopPrompt);
		}
		if (!isPending) {
			modePromptActionInFlight = false;
			return;
		}
		if (suppressTopPrompt) {
			return;
		}

		if (eyebrow) {
			eyebrow.textContent = prompt.eyebrow || "Location Scraper";
		}
		if (title) {
			title.textContent = prompt.title || "Please confirm";
		}
		if (message) {
			// Render each line as a separate element so the list looks clean.
			// Plain textContent with pre-wrap looks like an ugly text dump.
			message.innerHTML = "";
			const lines = (prompt.message || "").split("\n");
			lines.forEach(function(line) {
				const span = document.createElement("span");
				span.className = "mode-prompt-line";
				span.textContent = line;
				message.appendChild(span);
			});
		}
		if (cancelBtn) {
			cancelBtn.textContent = prompt.cancelText || "Cancel";
			cancelBtn.disabled = modePromptActionInFlight;
		}
		if (okBtn) {
			okBtn.textContent = prompt.okText || "Continue";
			okBtn.disabled = modePromptActionInFlight;
		}
	}

	async function resolveModePrompt(choice) {
		if (modePromptActionInFlight || !currentState || !currentState.modePrompt || currentState.modePrompt.status !== "pending") {
			return;
		}
		const prompt = currentState.modePrompt;
		modePromptActionInFlight = true;
		renderAll();
		try {
			const response = await sendSidebarStateUpdate({
				source: "mode_prompt_resolve",
				statePatch: {
					modePrompt: Object.assign({}, prompt, {
						status: "resolved",
						choice: !!choice,
						resolvedAt: new Date().toISOString()
					})
				}
			});
			if (response && response.state) {
				const nextState = ensureStateShape(response.state);
				const nextPrompt = nextState.modePrompt;
				if (!nextPrompt || nextPrompt.id === prompt.id || nextPrompt.status === "resolved") {
					currentState = nextState;
				}
			}
		} finally {
			modePromptActionInFlight = false;
			renderAll();
		}
	}

	function getModeSessionUi() {
		return currentState && currentState.modeSessionUi ? currentState.modeSessionUi : null;
	}

	function clearPendingModeControl() {
		pendingModeControlRequestId = null;
		pendingModeControlSessionId = null;
		pendingModeControlAction = null;
	}

	function modeControlRequestInFlight(modeSessionUi) {
		if (!pendingModeControlRequestId || !pendingModeControlSessionId) {
			return false;
		}
		if (!modeSessionUi || modeSessionUi.sessionId !== pendingModeControlSessionId) {
			clearPendingModeControl();
			return false;
		}
		if (modeSessionUi.controlAck && modeSessionUi.controlAck.requestId === pendingModeControlRequestId) {
			clearPendingModeControl();
			return false;
		}
		return true;
	}

	async function requestModeSessionControl(action) {
		let modeSessionUi = getModeSessionUi();
		if (!modeSessionUi || !modeSessionUi.sessionId) {
			try {
				await refreshSidebarState();
			} catch (e) {
				// ignore refresh errors and report a single control-session message below
			}
			modeSessionUi = getModeSessionUi();
		}
		if (!modeSessionUi || !modeSessionUi.sessionId) {
			throw new Error("Control session is not ready yet. Click Select Link and try again.");
		}
		if (modeControlRequestInFlight(modeSessionUi)) {
			return;
		}
		const requestId = "ctrl_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
		pendingModeControlRequestId = requestId;
		pendingModeControlSessionId = modeSessionUi.sessionId;
		pendingModeControlAction = action;
		renderAll();
		try {
			await sendSidebarStateUpdate({
				source: "mode_control_request",
				statePatch: {
					modeSessionUi: {
						sessionId: modeSessionUi.sessionId,
						controlRequest: {
							requestId: requestId,
							action: action,
							requestedAt: new Date().toISOString()
						},
						controlAck: null
					}
				}
			});
		} catch (e) {
			clearPendingModeControl();
			renderAll();
			throw e;
		}
	}

	function renderModeSessionUi() {
		const modeSessionUi = getModeSessionUi();
		const instructionCard = byId("modeInstructionCard");
		const instructionText = byId("modeInstructionText");
		const statusCard = byId("modeStatusCard");
		const statusBadge = byId("modeSessionBadge");
		const statusProgress = byId("modeSessionProgress");
		const statusMain = byId("modeSessionMain");
		const statusSub = byId("modeSessionSub");
		const statusLive = byId("modeSessionLive");
		const actionRow = byId("modeSessionActionRow");
		const pauseBtn = byId("modePauseBtn");
		const cancelBtn = byId("modeCancelBtn");
		const downloadBox = byId("modeDownloadActions");
		const downloadCsvBtn = byId("modeDownloadCsvBtn");
		const downloadXlsxBtn = byId("modeDownloadXlsxBtn");
		const noticeCard = byId("modeNoticeCard");
		const noticeText = byId("modeNoticeText");
		let hasPendingRequest = modeControlRequestInFlight(modeSessionUi);

		if (!modeSessionUi) {
			if (instructionCard) instructionCard.classList.add("hidden");
			if (statusCard) statusCard.classList.add("hidden");
			if (noticeCard) noticeCard.classList.add("hidden");
			return;
		}

		if (modeSessionUi.controlAck && modeSessionUi.controlAck.requestId === pendingModeControlRequestId) {
			clearPendingModeControl();
			hasPendingRequest = false;
		}

		const instruction = modeSessionUi.instructionText || "";
		if (instructionCard) {
			instructionCard.classList.toggle("hidden", !instruction);
		}
		if (instructionText) {
			instructionText.textContent = instruction;
		}

		const status = modeSessionUi.status || {};
		const hasStatus = !!(
			status.mainLine ||
			status.subLine ||
			status.liveDetail ||
			(status.progressPct != null)
		);
		if (statusCard) {
			statusCard.classList.toggle("hidden", !hasStatus);
		}
		if (statusBadge) {
			const badgeText = status.badge || (status.isPaused ? "Paused" : "Running");
			statusBadge.textContent = badgeText;
			statusBadge.classList.remove("is-paused", "is-completed");
			if (badgeText.toLowerCase() === "paused") {
				statusBadge.classList.add("is-paused");
			}
			if (badgeText.toLowerCase() === "completed") {
				statusBadge.classList.add("is-completed");
			}
		}
		if (statusProgress) {
			const pct = Number.isFinite(Number(status.progressPct)) ? Math.max(0, Math.min(100, Number(status.progressPct))) : 0;
			statusProgress.style.width = pct.toFixed(1) + "%";
		}
		if (statusMain) {
			statusMain.textContent = status.mainLine || "Working...";
		}
		if (statusSub) {
			statusSub.textContent = status.subLine || "";
		}
		if (statusLive) {
			statusLive.textContent = status.liveDetail || "";
		}

		const controls = modeSessionUi.controls || {};
		const canPause = controls.canPause === true;
		const canCancel = controls.canCancel === true;
		const showPause = hasStatus && canPause;
		const showCancel = hasStatus && canCancel;
		if (actionRow) {
			actionRow.classList.toggle("hidden", !showPause && !showCancel);
		}
		if (pauseBtn) {
			pauseBtn.classList.toggle("hidden", !showPause);
			pauseBtn.textContent = status.isPaused ? "Resume" : "Pause";
			pauseBtn.disabled = !showPause || hasPendingRequest;
		}
		if (cancelBtn) {
			cancelBtn.classList.toggle("hidden", !showCancel);
			cancelBtn.disabled = !showCancel || hasPendingRequest;
		}

		const showDownloads = controls.canDownload === true && controls.hasRows === true;
		if (downloadBox) {
			downloadBox.classList.toggle("hidden", !showDownloads);
		}
		if (downloadCsvBtn) {
			downloadCsvBtn.disabled = !showDownloads || hasPendingRequest;
		}
		if (downloadXlsxBtn) {
			downloadXlsxBtn.disabled = !showDownloads || hasPendingRequest;
		}

		// Pause preview — show last 10 collected records while paused
		const modePausePreviewPanel = byId("modePausePreview");
		const modePausePreviewLabel = byId("modePausePreviewLabel");
		const pausePreviewRows = Array.isArray(modeSessionUi.pausePreviewRows)
			? modeSessionUi.pausePreviewRows
			: [];
		const showModePausePreview = status.isPaused && pausePreviewRows.length > 0;
		if (modePausePreviewPanel) {
			modePausePreviewPanel.classList.toggle("hidden", !showModePausePreview);
		}
		if (showModePausePreview) {
			const total = modeSessionUi.pausePreviewTotal || 0;
			if (modePausePreviewLabel) {
				modePausePreviewLabel.textContent = total > pausePreviewRows.length
					? "First " + pausePreviewRows.length + " of " + total + " collected"
					: pausePreviewRows.length + " record" + (pausePreviewRows.length === 1 ? "" : "s") + " collected";
			}
			renderPreviewTableInto("modePausePreviewHead", "modePausePreviewBody",
				pausePreviewRows, "No records yet.");
		}

		const notice = modeSessionUi.notice || {};
		const noticeMsg = notice.text || "";
		if (noticeCard) {
			noticeCard.classList.toggle("hidden", !noticeMsg);
			noticeCard.classList.remove("notice-warning", "notice-danger");
			if (notice.tone === "warning") {
				noticeCard.classList.add("notice-warning");
			}
			if (notice.tone === "danger") {
				noticeCard.classList.add("notice-danger");
			}
		}
		if (noticeText) {
			noticeText.textContent = noticeMsg;
		}
	}

	async function persistModeSelection(mode) {
		const normalized = normalizeMode(mode) || MODE_MANUAL;
		selectedMode = normalized;
		const patch = {
			activeMode: normalized,
			modeRunStatus: "idle",
			modeLastError: null,
			modePrompt: null,
			modeSessionUi: null
		};
		const response = await sendSidebarStateUpdate({
			source: "persist_mode_selection",
			statePatch: patch
		});
		if (!(response && response.state) && currentState) {
			currentState.activeMode = normalized;
			currentState.modeRunStatus = "idle";
			currentState.modeLastError = null;
		}
	}

	async function clearManualSelectionSurface() {
		try {
			await sendMessage({
				selection_clear: true
			});
		} catch (e) {
			// ignore clear failures during mode switches
		}
	}

async function switchMode(mode, options) {
	const config = options || {};
	const targetMode = normalizeMode(mode);
	if (!targetMode) {
		return;
	}
	const persistedActiveMode = normalizeMode(currentState && currentState.activeMode ? currentState.activeMode : null);
	if (targetMode === selectedMode && persistedActiveMode === targetMode) {
		return;
	}
	beginModeSwitchLoading("Preparing " + getModeTitle(targetMode) + "...");
	let state = currentState || {};
	try {
		const isDifferentRunningMode = state.modeRunStatus === "running" &&
			state.activeMode &&
			state.activeMode !== targetMode;
		if (isDifferentRunningMode) {
			const shouldSwitch = window.confirm("Stop current run and switch mode?");
			if (!shouldSwitch) {
				return;
			}
			await cancelSelectedModeRun();
			state = currentState || state;
		}
		if (targetMode !== MODE_MANUAL) {
			setCardSelectionArmed(false);
			setPaginationSelectionArmed(false);
			await clearManualSelectionSurface();
			stopSelectionPolling();
			resetManualPaginationLifecycle();
			clearPaginationMoveConfirmation();
		}
		if (targetMode !== MODE_STATE_LINKS) {
			setStateLinksSelectionArmed(false);
			setManualDecisionArmedAction(null);
		}
		if (targetMode !== MODE_DROP_LINKS) {
			setDropdownSelectionArmed(false);
		}
		await persistModeSelection(targetMode);
		if (!config.skipRender) {
			renderAll();
		}
	} finally {
		endModeSwitchLoading();
	}
}

	async function openDetailForMode(mode) {
		const targetMode = normalizeMode(mode);
		if (!targetMode) {
			return;
		}
		const persistedActiveMode = normalizeMode(currentState && currentState.activeMode ? currentState.activeMode : null);
		const previousViewMode = sidebarViewMode;
		sidebarViewMode = VIEW_MODE_DETAIL;
		try {
			if (targetMode !== selectedMode || persistedActiveMode !== targetMode) {
				await switchMode(targetMode, { skipRender: true });
			}
			renderAll();
		} catch (error) {
			sidebarViewMode = previousViewMode;
			renderAll();
			throw error;
		}
	}

	async function startSelectedModeRun() {
		if (selectedMode === MODE_MANUAL) {
			renderScrapeHint("Manual mode is selected. Use Start collection to begin.");
			renderAll();
			return;
		}
		if (selectedMode !== MODE_STATE_LINKS) {
			setStateLinksSelectionArmed(false);
		}
		if (selectedMode !== MODE_DROP_LINKS) {
			setDropdownSelectionArmed(false);
		}
		const stateLinksSetupMode = selectedMode === MODE_STATE_LINKS
			? getStateLinksSetupModeFromUi()
			: null;
		if (selectedMode === MODE_STATE_LINKS) {
			await persistStateLinksSetupMode(stateLinksSetupMode);
		}
		// Send mode_start FIRST so the service worker sets modeRunStatus="running"
		// BEFORE clearManualSelectionSurface fires.  The __ls_state_changed push from
		// selection_clear arrives while modeRunStatus is still "idle" if we clear first,
		// which causes the push handler (lines ~4760-4768) to immediately wipe
		// isStateLinksSelectionArmed / isDropdownSelectionArmed — making
		// "Selecting links..." / "Selecting dropdowns..." invisible.
		const response = await sendMessage({
			mode_start: true,
			mode: selectedMode,
			stateLinksSetupMode: stateLinksSetupMode,
			tabId: currentState && typeof currentState.tabId === "number" ? currentState.tabId : null
		});
		if (!response || response.ok === false) {
			throw new Error(response && response.error ? response.error : "Could not start this mode.");
		}
		if (response.state) {
			applyIncomingSidebarState(response.state, "mode_start");
		} else {
			currentState.activeMode = selectedMode;
			currentState.modeRunStatus = "running";
			currentState.modeLastError = null;
		}
		// Clear manual picker state AFTER mode_start so the armed label is visible
		// during the transition.
		await clearManualSelectionSurface();
		renderAll();
	}

	async function cancelSelectedModeRun() {
		setStateLinksSelectionArmed(false);
		setDropdownSelectionArmed(false);
		const response = await sendMessage({
			mode_cancel: true,
			tabId: currentState && typeof currentState.tabId === "number" ? currentState.tabId : null
		});
		if (!response || response.ok === false) {
			throw new Error(response && response.error ? response.error : "Could not cancel current mode.");
		}
		if (response.state) {
			applyIncomingSidebarState(response.state, "mode_cancel");
		} else {
			currentState.activeMode = selectedMode;
			currentState.modeRunStatus = "idle";
			currentState.modeLastError = null;
		}
		renderAll();
	}

	async function persistStateLinksSetupMode(nextMode) {
		const normalized = normalizeStateLinksSetupMode(nextMode);
		if (!currentState) {
			return;
		}
		currentState.stateLinksSetupMode = normalized;
		const response = await sendSidebarStateUpdate({
			source: "persist_state_links_setup_mode",
			statePatch: {
				stateLinksSetupMode: normalized
			}
		});
		void response;
	}

	async function refreshSidebarState() {
		const response = await sendMessage({
			sidebar_get_state: true
		});
		if (!response || response.ok === false) {
			throw new Error(response && response.error ? response.error : "Could not refresh sidebar state.");
		}
		if (response.state) {
			applyIncomingSidebarState(response.state, "sidebar_get_state");
		}
	}

	async function sendSidebarStateUpdate(options) {
		const config = options || {};
		const requestId = buildSidebarStateRequestId();
		const payload = Object.assign({}, config.extraPayload || {}, {
			sidebar_update_state: true,
			sidebarRequestId: requestId
		});
		if (config.statePatch) {
			payload.statePatch = config.statePatch;
		}
		beginSidebarStateRequest(requestId);
		try {
			const response = await sendMessage(payload);
			if (response && response.state) {
				const trackerEntry = getSidebarStateRequestEntry(requestId);
				if (trackerEntry && trackerEntry.status === "appliedEcho") {
					clearSidebarStateRequest(requestId);
					return response;
				}
				applyIncomingSidebarState(response.state, config.source || "sidebar_update_state");
				markSidebarStateRequestHandled(requestId, "appliedResponse");
			} else {
				clearSidebarStateRequest(requestId);
			}
			return response;
		} catch (error) {
			clearSidebarStateRequest(requestId);
			throw error;
		}
	}

	async function persistWizardState(extraPatch) {
		if (!currentState) {
			return;
		}
		const patch = Object.assign({
			wizardSteps: currentState.wizardSteps,
			wizardModel: currentState.wizardModel,
			lastPreviewData: { rows: currentState.wizardModel.sampleRows || [] }
		}, extraPatch || {});

		try {
			await sendSidebarStateUpdate({
				statePatch: patch,
				source: "sidebar_update_state"
			});
		} catch (e) {
			// keep local state only
		}
	}

	function renderPreviewTableInto(headerId, bodyId, rows, emptyText) {
		const header = byId(headerId);
		const body = byId(bodyId);
		if (!header || !body) {
			return;
		}
		header.innerHTML = "";
		body.innerHTML = "";

		if (!rows || !rows.length) {
			const tr = document.createElement("tr");
			const td = document.createElement("td");
			td.textContent = emptyText || "No preview yet. Select one location card to preview name and address.";
			td.colSpan = 1;
			tr.appendChild(td);
			body.appendChild(tr);
			return;
		}

		const columns = Object.keys(rows[0] || {});
		const headRow = document.createElement("tr");
		columns.forEach(function(col) {
			const th = document.createElement("th");
			th.textContent = col;
			headRow.appendChild(th);
		});
		header.appendChild(headRow);

		rows.forEach(function(row) {
			const tr = document.createElement("tr");
			columns.forEach(function(col) {
				const td = document.createElement("td");
				td.textContent = row[col] == null ? "" : String(row[col]);
				tr.appendChild(td);
			});
			body.appendChild(tr);
		});
	}

	function renderPreviewTable(rows, emptyText) {
		renderPreviewTableInto("previewHead", "previewBody", rows, emptyText);
	}

	function renderDataSetup() {
		const model = currentState.wizardModel;
		const cardsFound = model.cardsFound || 0;
		const fields = model.fields || [];
		const manualMode = model.manualMode === "general" ? "general" : "locations";
		const isGeneralMode = manualMode === "general";
		const defaultHint = isGeneralMode
			? "Select one item to scrape."
			: "Select one location card.";
		const hint = model.selectionHint || defaultHint;
		const hasCards = cardsFound > 0;
		const dataPrompt = byId("dataPrompt");
		const previewWrap = byId("previewWrap");
		const previewCountLabel = byId("previewCountLabel");
		const dataSetupActions = byId("dataSetupActions");
		const dataSetupStartRow = byId("dataSetupStartRow");
		const addFieldPromptWrap = byId("addFieldPromptWrap");
		const addFieldNameInput = byId("addFieldNameInput");
		const addFieldPromptError = byId("addFieldPromptError");

		// Reflect manualMode in the top toggle.
		const locationsChip = byId("manualModeLocationsBtn");
		const generalChip = byId("manualModeGeneralBtn");
		if (locationsChip) {
			locationsChip.classList.toggle("active", !isGeneralMode);
			locationsChip.setAttribute("aria-selected", isGeneralMode ? "false" : "true");
		}
		if (generalChip) {
			generalChip.classList.toggle("active", isGeneralMode);
			generalChip.setAttribute("aria-selected", isGeneralMode ? "true" : "false");
		}
		const manualModeDesc = byId("manualModeDesc");
		if (manualModeDesc) {
			manualModeDesc.textContent = isGeneralMode
				? "Scrapes the text of any repeating element you pick — products, people, specs, anything."
				: "Extracts business name and address for each card.";
		}
		// Disable the toggle once the user has started picking — switching mid-session would
		// invalidate the card pattern / fields that depend on the current mode.
		const toggleLocked = hasCards || fields.length > 0 || !!model.cardPattern;
		if (locationsChip) locationsChip.disabled = toggleLocked;
		if (generalChip) generalChip.disabled = toggleLocked;

		// Update the Select button label based on mode.
		const selectCardBtnEl = byId("selectCardBtn");
		if (selectCardBtnEl && !isCardSelectionArmed) {
			selectCardBtnEl.textContent = isGeneralMode ? "Select element" : "Select location card";
		}

		if (!hasCards && manualAddFieldPromptOpen) {
			clearManualAddFieldPromptState();
		}

		if (dataPrompt) {
			dataPrompt.textContent = hint;
			dataPrompt.classList.toggle("hidden", hint === defaultHint);
		}
		if (hasCards) {
			setCardSelectionArmed(false);
		} else {
			setCardSelectionArmed(isCardSelectionArmed);
		}
		byId("cardsFoundText").textContent = hasCards
			? (manualAddFieldPromptOpen
				? "Enter the column name, then click Confirm to pick that field from one card."
				: "Pattern detected. Review preview, then click Done to continue.")
			: (isCardSelectionArmed
				? (isGeneralMode
					? "Selection mode is active. Click one item you want to scrape."
					: "Selection mode is active. Click one location card on the page.")
				: (isGeneralMode
					? "Hover over any repeating element (name, product, spec, etc.) and click it."
					: "Hover over the element you want to extract as a repeating pattern."));

		if (previewWrap) {
			previewWrap.classList.toggle("hidden", !hasCards);
		}
		if (dataSetupActions) {
			dataSetupActions.classList.toggle("hidden", !hasCards);
		}
		if (dataSetupStartRow) {
			dataSetupStartRow.classList.toggle("hidden", hasCards);
		}
		if (previewCountLabel) {
			previewCountLabel.textContent = getPreviewCountText(cardsFound);
		}
		if (addFieldPromptWrap) {
			addFieldPromptWrap.classList.toggle("hidden", !(hasCards && manualAddFieldPromptOpen));
		}
		if (addFieldNameInput) {
			if (addFieldNameInput.value !== manualAddFieldDraftName) {
				addFieldNameInput.value = manualAddFieldDraftName;
			}
		}
		if (addFieldPromptError) {
			addFieldPromptError.textContent = manualAddFieldPromptError || "";
			addFieldPromptError.classList.toggle("hidden", !manualAddFieldPromptError);
		}

		byId("addFieldBtn").disabled = !hasCards || manualAddFieldPromptOpen;
		byId("doneSelectingBtn").disabled = !hasCards;

		const previewEmptyText = cardsFound > 0 && fields.length === 0
			? ("We found " + cardsFound + " similar items. We will preview default name and address.")
			: "No preview yet. Select one location card to preview name and address.";
		renderPreviewTable(model.sampleRows || [], previewEmptyText);
	}

	function renderPagination() {
		const model = currentState.wizardModel;
		const pagination = model.pagination || {};
		const hasAssist = !!(pagination.assistRef && pagination.assistRef.selector);
		const decision = pagination.noPagination
			? "no"
			: ((pagination.decisionChoice === "yes" || hasAssist) ? "yes" : null);
		const confirmBox = byId("paginationMoveConfirmBox");
		const selectionPanel = byId("paginationSelectionPanel");
		const noState = byId("paginationNoState");
		const yesBtn = byId("paginationYesBtn");
		const noBtn = byId("paginationNoBtn");
		const prompt = byId("paginationPrompt");
		const assistBox = byId("assistBox");
		const assistHint = byId("assistHint");
		const recordedBox = byId("paginationRecordedBox");
		const typeText = byId("paginationTypeText");
		const advancedPanel = byId("paginationAdvancedPanel");
		const preferred = normalizePaginationStrategy(
			selectedPaginationStrategy || (model.pagination ? model.pagination.preferredStrategy : null)
		);
		document.querySelectorAll(".chip[data-strategy]").forEach(function(chip) {
			chip.classList.toggle("active", chip.dataset.strategy === preferred);
		});

		if (yesBtn) {
			yesBtn.classList.toggle("is-selected", decision === "yes");
		}
		if (noBtn) {
			noBtn.classList.toggle("is-selected", decision === "no");
		}
		if (decision !== "yes") {
			setPaginationSelectionArmed(false);
		}

		if (selectionPanel) {
			selectionPanel.classList.toggle("hidden", decision !== "yes");
		}
		if (noState) {
			noState.classList.toggle("hidden", decision !== "no");
		}
		if (pagination.noPagination) {
			if (prompt) {
				prompt.textContent = "No pagination selected.";
			}
			setPaginationHint("No pagination selected. You can start scraping.");
			if (assistBox) {
				assistBox.classList.add("hidden");
			}
			if (recordedBox) {
				recordedBox.classList.add("hidden");
			}
		} else if (hasAssist) {
			if (prompt) {
				prompt.textContent = "Select pagination control";
			}
			setPaginationHint("Pagination recorded. Click Test and continue.");
			if (assistBox) {
				assistBox.classList.add("hidden");
			}
			if (recordedBox) {
				recordedBox.classList.remove("hidden");
			}
			if (typeText) {
				const strategy = pagination.assistStrategy || pagination.preferredStrategy || preferred;
				typeText.textContent = "Pagination recorded.\nType: " + getPaginationStrategyLabel(strategy);
			}
		} else if (decision === "yes") {
			if (prompt) {
				prompt.textContent = "Select pagination control";
			}
			setPaginationHint(isPaginationSelectionArmed
				? "Hover and click the actual Next, page number, or Load More control once."
				: "Click Select from page to start picking the actual Next, page number, or Load More control.");
			if (assistBox) {
				assistBox.classList.remove("hidden");
			}
			if (assistHint) {
				assistHint.textContent = isPaginationSelectionArmed
					? "Selection mode is active. Hover and click the actual Next, page number, or Load More control."
					: "Click the button below, then select the actual Next, page number, or Load More control.";
			}
			if (recordedBox) {
				recordedBox.classList.add("hidden");
			}
		} else {
			if (prompt) {
				prompt.textContent = "Select Yes if this page has Next/page links.";
			}
			setPaginationHint("Choose Yes or No to continue.");
			if (assistBox) {
				assistBox.classList.add("hidden");
			}
			if (recordedBox) {
				recordedBox.classList.add("hidden");
			}
			if (advancedPanel) {
				advancedPanel.open = false;
			}
		}
		if (confirmBox) {
			confirmBox.classList.toggle("hidden", !pendingPaginationTest || pagination.noPagination);
			confirmBox.dataset.attemptId = pendingPaginationTest && pendingPaginationTest.attemptId
				? String(pendingPaginationTest.attemptId)
				: "";
		}
	}

	function renderScrapeHint(text) {
		byId("scrapeHint").textContent = text;
	}

	function getExportUrlToken() {
		const rawUrl = currentState && currentState.url ? String(currentState.url) : "";
		if (!rawUrl) {
			return "website";
		}
		try {
			const parsed = new URL(rawUrl);
			const source = (parsed.hostname || "") + (parsed.pathname || "");
			const token = source
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, "_")
				.replace(/^_+|_+$/g, "");
			return (token || "website").slice(0, 90);
		} catch (e) {
			const fallback = rawUrl
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, "_")
				.replace(/^_+|_+$/g, "");
			return (fallback || "website").slice(0, 90);
		}
	}

	function buildExportFilename(ext, rowCount) {
		const count = Number.isFinite(rowCount) ? rowCount : 0;
		return getExportUrlToken() + "_locations_" + count + "." + ext;
	}

	function downloadBlob(blob, filename) {
		const url = URL.createObjectURL(blob);
		const link = document.createElement("a");
		link.href = url;
		link.download = filename;
		link.style.display = "none";
		document.body.appendChild(link);
		link.click();
		setTimeout(function() {
			URL.revokeObjectURL(url);
			link.remove();
		}, 0);
	}

	function buildExportColumns(rows) {
		const discovered = [];
		rows.forEach(function(row) {
			Object.keys(row || {}).forEach(function(key) {
				if (discovered.indexOf(key) < 0) {
					discovered.push(key);
				}
			});
		});
		if (!discovered.length) {
			return [];
		}
		const ordered = [];
		const lowerIndexByKey = {};
		discovered.forEach(function(key) {
			lowerIndexByKey[String(key).toLowerCase()] = key;
		});
		["name", "address"].forEach(function(priorityKey) {
			const exactKey = lowerIndexByKey[priorityKey];
			if (exactKey && ordered.indexOf(exactKey) < 0) {
				ordered.push(exactKey);
			}
		});
		discovered.forEach(function(key) {
			if (ordered.indexOf(key) < 0) {
				ordered.push(key);
			}
		});
		return ordered;
	}

	function normalizeRowsForExport(rows, columns) {
		const normalizedColumns = Array.isArray(columns) && columns.length ? columns.slice() : buildExportColumns(rows);
		const normalizedRows = rows.map(function(row) {
			const source = row || {};
			const next = {};
			normalizedColumns.forEach(function(column) {
				next[column] = source[column];
			});
			return next;
		});
		return {
			columns: normalizedColumns,
			rows: normalizedRows
		};
	}

	function rowsToCsv(rows, columns) {
		const resolvedColumns = Array.isArray(columns) && columns.length ? columns.slice() : buildExportColumns(rows);
		const normalizedRows = normalizeRowsForExport(rows, resolvedColumns).rows;
		if (!resolvedColumns.length) {
			return "\ufeff";
		}

		const escapeCell = function(value) {
			const raw = value == null ? "" : String(value);
			return "\"" + raw.replace(/"/g, "\"\"") + "\"";
		};

		const lines = [];
		lines.push(resolvedColumns.map(escapeCell).join(","));
		normalizedRows.forEach(function(row) {
			lines.push(resolvedColumns.map(function(column) {
				return escapeCell(row ? row[column] : "");
			}).join(","));
		});
		return "\ufeff" + lines.join("\r\n");
	}

	function getPreferredExportRunId() {
		if (activeWizardRunId && activeWizardRunStatus === "paused") {
			return activeWizardRunId;
		}
		return lastExportRunId;
	}

	async function fetchPartialRowsForExport() {
		const preferredRunId = getPreferredExportRunId();
		const response = await sendMessage({
			scrape_get_partial_rows: true,
			runId: preferredRunId,
			tabId: currentState && typeof currentState.tabId === "number" ? currentState.tabId : null
		});
		const payload = response && response.response ? response.response : response;
		if (!payload || payload.ok === false) {
			throw new Error(payload && payload.error ? payload.error : "Could not read partial rows.");
		}
		return Array.isArray(payload.rows) ? payload.rows : [];
	}

	async function exportPartialRowsCsv() {
		const rows = await fetchPartialRowsForExport();
		if (!rows.length) {
			renderScrapeHint("No partial rows are available yet.");
			return;
		}
		const exportData = normalizeRowsForExport(rows);
		const csv = rowsToCsv(exportData.rows, exportData.columns);
		const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
		downloadBlob(blob, buildExportFilename("csv", exportData.rows.length));
		renderScrapeHint("CSV export started with " + rows.length + " rows.");
	}

	async function exportPartialRowsXlsx() {
		if (typeof XLSX === "undefined" || !XLSX.utils) {
			throw new Error("XLSX export is not available.");
		}
		const rows = await fetchPartialRowsForExport();
		if (!rows.length) {
			renderScrapeHint("No partial rows are available yet.");
			return;
		}

		const exportData = normalizeRowsForExport(rows);
		const worksheet = XLSX.utils.json_to_sheet(exportData.rows, {
			header: exportData.columns
		});
		const columns = exportData.columns;
		columns.forEach(function(_, columnIndex) {
			const cellRef = XLSX.utils.encode_cell({ r: 0, c: columnIndex });
			if (worksheet[cellRef]) {
				worksheet[cellRef].s = Object.assign({}, worksheet[cellRef].s || {}, {
					font: Object.assign({}, (worksheet[cellRef].s && worksheet[cellRef].s.font) || {}, { bold: true })
				});
			}
		});
		if (worksheet["!ref"]) {
			worksheet["!autofilter"] = { ref: worksheet["!ref"] };
		}
		const workbook = XLSX.utils.book_new();
		XLSX.utils.book_append_sheet(workbook, worksheet, "Data");
		const workbookBytes = XLSX.write(workbook, {
			bookType: "xlsx",
			type: "array"
		});
		const blob = new Blob([workbookBytes], {
			type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
		});
		downloadBlob(blob, buildExportFilename("xlsx", exportData.rows.length));
		renderScrapeHint("XLSX export started with " + rows.length + " rows.");
	}

	function renderScrapeControls() {
		const controls = byId("scrapeRunControls");
		const exportControls = byId("scrapeExportControls");
		const pauseBtn = byId("scrapePauseBtn");
		const cancelBtn = byId("scrapeCancelBtn");
		const exportCsvBtn = byId("exportCsvBtn");
		const exportXlsxBtn = byId("exportXlsxBtn");
		const runStatus = byId("scrapeRunStatus");
		const storageWarning = byId("scrapeStorageWarning");
		const startScrapeBtn = byId("startScrapeBtn");
		const progressFill = byId("scrapeProgressFill");
		const locationsProgressFill = byId("scrapeLocationsProgressFill");
		const pagesText = byId("scrapePagesText");
		const locationsText = byId("scrapeLocationsText");
		const etaText = byId("scrapeEtaText");
		const status = activeWizardRunStatus || "";
		const hasActiveRun = !!activeWizardRunId && (status === "running" || status === "paused" || scrapeAllInFlight);
		const pausedRows = status === "paused" ? (activeWizardRunProgress.rowsCollected || 0) : 0;
		const hasLatestRows = lastExportRowCount > 0;
		const canExportPartials = pausedRows > 0 || (!hasActiveRun && hasLatestRows);
		const scrapeStepDone = !!(currentState && currentState.wizardSteps && currentState.wizardSteps.scrape === "done");
		const showCompletedState = !hasActiveRun && hasLatestRows && scrapeStepDone && Number.isFinite(lastCompletedDurationSeconds);
		const detectedMaxPages = getScrapeProgressMaxPages();
		const pagesScraped = hasActiveRun ? (activeWizardRunProgress.pagesScraped || 0) : (lastRunPagesScraped || 0);
		// When the scrape is running and has gone beyond the page count we
		// detected during setup (e.g. site has more pages than the pagination
		// test revealed), extend the displayed max so it always reads
		// "5/6", "6/7" etc instead of the impossible "6/5", "7/5".
		const maxPages = (hasActiveRun && pagesScraped >= detectedMaxPages)
			? pagesScraped + 1    // always show at least one more while running
			: detectedMaxPages;
		const locationsScraped = hasActiveRun ? (activeWizardRunProgress.rowsCollected || 0) : (lastExportRowCount || 0);
		const cardsPerPage = Number(currentState && currentState.wizardModel ? currentState.wizardModel.cardsFound || 0 : 0);
		const estimatedLocationsTarget = (cardsPerPage > 0 && maxPages > 0)
			? cardsPerPage * maxPages
			: Math.max(lastExportRowCount || 0, locationsScraped || 0);
		const startedAtTs = activeWizardRunProgress && activeWizardRunProgress.startedAt
			? new Date(activeWizardRunProgress.startedAt).getTime()
			: null;
		const normalizedPages = Math.max(0, pagesScraped);
		const progressPercent = maxPages > 0
			? Math.min(100, (normalizedPages / maxPages) * 100)
			: 0;
		const locationProgressPercent = estimatedLocationsTarget > 0
			? Math.min(100, (Math.max(0, locationsScraped) / estimatedLocationsTarget) * 100)
			: 0;

		if (controls) {
			controls.classList.toggle("hidden", !hasActiveRun);
		}
		if (exportControls) {
			exportControls.classList.remove("hidden");
		}
		if (pauseBtn) {
			// Single toggle button: shows "Resume" when paused, "Pause" otherwise.
			const isPaused = status === "paused";
			pauseBtn.textContent = isPaused ? "Resume" : "Pause";
			pauseBtn.disabled = !hasActiveRun || (status !== "running" && status !== "paused");
		}
		if (cancelBtn) {
			cancelBtn.disabled = !hasActiveRun || status === "canceled";
		}
		if (exportCsvBtn) {
			exportCsvBtn.disabled = !canExportPartials || exportInFlight;
		}
		if (exportXlsxBtn) {
			exportXlsxBtn.disabled = !canExportPartials || exportInFlight;
		}
		if (startScrapeBtn) {
			startScrapeBtn.disabled = hasActiveRun;
			startScrapeBtn.textContent = showCompletedState ? "Completed" : "Start collection";
		}
		if (progressFill) {
			progressFill.style.width = progressPercent.toFixed(1) + "%";
		}
		if (locationsProgressFill) {
			locationsProgressFill.style.width = locationProgressPercent.toFixed(1) + "%";
		}
		if (pagesText) {
			pagesText.textContent = normalizedPages + " / " + maxPages;
		}
		if (locationsText) {
			locationsText.textContent = String(locationsScraped);
		}
		if (etaText) {
			if (hasActiveRun && status === "paused") {
				etaText.textContent = "Estimated time remaining: Paused";
			} else if (hasActiveRun && normalizedPages > 0 && maxPages > normalizedPages) {
				const remainingPages = Math.max(0, maxPages - normalizedPages);
				const elapsedSeconds = Number.isFinite(startedAtTs)
					? Math.max(1, Math.round((Date.now() - startedAtTs) / 1000))
					: (normalizedPages * 6);
				const averageSecondsPerPage = Math.max(1, Math.round(elapsedSeconds / Math.max(1, normalizedPages)));
				const estSeconds = remainingPages * averageSecondsPerPage;
				const minutes = Math.floor(estSeconds / 60);
				const seconds = estSeconds % 60;
				etaText.textContent = "Estimated time remaining: " + minutes + "m " + String(seconds).padStart(2, "0") + "s";
			} else if (hasActiveRun) {
				etaText.textContent = "Estimated time remaining: Calculating...";
			} else if (hasLatestRows) {
				const secs = Number.isFinite(lastCompletedDurationSeconds)
					? Math.max(1, Math.round(lastCompletedDurationSeconds))
					: null;
				etaText.textContent = secs === null
					? "Time completed: --"
					: ("Time completed: " + secs + " seconds");
			} else {
				etaText.textContent = "Estimated time remaining: --";
			}
		}

		if (runStatus) {
			if (hasActiveRun) {
				const label = status === "paused" ? "Paused" : "Running";
				const pages = activeWizardRunProgress.pagesScraped || 0;
				const rows = activeWizardRunProgress.rowsCollected || 0;
				const currentUrl = activeWizardRunProgress.currentUrl || currentState && currentState.url || activeTabUrlHint || "";
				const currentHost = currentUrl ? getHomeTargetHostname() : "";
				runStatus.textContent = label + ": " + pages + " pages, " + rows + " locations." + (currentHost ? (" Current host: " + currentHost + ".") : "");
			} else if (hasLatestRows) {
				runStatus.textContent = "Ready to export " + lastExportRowCount + " locations.";
			} else {
				runStatus.textContent = "";
			}
		}

		// Pause preview panel for manual picker mode
		const scrapePausePreviewPanel = byId("scrapePausePreview");
		const scrapePausePreviewLabel = byId("scrapePausePreviewLabel");
		const showScrapePausePreview = hasActiveRun && status === "paused" && manualPausePreviewRows.length > 0;
		if (scrapePausePreviewPanel) {
			scrapePausePreviewPanel.classList.toggle("hidden", !showScrapePausePreview);
		}
		if (showScrapePausePreview) {
			if (scrapePausePreviewLabel) {
				scrapePausePreviewLabel.textContent = manualPausePreviewTotal > manualPausePreviewRows.length
					? "First " + manualPausePreviewRows.length + " of " + manualPausePreviewTotal + " collected"
					: manualPausePreviewTotal + " record" + (manualPausePreviewTotal === 1 ? "" : "s") + " collected";
			}
			renderPreviewTableInto("scrapePausePreviewHead", "scrapePausePreviewBody",
				manualPausePreviewRows, "No records yet.");
		}
		// Fetch preview rows when the scrape becomes paused
		if (hasActiveRun && status === "paused" && manualPausePreviewRows.length === 0) {
			fetchPartialRowsForExport().then(function(rows) {
				const COLS = ["name", "address", "phone", "state", "city"];
				manualPausePreviewTotal = rows.length;
				manualPausePreviewRows = rows.slice(0, 10).map(function(rec) {
					var out = {};
					COLS.forEach(function(col) { if (rec[col] != null && rec[col] !== "") out[col] = rec[col]; });
					return out;
				}).filter(function(r) { return Object.keys(r).length > 0; });
				renderScrapeControls();
			}).catch(function() {});
		}
		// Clear cache when no longer paused
		if (!hasActiveRun || status !== "paused") {
			manualPausePreviewRows = [];
			manualPausePreviewTotal = 0;
		}
		if (storageWarning) {
			const warning = currentState && currentState.storageWarning ? currentState.storageWarning : null;
			const warningText = warning && warning.message ? String(warning.message) : "";
			storageWarning.textContent = warningText;
			storageWarning.classList.toggle("hidden", !warningText);
		}

		if (!hasActiveRun && !hasLatestRows) {
			const pagination = currentState && currentState.wizardModel ? (currentState.wizardModel.pagination || {}) : {};
			if (pagination.noPagination) {
				renderScrapeHint("No pagination: Start scrape will scrape this page.");
			} else if (hasPaginationConfigured()) {
				renderScrapeHint("Pagination saved: Start scrape will scrape all pages.");
			} else {
				renderScrapeHint("Ready to run on this page.");
			}
		}
	}

	function renderAll() {
		syncSelectedModeFromState();
		renderModeLoading();
		renderUpdateNotice();
		renderModeSelector();
		renderHomeCards();
		renderHomeTarget();
		renderModePrompt();
		renderSidebarViewMode();
		renderStateLinksWorkflow();
		renderModeRunnerPanel();
		renderStepStatus();
		renderDataSetup();
		renderPagination();
		renderScrapeControls();
	}

	function stopSelectionPolling() {
		const previousPurpose = currentPollPurpose;
		if (selectionPollTimer) {
			clearInterval(selectionPollTimer);
			selectionPollTimer = null;
			currentPollPurpose = null;
			paginationAssistBaselineSelector = null;
		}
		if (previousPurpose === "paginationAssist") {
			setPaginationSelectionArmed(false);
		}
	}

	function applyWizardPayload(payload) {
		if (!payload) {
			return;
		}
		if (payload.wizardModel) {
			currentState.wizardModel = mergeWizardModelState(currentState && currentState.wizardModel, payload.wizardModel);
		}
		if (payload.lastPreviewData && payload.lastPreviewData.rows) {
			currentState.wizardModel.sampleRows = payload.lastPreviewData.rows;
		}
		if (
			payload.detection &&
			payload.detection.strategy &&
			(!currentState.wizardModel.pagination || !currentState.wizardModel.pagination.assistLocked)
		) {
			selectedPaginationStrategy = normalizePaginationStrategy(payload.detection.strategy);
		}
		renderAll();
	}

	async function pollSelectionState() {
		try {
			const response = await sendMessage({ selection_pick: true });
			const payload = response && response.response ? response.response : response;
			applyWizardPayload(payload);

			const model = currentState.wizardModel;
			const fieldCount = model.fields.length;

			if (currentPollPurpose === "card" && model.cardsFound > 0) {
				setCardSelectionArmed(false);
				stopSelectionPolling();
			}
			if (currentPollPurpose === "field" && fieldCount > lastPolledFieldCount) {
				stopSelectionPolling();
			}
			if (currentPollPurpose === "paginationAssist" && model.pagination && model.pagination.assistRef) {
				const currentAssistSelector = getAssistSelector(model);
				const isNewSelection = !!currentAssistSelector && currentAssistSelector !== paginationAssistBaselineSelector;
				if (!isNewSelection) {
					lastPolledFieldCount = fieldCount;
					return;
				}
				setPaginationSelectionArmed(false);
				byId("assistBox").classList.add("hidden");
				setPaginationHint("Pagination recorded. Click Test and continue.");
				stopSelectionPolling();
			}

			lastPolledFieldCount = fieldCount;
		} catch (e) {
			console.debug("[LS] Selection poll failed:", e && e.message ? e.message : String(e));
		}
	}

	function startSelectionPolling(purpose) {
		stopSelectionPolling();
		currentPollPurpose = purpose;
		lastPolledFieldCount = currentState.wizardModel.fields.length;
		paginationAssistBaselineSelector = purpose === "paginationAssist" ? getAssistSelector(currentState.wizardModel) : null;
		selectionPollTimer = setInterval(pollSelectionState, 700);
	}

	function unwrapActionResponse(response, fallbackMessage) {
		if (!response) {
			throw new Error(fallbackMessage || "No response received.");
		}
		if (response.ok === false) {
			throw new Error(response.error || fallbackMessage || "Request failed.");
		}
		const payload = response && response.response ? response.response : response;
		if (payload && typeof payload === "object" && payload.ok === false) {
			throw new Error(payload.error || fallbackMessage || "Request failed.");
		}
		return payload;
	}

	async function clearStaleAutoModeIfPresent() {
		const cancelResponse = await sendMessage({
			mode_cancel: true,
			tabId: currentState && typeof currentState.tabId === "number" ? currentState.tabId : null
		});
		if (cancelResponse && cancelResponse.ok === false) {
			throw new Error(cancelResponse.error || "Could not clear previous mode state.");
		}
		if (cancelResponse && cancelResponse.state) {
			applyIncomingSidebarState(cancelResponse.state, "clear_stale_auto_mode");
			renderAll();
		}
	}

	async function startSelectionMode(mode, options) {
		ensureManualModeSelected();
		try {
			if (mode !== "field" && manualAddFieldPromptOpen) {
				clearManualAddFieldPromptState();
			}
			const stepId = mode === "paginationAssist" ? "paginationScroll" : "dataSetup";
			if (mode !== "paginationAssist") {
				setPaginationSelectionArmed(false);
			}
			if (mode === "paginationAssist") {
				setPaginationSelectionArmed(true);
			}
			if (mode === "card") {
				setCardSelectionArmed(true);
			}
			if (mode === "paginationAssist") {
				currentState.wizardModel.pagination.decisionChoice = "yes";
				clearPaginationMoveConfirmation();
			}
			setStepStatus(stepId, "in_progress");
			await persistWizardState();
			const config = options || {};
			const selectionStartRequest = {
				selection_start: true,
				selectionMode: mode,
				resetPaginationAssist: !!config.resetPaginationAssist,
				// Send the full current wizardModel so the content script
				// picks up the user's manualMode (Locations vs General) and any
				// fields / cardPattern already set.  Without this, the content
				// script defaults to "locations" and its reply clobbers the
				// sidebar's mode back to the default.
				wizardModel: currentState && currentState.wizardModel
					? JSON.parse(JSON.stringify(currentState.wizardModel))
					: undefined
			};
			if (mode === "field") {
				const fieldDraftName = normalizeFieldDraftName(config.fieldDraftName);
				if (fieldDraftName) {
					selectionStartRequest.fieldDraftName = fieldDraftName;
				}
			}
			let response = await sendMessage(selectionStartRequest);
			let rawErrorMessage = "";
			try {
				const responsePayload = response && response.response ? response.response : response;
				rawErrorMessage = String((response && response.error) || (responsePayload && responsePayload.error) || "");
			} catch (e) {
				rawErrorMessage = "";
			}
			const shouldAttemptRecovery = /another mode is active/i.test(rawErrorMessage);
			if (shouldAttemptRecovery) {
				await clearStaleAutoModeIfPresent();
				response = await sendMessage(selectionStartRequest);
			}
			const payload = unwrapActionResponse(response, "Could not start selection mode.");
			applyWizardPayload(payload);
			startSelectionPolling(mode);
		} catch (error) {
			stopSelectionPolling();
			if (mode === "paginationAssist") {
				setPaginationSelectionArmed(false);
			}
			throw error;
		}
	}

	function needsPaginationAssist() {
		if (!currentState || !currentState.wizardModel || !currentState.wizardModel.pagination) {
			return false;
		}
		const pagination = currentState.wizardModel.pagination;
		return pagination.userFirstSelection !== false && !pagination.noPagination && !pagination.assistRef;
	}

	function ensureManualModeSelected() {
		if (selectedMode !== MODE_MANUAL) {
			throw new Error("Switch to Manual Picker mode to use this action.");
		}
	}

	async function syncSelectionSnapshotOnce() {
		const response = await sendMessage({ selection_pick: true });
		const payload = unwrapActionResponse(response, "Could not read selection state.");
		applyWizardPayload(payload);
		return payload;
	}

	async function ensurePaginationAssistSelection() {
		if (!needsPaginationAssist()) {
			return;
		}
		currentState.wizardModel.pagination.decisionChoice = "yes";
		currentState.wizardModel.pagination.noPagination = false;
		setPaginationSelectionArmed(false);
		setPaginationHint("Click Select from page, then choose the actual Next, page number, or Load More control once.");
		await persistWizardState();
		renderPagination();
	}

	function buildWizardRunId() {
		return "wizard_run_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
	}

	function pickActiveWizardRun(activeScrapes) {
		const tabId = currentState && typeof currentState.tabId === "number" ? currentState.tabId : null;
		let selected = null;
		Object.keys(activeScrapes || {}).forEach(function(runId) {
			const run = activeScrapes[runId];
			if (!run || run.requestKey !== "wizard_scrape_all") {
				return;
			}
			if (tabId !== null && run.tabId !== tabId) {
				return;
			}
			if (!selected) {
				selected = run;
				return;
			}
			const selectedTs = new Date(selected.startedAt || 0).getTime();
			const runTs = new Date(run.startedAt || 0).getTime();
			if (runTs >= selectedTs) {
				selected = run;
			}
		});
		return selected;
	}

	async function refreshScrapeStatusFromWorker() {
		const response = await sendMessage({ scrape_status: true });
		const payload = response && response.response ? response.response : response;
		const activeRun = pickActiveWizardRun((payload && payload.activeScrapes) || {});
		if (activeRun) {
			activeWizardRunId = activeRun.runId || activeWizardRunId;
			activeWizardRunStatus = activeRun.runStatus || "running";
			activeWizardRunProgress = {
				pagesScraped: activeRun.pagesScraped || 0,
				rowsCollected: activeRun.rowsCollected || 0,
				currentUrl: activeRun.currentUrl || "",
				maxPages: activeRun.maxPages || 0,
				startedAt: activeRun.startedAt || null
			};
			lastRunPagesScraped = activeWizardRunProgress.pagesScraped || lastRunPagesScraped;
			renderScrapeControls();
			return;
		}

		if (!scrapeAllInFlight) {
			if (activeWizardRunProgress.pagesScraped > 0) {
				lastRunPagesScraped = activeWizardRunProgress.pagesScraped;
			}
			const partialResponse = await sendMessage({
				scrape_get_partial_rows: true,
				tabId: currentState && typeof currentState.tabId === "number" ? currentState.tabId : null
			});
			const partialPayload = partialResponse && partialResponse.response ? partialResponse.response : partialResponse;
			lastExportRunId = partialPayload && partialPayload.runId ? partialPayload.runId : null;
			lastExportRowCount = partialPayload && typeof partialPayload.rowCount === "number" ? partialPayload.rowCount : 0;
			if (currentState) {
				currentState.storageWarning = partialPayload && partialPayload.storageWarning ? partialPayload.storageWarning : null;
			}
			if (lastExportRowCount === 0) {
				lastRunPagesScraped = 0;
			}
			activeWizardRunId = null;
			activeWizardRunStatus = null;
			activeWizardRunProgress = {
				pagesScraped: 0,
				rowsCollected: 0,
				currentUrl: "",
				maxPages: 0,
				startedAt: null
			};
			renderScrapeControls();
		}
	}

	function startScrapeRunPolling() {
		if (scrapeRunPollTimer) {
			return;
		}
		// Steady-cadence polling while a scrape is active.  The original
		// implementation doubled the interval on every poll (1s → 2s → 4s → 8s
		// → 10s...) which meant that within ~25s of a run starting the sidebar
		// was only reading worker state every 10 seconds.  Since a single page
		// scrape typically takes 2-5s, the worker often completed 2-3 pages
		// between polls, which showed up in the UI as the pages counter
		// "jumping" from 3 → 5 and the locations counter appearing out of sync
		// with pages (both values *are* written atomically in storage — the
		// user was just seeing a stale snapshot).  A fixed 750ms cadence keeps
		// the UI smooth without meaningfully adding storage load.
		var POLL_INTERVAL_MS = 750;
		function schedulePoll() {
			scrapeRunPollTimer = setTimeout(function() {
				refreshScrapeStatusFromWorker().catch(function(e) {
					console.debug("[LS] Scrape poll failed:", e && e.message ? e.message : String(e));
				}).finally(function() {
					if (scrapeRunPollTimer !== null) {
						schedulePoll();
					}
				});
			}, POLL_INTERVAL_MS);
		}
		schedulePoll();
	}

	function stopScrapeRunPolling() {
		if (scrapeRunPollTimer) {
			clearTimeout(scrapeRunPollTimer);
			scrapeRunPollTimer = null;
		}
	}

	function setPaginationHint(text) {
		byId("paginationHint").textContent = text;
	}

	function clearPaginationMoveConfirmation() {
		setManualPaginationLifecycle({
			confirmationPending: false
		});
		pendingPaginationTest = null;
		const box = byId("paginationMoveConfirmBox");
		if (box) {
			box.classList.add("hidden");
			box.dataset.attemptId = "";
		}
	}

	function getPaginationFailureReason(payload) {
		const details = payload && typeof payload === "object" ? payload : {};
		const stopReason = String(details.stopReason || details.reason || "");
		const actionReason = String(details.actionReason || "");
		const verification = details.verification && typeof details.verification === "object"
			? details.verification
			: null;
		const attempts = Array.isArray(details.attempts) ? details.attempts : [];
		if (details.failureDetail) {
			return String(details.failureDetail);
		}
		if (actionReason === "not_found") {
			return "The saved pagination control could not be found on the page.";
		}
		if (actionReason === "hidden" || actionReason === "disabled") {
			return "The saved pagination control was visible but not clickable.";
		}
		if (verification && verification.success === false) {
			if (verification.contentChanged === false) {
				return "The control clicked, but the list content stayed the same.";
			}
			if (verification.urlChanged === false && verification.domMutated === false) {
				return "No page movement was detected after the click.";
			}
			if (verification.pageNumberChanged === false) {
				return "The page changed, but the page number did not advance.";
			}
		}
		if (stopReason === "pagination_out_of_sequence") {
			return "The next page number did not advance in order.";
		}
		if (stopReason === "page_loop_detected" || stopReason === "content_loop_detected" || stopReason === "pagination_loop_detected") {
			return "Pagination kept returning the same content, so the run stopped to avoid a loop.";
		}
		if (stopReason === "no_new_rows_detected") {
			return "The page advanced, but no new rows appeared.";
		}
		if (stopReason === "tab_lost" || stopReason === "tab_navigation_reset") {
			return "The page reloaded or changed while pagination was being tested.";
		}
		if (attempts.length > 0) {
			return "Pagination tried " + attempts.length + " candidate actions, but none produced a usable next page.";
		}
		return "";
	}

	function getPaginationRecoverySuggestion(payload) {
		const details = payload && typeof payload === "object" ? payload : {};
		const stopReason = String(details.stopReason || details.reason || "");
		const actionReason = String(details.actionReason || "");
		const verification = details.verification && typeof details.verification === "object"
			? details.verification
			: null;
		if (actionReason === "not_found") {
			return "Click Select from page and choose the actual Next, page number, or Load More control again.";
		}
		if (actionReason === "hidden" || actionReason === "disabled") {
			return "Try a different control, or switch the pagination type in Advanced and test again.";
		}
		if (verification && verification.contentChanged === false) {
			return "Try another pagination type or re-pick the control if the website uses a different Next, page number, or Load More control.";
		}
		if (stopReason === "pagination_out_of_sequence") {
			return "Re-pick the control and test once more before scraping all pages.";
		}
		if (stopReason === "page_loop_detected" || stopReason === "content_loop_detected" || stopReason === "pagination_loop_detected") {
			return "Re-pick the pagination control or scrape this page only if the site is not exposing a real next page.";
		}
		if (stopReason === "no_new_rows_detected") {
			return "If the site loads slowly, test again after waiting a moment or choose a different pagination type.";
		}
		return "Click Select from page and choose the actual Next, page number, or Load More control once, then test again.";
	}

	function getPaginationConfirmationPrompt(testContext) {
		const payload = testContext && testContext.lastTestPayload ? testContext.lastTestPayload : null;
		const strategy = testContext && testContext.strategy ? testContext.strategy : resolveEffectivePaginationStrategy(testContext);
		const reason = getPaginationFailureReason(payload);
		const isLoadMore = strategy === "clickMore";
		if (reason) {
			return (isLoadMore
				? "Did the list load more items?"
				: "Did the page move to the next page?") + " If not, the last signal was: " + reason;
		}
		return isLoadMore
			? "Did the list load more items?"
			: "Did the page move to the next page?";
	}

	function showPaginationMoveConfirmation(testContext) {
		setManualPaginationLifecycle({
			testing: false,
			confirmationPending: true,
			restoring: false
		});
		pendingPaginationTest = Object.assign({}, testContext || {});
		const box = byId("paginationMoveConfirmBox");
		const text = byId("paginationMoveConfirmText");
		if (box) {
			box.classList.remove("hidden");
			box.dataset.attemptId = String(pendingPaginationTest.attemptId || "");
		}
		if (text) {
			text.textContent = getPaginationConfirmationPrompt(pendingPaginationTest);
		}
	}

	function isLatestPaginationAttempt(attemptId) {
		return !!(
			pendingPaginationTest &&
			pendingPaginationTest.attemptId &&
			pendingPaginationTest.attemptId === attemptId
		);
	}

	function hasPaginationConfigured() {
		const pagination = currentState && currentState.wizardModel ? (currentState.wizardModel.pagination || {}) : {};
		const hasSavedAssist = !!(pagination.assistRef && pagination.assistRef.selector);
		const testConfirmed = pagination.testConfirmed === true;
		return !pagination.noPagination && hasSavedAssist && testConfirmed;
	}

	function requiresPaginationRepickBeforeScrape() {
		if (!currentState || !currentState.wizardModel || !currentState.wizardSteps) {
			return false;
		}
		const pagination = currentState.wizardModel.pagination || {};
		const paginationStepDone = currentState.wizardSteps.paginationScroll === "done";
		return paginationStepDone && !pagination.noPagination && !hasPaginationConfigured();
	}

	async function refreshStateFromWorker() {
		const response = await sendMessage({
			sidebar_get_state: true
		});
		applySidebarBootstrapPayload(response);
		renderAll();
	}

	async function refreshActiveTabContext(options) {
		const config = options || {};
		if (shouldSuppressCurrentTabRefresh(config.tabId)) {
			const suppressedHint = await getActiveTabUrlHint();
			if (suppressedHint) {
				activeTabUrlHint = suppressedHint;
				renderHomeTarget();
			}
			return;
		}
		const nextHint = await getActiveTabUrlHint();
		if (nextHint) {
			activeTabUrlHint = nextHint;
		}
		await refreshStateFromWorker();
	}

	function scheduleActiveTabContextRefresh(options) {
		const config = options || {};
		if (shouldSuppressCurrentTabRefresh(config.tabId)) {
			return;
		}
		if (activeTabContextRefreshTimer) {
			clearTimeout(activeTabContextRefreshTimer);
		}
		activeTabContextRefreshTimer = setTimeout(function() {
			activeTabContextRefreshTimer = null;
			if (shouldSuppressCurrentTabRefresh(config.tabId)) {
				getActiveTabUrlHint().then(function(nextHint) {
					if (nextHint) {
						activeTabUrlHint = nextHint;
						renderHomeTarget();
					}
				}).catch(function() {
					// ignore passive hint refresh failures
				});
				return;
			}
			refreshActiveTabContext(config).catch(function(error) {
				console.debug("[LS] Active tab context refresh failed:", error && error.message ? error.message : String(error));
				renderAll();
			});
		}, 120);
	}

	async function updateFeatureFlags(flagPatch) {
		const response = await sendSidebarStateUpdate({
			source: "feature_flags_update",
			extraPayload: {
				featureFlags: flagPatch || {}
			}
		});
		if (!response || response.ok === false) {
			throw new Error(response && response.error ? response.error : "Could not save feature flags.");
		}
		currentFeatureFlags = response.state && response.state.featureFlags && typeof response.state.featureFlags === "object"
			? Object.assign({}, response.state.featureFlags)
			: Object.assign({}, currentFeatureFlags || {}, flagPatch || {});
		return currentFeatureFlags;
	}

	async function restorePaginationTestOrigin(originUrl) {
		if (!originUrl) {
			return { ok: true, restoredUrl: null };
		}
		let lastPayload = null;
		for (let attempt = 1; attempt <= 2; attempt += 1) {
			const response = await sendMessage({
				wizard_restore_test_page: true,
				url: originUrl,
				tabId: currentState && typeof currentState.tabId === "number" ? currentState.tabId : null
			});
			const payload = response && response.response ? response.response : response;
			lastPayload = payload || null;
			if (payload && payload.ok !== false && payload.pageRestored !== false) {
				if (payload.state) {
					applyIncomingSidebarState(payload.state, "wizard_restore_test_page");
				}
				return {
					ok: true,
					restoredUrl: payload.restoredUrl || originUrl
				};
			}
			if (attempt < 2) {
				await delay(1200);
			}
		}
		return {
			ok: false,
			error: lastPayload && (lastPayload.error || lastPayload.restoreReason)
				? (lastPayload.error || lastPayload.restoreReason)
				: "Could not return to the first page."
		};
	}

	async function detectPagination() {
		ensureManualModeSelected();
		setStepStatus("paginationScroll", "in_progress");
		clearPaginationMoveConfirmation();
		if (currentState.wizardModel.pagination.noPagination) {
			currentState.wizardModel.pagination.noPagination = false;
		}
		await persistWizardState();
		const response = await sendMessage({
			pagination_detect: true,
			strategy: selectedPaginationStrategy || null
		});
		const payload = response && response.response ? response.response : response;
		applyWizardPayload(payload);
		if (payload && payload.detection) {
			const suggestion = payload.detection.suggestionLabel || "none";
			const confidence = payload.detection.confidence || "low";
			setPaginationHint("Suggested: " + suggestion.replace(/([A-Z])/g, " $1").trim() + " (" + confidence + " confidence)");
			if (payload.detection.needsAssistance) {
				byId("assistBox").classList.remove("hidden");
				byId("assistHint").textContent = "Hover and click the actual Next, page number, or Load More control once.";
			}
		}
		await persistWizardState();
	}

	async function testPaginationAndContinue() {
		ensureManualModeSelected();
		setManualPaginationLifecycle({
			testing: true,
			confirmationPending: false,
			restoring: false
		});
		setStepStatus("paginationScroll", "in_progress");
		setPaginationHint("Testing pagination...");
		clearPaginationMoveConfirmation();
		await persistWizardState();
		try {
			try {
				await syncSelectionSnapshotOnce();
			} catch (e) {
				// ignore sync hiccup and continue with local state
			}
			// Derive page-1 URL robustly.
			// Prefer currentState.url; fall back to the tab-url hint captured
			// at bootstrap time.  Strip any page-number query param so we always
			// navigate back to the real first page even when the user began testing
			// from e.g. ?listPage=1 (which some sites treat as "page 1" explicitly).
			const rawOriginUrl = (currentState && currentState.url) || activeTabUrlHint || "";
			const testOriginUrl = (function(raw) {
				if (!raw) return null;
				try {
					const PAGE_PARAM_KEYS = [
						"page", "Page", "pageNumber", "page_number", "pageNum", "page_num",
						"pagenum", "pageno", "page_no", "pg", "paged", "sf_paged", "listPage",
						"listpage", "_pagination", "pagination", "index", "Index",
						"pageIndex", "page_index", "p"
					];
					const u = new URL(raw);
					// Remove any query param that looks like a page-number indicator
					// whose value is a positive integer.
					for (const key of PAGE_PARAM_KEYS) {
						const val = u.searchParams.get(key);
						if (val !== null) {
							const n = Number(val);
							if (Number.isFinite(n) && n > 0) {
								u.searchParams.delete(key);
							}
						}
					}
					u.hash = "";
					return u.toString();
				} catch (e) {
					return raw;
				}
			})(rawOriginUrl);
			if (currentState.wizardModel.pagination.noPagination) {
				resetManualPaginationLifecycle();
				setStepStatus("paginationScroll", "done");
				const nextNoPagination = stepAfter("paginationScroll");
				if (nextNoPagination) {
					openStep(nextNoPagination);
				}
				setPaginationHint("We will scrape this page only.");
				await persistWizardState();
				return;
			}

			if (needsPaginationAssist()) {
				setManualPaginationLifecycle({
					testing: false
				});
				await ensurePaginationAssistSelection();
				return;
			}
			const preTestPaginationSnapshot = buildPaginationSnapshotFromModel(currentState.wizardModel);

			const response = await sendMessage({
				pagination_advance: true,
				strategy: selectedPaginationStrategy || null
			});
			const payload = response && response.response ? response.response : response;
			applyWizardPayload(payload);

			if (payload && payload.stopReason === "no_pagination") {
				clearPaginationMoveConfirmation();
				currentState.wizardSteps.paginationScroll = "done";
				await persistWizardState();
				resetManualPaginationLifecycle();
				setStepStatus("paginationScroll", "done");
				const nextNoPagination = stepAfter("paginationScroll");
				if (nextNoPagination) {
					openStep(nextNoPagination);
				}
				setPaginationHint("We will scrape this page only.");
				renderAll();
				return;
			}
			if (payload && payload.stopReason === "last_page_reached") {
				clearPaginationMoveConfirmation();
				currentState.wizardSteps.paginationScroll = "done";
				await persistWizardState();
				resetManualPaginationLifecycle();
				setStepStatus("paginationScroll", "done");
				const nextLastPage = stepAfter("paginationScroll");
				if (nextLastPage) {
					openStep(nextLastPage);
				}
				setPaginationHint("Pagination is already at the last page.");
				renderAll();
				return;
			}

			if (payload && payload.needsCardRepick) {
				resetManualPaginationLifecycle();
				clearPaginationMoveConfirmation();
				setPaginationHint("Card match was weak on new pages. Please re-pick one card.");
				setStepStatus("dataSetup", "in_progress");
				openStep("dataSetup");
				await persistWizardState();
				return;
			}
			if (payload && payload.advanced === false) {
				resetManualPaginationLifecycle();
				clearPaginationMoveConfirmation();
				const failureReason = getPaginationFailureReason(payload);
				const suggestion = getPaginationRecoverySuggestion(payload);
				setPaginationHint((failureReason || "Pagination test could not confirm movement.") + " " + suggestion);
				const advancedPanel = byId("paginationAdvancedPanel");
				if (advancedPanel) {
					advancedPanel.open = true;
				}
				await persistWizardState();
				return;
			}

			paginationTestAttemptSeq += 1;
			showPaginationMoveConfirmation({
				attemptId: paginationTestAttemptSeq,
				testOriginUrl: testOriginUrl,
				paginationSnapshot: preTestPaginationSnapshot,
				strategy: selectedPaginationStrategy || null,
				lastTestPayload: payload || null,
				lastTestAt: Date.now()
			});
			setPaginationHint(getPaginationConfirmationPrompt({
				strategy: selectedPaginationStrategy || null,
				lastTestPayload: payload || null
			}));
			await persistWizardState();
		} catch (error) {
			resetManualPaginationLifecycle();
			throw error;
		}
	}

	async function confirmPaginationMoveYes() {
		if (!pendingPaginationTest || !pendingPaginationTest.attemptId) {
			return;
		}
		const attemptId = pendingPaginationTest.attemptId;
		if (!isLatestPaginationAttempt(attemptId)) {
			return;
		}
		const testContext = Object.assign({}, pendingPaginationTest || {});
		// Defence in depth: the capture in testPaginationAndContinue already
		// strips page-number params, but re-apply the strip here in case the
		// stored value carries any trailing page param (e.g. from a legacy
		// session or a race during state propagation).  This guarantees we
		// ALWAYS restore to the real first page, never to "current-1".
		const testOriginUrl = (function(url) {
			if (!url) return null;
			try {
				const PAGE_PARAM_KEYS = [
					"page", "Page", "pageNumber", "page_number", "pageNum", "page_num",
					"pagenum", "pageno", "page_no", "pg", "paged", "sf_paged", "listPage",
					"listpage", "_pagination", "pagination", "index", "Index",
					"pageIndex", "page_index", "p", "offset", "start", "from"
				];
				const u = new URL(url);
				for (const key of PAGE_PARAM_KEYS) {
					const val = u.searchParams.get(key);
					if (val !== null) {
						const n = Number(val);
						if (Number.isFinite(n) && n >= 0) {
							u.searchParams.delete(key);
						}
					}
				}
				u.hash = "";
				return u.toString();
			} catch (e) {
				return url;
			}
		})(testContext.testOriginUrl || null);
		const snapshot = testContext.paginationSnapshot || null;
		const effectiveStrategy = resolveEffectivePaginationStrategy(testContext);
		setManualPaginationLifecycle({
			testing: false,
			confirmationPending: false,
			restoring: !isNonRewindPaginationStrategy(effectiveStrategy)
		});
		clearPaginationMoveConfirmation();
		if (snapshot) {
			applyPaginationSnapshot(snapshot, { resetLastPageNumber: true });
			await persistWizardState();
		}
		if (isNonRewindPaginationStrategy(effectiveStrategy)) {
			resetManualPaginationLifecycle();
			if (snapshot) {
				applyPaginationSnapshot(snapshot, { resetLastPageNumber: false });
			}
			currentState.wizardModel.pagination.testConfirmed = true;
			if (!hasPaginationConfigured()) {
				setStepStatus("paginationScroll", "in_progress");
				openStep("paginationScroll");
				setPaginationHint("Please click the pagination control once, then Test and continue.");
				await persistWizardState();
				await ensurePaginationAssistSelection();
				return;
			}
			// Persist done state before resetting lifecycle (same race-prevention as rewind path)
			currentState.wizardSteps.paginationScroll = "done";
			await persistWizardState();
			resetManualPaginationLifecycle();
			setStepStatus("paginationScroll", "done");
			const nextLoadMore = stepAfter("paginationScroll");
			if (nextLoadMore) {
				openStep(nextLoadMore);
			}
			setPaginationHint("Great. Load more is saved. Start scrape will continue from this list and load more automatically.");
			renderAll();
			return;
		}
		setPaginationHint("Great. Returning to the first page. This may take a few seconds on slow websites.");
		const restoreResult = await restorePaginationTestOrigin(testOriginUrl);
		// Re-apply the pre-test snapshot regardless of whether restore succeeded.
		// restorePaginationTestOrigin calls applyIncomingSidebarState internally,
		// which can overwrite assistRef/testConfirmed with the restored-page state
		// (which may not yet have those values persisted).  We always re-apply the
		// snapshot so the confirmed pagination config is guaranteed to be present.
		if (snapshot) {
			applyPaginationSnapshot(snapshot, { resetLastPageNumber: true });
			// snapshot was captured before the test so testConfirmed was false;
			// force it true now that the user has confirmed.
			currentState.wizardModel.pagination.testConfirmed = true;
		}
		if (!restoreResult.ok) {
			// Restore failed (e.g. URL mismatch, timeout, navigation error) but
			// the user has already confirmed pagination works — do NOT abort back
			// to step 2.  Log a soft warning and continue advancing to step 3.
			// The scraper will handle starting from the current page position.
			console.debug("[LS] Could not restore to page 1 after pagination confirm:", restoreResult.error || "unknown");
		}
		// Persist paginationScroll="done" to the SW BEFORE resetting the lifecycle.
		// Without this, a stale push from an earlier persistWizardState (which had
		// paginationScroll="in_progress") can arrive after resetManualPaginationLifecycle(),
		// find no continuity hold, and overwrite currentState with the old value —
		// undoing the setStepStatus below and leaving Step 3 muted.
		currentState.wizardSteps.paginationScroll = "done";
		await persistWizardState();
		resetManualPaginationLifecycle();
		setStepStatus("paginationScroll", "done");
		const next = stepAfter("paginationScroll");
		if (next) {
			openStep(next);
		}
		const paginationHintMsg = restoreResult.ok
			? "Pagination saved: Start scrape will scrape all pages."
			: "Pagination saved. Note: could not return to page 1 — scrape will start from the current page.";
		setPaginationHint(paginationHintMsg);
		renderAll();
	}

	async function confirmPaginationMoveNo() {
		if (!pendingPaginationTest || !pendingPaginationTest.attemptId) {
			return;
		}
		const attemptId = pendingPaginationTest.attemptId;
		if (!isLatestPaginationAttempt(attemptId)) {
			return;
		}
		const testContext = Object.assign({}, pendingPaginationTest || {});
		resetManualPaginationLifecycle();
		clearPaginationMoveConfirmation();
		clearPaginationAssistLocalState(true);
		setStepStatus("paginationScroll", "in_progress");
		await persistWizardState();
		setPaginationSelectionArmed(false);
		const failureReason = getPaginationFailureReason(testContext.lastTestPayload);
		const suggestion = getPaginationRecoverySuggestion(testContext.lastTestPayload);
		setPaginationHint((failureReason || "Pagination did not move.") + " " + suggestion);
		const advancedPanel = byId("paginationAdvancedPanel");
		if (advancedPanel) {
			advancedPanel.open = true;
		}
		renderPagination();
	}

	async function chooseNoPagination() {
		resetManualPaginationLifecycle();
		clearPaginationMoveConfirmation();
		clearPaginationAssistLocalState(false);
		setPaginationSelectionArmed(false);
		currentState.wizardModel.pagination.decisionChoice = "no";
		currentState.wizardModel.pagination.noPagination = true;
		currentState.wizardModel.pagination.testConfirmed = false;
		selectedPaginationStrategy = null;
		setStepStatus("paginationScroll", "done");
		byId("assistBox").classList.add("hidden");
		setPaginationHint("We will scrape this page only.");
		await persistWizardState();
		renderPagination();
		const next = stepAfter("paginationScroll");
		if (next) {
			openStep(next);
		}
	}

	async function scrapeThisPage() {
		const runStartedAt = Date.now();
		lastCompletedDurationSeconds = null;
		ensureManualModeSelected();
		setStepStatus("scrape", "in_progress");
		await persistWizardState();
		const response = await sendMessage({ wizard_scrape_page: true });
		const payload = response && response.response ? response.response : response;
		applyWizardPayload(payload);
		const rows = payload && Array.isArray(payload.rows) ? payload.rows : [];
		const rowCount = payload && typeof payload.rowCount === "number" ? payload.rowCount : rows.length;
		lastExportRunId = payload && payload.runId ? payload.runId : lastExportRunId;
		lastExportRowCount = rowCount;
		lastRunPagesScraped = rowCount > 0 ? 1 : 0;
		currentState.wizardModel.sampleRows = rows.slice(0, PREVIEW_LIMIT);
		renderPreviewTable(currentState.wizardModel.sampleRows);

		if (payload && payload.extractionMode === "no_cards") {
			lastCompletedDurationSeconds = null;
			renderScrapeHint("No items matched on this page. Please go back to Data Setup and select one location card again.");
			setStepStatus("dataSetup", "in_progress");
			openStep("dataSetup");
			await persistWizardState();
			return;
		}

		if (payload && payload.autoDefaultUsed) {
			renderScrapeHint("Done. Collected " + rowCount + " rows using automatic name and address fields.");
		} else {
			renderScrapeHint("Done. Collected " + rowCount + " rows from this page.");
		}
		setStepStatus("scrape", "done");
		lastCompletedDurationSeconds = Math.max(1, Math.round((Date.now() - runStartedAt) / 1000));
		renderScrapeControls();
		await persistWizardState();
	}

	async function scrapeAllPages() {
		const runStartedAt = Date.now();
		lastCompletedDurationSeconds = null;
		ensureManualModeSelected();
		setStepStatus("scrape", "in_progress");
		await persistWizardState();
		const runId = buildWizardRunId();
		activeWizardRunId = runId;
		activeWizardRunStatus = "running";
		activeWizardRunProgress = {
			pagesScraped: 0,
			rowsCollected: 0,
			currentUrl: "",
			maxPages: MANUAL_RUN_MAX_PAGES,
			startedAt: new Date().toISOString()
		};
		scrapeAllInFlight = true;
		renderScrapeHint("Scraping started...");
		renderScrapeControls();
		startScrapeRunPolling();

		try {
			const response = await sendMessage({
				wizard_scrape_all: true,
				runId: runId,
				strategy: selectedPaginationStrategy || null,
				maxPages: MANUAL_RUN_MAX_PAGES
			});
			const payload = response && response.response ? response.response : response;
			const rows = payload && Array.isArray(payload.rows) ? payload.rows : [];
			const pages = payload && payload.pagesScraped ? payload.pagesScraped : 0;
			const stopReason = payload && payload.stopReason ? payload.stopReason : "completed";
			const failureDetail = payload && payload.failureDetail ? String(payload.failureDetail) : "";
			lastExportRunId = payload && payload.runId ? payload.runId : lastExportRunId;
			lastExportRowCount = payload && typeof payload.rowCount === "number" ? payload.rowCount : rows.length;
			lastRunPagesScraped = pages;

			renderPreviewTable(rows.slice(0, PREVIEW_LIMIT));
			currentState.wizardModel.sampleRows = rows.slice(0, PREVIEW_LIMIT);

			if (stopReason === "canceled") {
				renderScrapeHint("Canceled. Kept " + lastExportRowCount + " rows across " + pages + " pages.");
			} else if (stopReason === "last_page_reached") {
				renderScrapeHint("Done. Reached the last page and collected " + lastExportRowCount + " rows across " + pages + " pages.");
			} else if (stopReason === "pagination_loop_detected" || stopReason === "page_loop_detected" || stopReason === "content_loop_detected") {
				renderScrapeHint("Stopped to avoid a pagination loop. " + (failureDetail || ("Kept " + lastExportRowCount + " rows across " + pages + " pages.")));
			} else if (stopReason === "pagination_out_of_sequence") {
				renderScrapeHint("Stopped because page order was not sequential. " + (failureDetail || "Please re-pick the pagination control and test again."));
				setStepStatus("paginationScroll", "in_progress");
				openStep("paginationScroll");
			} else if (stopReason === "tab_navigation_reset") {
				renderScrapeHint("Run stopped because the page was refreshed or changed.");
			} else if (stopReason === "no_cards" || stopReason === "no_cards_found") {
				renderScrapeHint("Stopped because no items matched. Please go back to Data Setup and select one location card again.");
				setStepStatus("dataSetup", "in_progress");
				openStep("dataSetup");
				await persistWizardState();
				return;
			} else if (stopReason === "no_new_rows_detected") {
				renderScrapeHint("Stopped because the next page did not add new rows. " + (failureDetail || "Please re-test pagination or scrape this page only."));
				setStepStatus("paginationScroll", "in_progress");
				openStep("paginationScroll");
			} else if (stopReason === "page_limit_reached") {
				renderScrapeHint("Stopped after reaching the current page limit. Collected " + lastExportRowCount + " rows across " + pages + " pages.");
			} else if (stopReason === "row_limit_reached") {
				renderScrapeHint("Stopped after reaching the current row limit. Collected " + lastExportRowCount + " rows across " + pages + " pages.");
			} else if (payload && payload.autoDefaultUsed) {
				renderScrapeHint("Done. Collected " + lastExportRowCount + " rows across " + pages + " pages using automatic name and address fields.");
			} else {
				renderScrapeHint("Done. Collected " + lastExportRowCount + " rows across " + pages + " pages.");
			}
			setStepStatus("scrape", "done");
			const isCompletedRun = stopReason !== "canceled" &&
				stopReason !== "tab_navigation_reset" &&
				stopReason !== "no_cards" &&
				stopReason !== "no_cards_found" &&
				stopReason !== "pagination_loop_detected" &&
				stopReason !== "page_loop_detected" &&
				stopReason !== "content_loop_detected" &&
				stopReason !== "no_new_rows_detected" &&
				stopReason !== "pagination_out_of_sequence";
			lastCompletedDurationSeconds = isCompletedRun
				? Math.max(1, Math.round((Date.now() - runStartedAt) / 1000))
				: null;
			renderScrapeControls();
			// Auto-download XLSX when scrape completes with data
			if (isCompletedRun && lastExportRowCount > 0) {
				try {
					await exportPartialRowsXlsx();
				} catch (xlsxErr) {
					// Non-fatal: user can still download manually via the button
				}
			}
			await persistWizardState();
		} finally {
			scrapeAllInFlight = false;
			stopScrapeRunPolling();
			activeWizardRunId = null;
			activeWizardRunStatus = null;
			activeWizardRunProgress = {
				pagesScraped: 0,
				rowsCollected: 0,
				currentUrl: "",
				maxPages: 0,
				startedAt: null
			};
			renderScrapeControls();
		}
	}

	async function startScrape() {
		ensureManualModeSelected();
	if (requiresPaginationRepickBeforeScrape()) {
		// requiresPaginationRepickBeforeScrape is true when paginationScroll=done
		// but hasPaginationConfigured() is false (usually because assistRef.selector
		// was wiped by a delayed state push after resetManualPaginationLifecycle).
		// If the user already confirmed pagination works (testConfirmed=true), trust
		// that and proceed to scrapeAllPages — do NOT bounce back to step 2.
		const pagination = currentState && currentState.wizardModel
			? (currentState.wizardModel.pagination || {})
			: {};
		if (pagination.testConfirmed === true) {
			await scrapeAllPages();
			return;
		}
		setStepStatus("paginationScroll", "in_progress");
		openStep("paginationScroll");
		setPaginationHint("Please click the pagination control once, then Test and continue.");
		await persistWizardState();
		await ensurePaginationAssistSelection();
		return;
	}
		if (hasPaginationConfigured()) {
			await scrapeAllPages();
			return;
		}
		await scrapeThisPage();
	}

	async function pauseScrapeRun() {
		if (!activeWizardRunId) {
			return;
		}
		const response = await sendMessage({
			scrape_pause: true,
			runId: activeWizardRunId
		});
		if (response && response.ok) {
			activeWizardRunStatus = "paused";
			renderScrapeHint("Scraping paused.");
			renderScrapeControls();
		}
	}

	async function resumeScrapeRun() {
		if (!activeWizardRunId) {
			return;
		}
		const response = await sendMessage({
			scrape_resume: true,
			runId: activeWizardRunId
		});
		if (response && response.ok) {
			activeWizardRunStatus = "running";
			renderScrapeHint("Scraping resumed.");
			renderScrapeControls();
		}
	}

	async function cancelScrapeRun() {
		if (!activeWizardRunId) {
			return;
		}
		const response = await sendMessage({
			scrape_cancel: true,
			runId: activeWizardRunId
		});
		if (response && response.ok) {
			activeWizardRunStatus = "canceled";
			renderScrapeHint("Cancel requested. Finishing current page...");
			renderScrapeControls();
		}
	}

	async function tryAgainDataSetup() {
		stopSelectionPolling();
		await sendMessage({
			selection_clear: true,
			resetWizard: true
		});
		clearManualAddFieldPromptState();
		setCardSelectionArmed(false);
		setPaginationSelectionArmed(false);
		lastExportRunId = null;
		lastExportRowCount = 0;
		lastRunPagesScraped = 0;
		lastCompletedDurationSeconds = null;
		currentState.wizardModel = defaultWizardModel();
		setStepStatus("dataSetup", "in_progress");
		await persistWizardState();
		renderAll();
	}

	function wireStepHeaders() {
		document.querySelectorAll(".step-head").forEach(function(button) {
			button.addEventListener("click", function() {
				openStep(button.dataset.open);
			});
		});
	}

	function wireActions() {
		function openOptionsPageIntoStatus() {
			chrome.runtime.openOptionsPage(function() {
				if (chrome.runtime.lastError) {
					const message = "Could not open settings: " + chrome.runtime.lastError.message;
					const runnerStatus = byId("modeRunnerStatus");
					if (runnerStatus) {
						runnerStatus.textContent = message;
					} else {
						renderScrapeHint(message);
					}
				}
			});
		}

		byId("homeHelpBtn").addEventListener("click", function() {
			openOptionsPageIntoStatus();
		});

		byId("detailHelpBtn").addEventListener("click", function() {
			openOptionsPageIntoStatus();
		});

		document.querySelectorAll(".state-links-setup-tab").forEach(function(tab) {
			tab.addEventListener("click", function() {
				const setupMode = normalizeStateLinksSetupMode(tab.dataset.stateLinksSetupMode);
				if (currentState) {
					currentState.stateLinksSetupMode = setupMode;
				}
				renderAll();
				persistStateLinksSetupMode(setupMode).catch(function(error) {
					const runnerStatus = byId("modeRunnerStatus");
					if (runnerStatus) {
						runnerStatus.textContent = "Could not switch setup mode: " + error.message;
					}
				});
			});
		});

		document.querySelectorAll(".mode-chip").forEach(function(chip) {
			chip.addEventListener("click", function() {
				sidebarViewMode = VIEW_MODE_DETAIL;
				switchMode(chip.dataset.mode || MODE_MANUAL).catch(function(error) {
					const runnerStatus = byId("modeRunnerStatus");
					if (runnerStatus) {
						runnerStatus.textContent = error.message;
					}
				});
			});
		});

		document.querySelectorAll(".home-mode-card").forEach(function(card) {
			card.addEventListener("click", function() {
				openDetailForMode(card.dataset.homeMode || MODE_MANUAL).catch(function(error) {
					renderScrapeHint("Could not open mode details: " + error.message);
				});
			});
		});

		byId("backHomeBtn").addEventListener("click", function() {
			sidebarViewMode = VIEW_MODE_HOME;
			renderAll();
		});

		byId("modePromptCancelBtn").addEventListener("click", function() {
			resolveModePrompt(false).catch(function(error) {
				renderScrapeHint("Could not respond to prompt: " + error.message);
			});
		});

		byId("modePromptOkBtn").addEventListener("click", function() {
			resolveModePrompt(true).catch(function(error) {
				renderScrapeHint("Could not respond to prompt: " + error.message);
			});
		});

		byId("dropdownInlinePromptCancelBtn").addEventListener("click", function() {
			resolveModePrompt(false).catch(function(error) {
				const statusSub = byId("stateLinksStatusSub");
				if (statusSub) {
					statusSub.textContent = "Could not respond to prompt: " + error.message;
					statusSub.classList.remove("hidden");
				}
			});
		});

		byId("dropdownInlinePromptOkBtn").addEventListener("click", function() {
			resolveModePrompt(true).catch(function(error) {
				const statusSub = byId("stateLinksStatusSub");
				if (statusSub) {
					statusSub.textContent = "Could not respond to prompt: " + error.message;
					statusSub.classList.remove("hidden");
				}
			});
		});

		byId("modePauseBtn").addEventListener("click", function() {
			requestModeSessionControl(MODE_CONTROL_ACTION_PAUSE_RESUME).catch(function(error) {
				const runnerStatus = byId("modeRunnerStatus");
				if (runnerStatus) {
					runnerStatus.textContent = "Could not update pause state: " + error.message;
				}
			});
		});

		byId("modeCancelBtn").addEventListener("click", function() {
			requestModeSessionControl(MODE_CONTROL_ACTION_CANCEL).catch(function(error) {
				const runnerStatus = byId("modeRunnerStatus");
				if (runnerStatus) {
					runnerStatus.textContent = "Could not cancel from sidebar: " + error.message;
				}
			});
		});

		byId("modeDownloadCsvBtn").addEventListener("click", function() {
			requestModeSessionControl(MODE_CONTROL_ACTION_DOWNLOAD_CSV).catch(function(error) {
				const runnerStatus = byId("modeRunnerStatus");
				if (runnerStatus) {
					runnerStatus.textContent = "Could not download CSV: " + error.message;
				}
			});
		});

		byId("modeDownloadXlsxBtn").addEventListener("click", function() {
			requestModeSessionControl(MODE_CONTROL_ACTION_DOWNLOAD_XLSX).catch(function(error) {
				const runnerStatus = byId("modeRunnerStatus");
				if (runnerStatus) {
					runnerStatus.textContent = "Could not download Excel: " + error.message;
				}
			});
		});

		byId("stateLinksSelectBtn").addEventListener("click", function() {
			setManualDecisionArmedAction(null);
			if (selectedMode === MODE_DROP_LINKS) {
				setStateLinksSelectionArmed(false);
				setDropdownSelectionArmed(true);
			} else {
				setDropdownSelectionArmed(false);
				setStateLinksSelectionArmed(true);
			}
			startSelectedModeRun().catch(function(error) {
				setStateLinksSelectionArmed(false);
				setDropdownSelectionArmed(false);
				const runnerStatus = byId("modeRunnerStatus");
				if (runnerStatus) {
					runnerStatus.textContent = error.message;
				}
			});
		});

		byId("stateLinksPauseResumeBtn").addEventListener("click", function() {
			requestModeSessionControl(MODE_CONTROL_ACTION_PAUSE_RESUME).catch(function(error) {
				const runnerStatus = byId("modeRunnerStatus");
				if (runnerStatus) {
					runnerStatus.textContent = "Could not update pause state: " + error.message;
				}
			});
		});

		byId("stateLinksCancelBtn").addEventListener("click", function() {
			setManualDecisionArmedAction(null);
			setStateLinksSelectionArmed(false);
			setDropdownSelectionArmed(false);
			requestModeSessionControl(MODE_CONTROL_ACTION_CANCEL).catch(function(error) {
				const runnerStatus = byId("modeRunnerStatus");
				if (runnerStatus) {
					runnerStatus.textContent = "Could not cancel from sidebar: " + error.message;
				}
			});
		});

		byId("stateLinksDownloadCsvBtn").addEventListener("click", function() {
			requestModeSessionControl(MODE_CONTROL_ACTION_DOWNLOAD_CSV).catch(function(error) {
				const runnerStatus = byId("modeRunnerStatus");
				if (runnerStatus) {
					runnerStatus.textContent = "Could not download CSV: " + error.message;
				}
			});
		});

		byId("stateLinksDownloadXlsxBtn").addEventListener("click", function() {
			requestModeSessionControl(MODE_CONTROL_ACTION_DOWNLOAD_XLSX).catch(function(error) {
				const runnerStatus = byId("modeRunnerStatus");
				if (runnerStatus) {
					runnerStatus.textContent = "Could not download Excel: " + error.message;
				}
			});
		});

		byId("stateLinksAddFieldBtn").addEventListener("click", function() {
			requestModeSessionControl(MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_ADD_FIELD).catch(function(error) {
				const runnerStatus = byId("modeRunnerStatus");
				if (runnerStatus) {
					runnerStatus.textContent = "Could not add field: " + error.message;
				}
			});
		});

		byId("stateLinksPreviewTryAgainBtn").addEventListener("click", function() {
			setManualDecisionArmedAction(null);
			requestModeSessionControl(MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_RESET_PREVIEW).catch(function(error) {
				const runnerStatus = byId("modeRunnerStatus");
				if (runnerStatus) {
					runnerStatus.textContent = "Could not reset preview: " + error.message;
				}
			});
		});

		byId("stateLinksPreviewDoneBtn").addEventListener("click", function() {
			setManualDecisionArmedAction(null);
			requestModeSessionControl(MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_DONE_PREVIEW).catch(function(error) {
				const runnerStatus = byId("modeRunnerStatus");
				if (runnerStatus) {
					runnerStatus.textContent = "Could not continue setup: " + error.message;
				}
			});
		});

		byId("stateLinksManualNextLevelBtn").addEventListener("click", function() {
			setManualDecisionArmedAction(MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_PICK_NEXT_LEVEL);
			renderAll();
			requestModeSessionControl(MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_PICK_NEXT_LEVEL).catch(function(error) {
				setManualDecisionArmedAction(null);
				renderAll();
				const statusSub = byId("stateLinksStatusSub");
				if (statusSub) {
					statusSub.textContent = "Could not start next level selection: " + error.message;
					statusSub.classList.remove("hidden");
				}
			});
		});

		byId("stateLinksManualLocationVisibleBtn").addEventListener("click", function() {
			setManualDecisionArmedAction(MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_LOCATION_VISIBLE);
			renderAll();
			requestModeSessionControl(MODE_CONTROL_ACTION_STATE_LINKS_MANUAL_LOCATION_VISIBLE).catch(function(error) {
				setManualDecisionArmedAction(null);
				renderAll();
				const statusSub = byId("stateLinksStatusSub");
				if (statusSub) {
					statusSub.textContent = "Could not continue to location setup: " + error.message;
					statusSub.classList.remove("hidden");
				}
			});
		});

		byId("dropdownRunBtn").addEventListener("click", function() {
			startSelectedModeRun().catch(function(error) {
				const runnerStatus = byId("modeRunnerStatus");
				if (runnerStatus) {
					runnerStatus.textContent = error.message;
				}
			});
		});

		byId("dropdownStopBtn").addEventListener("click", function() {
			cancelSelectedModeRun().catch(function(error) {
				const runnerStatus = byId("modeRunnerStatus");
				if (runnerStatus) {
					runnerStatus.textContent = error.message;
				}
			});
		});

		byId("selectCardBtn").addEventListener("click", function() {
			clearManualAddFieldPromptState();
			renderDataSetup();
			startSelectionMode("card").catch(function(error) {
				setCardSelectionArmed(false);
				const prompt = byId("dataPrompt");
				prompt.textContent = "Could not start card selection: " + error.message;
				prompt.classList.remove("hidden");
			});
		});

		// Manual-mode toggle (Locations vs General). Allowed only before
		// the user has started picking — after a card pattern is set we lock it
		// because switching mode would invalidate the extraction path.
		const manualModeChips = [byId("manualModeLocationsBtn"), byId("manualModeGeneralBtn")];
		manualModeChips.forEach(function(chip) {
			if (!chip) return;
			chip.addEventListener("click", function() {
				const chosen = chip.getAttribute("data-manual-mode") === "general" ? "general" : "locations";
				const model = currentState.wizardModel || {};
				const existing = model.manualMode === "general" ? "general" : "locations";
				if (chosen === existing) return;
				// Block switch if user has already picked — avoids stale card pattern / fields.
				const hasStarted = (model.cardsFound || 0) > 0 || (Array.isArray(model.fields) && model.fields.length > 0) || !!model.cardPattern;
				if (hasStarted) {
					const prompt = byId("dataPrompt");
					if (prompt) {
						prompt.textContent = "Reset the current setup before switching modes.";
						prompt.classList.remove("hidden");
					}
					return;
				}
				currentState.wizardModel.manualMode = chosen;
				currentState.wizardModel.selectionHint = chosen === "general"
					? "Select one item to scrape."
					: "Select one location card.";
				renderDataSetup();
				persistWizardState().catch(function() { /* best-effort */ });
			});
		});

		byId("addFieldBtn").addEventListener("click", function() {
			openManualAddFieldPrompt();
		});

		byId("addFieldPromptCancelBtn").addEventListener("click", function() {
			closeManualAddFieldPrompt();
		});

		byId("addFieldPromptConfirmBtn").addEventListener("click", function() {
			confirmManualAddFieldPrompt().catch(function(error) {
				manualAddFieldPromptOpen = true;
				manualAddFieldPromptError = "Could not start field selection: " + error.message;
				renderDataSetup();
				focusManualAddFieldInput();
				const prompt = byId("dataPrompt");
				if (prompt) {
					prompt.textContent = "Could not start field selection: " + error.message;
					prompt.classList.remove("hidden");
				}
			});
		});

		byId("addFieldNameInput").addEventListener("input", function(event) {
			manualAddFieldDraftName = event && event.target ? event.target.value : "";
			if (manualAddFieldPromptError) {
				manualAddFieldPromptError = "";
				renderDataSetup();
			}
		});

		byId("addFieldNameInput").addEventListener("keydown", function(event) {
			if (!manualAddFieldPromptOpen) {
				return;
			}
			if (event.key === "Enter") {
				event.preventDefault();
				confirmManualAddFieldPrompt().catch(function(error) {
					manualAddFieldPromptOpen = true;
					manualAddFieldPromptError = "Could not start field selection: " + error.message;
					renderDataSetup();
					focusManualAddFieldInput();
				});
				return;
			}
			if (event.key === "Escape") {
				event.preventDefault();
				closeManualAddFieldPrompt();
			}
		});

		byId("doneSelectingBtn").addEventListener("click", function() {
			clearManualAddFieldPromptState();
			stopSelectionPolling();
			setStepStatus("dataSetup", "done");
			persistWizardState().catch(function(error) {
				console.debug("[LS] Persist wizard state after data setup failed:", error && error.message ? error.message : String(error));
			});
			const next = stepAfter("dataSetup");
			if (next) {
				openStep(next);
			}
		});

		byId("tryAgainBtn").addEventListener("click", function() {
			tryAgainDataSetup().catch(function(error) {
				const prompt = byId("dataPrompt");
				prompt.textContent = "Could not reset: " + error.message;
				prompt.classList.remove("hidden");
			});
		});

		byId("paginationYesBtn").addEventListener("click", function() {
			currentState.wizardModel.pagination.decisionChoice = "yes";
			currentState.wizardModel.pagination.noPagination = false;
			clearPaginationMoveConfirmation();
			setPaginationSelectionArmed(false);
			setStepStatus("paginationScroll", "in_progress");
			persistWizardState().then(function() {
				renderPagination();
			}).catch(function(error) {
				setPaginationHint("Could not update pagination state: " + error.message);
			});
		});

		byId("paginationNoBtn").addEventListener("click", function() {
			chooseNoPagination().catch(function(error) {
				setPaginationHint("Could not set no pagination: " + error.message);
			});
		});

		byId("changePaginationTypeBtn").addEventListener("click", function() {
			const advancedPanel = byId("paginationAdvancedPanel");
			if (advancedPanel) {
				advancedPanel.open = true;
			}
			setPaginationHint("Choose a type in Advanced, then test again.");
		});

		byId("selectPaginationBtn").addEventListener("click", function() {
			startSelectionMode("paginationAssist", { resetPaginationAssist: true }).catch(function(error) {
				setPaginationSelectionArmed(false);
				setPaginationHint("Could not start pagination selection: " + error.message);
				renderPagination();
			});
		});

		document.querySelectorAll(".chip[data-strategy]").forEach(function(chip) {
			chip.addEventListener("click", function() {
				const nextStrategy = chip.dataset.strategy || null;
				const currentStrategy = selectedPaginationStrategy;
				const pagination = currentState.wizardModel.pagination || {};
				selectedPaginationStrategy = nextStrategy;
				currentState.wizardModel.pagination.preferredStrategy = nextStrategy;
				currentState.wizardModel.pagination.noPagination = false;
				renderPagination();
				const changed = currentStrategy !== nextStrategy;
				const hasSavedAssist = !!pagination.assistRef || !!pagination.assistLocked;
				if (changed && hasSavedAssist) {
					clearPaginationAssistLocalState(true);
					persistWizardState().then(function() {
						setPaginationSelectionArmed(false);
						setPaginationHint("Strategy changed. Click Select from page to record the pagination control again.");
						renderPagination();
					}).catch(function(error) {
						setPaginationHint("Could not update strategy: " + error.message);
					});
					return;
				}
				persistWizardState().catch(function(error) {
					console.debug("[LS] Persist wizard state after strategy update failed:", error && error.message ? error.message : String(error));
				});
			});
		});

		byId("testPaginationBtn").addEventListener("click", function() {
			testPaginationAndContinue().catch(function(error) {
				setPaginationHint("Could not test pagination: " + error.message);
			});
		});

		byId("paginationMoveYesBtn").addEventListener("click", function() {
			confirmPaginationMoveYes().catch(function(error) {
				setPaginationHint("Could not confirm page movement: " + error.message);
			});
		});

		byId("paginationMoveNoBtn").addEventListener("click", function() {
			confirmPaginationMoveNo().catch(function(error) {
				setPaginationHint("Could not restart pagination selection: " + error.message);
			});
		});

		byId("startScrapeBtn").addEventListener("click", function() {
			startScrape().catch(function(error) {
				renderScrapeHint("Could not start scraping: " + error.message);
				scrapeAllInFlight = false;
				stopScrapeRunPolling();
				activeWizardRunId = null;
				activeWizardRunStatus = null;
				activeWizardRunProgress = {
					pagesScraped: 0,
					rowsCollected: 0,
					currentUrl: "",
					maxPages: 0,
					startedAt: null
				};
				renderScrapeControls();
			});
		});

		byId("scrapePauseBtn").addEventListener("click", function() {
			// Toggle: route to resume when paused, otherwise pause.
			const isPaused = activeWizardRunStatus === "paused";
			const action = isPaused ? resumeScrapeRun : pauseScrapeRun;
			const verb = isPaused ? "resume" : "pause";
			action().catch(function(error) {
				renderScrapeHint("Could not " + verb + " scraping: " + error.message);
			});
		});

		byId("scrapeCancelBtn").addEventListener("click", function() {
			cancelScrapeRun().catch(function(error) {
				renderScrapeHint("Could not cancel scraping: " + error.message);
			});
		});

		byId("exportCsvBtn").addEventListener("click", function() {
			exportInFlight = true;
			renderScrapeControls();
			exportPartialRowsCsv().catch(function(error) {
				renderScrapeHint("Could not export CSV: " + error.message);
			}).finally(function() {
				exportInFlight = false;
				renderScrapeControls();
			});
		});

		byId("exportXlsxBtn").addEventListener("click", function() {
			exportInFlight = true;
			renderScrapeControls();
			exportPartialRowsXlsx().catch(function(error) {
				renderScrapeHint("Could not export XLSX: " + error.message);
			}).finally(function() {
				exportInFlight = false;
				renderScrapeControls();
			});
		});
	}

	async function loadState() {
		// Reset all active scrape/selection/wizard state in the service worker
		// before reading the init payload.  This guarantees every panel open
		// starts from a clean slate regardless of what was running when the
		// panel was last closed.  We do this here (on open) rather than on
		// panel close, because Chrome's side-panel unload lifecycle does not
		// reliably deliver sendMessage calls — the document may be torn down
		// before the async message queue flushes.
		try {
			await sendMessage({ mode_cancel: true });
		} catch (_) { /* ignore — tab may not be ready yet */ }
		try {
			await sendMessage({ selection_clear: true, resetWizard: true });
		} catch (_) { /* ignore */ }

		const response = await sendMessage({ sidebar_init: true });
		applySidebarBootstrapPayload(response);
		if (!activeTabUrlHint) {
			activeTabUrlHint = await getActiveTabUrlHint();
		}
		resetManualPaginationLifecycle();
		clearPaginationMoveConfirmation();
		clearManualAddFieldPromptState();
		renderAll();
		await refreshScrapeStatusFromWorker().catch(function(error) {
			console.debug("[LS] Initial scrape status refresh failed:", error && error.message ? error.message : String(error));
		});
		if (activeWizardRunId) {
			startScrapeRunPolling();
		}
	}

	chrome.runtime.onMessage.addListener(function(message) {
		if (!message) {
			return false;
		}

		// Push-based scrape status updates from the service worker
		if (message.__ls_scrape_status) {
			if (currentState && typeof currentState.tabId === "number" && typeof message.tabId === "number" && currentState.tabId !== message.tabId) {
				return false;
			}
			var status = message.status || {};
			if (status.runId && status.runId === activeWizardRunId) {
				if (typeof status.pagesScraped === "number") {
					activeWizardRunProgress.pagesScraped = status.pagesScraped;
				}
				if (typeof status.rowsCollected === "number") {
					activeWizardRunProgress.rowsCollected = status.rowsCollected;
				}
				if (typeof status.currentUrl === "string") {
					activeWizardRunProgress.currentUrl = status.currentUrl;
				}
				if (typeof status.maxPages === "number") {
					activeWizardRunProgress.maxPages = status.maxPages;
				}
				if (status.startedAt) {
					activeWizardRunProgress.startedAt = status.startedAt;
				}
				if (status.status) {
					activeWizardRunStatus = status.status;
				}
				renderScrapeControls();
			}
			return false;
		}

		if (!message.__ls_state_changed) {
			return false;
		}
		if (currentState && typeof currentState.tabId === "number" && typeof message.tabId === "number" && currentState.tabId !== message.tabId) {
			return false;
		}
		if (message.source === "tab_navigation_reset") {
			resetManualPaginationLifecycle();
			clearPaginationMoveConfirmation();
			setStateLinksSelectionArmed(false);
			setDropdownSelectionArmed(false);
			setManualDecisionArmedAction(null);
			clearManualAddFieldPromptState();
		} else if (message.source === "worker_init") {
			setStateLinksSelectionArmed(false);
			setDropdownSelectionArmed(false);
			setManualDecisionArmedAction(null);
		}
		const echoRequestId = typeof message.echoRequestId === "string" ? message.echoRequestId : null;
		if (echoRequestId) {
			const trackerEntry = getSidebarStateRequestEntry(echoRequestId);
			if (trackerEntry && trackerEntry.status === "appliedResponse") {
				clearSidebarStateRequest(echoRequestId);
				return false;
			}
			if (trackerEntry && trackerEntry.status === "appliedEcho") {
				return false;
			}
			if (trackerEntry && trackerEntry.status === "inflight") {
				markSidebarStateRequestHandled(echoRequestId, "appliedEcho");
			}
		}
		applyIncomingSidebarState(message.state || currentState, message.source || "worker");
		currentFeatureFlags = currentState && currentState.featureFlags && typeof currentState.featureFlags === "object"
			? Object.assign({}, currentState.featureFlags)
			: currentFeatureFlags;
		if (currentState && currentState.url) {
			activeTabUrlHint = String(currentState.url);
		}
		if (!normalizeMode(selectedMode)) {
			selectedMode = MODE_MANUAL;
		}
		const modeSessionUi = currentState && currentState.modeSessionUi ? currentState.modeSessionUi : null;
		const hasInstructionText = !!(modeSessionUi && modeSessionUi.instructionText);
		const dropdownSetup = modeSessionUi && modeSessionUi.dropdownSetup ? modeSessionUi.dropdownSetup : null;
		const dropdownPhase = dropdownSetup && dropdownSetup.phase ? String(dropdownSetup.phase) : "";
		if (!(currentState.modeRunStatus === "running" && currentState.activeMode === MODE_STATE_LINKS) &&
			!hasInstructionText) {
			isStateLinksSelectionArmed = false;
		}
		if (!(currentState.modeRunStatus === "running" && currentState.activeMode === MODE_DROP_LINKS) &&
			!hasInstructionText &&
			dropdownPhase !== "pickDropdown") {
			isDropdownSelectionArmed = false;
		}
		if (dropdownPhase && dropdownPhase !== "pickDropdown") {
			isDropdownSelectionArmed = false;
		}
		selectedPaginationStrategy = normalizePaginationStrategy(currentState.wizardModel.pagination.preferredStrategy) || selectedPaginationStrategy;
		scheduleRenderAll();
		return false;
	});

	chrome.tabs.onActivated.addListener(function(activeInfo) {
		scheduleActiveTabContextRefresh({
			tabId: activeInfo && typeof activeInfo.tabId === "number" ? activeInfo.tabId : null
		});
	});

	chrome.tabs.onUpdated.addListener(function(tabId, changeInfo) {
		if (!changeInfo || (!changeInfo.url && changeInfo.status !== "complete")) {
			return;
		}
		if (currentState && typeof currentState.tabId === "number" && tabId !== currentState.tabId) {
			scheduleActiveTabContextRefresh({ tabId: tabId });
			return;
		}
		scheduleActiveTabContextRefresh({ tabId: tabId });
	});

	if (chrome.windows && chrome.windows.onFocusChanged) {
		chrome.windows.onFocusChanged.addListener(function() {
			scheduleActiveTabContextRefresh({ tabId: currentState && typeof currentState.tabId === "number" ? currentState.tabId : null });
		});
	}

	wireStepHeaders();
	wireActions();

	// Open a named port to the service worker so it can detect when the panel
	// closes (port.onDisconnect fires reliably in the SW even though pagehide /
	// unload messages are not delivered before the document tears down).
	// The SW uses this to call runModeCancelInTab, which stops any active hover /
	// picking / scraping on the page the moment the panel is closed.
	try {
		chrome.runtime.connect({ name: "sidebar_panel" });
	} catch (_) { /* ignore if SW is not yet ready */ }

	loadState().catch(function(error) {
		renderScrapeHint("We could not load the panel: " + error.message);
	});
})();
