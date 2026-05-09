// Idempotency guard: when the service worker re-runs ensureContentScriptInjected
// with { allFrames: true } (on every selection_start for card/paginationAssist
// and on every selection_clear), chrome.scripting.executeScript re-executes this
// file. Without this guard the IIFE runs again, registering a second
// chrome.runtime.onMessage.addListener, a second `selection` state, a second
// inlineHighlightState WeakMap, and — critically — a second
// #-ls-pagination-assist-overlay DIV. The duplicate closures caused Bug B
// (every hovered element stayed highlighted after Reset) and Bug A (pagination
// Step 2 showed no hover because each closure's elementFromPagePoint only
// disables its own overlay, so each resolves to the other closure's overlay
// instead of the page element). location_modes_runtime.js uses the same
// pattern already; keep them consistent.
if (!window.__lsSidebarRuntimeInitialized) {
	window.__lsSidebarRuntimeInitialized = true;
(function() {
	const CLASS_HOVER = "-ls-selection-hover";
	const CLASS_SELECTED = "-ls-selection-selected";
	const CLASS_PREVIEW = "-ls-selection-preview";
	const CLASS_CARD = "-ls-card-candidate";
	const CLASS_FIELD = "-ls-field-candidate";
	const PAGINATION_ASSIST_OVERLAY_ID = "-ls-pagination-assist-overlay";
	const MAX_TEXT = 120;
	const MIN_CARD_MATCHES = 3;
	const PREVIEW_SAMPLE_LIMIT = 100;
	const BLOCKED_LINE_PATTERNS = [
		/\bcall us\b/i,
		/\bmaps?\s*(?:&|and)?\s*directions?\b/i,
		/\bcontact us\b/i,
		/\bget directions?\b/i,
		/\blearn more\b/i,
		/^map$/i,
		/^website$/i,
		/\bvisit (?:our )?website\b/i,
		/^(open|closed)(?:\b|$)/i,
		/^all\s+days\s+open\b/i,
		/^(mon|tue|wed|thu|fri|sat|sun)(?:day)?\b/i
	];
	const UNICODE_LETTER_PATTERN = /[\p{L}]/u;
	const UNICODE_DIGIT_PATTERN = /[\p{N}]/u;
	const ADDRESS_KEYWORD_PATTERN = /\b(st(?:reet)?|rd\.?|road|ave(?:nue)?|blvd|boulevard|dr(?:ive)?|ln|lane|ct|court|way|pkwy|parkway|pl|place|suite|ste|unit|apt|apartment|floor|flr|fl|highway|hwy|route|rte|circle|cir|bldg|building|bld|block|sector|phase|colony|nagar|district|opp\.?|opposite|near|beside|behind|adjacent|adjoining|facing|taluk|tehsil|pincode|postal|zip|locality|village|township|industrial|estate|complex|shop|plot|house|flat|office|room|gala|kiosk|counter|stall|mall|arcade|tower|centre|center|chambers|chowk|bazaar|bazar|market|junction|vihar|puram|gaon|pura|gunj|bagh|kunj|hills?|heights?|park|gardens?|layout|extension|quarters?|cross|ring|bypass|flyover|subway|metro|station|main)\b/i;
	// Lines that START a new address block — shop/plot/unit/etc followed by
	// a number or letter token.  Matches patterns like "Shop No 10", "Plot 1A",
	// "Unit No 706", "House H-3", "Flat #12".
	const STREET_STARTER_PATTERN = /^\s*(?:shop|plot|unit|flat|house|h\.?|room|rm\.?|office|suite|ste|apt|apartment|building|bldg|bld|tower|gala|kiosk|counter|stall|block|door|d\.?\s*no\.?|survey|khasra|ward|sy\.?\s*no\.?)\s*[\.:,#&/\-]?\s*(?:no\.?\s*)?#?\s*[\p{L}\p{N}]/iu;
	// Lines explicitly starting with a landmark marker — capture lines like
	// "Near X", "Opposite Y", "Behind Z", "Adjacent to W".
	const LANDMARK_STARTER_PATTERN = /^\s*(?:near|opp\.?|opposite|beside|behind|next\s+to|adjacent(?:\s+to)?|adj\.?|adjoining|in\s+front\s+of|infront\s+of|across\s+from|ahead\s+of|b\/h|b\.?h\.?|facing|at\s+the\s+back\s+of|back\s+side\s+of)\b/i;
	// Floor descriptors that should be included when adjacent to an address.
	const FLOOR_LINE_PATTERN = /^\s*(?:ground|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|1st|2nd|3rd|4th|5th|6th|7th|8th|9th|10th|basement|upper|lower|top|mezzanine|lobby|podium)\s+(?:floor|flr\.?|level)\b/i;
	// "No. 10" / "#10" standalone address starters (common in short-form listings).
	const NUMBER_STARTER_PATTERN = /^\s*(?:no\.?|num(?:ber)?\.?|door\s*no\.?|d\.?no\.?|#)\s*[:,\-]?\s*[\p{L}]?\s*[\p{N}]/iu;
	const CITY_STATE_ZIP_PATTERN = /,\s*[\p{L}][\p{L}\p{M} .'-]{1,40}(?:,\s*[\p{L}][\p{L}\p{M} .'-]{1,40}){0,3}(?:\s+[\p{L}\p{N}][\p{L}\p{N}\- ]{2,10})?(?:\b|$)/u;
	const ZIP_PATTERN = /\b(?=[\p{L}\p{N}\- ]{4,10}\b)(?=.*[\p{N}])[\p{L}\p{N}]+(?:[ -][\p{L}\p{N}]+){0,2}\b/iu;
	const POSTAL_PATTERN = ZIP_PATTERN;
	const ADDRESS_NUMBER_PATTERN = /\b(?:[\p{L}]\s*[-/]?\s*)?[\p{N}]{1,6}(?:[-/][\p{N}]{1,6})?\b/u;
	const EXTRA_LOCALITY_HINT_PATTERN = /\b(nagar|colony|sector|phase|block|opp\.?|opposite|near|district|taluk|tehsil|locality|ward|taluka|prefecture|province|county|vihar|puram|bagh|kunj|heights?|gardens?|enclave|apartments?|society|residency|complex|towers?)\b/i;
	const INTERNATIONAL_LOCALITY_PATTERN = /,\s*[\p{L}][\p{L}\p{M} .'-]{1,48}(?:,\s*[\p{L}][\p{L}\p{M} .'-]{1,48}){0,4}(?:\s+[\p{L}\p{N}][\p{L}\p{N}\- ]{2,10})?(?:\b|$)/u;
	const ADDRESS_PRIMARY_MIN_SCORE = 70;
	const ADDRESS_FALLBACK_MIN_SCORE = 62;
	const ADDRESS_CONTINUATION_MIN_SCORE = 44;
	const PHONE_PATTERN = /(?:^|[^\p{L}\p{N}])(\+?[\p{N}][\p{N}\s().-]{6,}[\p{N}])(?:$|[^\p{L}\p{N}])/u;
	const NAME_SELECTOR_CANDIDATES = [
		"h1,h2,h3,h4,h5,h6",
		"[itemprop='name']",
		"[class*='title' i]",
		"[class*='name' i]",
		"a[href]"
	];
	const ADDRESS_SELECTOR_CANDIDATES = [
		"address",
		"[itemprop='address']",
		"[itemprop='streetAddress']",
		"[itemprop='postalCode']",
		"[itemprop='addressLocality']",
		"[itemprop='addressRegion']",
		"[itemprop='addressCountry']",
		"[class*='address' i]",
		"[id*='address' i]",
		"[data-testid*='address' i]",
		"[aria-label*='address' i]"
	];
	const PAGINATION_CLICKABLE_SELECTOR = "a,button,[role='button'],[role='link'],input[type='button'],input[type='submit'],[data-numberpage],[data-numberPage],[data-page],.pagination li,.pager li";
	const PAGINATION_RETRY_ATTEMPTS = 3;
	const PAGINATION_RETRY_DELAY_MS = 250;
	const PAGINATION_VERIFY_WINDOW_MS = 4500;
	const PAGINATION_CARD_SETTLE_TIMEOUT_MS = 1800;
	const PAGINATION_CARD_SETTLE_POLL_MS = 250;
	const PAGINATION_CARD_SETTLE_STABLE_TICKS = 2;
	const MANUAL_PAGINATION_CANDIDATE_MIN_SCORE = 2;
	const MANUAL_PAGINATION_PREFERRED_SELECTOR = "a[href],button,[role='button'],[role='link'],input[type='button'],input[type='submit'],[data-numberpage],[data-numberPage],[data-page]";
	const MANUAL_PAGINATION_CONTAINER_SELECTOR = [
		"#pagination-list","#map-pagination-list",
		".pagination",".pager",
		"nav","[role='navigation']",
		"[aria-label*='pagination' i]","[aria-label*='paging' i]","[aria-label*='next page' i]",
		"[class*='pagination' i]","[class*='pager' i]","[class*='paginate' i]",
		"[class*='page-nav' i]","[class*='pagenav' i]","[class*='page-control' i]",
		"[class*='pagecontrol' i]","[class*='page-list' i]","[class*='pagelist' i]",
		"[class*='page-selector' i]","[class*='page-numbers' i]",
		"[data-testid*='pagination' i]","[data-testid*='pager' i]",
		"[data-qa*='pagination' i]","[data-cy*='pagination' i]"
	].join(",");
	const LOAD_MORE_PATTERN = /load more|show more|more results|view more/i;
	const NEXT_TOKEN_PATTERN = /(^|\s)(next|older|next page|\u203a|\u00bb|>>|>)(\s|$)/i;

	const selection = {
		enabled: false,
		mode: null,
		hovered: null,
		selected: null,
		fieldDraftName: ""
	};
	let lastFrameActivityAt = 0;
	const inlineHighlightState = new WeakMap();
	const INLINE_HIGHLIGHT_STYLES = {
		hover: {
			outline: "2px solid #2563eb",
			background: "rgba(37, 99, 235, 0.12)"
		},
		selected: {
			outline: "2px solid #1d4ed8",
			background: "rgba(37, 99, 235, 0.18)"
		}
	};

	const paginationState = {
		lastDetection: null
	};

	let wizardModel = createDefaultWizardModel();
	let cardElements = [];
	let paginationAssistOverlay = null;

	function createDefaultWizardModel() {
		return {
			version: 1,
			manualMode: "locations",
			cardPattern: null,
			cardsFound: 0,
			fields: [],
			sampleRows: [],
			pagination: {
				userFirstSelection: true,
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

	function getActiveScraperMode() {
		if (typeof window.__SCRAPER_ACTIVE_MODE__ === "string" && window.__SCRAPER_ACTIVE_MODE__) {
			return window.__SCRAPER_ACTIVE_MODE__;
		}
		return null;
	}

	function isManualRuntimeBlocked() {
		const activeMode = getActiveScraperMode();
		return !!(activeMode && activeMode !== "manual");
	}

	function delay(ms) {
		return new Promise(function(resolve) {
			setTimeout(resolve, ms);
		});
	}

	// ── Popup / overlay blocker ──────────────────────────────────────────
	// Activated when scraping begins (any mode) and deactivated when it
	// finishes.  Suppresses modals, cookie banners, newsletter popups,
	// GDPR overlays, and native alert/confirm/prompt dialogs that break
	// automated scraping flows.
	let popupBlockerActive = false;
	let popupBlockerStyleEl = null;
	let popupBlockerObserver = null;
	const originalWindowAlert = window.alert;
	const originalWindowConfirm = window.confirm;
	const originalWindowPrompt = window.prompt;

	// CSS that force-hides the most common popup / overlay patterns across
	// a very wide range of websites.
	const POPUP_BLOCKER_CSS = [
		// Common class / id / role patterns
		"[class*='modal' i]:not(.-ls-selection-hover):not(.-ls-selection-selected)",
		"[class*='popup' i]:not(.-ls-selection-hover):not(.-ls-selection-selected)",
		"[class*='overlay' i]:not(.-ls-selection-hover):not(.-ls-selection-selected)",
		"[class*='cookie' i]:not(.-ls-selection-hover):not(.-ls-selection-selected)",
		"[class*='consent' i]:not(.-ls-selection-hover):not(.-ls-selection-selected)",
		"[class*='gdpr' i]",
		"[class*='newsletter' i]",
		"[class*='subscribe' i]",
		"[class*='signup-prompt' i]",
		"[class*='lightbox' i]",
		"[class*='dialog' i]:not(dialog)",
		"[class*='interstitial' i]",
		"[class*='notice-bar' i]",
		"[class*='banner-close' i]",
		"[id*='modal' i]",
		"[id*='popup' i]",
		"[id*='overlay' i]",
		"[id*='cookie' i]",
		"[id*='consent' i]",
		"[id*='gdpr' i]",
		"[id*='newsletter' i]",
		"[role='dialog']",
		"[role='alertdialog']",
		"[aria-modal='true']",
		// Backdrop / scrim elements
		"[class*='backdrop' i]",
		"[class*='scrim' i]",
		"[class*='mask' i]:not(input):not(svg):not([class*='mask-icon'])",
		// Common cookie-consent frameworks
		"#CybotCookiebotDialog",
		"#onetrust-consent-sdk",
		".cc-window",
		".fc-consent-root",
		"#sp-cc",
		".qc-cmp-ui-container",
		"#truste-consent-track",
		".osano-cm-window",
		"#cookieConsentContainer",
		// Magnific Popup (jQuery plugin used on many WordPress sites)
		".mfp-wrap",
		".mfp-overlay",
		".mfp-container",
		// FancyBox
		".fancybox-container",
		".fancybox-overlay",
		// Featherlight
		".featherlight",
		".featherlight-overlay",
		// Colorbox
		"#colorbox",
		"#cboxOverlay",
	].map(function(sel) {
		return "body.-ls-popup-blocker " + sel;
	}).join(",\n") +
	" {\n  display: none !important;\n  visibility: hidden !important;\n  opacity: 0 !important;\n  pointer-events: none !important;\n  z-index: -99999 !important;\n  position: fixed !important;\n  top: -999999px !important;\n  left: -999999px !important;\n}\n" +
	// Also remove the body scroll-lock that many modals apply
	"body.-ls-popup-blocker {\n  overflow: auto !important;\n  position: static !important;\n  height: auto !important;\n  padding-right: 0 !important;\n}\n" +
	"html.-ls-popup-blocker {\n  overflow: auto !important;\n}\n";

	function activatePopupBlocker() {
		if (popupBlockerActive) return;
		popupBlockerActive = true;

		// 1. Inject CSS
		if (!popupBlockerStyleEl) {
			popupBlockerStyleEl = document.createElement("style");
			popupBlockerStyleEl.setAttribute("data-ls-popup-blocker", "1");
			popupBlockerStyleEl.textContent = POPUP_BLOCKER_CSS;
		}
		(document.head || document.documentElement).appendChild(popupBlockerStyleEl);
		document.body.classList.add("-ls-popup-blocker");
		document.documentElement.classList.add("-ls-popup-blocker");

		// 2. Suppress native dialogs
		window.alert = function() { return undefined; };
		window.confirm = function() { return true; };
		window.prompt = function() { return null; };

		// 3. Strip hash-triggered popups immediately and on every hashchange.
		//    Sites like Advent International append #popup1 to the URL during
		//    pagination — the browser sees the hash and auto-opens the modal.
		//    We strip the hash so the site never gets a chance to show it.
		function stripPopupHash() {
			try {
				const h = location.hash || "";
				if (h && /^#(?:popup|modal|dialog|overlay|lightbox|notice|alert|banner|fraud|notice)/i.test(h)) {
					history.replaceState(null, "", location.pathname + location.search);
				}
			} catch (e) {}
		}
		stripPopupHash();
		window.addEventListener("hashchange", stripPopupHash, true);
		// Store so we can remove it on deactivate
		activatePopupBlocker._hashListener = stripPopupHash;

		// 4. Kill existing visible fixed-position overlays with high z-index
		dismissHighZIndexOverlays();

		// 5. Start MutationObserver — watch both new nodes AND attribute changes
		//    (class/style mutations are how hidden modals get shown)
		if (!popupBlockerObserver) {
			popupBlockerObserver = new MutationObserver(function(mutations) {
				if (!popupBlockerActive) return;
				let needsSweep = false;
				for (let i = 0; i < mutations.length; i++) {
					const m = mutations[i];
					if ((m.addedNodes && m.addedNodes.length) ||
						m.type === "attributes") {
						needsSweep = true;
						break;
					}
				}
				if (needsSweep) {
					dismissHighZIndexOverlays();
				}
			});
		}
		popupBlockerObserver.observe(document.body || document.documentElement, {
			childList: true,
			subtree: true,
			attributes: true,
			attributeFilter: ["class", "style", "aria-hidden", "open"]
		});
	}

	function deactivatePopupBlocker() {
		if (!popupBlockerActive) return;
		popupBlockerActive = false;

		// Remove CSS
		if (popupBlockerStyleEl && popupBlockerStyleEl.parentNode) {
			popupBlockerStyleEl.parentNode.removeChild(popupBlockerStyleEl);
		}
		document.body.classList.remove("-ls-popup-blocker");
		document.documentElement.classList.remove("-ls-popup-blocker");

		// Restore native dialogs
		window.alert = originalWindowAlert;
		window.confirm = originalWindowConfirm;
		window.prompt = originalWindowPrompt;

		// Remove hash listener
		if (activatePopupBlocker._hashListener) {
			window.removeEventListener("hashchange", activatePopupBlocker._hashListener, true);
			activatePopupBlocker._hashListener = null;
		}

		// Stop observer
		if (popupBlockerObserver) {
			popupBlockerObserver.disconnect();
		}
	}

	function dismissHighZIndexOverlays() {
		// Strategy 1: Click close / dismiss buttons inside overlays.
		// Do this FIRST — clicking is the most reliable way to remove a popup
		// because the site's own teardown logic runs (removing backdrop, scroll
		// lock, etc.).
		try {
			const closeSelectors = [
				"[class*='close' i]", "[class*='dismiss' i]", "[class*='btn-close' i]",
				"[aria-label*='close' i]", "[aria-label*='dismiss' i]",
				"[title*='close' i]", "[title*='dismiss' i]",
				"button.close", ".modal-close", ".popup-close", ".overlay-close",
				"[data-dismiss]", "[data-close]", "[data-action='close']",
				// Magnific Popup (used by many WP sites including Advent)
				".mfp-close", ".mfp-container .mfp-close"
			];
			const overlayRoots = document.querySelectorAll(
				"[role='dialog'], [role='alertdialog'], [aria-modal='true'], " +
				"[class*='modal' i], [class*='popup' i], [class*='overlay' i], " +
				"[class*='lightbox' i], [class*='interstitial' i], " +
				"[class*='mfp' i], [class*='fancybox' i], [class*='magnific' i], " +
				"[id*='popup' i], [id*='modal' i], [id*='overlay' i]"
			);
			for (let i = 0; i < overlayRoots.length; i++) {
				const root = overlayRoots[i];
				if (!root || !root.isConnected) continue;
				const style = window.getComputedStyle(root);
				if (style && style.display === "none") continue;
				// Try to click a close button inside this overlay
				for (let j = 0; j < closeSelectors.length; j++) {
					const closeBtns = root.querySelectorAll(closeSelectors[j]);
					for (let k = 0; k < closeBtns.length; k++) {
						const btn = closeBtns[k];
						if (btn && btn.isConnected && btn.offsetParent !== null) {
							try { btn.click(); } catch (e) {}
						}
					}
				}
				// Also look for the classic "×" text in small buttons/spans
				// Note: × = \u00d7 (HTML entity), × = × character, also ×
				const allBtns = root.querySelectorAll("button, a, span, div, i");
				for (let j = 0; j < allBtns.length; j++) {
					const el = allBtns[j];
					const text = (el.textContent || "").trim();
					const lower = text.toLowerCase();
					if (text === "\u00d7" || text === "\u00d7" ||
						text === "\u2715" || text === "\u2716" ||
						text === "X" || text === "x" ||
						text === "\u2573" || // ╳
						lower === "close" || lower === "dismiss" ||
						lower === "got it" || lower === "accept" || lower === "ok" ||
						lower === "i understand" || lower === "no thanks" ||
						lower === "continue" || lower === "proceed") {
						if (el.offsetParent !== null && el !== document.body) {
							try { el.click(); } catch (e) {}
						}
					}
				}
			}
			// Also try global close buttons (for full-screen overlays)
			const globalClose = document.querySelectorAll(".mfp-close, .fancybox-close, button[class*='close' i]");
			for (let i = 0; i < globalClose.length; i++) {
				const el = globalClose[i];
				if (el && el.isConnected && el.offsetParent !== null) {
					try { el.click(); } catch (e) {}
				}
			}
		} catch (e) {}

		// Strategy 2: Force-hide fixed/absolute elements with high z-index
		// that cover most of the viewport.
		try {
			const candidates = document.querySelectorAll(
				"div, section, aside, [role='dialog'], [role='alertdialog'], [aria-modal='true']"
			);
			for (let i = 0; i < candidates.length; i++) {
				const el = candidates[i];
				if (!el || !el.isConnected) continue;
				if (el.closest && el.closest("[data-ls-popup-blocker]")) continue;
				if (el.classList && (el.classList.contains("-ls-selection-hover") || el.classList.contains("-ls-selection-selected"))) continue;

				const style = window.getComputedStyle(el);
				if (!style) continue;
				const pos = style.position;
				if (pos !== "fixed" && pos !== "absolute") continue;
				const zIndex = parseInt(style.zIndex, 10);
				if (!Number.isFinite(zIndex) || zIndex < 900) continue;

				const rect = el.getBoundingClientRect();
				const viewW = window.innerWidth || document.documentElement.clientWidth;
				const viewH = window.innerHeight || document.documentElement.clientHeight;
				const coversWidth = rect.width >= viewW * 0.5;
				const coversHeight = rect.height >= viewH * 0.5;

				if (coversWidth && coversHeight) {
					el.style.setProperty("display", "none", "important");
					el.setAttribute("data-ls-popup-blocked", "1");
				}
			}
		} catch (e) {}

		// Strategy 3: Remove hash fragment from URL if it looks like a popup
		// trigger (e.g. #popup1, #modal, #dialog).  This prevents sites like
		// Advent International from re-showing the popup on navigation.
		try {
			const hash = location.hash || "";
			if (/^#(?:popup|modal|dialog|overlay|lightbox|notice|alert|banner)/i.test(hash)) {
				history.replaceState(null, "", location.pathname + location.search);
			}
		} catch (e) {}

		// Strategy 4: Remove body scroll lock
		try {
			document.body.style.setProperty("overflow", "auto", "important");
			document.body.style.setProperty("position", "static", "important");
			document.documentElement.style.setProperty("overflow", "auto", "important");
		} catch (e) {}
	}

	function ensurePaginationAssistOverlay() {
		if (paginationAssistOverlay && paginationAssistOverlay.isConnected) {
			return paginationAssistOverlay;
		}
		const overlay = document.createElement("div");
		overlay.id = PAGINATION_ASSIST_OVERLAY_ID;
		overlay.setAttribute("aria-hidden", "true");
		(document.documentElement || document.body).appendChild(overlay);
		paginationAssistOverlay = overlay;
		return overlay;
	}

	function removePaginationAssistOverlay() {
		if (paginationAssistOverlay && paginationAssistOverlay.isConnected) {
			paginationAssistOverlay.remove();
		}
		paginationAssistOverlay = null;
	}

	function elementFromPagePoint(clientX, clientY) {
		const x = typeof clientX === "number" ? clientX : 0;
		const y = typeof clientY === "number" ? clientY : 0;
		const overlay = paginationAssistOverlay && paginationAssistOverlay.isConnected ? paginationAssistOverlay : null;
		let previousPointerEvents = "";
		let previousPointerEventsPriority = "";
		if (overlay) {
			previousPointerEvents = overlay.style.getPropertyValue("pointer-events");
			previousPointerEventsPriority = overlay.style.getPropertyPriority("pointer-events");
			overlay.style.setProperty("pointer-events", "none", "important");
		}
		let element = null;
		try {
			element = document.elementFromPoint(x, y);
		} catch (e) {
			element = null;
		}
		if (overlay) {
			if (previousPointerEvents) {
				overlay.style.setProperty("pointer-events", previousPointerEvents, previousPointerEventsPriority || "");
			} else {
				overlay.style.removeProperty("pointer-events");
			}
		}
		return element;
	}

	function clone(value) {
		try {
			return JSON.parse(JSON.stringify(value));
		} catch (e) {
			return value;
		}
	}

	function emitLog(event, payload) {
		try {
			chrome.runtime.sendMessage({
				__ls_log_event: true,
				event: event,
				payload: payload || {}
			});
		} catch (e) {
			// no-op
		}
	}

	function emitManualFrameActivity(action) {
		if (!selection.enabled || !selection.mode) {
			return;
		}
		if (selection.mode !== "card" && selection.mode !== "field" && selection.mode !== "paginationAssist") {
			return;
		}
		const cardsFound = Number.isFinite(wizardModel.cardsFound)
			? wizardModel.cardsFound
			: cardElements.length;
		try {
			chrome.runtime.sendMessage({
				__ls_manual_frame_activity: true,
				action: action || "selection_interaction",
				mode: selection.mode,
				isSelecting: !!selection.enabled,
				cardsFound: Number.isFinite(cardsFound) ? cardsFound : 0
			});
		} catch (e) {
			// no-op
		}
	}

	function emitManualFrameActivityThrottled(action, minIntervalMs) {
		const interval = Number.isFinite(minIntervalMs) ? Math.max(0, minIntervalMs) : 400;
		const now = Date.now();
		if (now - lastFrameActivityAt < interval) {
			return;
		}
		lastFrameActivityAt = now;
		emitManualFrameActivity(action);
	}

	function applyIncomingWizardModel(model) {
		if (!model || typeof model !== "object") {
			return;
		}
		const base = createDefaultWizardModel();
		wizardModel = Object.assign({}, base, clone(model));
		wizardModel.pagination = Object.assign({}, base.pagination, clone(model.pagination || {}));
		if (!Array.isArray(wizardModel.fields)) {
			wizardModel.fields = [];
		}
		if (!Array.isArray(wizardModel.sampleRows)) {
			wizardModel.sampleRows = [];
		}
		// Auto-activate the popup blocker when receiving a model with a
		// cardPattern.  This means a scrape loop is in progress and this
		// content script was freshly injected after page navigation.
		// Activating early catches popups that appear during page load
		// (like Advent International's fraud-warning modal) BEFORE the
		// scrape or pagination message arrives.
		if (wizardModel.cardPattern && !popupBlockerActive) {
			activatePopupBlocker();
		}
	}

	function getWizardModelSnapshot() {
		return clone(wizardModel);
	}

	function getHostName() {
		try {
			return (location && location.hostname ? location.hostname : "").toLowerCase();
		} catch (e) {
			return "";
		}
	}

	function isParklandHost() {
		const host = getHostName();
		return host.indexOf("parklandhealth.org") >= 0;
	}

	function isFmolhsHost() {
		const host = getHostName();
		return host.indexOf("fmolhs.org") >= 0;
	}

	function normalizeClassToken(token) {
		if (!token || typeof token !== "string") {
			return null;
		}
		if (token.length < 2 || token.length > 40) {
			return null;
		}
		if (/^\d+$/.test(token)) {
			return null;
		}
		if (/^(active|selected|hover|focus|open|close|show|hide|current|odd|even)$/.test(token.toLowerCase())) {
			return null;
		}
		// Ignore common dynamic CSS-in-JS hash classes.
		if (/^css-[a-zA-Z0-9_-]+$/.test(token)) {
			return null;
		}
		// Ignore pseudo-class style tokens often seen in utility CSS.
		if (token.indexOf(":") !== -1) {
			return null;
		}
		return token;
	}

	function getClassTokens(el) {
		if (!el || !el.classList) {
			return [];
		}
		return Array.from(el.classList)
			.map(normalizeClassToken)
			.filter(Boolean);
	}

	function isVisible(el) {
		if (!el || !(el instanceof Element)) {
			return false;
		}
		const rect = el.getBoundingClientRect();
		return rect.width > 16 && rect.height > 16;
	}

	function isOversizedViewportElement(el) {
		if (!el || !(el instanceof Element)) {
			return false;
		}
		const rect = el.getBoundingClientRect();
		const viewportWidth = Math.max(window.innerWidth || 0, document.documentElement ? document.documentElement.clientWidth : 0);
		const viewportHeight = Math.max(window.innerHeight || 0, document.documentElement ? document.documentElement.clientHeight : 0);
		if (viewportWidth <= 0 || viewportHeight <= 0) {
			return false;
		}
		const viewportArea = viewportWidth * viewportHeight;
		const rectArea = rect.width * rect.height;
		return rectArea / viewportArea > 0.85;
	}

	function isPickableManualTarget(el) {
		if (!el || !(el instanceof Element) || !el.isConnected) {
			return false;
		}
		if (el === document.body || el === document.documentElement) {
			return false;
		}
		if (!isVisible(el) || isOversizedViewportElement(el)) {
			return false;
		}
		const style = window.getComputedStyle(el);
		if (!style) {
			return true;
		}
		return style.display !== "none" && style.visibility !== "hidden" && style.pointerEvents !== "none";
	}

	function isPickableManualPaginationTarget(el) {
		if (!el || !(el instanceof Element) || !el.isConnected) {
			return false;
		}
		if (el === document.body || el === document.documentElement) {
			return false;
		}
		if (isOversizedViewportElement(el) || !isControlVisible(el)) {
			return false;
		}
		return true;
	}

	function normalizeManualSelectionTarget(target) {
		let candidate = target instanceof Element ? target : null;
		let depth = 0;
		while (candidate && depth < 30) {
			if (isPickableManualTarget(candidate)) {
				return candidate;
			}
			candidate = candidate.parentElement;
			depth += 1;
		}
		return null;
	}

	function resolveManualTargetFromComposedPath(event) {
		if (!event || typeof event.composedPath !== "function") {
			return null;
		}
		const path = event.composedPath();
		for (let i = 0; i < path.length; i += 1) {
			const node = path[i];
			if (node instanceof Element) {
				const normalized = normalizeManualSelectionTarget(node);
				if (normalized) {
					return normalized;
				}
				continue;
			}
			if (node && node.host instanceof Element) {
				const hostNormalized = normalizeManualSelectionTarget(node.host);
				if (hostNormalized) {
					return hostNormalized;
				}
			}
		}
		return null;
	}

	function isEnabled(el) {
		if (!el || !(el instanceof Element)) {
			return false;
		}
		return !el.disabled && el.getAttribute("aria-disabled") !== "true";
	}

	function isControlVisible(el) {
		if (!el || !(el instanceof Element)) {
			return false;
		}
		if (!el.isConnected) {
			return false;
		}
		const rect = el.getBoundingClientRect();
		if (rect.width <= 2 || rect.height <= 2) {
			return false;
		}
		const style = window.getComputedStyle(el);
		if (!style) {
			return true;
		}
		return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0" && style.pointerEvents !== "none";
	}

	function textValue(el) {
		return ((el.innerText || el.textContent || "") + " " + (el.getAttribute("aria-label") || "")).trim().slice(0, MAX_TEXT);
	}

	function trimToLimit(value, limit) {
		const text = String(value || "").trim();
		if (!text) {
			return "";
		}
		if (text.length <= limit) {
			return text;
		}
		return text.slice(0, Math.max(0, limit - 1)).trim() + "...";
	}

	function normalizeLine(value) {
		return String(value || "")
			.replace(/\u00a0/g, " ")
			.replace(/\s+/g, " ")
			.trim();
	}

	function isBlockedLine(value) {
		const line = normalizeLine(value);
		if (!line) {
			return true;
		}
		return BLOCKED_LINE_PATTERNS.some(function(pattern) {
			return pattern.test(line);
		});
	}

	function hasLetter(value) {
		return UNICODE_LETTER_PATTERN.test(String(value || ""));
	}

	function hasDigit(value) {
		return UNICODE_DIGIT_PATTERN.test(String(value || ""));
	}

	function hasPostalLikeToken(value) {
		const line = normalizeLine(value);
		if (!line) {
			return false;
		}
		const tokenMatches = line.match(/\b[\p{L}\p{N}][\p{L}\p{N}\- ]{2,11}[\p{L}\p{N}]\b/gu) || [];
		return tokenMatches.some(function(token) {
			const compact = token.replace(/[\s-]/g, "");
			if (compact.length < 4 || compact.length > 10) {
				return false;
			}
			const digitCount = (compact.match(/[\p{N}]/gu) || []).length;
			const letterCount = (compact.match(/[\p{L}]/gu) || []).length;
			if (!digitCount) {
				return false;
			}
			if (letterCount === 0) {
				return digitCount >= 4 && digitCount <= 8;
			}
			return compact.length >= 5 && compact.length <= 8;
		});
	}

	function hasAddressNumberContext(value) {
		const line = normalizeLine(value);
		if (!line || !ADDRESS_NUMBER_PATTERN.test(line)) {
			return false;
		}
		return (
			ADDRESS_KEYWORD_PATTERN.test(line) ||
			EXTRA_LOCALITY_HINT_PATTERN.test(line) ||
			/,/.test(line) ||
			isLocalityPostalLine(line)
		);
	}

	function stripDistanceSuffix(value) {
		const line = normalizeLine(value);
		if (!line) {
			return "";
		}
		return normalizeLine(line.replace(/\s*\(\s*\d+(?:\.\d+)?\s*(?:km|mi|miles?)\s*\)\s*$/i, ""));
	}

	function looksLikeBrandedLocationName(value) {
		const line = stripDistanceSuffix(value);
		if (!line || !hasLetter(line)) {
			return false;
		}
		if (line.length < 4 || line.length > 120) {
			return false;
		}
		if (/^map$/i.test(line) || /^website$/i.test(line) || /^(open|closed)\b/i.test(line)) {
			return false;
		}
		if (!/^[\p{L}][\p{L}\p{N}\s'&./,\-]+$/u.test(line)) {
			return false;
		}
		const wordCount = line.split(/\s+/).filter(Boolean).length;
		if (wordCount < 1 || wordCount > 14) {
			return false;
		}
		const hasStoreTitleKeyword = /\b(store|outlet|dealer|showroom|branch|tyres?|services?)\b/i.test(line);
		const hasTitleSeparator = /[-\u2013\u2014]/.test(line);
		if (!hasStoreTitleKeyword && !hasTitleSeparator) {
			return false;
		}
		if (hasPostalLikeToken(line) && !hasStoreTitleKeyword) {
			return false;
		}
		if (!/\b[\p{L}][\p{L}'&.]{2,}\b/u.test(line)) {
			return false;
		}
		return true;
	}

	function isLocalityPostalLine(value) {
		const line = stripDistanceSuffix(value);
		if (!line || !hasLetter(line) || !hasPostalLikeToken(line)) {
			return false;
		}
		if (looksLikeBrandedLocationName(line)) {
			return false;
		}
		return /[-,]/.test(line) || looksLikeLocalityChain(line);
	}

	function isPhoneLikeLine(value) {
		const line = normalizeLine(value);
		if (!line) {
			return false;
		}
		if (/\b(phone|tel|fax|mobile|mob|whatsapp|call)\b/i.test(line)) {
			return true;
		}
		const phoneMatch = line.match(PHONE_PATTERN);
		if (!phoneMatch) {
			return false;
		}
		const token = normalizeLine(phoneMatch[1] || phoneMatch[0] || "");
		const digits = (token.match(/[\p{N}]/gu) || []).length;
		if (digits < 7 || digits > 15) {
			return false;
		}
		return true;
	}

	function looksLikeLocalityChain(line) {
		const normalized = normalizeLine(line);
		if (!normalized || !normalized.includes(",") || !hasLetter(normalized)) {
			return false;
		}
		const parts = normalized
			.split(",")
			.map(function(part) { return normalizeLine(part); })
			.filter(Boolean);
		if (parts.length < 2 || parts.length > 6) {
			return false;
		}
		let localityParts = 0;
		let postalParts = 0;
		parts.forEach(function(part) {
			if (!part) {
				return;
			}
			if (hasPostalLikeToken(part) && !hasLetter(part)) {
				postalParts += 1;
				return;
			}
			if (!hasLetter(part)) {
				return;
			}
			if (part.length < 2 || part.length > 56) {
				return;
			}
			const words = part.split(/\s+/).filter(Boolean);
			if (words.length < 1 || words.length > 9) {
				return;
			}
			if (words.some(function(word) { return /^[\p{N}]+$/u.test(word); })) {
				return;
			}
			localityParts += 1;
		});
		return localityParts >= 2 || (localityParts >= 1 && postalParts >= 1);
	}

	function getCommaSeparatedPartCount(line) {
		const normalized = normalizeLine(line);
		if (!normalized) {
			return 0;
		}
		return normalized
			.split(",")
			.map(function(part) { return normalizeLine(part); })
			.filter(Boolean)
			.length;
	}

	function isScheduleLikeLine(line) {
		const normalized = normalizeLine(line);
		if (!normalized) {
			return false;
		}
		if (/^all\s+days\s+open\b/i.test(normalized)) {
			return true;
		}
		if (/^(mon|tue|wed|thu|fri|sat|sun)(?:day)?\b/i.test(normalized)) {
			return true;
		}
		if (/\b(?:am|pm)\b/i.test(normalized) && /\bopen\b/i.test(normalized)) {
			return true;
		}
		if (/\b\d{1,2}:\d{2}\s*(?:am|pm)\b/i.test(normalized) && /\s*-\s*/.test(normalized)) {
			return true;
		}
		return false;
	}

	function scoreAddressLine(value, options) {
		const line = normalizeLine(value);
		const settings = Object.assign({
			relaxed: false
		}, options || {});
		if (!line || isBlockedLine(line) || isPhoneLikeLine(line)) {
			return -1000;
		}

		const hasLetters = hasLetter(line);
		const hasDigits = hasDigit(line);
		const hasComma = /,/.test(line);
		const hasAddressKeyword = ADDRESS_KEYWORD_PATTERN.test(line);
		const hasPostal = POSTAL_PATTERN.test(line) && hasPostalLikeToken(line);
		const hasUsZip = ZIP_PATTERN.test(line) && hasPostalLikeToken(line);
		const hasAddressNumber = ADDRESS_NUMBER_PATTERN.test(line);
		const hasExtraLocalityHint = EXTRA_LOCALITY_HINT_PATTERN.test(line);
		const hasIntlLocality = INTERNATIONAL_LOCALITY_PATTERN.test(line);
		const hasUsCityStateZip = CITY_STATE_ZIP_PATTERN.test(line);
		const hasLocalityChain = looksLikeLocalityChain(line);
		const hasLocalityPostalDash = isLocalityPostalLine(line);
		const looksLikeTitleLine = looksLikeBrandedLocationName(line);
		const commaPartCount = getCommaSeparatedPartCount(line);
		const scheduleLike = isScheduleLikeLine(line);

		let score = 0;
		if (hasUsCityStateZip) {
			score += 40;
		}
		if (hasAddressKeyword) {
			score += hasDigits ? 46 : 20;
		}
		if (hasPostal) {
			score += hasComma ? 36 : 22;
		}
		if (hasUsZip && hasComma) {
			score += 6;
		}
		if (hasIntlLocality) {
			score += hasDigits ? 26 : 14;
		}
		if (hasExtraLocalityHint) {
			score += hasDigits ? 28 : 14;
		}
		if (hasAddressNumber) {
			score += hasAddressNumberContext(line) ? 24 : 9;
		}
		if (hasComma && hasDigits && hasLetters) {
			score += 16;
		}
		if (hasLocalityChain) {
			score += hasPostal || hasDigits ? 24 : 14;
		}
		if (commaPartCount >= 4 && hasLetters) {
			score += hasAddressKeyword || hasExtraLocalityHint ? 18 : 10;
		}
		if (commaPartCount >= 3 && hasAddressNumber && (hasAddressKeyword || hasExtraLocalityHint)) {
			score += 16;
		}
		if (hasLocalityPostalDash) {
			score += 30;
		}
		if (/\bnear\b/i.test(line) && /\b(road|rd\.?|market|park|block|sector|nagar|colony)\b/i.test(line)) {
			score += 14;
		}
		if (looksLikeTitleLine && !hasAddressNumberContext(line) && !hasPostal && !hasAddressKeyword) {
			score -= 26;
		}

		if (settings.relaxed && (hasPostal || (hasDigits && hasComma && hasLetters))) {
			score += 8;
		}

		if (!hasLetters) {
			score -= 35;
		}
		if (!hasDigits && !hasAddressKeyword && !hasLocalityChain && !hasIntlLocality) {
			score -= 18;
		}
		if (line.length < 8) {
			score -= 20;
		}
		if (line.length > 220) {
			score -= 22;
		}
		if (/\b(review|reviews|rating|ratings|stars?|km|miles?)\b/i.test(line)) {
			score -= 22;
		}
		if (/^(open|closed|opening|hours?)\b/i.test(line)) {
			score -= 16;
		}
		if (scheduleLike) {
			score -= 44;
		}

		return score;
	}

	function lineLooksLikeAddress(value) {
		const line = normalizeLine(value);
		if (!line || looksLikeBrandedLocationName(line)) {
			return false;
		}
		return scoreAddressLine(line) >= ADDRESS_PRIMARY_MIN_SCORE;
	}

	function getFilteredTextLines(el, options) {
		if (!el) {
			return [];
		}
		const settings = Object.assign({
			dropBlocked: true,
			dropPhone: false
		}, options || {});
		const text = el.innerText || el.textContent || "";
		const rawLines = text.split(/\n+/);
		const seen = new Set();
		const uniqueLines = [];
		rawLines.forEach(function(raw) {
			const line = normalizeLine(raw);
			if (!line) {
				return;
			}
			const key = line.toLowerCase();
			if (seen.has(key)) {
				return;
			}
			if (settings.dropBlocked && isBlockedLine(line)) {
				return;
			}
			if (settings.dropPhone && isPhoneLikeLine(line)) {
				return;
			}
			seen.add(key);
			uniqueLines.push(line);
		});
		return uniqueLines;
	}

	function scoreLocationLine(value) {
		const line = normalizeLine(value);
		const addressScore = scoreAddressLine(line, { relaxed: true });
		if (addressScore <= -1000) {
			return -1000;
		}
		let score = addressScore + Math.min(24, Math.floor(line.length / 10));
		if (!hasLetter(line)) score -= 30;
		return score;
	}

	function lineHasStrongAddressAnchor(value) {
		const line = normalizeLine(value);
		if (!line || isBlockedLine(line) || isPhoneLikeLine(line) || looksLikeBrandedLocationName(line)) {
			return false;
		}
		if (ADDRESS_KEYWORD_PATTERN.test(line) || hasAddressNumberContext(line) || isLocalityPostalLine(line)) {
			return true;
		}
		return !!(
			hasPostalLikeToken(line) &&
			(
				/,/.test(line) ||
				looksLikeLocalityChain(line) ||
				EXTRA_LOCALITY_HINT_PATTERN.test(line)
			)
		);
	}

	function hasStrongAddressAnchor(lines) {
		return (Array.isArray(lines) ? lines : []).some(function(line) {
			return lineHasStrongAddressAnchor(line);
		});
	}

	function looksLikeAddressLineBridge(value) {
		const line = normalizeLine(value);
		if (!line || isBlockedLine(line) || isPhoneLikeLine(line) || looksLikeBrandedLocationName(line)) {
			return false;
		}
		const score = scoreAddressLine(line, { relaxed: true });
		return !!(
			score >= Math.max(36, ADDRESS_CONTINUATION_MIN_SCORE - 8) ||
			ADDRESS_KEYWORD_PATTERN.test(line) ||
			isLocalityPostalLine(line) ||
			looksLikeLocalityChain(line) ||
			(hasPostalLikeToken(line) && hasLetter(line))
		);
	}

	function normalizeAddressCandidateLines(lines) {
		const seen = new Set();
		return (Array.isArray(lines) ? lines : [])
			.map(function(line) {
				return normalizeLine(line);
			})
			.filter(function(line) {
				if (!line || isBlockedLine(line) || isPhoneLikeLine(line)) {
					return false;
				}
				const key = line.toLowerCase();
				if (seen.has(key)) {
					return false;
				}
				seen.add(key);
				return true;
			});
	}

	function collectPreferredAddressLines(card) {
		if (!card) {
			return [];
		}
		const seenLines = new Set();
		const collected = [];
		ADDRESS_SELECTOR_CANDIDATES.forEach(function(selector) {
			let nodes = [];
			try {
				nodes = Array.from(card.querySelectorAll(selector));
			} catch (e) {
				nodes = [];
			}
			nodes.forEach(function(node) {
				if (!node || !node.isConnected || !isVisible(node)) {
					return;
				}
				getFilteredTextLines(node, {
					dropBlocked: true,
					dropPhone: true
				}).forEach(function(line) {
					const key = line.toLowerCase();
					if (seenLines.has(key)) {
						return;
					}
					seenLines.add(key);
					collected.push(line);
				});
			});
		});
		return collected;
	}

	function isLineAddressCandidate(line) {
		const norm = normalizeLine(line);
		if (!norm) return false;
		if (isBlockedLine(norm) || isPhoneLikeLine(norm) || isScheduleLikeLine(norm)) return false;
		if (!hasLetter(norm) && !hasPostalLikeToken(norm)) return false;
		if (looksLikeBrandedLocationName(norm)) return false;
		return (
			ADDRESS_KEYWORD_PATTERN.test(norm) ||
			hasPostalLikeToken(norm) ||
			STREET_STARTER_PATTERN.test(norm) ||
			LANDMARK_STARTER_PATTERN.test(norm) ||
			FLOOR_LINE_PATTERN.test(norm) ||
			NUMBER_STARTER_PATTERN.test(norm) ||
			looksLikeLocalityChain(norm) ||
			isLocalityPostalLine(norm) ||
			(hasDigit(norm) && /,/.test(norm) && hasLetter(norm))
		);
	}

	function isStrongAddressAnchorLine(line) {
		const norm = normalizeLine(line);
		if (!norm) return false;
		if (isBlockedLine(norm) || isPhoneLikeLine(norm) || isScheduleLikeLine(norm)) return false;
		if (looksLikeBrandedLocationName(norm)) return false;
		return (
			hasPostalLikeToken(norm) ||
			STREET_STARTER_PATTERN.test(norm) ||
			NUMBER_STARTER_PATTERN.test(norm) ||
			isLocalityPostalLine(norm) ||
			looksLikeLocalityChain(norm) ||
			(ADDRESS_KEYWORD_PATTERN.test(norm) && hasDigit(norm))
		);
	}

	// Short locality lines (e.g. "Palam Vihar", "Dharam Colony") — pure letter
	// names without digits or keywords.  Only accepted as gap-fillers between
	// two stronger anchors, never as standalone anchors.
	function isGapFillLocalityLine(line) {
		const norm = normalizeLine(line);
		if (!norm) return false;
		if (isBlockedLine(norm) || isPhoneLikeLine(norm) || isScheduleLikeLine(norm)) return false;
		if (looksLikeBrandedLocationName(norm)) return false;
		if (!hasLetter(norm)) return false;
		if (norm.length < 2 || norm.length > 80) return false;
		const wordCount = norm.split(/\s+/).filter(Boolean).length;
		if (wordCount < 1 || wordCount > 6) return false;
		// Reject lines that look clearly like a business / review text.
		if (/\b(review|rating|stars?|open\s+now|closed\s+now|km|miles?|hours?)\b/i.test(norm)) return false;
		if (/\b(website|call|email|map|directions|phone)\b/i.test(norm)) return false;
		return true;
	}

	function extractAddressTextFromLines(lines) {
		const normalizedLines = normalizeAddressCandidateLines(lines);
		if (!normalizedLines.length) {
			return "";
		}

		// Classify every line once.
		const meta = normalizedLines.map(function(line, idx) {
			return {
				line: line,
				index: idx,
				isAnchor: isStrongAddressAnchorLine(line),
				isCandidate: isLineAddressCandidate(line),
				isGapFill: isGapFillLocalityLine(line),
				isBlocked: isBlockedLine(line),
				isPhone: isPhoneLikeLine(line),
				isSchedule: isScheduleLikeLine(line),
				isBranded: looksLikeBrandedLocationName(line),
				isNameLike: lineLooksLikeName(line)
			};
		});

		const anchorIndexes = meta.filter(function(m) { return m.isAnchor; }).map(function(m) { return m.index; });

		// ---- Path A: we have at least one strong anchor ----
		// Build a contiguous address block around the anchors.  Expand outward
		// from the first and last anchor through candidate lines, fill gaps
		// between anchors with letter lines (catches short localities like
		// "Palam Vihar") and stop at phone / schedule / branded-name lines.
		if (anchorIndexes.length) {
			const included = new Set(anchorIndexes);
			const firstAnchor = anchorIndexes[0];
			const lastAnchor = anchorIndexes[anchorIndexes.length - 1];

			// Expand backward from first anchor.
			for (let i = firstAnchor - 1; i >= 0; i -= 1) {
				const m = meta[i];
				if (m.isBlocked || m.isPhone || m.isSchedule) break;
				if (m.isBranded) break;
				// A pure name-like line with no address signal stops the expansion.
				if (m.isNameLike && !m.isCandidate && !m.isAnchor) break;
				if (!m.isCandidate) break;
				included.add(i);
			}

			// Expand forward from last anchor.
			for (let i = lastAnchor + 1; i < meta.length; i += 1) {
				const m = meta[i];
				if (m.isBlocked || m.isPhone || m.isSchedule) break;
				if (m.isBranded) break;
				if (m.isNameLike && !m.isCandidate && !m.isAnchor) break;
				if (!m.isCandidate) break;
				included.add(i);
			}

			// Gap-fill between anchors.  Include any letter line that is not a
			// phone / schedule / branded name — even if it has no address keyword
			// (this is how short locality lines like "Palam Vihar" or
			// "Nehru Stadium Market" get absorbed).
			for (let i = firstAnchor + 1; i < lastAnchor; i += 1) {
				if (included.has(i)) continue;
				const m = meta[i];
				if (m.isBlocked || m.isPhone || m.isSchedule) continue;
				if (m.isBranded) continue;
				if (m.isNameLike && !m.isCandidate && !m.isGapFill) continue;
				if (!m.isCandidate && !m.isGapFill) continue;
				included.add(i);
			}

			const ordered = Array.from(included)
				.sort(function(a, b) { return a - b; })
				.map(function(i) { return normalizedLines[i]; });

			if (ordered.length) {
				// De-dup exact duplicates but keep order.
				const seen = new Set();
				const deduped = ordered.filter(function(l) {
					const k = l.toLowerCase();
					if (seen.has(k)) return false;
					seen.add(k);
					return true;
				});
				return trimToLimit(deduped.join(", "), MAX_TEXT * 3);
			}
		}

		// ---- Path B: no strong anchor found ----
		// Try to find a consecutive run of candidate lines.  This handles edge
		// cases where the address lacks a postal code and a classic street
		// keyword, e.g. "Main Road, Central Market" on some small listings.
		let bestRun = null;
		let runStart = -1;
		for (let i = 0; i < meta.length; i += 1) {
			const m = meta[i];
			const usable = m.isCandidate && !m.isBlocked && !m.isPhone && !m.isSchedule && !m.isBranded;
			if (usable) {
				if (runStart === -1) runStart = i;
				const runLen = i - runStart + 1;
				if (!bestRun || runLen > bestRun.length) {
					bestRun = { start: runStart, end: i, length: runLen };
				}
			} else {
				runStart = -1;
			}
		}
		if (bestRun && bestRun.length >= 2) {
			const picked = [];
			const seen = new Set();
			for (let i = bestRun.start; i <= bestRun.end; i += 1) {
				const l = normalizedLines[i];
				const k = l.toLowerCase();
				if (seen.has(k)) continue;
				seen.add(k);
				picked.push(l);
			}
			return trimToLimit(picked.join(", "), MAX_TEXT * 3);
		}

		return "";
	}


	function extractAddressOnlyText(card) {
		const preferredAddress = extractAddressTextFromLines(collectPreferredAddressLines(card));
		if (preferredAddress) {
			return preferredAddress;
		}
		const lines = getFilteredTextLines(card, {
			dropBlocked: true,
			dropPhone: true
		});
		return extractAddressTextFromLines(lines);
	}

	function lineLooksLikeName(value) {
		const line = stripDistanceSuffix(value);
		if (!line || isBlockedLine(line) || isPhoneLikeLine(line)) {
			return false;
		}
		if (!hasLetter(line)) {
			return false;
		}
		if (isLocalityPostalLine(line)) {
			return false;
		}
		if (ADDRESS_KEYWORD_PATTERN.test(line) && (/,/.test(line) || /^(ground|first|second|third|fourth|fifth|basement|shop|unit|plot|house|building|tower|floor)\b/i.test(line))) {
			return false;
		}
		if (EXTRA_LOCALITY_HINT_PATTERN.test(line) && hasDigit(line) && !looksLikeBrandedLocationName(line)) {
			return false;
		}
		if (looksLikeBrandedLocationName(line)) {
			return true;
		}
		const addressScore = scoreAddressLine(line);
		if (addressScore >= ADDRESS_PRIMARY_MIN_SCORE + 18 && !looksLikeBrandedLocationName(line)) {
			return false;
		}
		if (line.length < 3 || line.length > 120) {
			return false;
		}
		return true;
	}

	function extractNameText(card) {
		if (!card) {
			return "";
		}

		for (let i = 0; i < NAME_SELECTOR_CANDIDATES.length; i += 1) {
			const selector = NAME_SELECTOR_CANDIDATES[i];
			let candidates = [];
			try {
				candidates = Array.from(card.querySelectorAll(selector));
			} catch (e) {
				candidates = [];
			}
			for (let j = 0; j < candidates.length; j += 1) {
				const candidate = candidates[j];
				if (!candidate || !candidate.isConnected || !isVisible(candidate)) {
					continue;
				}
				const lines = getFilteredTextLines(candidate, {
					dropBlocked: true,
					dropPhone: true
				});
				for (let k = 0; k < lines.length; k += 1) {
					if (lineLooksLikeName(lines[k])) {
						return trimToLimit(stripDistanceSuffix(lines[k]), MAX_TEXT);
					}
				}
			}
		}

		const fallbackLines = getFilteredTextLines(card, {
			dropBlocked: true,
			dropPhone: true
		});
		for (let i = 0; i < fallbackLines.length; i += 1) {
			if (lineLooksLikeName(fallbackLines[i])) {
				return trimToLimit(stripDistanceSuffix(fallbackLines[i]), MAX_TEXT);
			}
		}
		return "";
	}

	function buildAutoNameAddressRow(card) {
		const name = extractNameText(card);
		const address = extractAddressOnlyText(card);
		if (!name && !address) {
			return null;
		}
		return {
			name: name,
			address: address
		};
	}

	function hasStrongAutoCardMatches(cards, minCount) {
		if (!Array.isArray(cards) || !cards.length) {
			return false;
		}
		const sample = cards
			.filter(function(card) {
				return !!(card && card.isConnected && isVisible(card));
			})
			.slice(0, 5);
		if (!sample.length) {
			return false;
		}
		// General mode: cards are any repeating element (products, specs, people,
		// etc.), not necessarily locations.  Any card with non-empty text is
		// considered valid — the address-heuristic gate below would wrongly
		// reject all of them.
		const isGeneralMode = wizardModel && wizardModel.manualMode === "general";
		if (isGeneralMode) {
			let textRows = 0;
			sample.forEach(function(card) {
				const row = buildGeneralTextRow(card);
				if (row && row.text) textRows += 1;
			});
			return textRows >= Math.max(1, minCount || Math.ceil(sample.length / 2));
		}
		// Locations mode: require at least one recognizable address in the sample.
		let validRows = 0;
		let addressRows = 0;
		sample.forEach(function(card) {
			const row = buildAutoNameAddressRow(card);
			if (row && (row.name || row.address)) {
				validRows += 1;
			}
			if (row && row.address) {
				addressRows += 1;
			}
		});
		return addressRows >= 1 && validRows >= Math.max(1, minCount || Math.ceil(sample.length / 2));
	}

	function extractPlainTextFromElement(el) {
		if (!el) {
			return "";
		}
		const tag = el.tagName ? el.tagName.toLowerCase() : "";
		if (tag === "img") {
			return trimToLimit(normalizeLine(el.getAttribute("alt") || el.getAttribute("title") || ""), MAX_TEXT);
		}
		const lines = getFilteredTextLines(el, {
			dropBlocked: true,
			dropPhone: false
		});
		if (lines.length) {
			return trimToLimit(lines.join(" "), MAX_TEXT * 2);
		}
		const fallback = normalizeLine((el.getAttribute("aria-label") || el.getAttribute("title") || ""));
		if (!fallback || isBlockedLine(fallback)) {
			return "";
		}
		return trimToLimit(fallback, MAX_TEXT);
	}

	function cssPath(el) {
		if (!el || !(el instanceof Element)) {
			return "";
		}

		const parts = [];
		let current = el;
		let guard = 0;
		while (current && current.nodeType === 1 && current !== document.body && guard < 7) {
			let selector = current.tagName.toLowerCase();
			if (current.id) {
				selector += "#" + current.id;
				parts.unshift(selector);
				break;
			}
			const cls = getClassTokens(current).slice(0, 2);
			if (cls.length) {
				selector += "." + cls.join(".");
			} else {
				const siblings = current.parentElement ? Array.from(current.parentElement.children).filter(function(node) {
					return node.tagName === current.tagName;
				}) : [];
				const index = siblings.indexOf(current);
				if (index >= 0) {
					selector += ":nth-of-type(" + (index + 1) + ")";
				}
			}
			parts.unshift(selector);
			current = current.parentElement;
			guard += 1;
		}

		return parts.join(" > ");
	}

	function getDataNumberPage(el) {
		if (!el || !(el instanceof Element)) {
			return null;
		}
		const raw = (el.getAttribute("data-numberPage") || el.getAttribute("data-numberpage") || "").trim();
		if (!raw) {
			return null;
		}
		const parsed = parseInt(raw, 10);
		return Number.isFinite(parsed) ? parsed : null;
	}

	function extractPostBackPayload(source) {
		const text = String(source || "");
		if (!text) {
			return null;
		}
		const match = text.match(/__doPostBack\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]*)['"]\s*\)/i);
		if (!match) {
			return null;
		}
		return {
			target: match[1] || "",
			argument: match[2] || ""
		};
	}

	function refFor(el) {
		if (!el) {
			return null;
		}
		const href = el.getAttribute("href") || "";
		const onclick = el.getAttribute("onclick") || "";
		const postback = extractPostBackPayload(href) || extractPostBackPayload(onclick);
		return {
			selector: cssPath(el),
			text: textValue(el),
			tag: el.tagName ? el.tagName.toLowerCase() : null,
			ariaLabel: (el.getAttribute("aria-label") || "").trim(),
			title: (el.getAttribute("title") || "").trim(),
			href: href,
			dataNumberPage: getDataNumberPage(el),
			pagerSelector: cssPath(findPaginationContainer(el)),
			className: (el.className && typeof el.className === "string") ? el.className : "",
			postback: postback
		};
	}

	function getStructureSignature(el) {
		if (!el || !(el instanceof Element)) {
			return {
				childCount: 0,
				hasImage: false,
				hasLink: false,
				textBlocks: 0
			};
		}

		return {
			childCount: el.children ? el.children.length : 0,
			hasImage: !!el.querySelector("img"),
			hasLink: !!el.querySelector("a[href]"),
			textBlocks: el.querySelectorAll("p,span,h1,h2,h3,h4,h5,h6,li").length
		};
	}

	function signatureSimilarity(a, b) {
		let score = 0;
		if (a.hasImage === b.hasImage) {
			score += 1;
		}
		if (a.hasLink === b.hasLink) {
			score += 1;
		}
		if (Math.abs(a.childCount - b.childCount) <= 4) {
			score += 1;
		}
		if (Math.abs(a.textBlocks - b.textBlocks) <= 4) {
			score += 1;
		}
		return score;
	}

	function classOverlapScore(a, b) {
		const aSet = new Set(getClassTokens(a));
		const bTokens = getClassTokens(b);
		if (!aSet.size || !bTokens.length) {
			return 0;
		}
		let overlap = 0;
		bTokens.forEach(function(token) {
			if (aSet.has(token)) {
				overlap += 1;
			}
		});
		return overlap;
	}

	function cardSimilarityScore(seed, candidate) {
		if (!seed || !candidate || seed.tagName !== candidate.tagName) {
			return -1;
		}
		const classScore = classOverlapScore(seed, candidate);
		const sigScore = signatureSimilarity(getStructureSignature(seed), getStructureSignature(candidate));
		return classScore + sigScore;
	}

	function findBestCardContainer(clickedEl) {
		let current = clickedEl;
		let depth = 0;
		let best = null;

		while (current && current !== document.body && depth < 10) {
			const parent = current.parentElement;
			if (parent) {
				const siblings = Array.from(parent.children).filter(function(el) {
					return isVisible(el);
				});

				const similar = siblings.filter(function(el) {
					return cardSimilarityScore(current, el) >= 3;
				});

				if (similar.length >= MIN_CARD_MATCHES) {
					const area = current.getBoundingClientRect().width * current.getBoundingClientRect().height;
					const score = similar.length * 20 - depth * 2 - Math.min(area / 80000, 10);
					if (!best || score > best.score) {
						best = {
							score: score,
							cardRoot: current,
							cards: similar
						};
					}
				}
			}

			current = current.parentElement;
			depth += 1;
		}

		if (best) {
			return best;
		}

		return {
			cardRoot: clickedEl,
			cards: [clickedEl]
		};
	}

	function commonClassTokens(cards) {
		if (!cards.length) {
			return [];
		}

		const first = getClassTokens(cards[0]);
		return first.filter(function(token) {
			return cards.every(function(card) {
				return getClassTokens(card).indexOf(token) !== -1;
			});
		}).slice(0, 3);
	}

	function buildCardPattern(cardRoot, cards) {
		const parentSelector = cardRoot.parentElement ? cssPath(cardRoot.parentElement) : "";
		const commonClasses = commonClassTokens(cards);
		const tag = cardRoot.tagName ? cardRoot.tagName.toLowerCase() : "div";
		const signature = getStructureSignature(cardRoot);

		let directSelector = tag;
		if (commonClasses.length) {
			directSelector += "." + commonClasses.join(".");
		}

		return {
			tag: tag,
			parentSelector: parentSelector,
			commonClasses: commonClasses,
			signature: signature,
			directSelector: directSelector
		};
	}

	function applyInlineHighlight(el, kind) {
		if (!el || !(el instanceof Element)) {
			return;
		}
		const styleForKind = INLINE_HIGHLIGHT_STYLES[kind];
		if (!styleForKind) {
			return;
		}
		let state = inlineHighlightState.get(el);
		if (!state) {
			state = {
				outlineValue: el.style.getPropertyValue("outline"),
				outlinePriority: el.style.getPropertyPriority("outline"),
				backgroundValue: el.style.getPropertyValue("background"),
				backgroundPriority: el.style.getPropertyPriority("background"),
				activeKinds: new Set()
			};
			inlineHighlightState.set(el, state);
		}
		state.activeKinds.add(kind);
		const effectiveKind = state.activeKinds.has("selected") ? "selected" : "hover";
		const effectiveStyle = INLINE_HIGHLIGHT_STYLES[effectiveKind];
		el.style.setProperty("outline", effectiveStyle.outline, "important");
		el.style.setProperty("background", effectiveStyle.background, "important");
	}

	function clearInlineHighlight(el, kind) {
		if (!el || !(el instanceof Element)) {
			return;
		}
		const state = inlineHighlightState.get(el);
		if (!state) {
			return;
		}
		if (kind) {
			state.activeKinds.delete(kind);
		} else {
			state.activeKinds.clear();
		}
		if (state.activeKinds.size > 0) {
			const effectiveKind = state.activeKinds.has("selected") ? "selected" : "hover";
			const effectiveStyle = INLINE_HIGHLIGHT_STYLES[effectiveKind];
			el.style.setProperty("outline", effectiveStyle.outline, "important");
			el.style.setProperty("background", effectiveStyle.background, "important");
			return;
		}
		if (state.outlineValue) {
			el.style.setProperty("outline", state.outlineValue, state.outlinePriority || "");
		} else {
			el.style.removeProperty("outline");
		}
		if (state.backgroundValue) {
			el.style.setProperty("background", state.backgroundValue, state.backgroundPriority || "");
		} else {
			el.style.removeProperty("background");
		}
		inlineHighlightState.delete(el);
	}

	function removeHighlights() {
		// Sweep every element currently carrying our hover/selected classes and
		// restore their original inline styles via clearInlineHighlight.
		// resetWizardSelection calls this BEFORE nulling the tracked refs, so
		// the sweep sees all previously-highlighted elements and leaves no
		// orphaned inline styles behind — eliminating the "stuck highlight"
		// behaviour that occurs when refs were nulled first.
		document.querySelectorAll("." + CLASS_HOVER).forEach(function(el) {
			clearInlineHighlight(el, "hover");
			el.classList.remove(CLASS_HOVER);
		});
		document.querySelectorAll("." + CLASS_SELECTED).forEach(function(el) {
			clearInlineHighlight(el, "selected");
			el.classList.remove(CLASS_SELECTED);
		});
		document.querySelectorAll("." + CLASS_PREVIEW).forEach(function(el) { el.classList.remove(CLASS_PREVIEW); });
		document.querySelectorAll("." + CLASS_CARD).forEach(function(el) { el.classList.remove(CLASS_CARD); });
		document.querySelectorAll("." + CLASS_FIELD).forEach(function(el) { el.classList.remove(CLASS_FIELD); });
		document.querySelectorAll(".-ls-field-hover-preview").forEach(function(el) { el.classList.remove("-ls-field-hover-preview"); });
	}

	function highlightCards(cards) {
		document.querySelectorAll("." + CLASS_CARD).forEach(function(el) { el.classList.remove(CLASS_CARD); });
		cards.forEach(function(card) {
			card.classList.add(CLASS_CARD);
		});
	}

	function highlightFieldMatches(cards, field) {
		document.querySelectorAll("." + CLASS_FIELD).forEach(function(el) { el.classList.remove(CLASS_FIELD); });
		if (!field || !field.selector) {
			return;
		}
		cards.forEach(function(card) {
			const found = resolveFieldElement(card, field);
			if (found) {
				found.classList.add(CLASS_FIELD);
			}
		});
	}

	function clusterByParent(elements) {
		const groups = new Map();
		elements.forEach(function(el) {
			const key = el.parentElement;
			if (!key) {
				return;
			}
			if (!groups.has(key)) {
				groups.set(key, []);
			}
			groups.get(key).push(el);
		});
		let best = [];
		groups.forEach(function(items) {
			if (items.length > best.length) {
				best = items;
			}
		});
		return best;
	}

	function cardsFromPattern(pattern) {
		if (!pattern) {
			return [];
		}

		const candidates = [];
		const addMatches = function(selector, scopeElement) {
			if (!selector) {
				return;
			}
			try {
				const source = scopeElement || document;
				source.querySelectorAll(selector).forEach(function(el) {
					if (el && el.isConnected && isVisible(el)) {
						candidates.push(el);
					}
				});
			} catch (e) {
				// ignore invalid selector
			}
		};

		if (pattern.parentSelector && pattern.directSelector) {
			try {
				const parents = Array.from(document.querySelectorAll(pattern.parentSelector))
					.filter(function(parentEl) {
						return !!(parentEl && parentEl.isConnected);
					});
				parents.forEach(function(parentEl) {
					addMatches(":scope > " + pattern.directSelector, parentEl);
				});
			} catch (e) {
				// ignore invalid parent selector
			}
		}
		if (!candidates.length && pattern.directSelector) {
			addMatches(pattern.directSelector);
		}
		if (!candidates.length && pattern.parentSelector && pattern.tag) {
			addMatches(pattern.parentSelector + " > " + pattern.tag);
		}

		let unique = Array.from(new Set(candidates));
		if (unique.length > 1) {
			unique = clusterByParent(unique);
		}
		unique = unique.filter(function(el) {
			return !!(el && el.isConnected && isVisible(el));
		});

		if (pattern.signature) {
			unique = unique.filter(function(el) {
				return signatureSimilarity(getStructureSignature(el), pattern.signature) >= 2;
			});
		}

		return unique;
	}

	function getCurrentCards() {
		if (wizardModel.cardPattern) {
			const byPattern = cardsFromPattern(wizardModel.cardPattern);
			if (byPattern.length) {
				// Always trust the user's picked pattern.  The quality check
				// (hasStrongAutoCardMatches) used to be a hard gate here —
				// if it returned false, getCurrentCards fell through to the
				// stale cardElements array (empty on a freshly-injected
				// content script).  This caused Start Collection to see 0
				// cards and silently bail.  The fix: if the pattern matches
				// elements, return them unconditionally.
				cardElements = byPattern;
				highlightCards(cardElements);
				return cardElements;
			}
		}
		cardElements = (cardElements || []).filter(function(card) {
			return !!(card && card.isConnected && isVisible(card));
		});
		return cardElements;
	}

	function relativeSelector(card, target) {
		if (!card || !target) {
			return "";
		}
		if (card === target) {
			return ":scope";
		}
		if (!card.contains(target)) {
			return "";
		}

		const parts = [];
		let current = target;
		let guard = 0;
		while (current && current !== card && guard < 6) {
			let part = current.tagName.toLowerCase();
			const classes = getClassTokens(current).slice(0, 2);
			if (classes.length) {
				part += "." + classes.join(".");
			} else {
				const siblings = current.parentElement ? Array.from(current.parentElement.children).filter(function(node) {
					return node.tagName === current.tagName;
				}) : [];
				const index = siblings.indexOf(current);
				if (index >= 0) {
					part += ":nth-of-type(" + (index + 1) + ")";
				}
			}
			parts.unshift(part);
			current = current.parentElement;
			guard += 1;
		}
		const selector = parts.join(" > ");
		return selector || ":scope";
	}

	// Generate a list of candidate selectors for a clicked field element,
	// from most specific to most general.  The caller tests each against all
	// cards and picks the first one that works across the majority.
	function buildFieldSelectorCandidates(card, target) {
		const candidates = [];
		if (!card || !target || !card.contains(target)) {
			return candidates;
		}

		// --- Strategy A: class-based path (original relativeSelector) ---
		const classPath = relativeSelector(card, target);
		if (classPath && classPath !== ":scope") {
			candidates.push(classPath);
		}

		// --- Strategy B: tag + nth-child positional path (no classes) ---
		const posParts = [];
		let cur = target;
		let g = 0;
		while (cur && cur !== card && g < 8) {
			const tag = cur.tagName.toLowerCase();
			const parent = cur.parentElement;
			if (parent) {
				const siblings = Array.from(parent.children);
				const idx = siblings.indexOf(cur);
				posParts.unshift(tag + ":nth-child(" + (idx + 1) + ")");
			} else {
				posParts.unshift(tag);
			}
			cur = cur.parentElement;
			g++;
		}
		const posPath = posParts.join(" > ");
		if (posPath && posPath !== classPath) {
			candidates.push(posPath);
		}

		// --- Strategy C: just the element tag + class (single level) ---
		const targetClasses = getClassTokens(target);
		if (targetClasses.length) {
			// Try all classes
			candidates.push(target.tagName.toLowerCase() + "." + targetClasses.join("."));
			// Try first class only (most specific unique class)
			candidates.push(target.tagName.toLowerCase() + "." + targetClasses[0]);
			// Try just the class (any tag)
			candidates.push("." + targetClasses[0]);
		}

		// --- Strategy D: attribute selectors for semantic patterns ---
		["data-field", "data-column", "data-label", "itemprop", "name", "for"].forEach(function(attr) {
			const val = target.getAttribute(attr);
			if (val) {
				candidates.push("[" + attr + "=\"" + val + "\"]");
			}
		});

		// --- Strategy E: tag + nth-child from card (shallow, just 1-2 levels) ---
		const parent = target.parentElement;
		if (parent && card.contains(parent)) {
			const tagSiblings = Array.from(parent.children).filter(function(n) {
				return n.tagName === target.tagName;
			});
			const typeIdx = tagSiblings.indexOf(target);
			if (typeIdx >= 0) {
				// Simple: just tag:nth-of-type(n) anywhere in card
				candidates.push(target.tagName.toLowerCase() + ":nth-of-type(" + (typeIdx + 1) + ")");
			}
			const allSiblings = Array.from(parent.children);
			const childIdx = allSiblings.indexOf(target);
			if (childIdx >= 0) {
				candidates.push(target.tagName.toLowerCase() + ":nth-child(" + (childIdx + 1) + ")");
			}
		}

		return candidates;
	}

	// Pick the selector that matches the most cards.
	// Falls back to the full class-based relativeSelector if nothing matches.
	function buildBestFieldSelector(hostCard, target, allCards) {
		const candidates = buildFieldSelectorCandidates(hostCard, target);
		const otherCards = (allCards || []).filter(function(c) { return c !== hostCard; });
		let bestSel = "";
		let bestCount = -1;

		for (let i = 0; i < candidates.length; i++) {
			const sel = candidates[i];
			if (!sel) continue;
			let matchCount = 0;
			for (let j = 0; j < otherCards.length; j++) {
				try {
					if (otherCards[j].querySelector(sel)) {
						matchCount++;
					}
				} catch (e) { /* invalid selector */ }
			}
			// Also verify it uniquely finds ONE element in the host card
			// (not the whole card or too many elements)
			let hostMatches = 0;
			try {
				hostMatches = hostCard.querySelectorAll(sel).length;
			} catch (e) {}
			// Penalise selectors that match more than one element in the host
			const effectiveCount = hostMatches === 1 ? matchCount : Math.floor(matchCount * 0.4);
			if (effectiveCount > bestCount) {
				bestCount = effectiveCount;
				bestSel = sel;
			}
		}

		// If no candidate beat the fallback, use original relativeSelector
		if (!bestSel) {
			bestSel = relativeSelector(hostCard, target);
		}
		return bestSel;
	}

	function suggestFieldName(target, index) {
		const cls = getClassTokens(target);
		if (cls.length) {
			return cls[0].replace(/[^a-zA-Z0-9]+/g, "_").slice(0, 20) || ("field_" + index);
		}
		if (target.tagName.toLowerCase() === "img") {
			return "image_" + index;
		}
		if (target.tagName.toLowerCase() === "a") {
			return "link_" + index;
		}
		return "field_" + index;
	}

	function normalizeFieldColumnName(value) {
		return normalizeLine(value || "");
	}

	function resolveUniqueFieldColumnName(preferredName, fields) {
		const baseName = normalizeFieldColumnName(preferredName);
		const fallbackBase = baseName || "field";
		const used = new Set(["name", "address"]);
		(fields || []).forEach(function(field) {
			const existing = normalizeFieldColumnName(field && field.name ? field.name : "");
			if (existing) {
				used.add(existing.toLowerCase());
			}
		});
		if (!used.has(fallbackBase.toLowerCase())) {
			return fallbackBase;
		}
		let suffix = 2;
		while (suffix < 1000) {
			const candidate = fallbackBase + " " + suffix;
			if (!used.has(candidate.toLowerCase())) {
				return candidate;
			}
			suffix += 1;
		}
		return fallbackBase + " " + Date.now();
	}

	function fieldType(target) {
		return "text";
	}

	function resolveFieldElement(card, field) {
		if (!card || !field || !field.selector) {
			return null;
		}
		if (field.selector === ":scope") {
			return card;
		}
		try {
			return card.querySelector(field.selector);
		} catch (e) {
			return null;
		}
	}

	function extractFieldValue(card, field) {
		if (!card || !field || !field.selector) {
			return "";
		}
		const found = resolveFieldElement(card, field);
		if (!found) {
			return "";
		}
		return extractPlainTextFromElement(found);
	}

	function buildFieldMapRow(card, fields) {
		const baseRow = buildAutoNameAddressRow(card) || {};
		const row = {
			name: baseRow.name || "",
			address: baseRow.address || ""
		};
		(fields || []).forEach(function(field) {
			if (!field || !field.name) {
				return;
			}
			row[field.name] = extractFieldValue(card, field);
		});
		return row;
	}

	function computeSampleRows(cards, fields, limit) {
		if (!cards.length || !fields.length) {
			return [];
		}
		const sourceCards = typeof limit === "number" ? cards.slice(0, Math.max(0, limit)) : cards;
		return sourceCards.map(function(card) {
			return buildFieldMapRow(card, fields);
		});
	}

	function computeAutoLocationRows(cards, limit) {
		if (!cards.length) {
			return [];
		}
		const sourceCards = typeof limit === "number" ? cards.slice(0, Math.max(0, limit)) : cards;
		return sourceCards
			.map(function(card) {
				return buildAutoNameAddressRow(card);
			})
			.filter(function(row) {
				return !!(row && (row.name || row.address));
			});
	}

	function setSelectionMode(mode) {
		if (mode && isManualRuntimeBlocked()) {
			mode = null;
		}
		if (mode === "paginationAssist") {
			// Re-arm the page for pagination picking instead of leaving card/field previews active.
			removeHighlights();
			selection.hovered = null;
			selection.selected = null;
		}
		if (mode) {
			document.addEventListener("mousemove", onMouseMove, true);
			document.addEventListener("pointerdown", onSelectionPointerDown, true);
			document.addEventListener("mousedown", onSelectionPointerDown, true);
			document.addEventListener("pointerup", onPaginationAssistBlockEvent, true);
			document.addEventListener("mouseup", onPaginationAssistBlockEvent, true);
			document.addEventListener("auxclick", onPaginationAssistBlockEvent, true);
			document.addEventListener("contextmenu", onPaginationAssistBlockEvent, true);
			document.addEventListener("click", onSelectionClick, true);
		} else {
			document.removeEventListener("mousemove", onMouseMove, true);
			document.removeEventListener("pointerdown", onSelectionPointerDown, true);
			document.removeEventListener("mousedown", onSelectionPointerDown, true);
			document.removeEventListener("pointerup", onPaginationAssistBlockEvent, true);
			document.removeEventListener("mouseup", onPaginationAssistBlockEvent, true);
			document.removeEventListener("auxclick", onPaginationAssistBlockEvent, true);
			document.removeEventListener("contextmenu", onPaginationAssistBlockEvent, true);
			document.removeEventListener("click", onSelectionClick, true);
		}
		selection.mode = mode;
		selection.enabled = !!mode;
		if (mode !== "field") {
			selection.fieldDraftName = "";
		}
		if (mode === "paginationAssist") {
			ensurePaginationAssistOverlay();
		} else {
			removePaginationAssistOverlay();
		}
	}

	function updateSelectionHint(text) {
		wizardModel.selectionHint = text;
	}

	function setHoveredTarget(target) {
		if (selection.hovered && selection.hovered !== target) {
			selection.hovered.classList.remove(CLASS_HOVER);
			clearInlineHighlight(selection.hovered, "hover");
		}
		selection.hovered = target || null;
		if (selection.hovered) {
			selection.hovered.classList.add(CLASS_HOVER);
			applyInlineHighlight(selection.hovered, "hover");
		}
	}

	function setSelectedTarget(target) {
		if (selection.selected && selection.selected !== target) {
			selection.selected.classList.remove(CLASS_SELECTED);
			clearInlineHighlight(selection.selected, "selected");
		}
		selection.selected = target || null;
		if (selection.selected) {
			selection.selected.classList.add(CLASS_SELECTED);
			applyInlineHighlight(selection.selected, "selected");
		}
	}

	function clearPaginationAssistSelection(keepPreferredStrategy) {
		wizardModel.pagination.assistRef = null;
		wizardModel.pagination.assistStrategy = null;
		wizardModel.pagination.assistPagerRef = null;
		wizardModel.pagination.assistLocked = false;
		wizardModel.pagination.testConfirmed = false;
		wizardModel.pagination.lastPageNumber = null;
		wizardModel.pagination.maxPageNumber = null;
		if (!keepPreferredStrategy) {
			wizardModel.pagination.preferredStrategy = null;
		}
	}

	function capturePaginationAssistTarget(target) {
		const clickableTarget = normalizeManualPaginationCandidateNode(target);
		const candidateScore = getManualPaginationCandidateScore(clickableTarget, {
			depth: 0,
			relationPenalty: 0
		});
		if (!clickableTarget || candidateScore < MANUAL_PAGINATION_CANDIDATE_MIN_SCORE) {
			updateSelectionHint("Hover and click the actual Next, page number, or Load More control.");
			return false;
		}
		setSelectedTarget(clickableTarget);
		wizardModel.pagination.noPagination = false;
		wizardModel.pagination.assistRef = refFor(clickableTarget);
		wizardModel.pagination.assistStrategy = inferPaginationStrategyFromElement(clickableTarget);
		const pagerContainer = findPaginationContainer(clickableTarget);
		wizardModel.pagination.assistPagerRef = refFor(pagerContainer);
		wizardModel.pagination.assistLocked = true;
		wizardModel.pagination.testConfirmed = false;
		const contextPage = findActivePageNumber(pagerContainer) !== null
			? findActivePageNumber(pagerContainer)
			: getCurrentPageFromUrl();
		wizardModel.pagination.lastPageNumber = Number.isFinite(contextPage) ? contextPage : null;
		applyPaginationProgress(getPaginationProgressFromDom(paginationState.lastDetection || null));
		if (wizardModel.pagination.assistStrategy) {
			wizardModel.pagination.preferredStrategy = wizardModel.pagination.assistStrategy;
		}
		wizardModel.pagination.needsCardRepick = false;
		updateSelectionHint("Great. Pagination control saved.");
		emitLog("pagination_assist_selected", {
			url: location.href,
			selectorId: wizardModel.pagination.assistRef ? wizardModel.pagination.assistRef.selector : "",
			strategy: wizardModel.pagination.assistStrategy || null
		});
		setSelectionMode(null);
		return true;
	}

	function parsePageNumber(text) {
		if (!text) {
			return null;
		}
		const match = String(text).trim().match(/\b(?:page\s*)?(\d+)\b/i);
		return match ? parseInt(match[1], 10) : null;
	}

	function getCurrentPageFromUrl() {
		try {
			const url = new URL(location.href);
			const raw = url.searchParams.get("page");
			if (!raw) {
				return null;
			}
			const page = parseInt(raw, 10);
			return Number.isFinite(page) ? page : null;
		} catch (e) {
			return null;
		}
	}

	function getElementTokenText(el) {
		if (!el || !(el instanceof Element)) {
			return "";
		}
		const pieces = [
			textValue(el),
			el.getAttribute("aria-label") || "",
			el.getAttribute("title") || "",
			el.getAttribute("href") || ""
		];
		try {
			const children = el.querySelectorAll("[aria-label],[title],[class*='sr-only'],[class*='visually-hidden'],span");
			for (let i = 0; i < children.length; i += 1) {
				const child = children[i];
				pieces.push(child.getAttribute("aria-label") || "");
				pieces.push(child.getAttribute("title") || "");
				pieces.push(textValue(child));
			}
		} catch (e) {
			// ignore child token read issues
		}
		return pieces.join(" ").toLowerCase();
	}

	function elementLooksLoadMore(el) {
		return LOAD_MORE_PATTERN.test(getElementTokenText(el));
	}

	function elementLooksNext(el) {
		const tokenText = getElementTokenText(el);
		return (
			(el.matches && el.matches("a[rel='next']")) ||
			NEXT_TOKEN_PATTERN.test(tokenText) ||
			/\bnext\s+\d+\b/i.test(tokenText) ||
			/\bnext\s+page\b/i.test(tokenText)
		);
	}

	function elementLooksPrevious(el) {
		const tokenText = getElementTokenText(el);
		return (
			(el.matches && el.matches("a[rel='prev']")) ||
			/(^|\s)(prev|previous|back)(\s|$)/i.test(tokenText) ||
			/\bprevious\s+page\b/i.test(tokenText)
		);
	}

	function getElementPageNumber(el) {
		const explicit = getDataNumberPage(el);
		if (explicit !== null) {
			return explicit;
		}
		const titleNumber = parsePageNumber(el && el.getAttribute ? (el.getAttribute("title") || "") : "");
		if (titleNumber !== null) {
			return titleNumber;
		}
		const hrefNumber = parsePageNumber(el && el.getAttribute ? (el.getAttribute("href") || "") : "");
		if (hrefNumber !== null) {
			return hrefNumber;
		}
		return parsePageNumber(textValue(el));
	}

	function inferPaginationStrategyFromElement(el) {
		if (!el) {
			return "nextLink";
		}
		if (elementLooksLoadMore(el)) {
			return "clickMore";
		}
		if (elementLooksNext(el)) {
			return "nextLink";
		}
		if (getElementPageNumber(el) !== null) {
			return "numbered";
		}
		return "nextLink";
	}

	function matchesManualPaginationInteractiveSelector(el) {
		return !!(el && el.matches && el.matches(MANUAL_PAGINATION_PREFERRED_SELECTOR));
	}

	function hasManualPaginationInteractiveAffordance(el) {
		if (!el || !(el instanceof Element)) {
			return false;
		}
		if (matchesManualPaginationInteractiveSelector(el)) {
			return true;
		}
		if (el.hasAttribute("onclick") || typeof el.onclick === "function") {
			return true;
		}
		const role = String(el.getAttribute("role") || "").toLowerCase();
		if (role === "button" || role === "link") {
			return true;
		}
		const tabindexAttr = el.getAttribute("tabindex");
		if (tabindexAttr != null) {
			const parsedTabIndex = Number(tabindexAttr);
			if (Number.isFinite(parsedTabIndex) && parsedTabIndex >= 0) {
				return true;
			}
		}
		try {
			const style = window.getComputedStyle(el);
			if (style && style.cursor === "pointer") {
				return true;
			}
		} catch (e) {
			// ignore computed-style lookup issues
		}
		return false;
	}

	function hasManualPaginationContainerSignal(el) {
		return !!(el && el.closest && el.closest(MANUAL_PAGINATION_CONTAINER_SELECTOR));
	}

	function hasManualPaginationAttributeSignal(el) {
		if (!el || !(el instanceof Element)) {
			return false;
		}
		return (
			getDataNumberPage(el) !== null ||
			el.hasAttribute("data-page") ||
			el.hasAttribute("data-numberpage") ||
			el.hasAttribute("data-numberPage")
		);
	}

	function hasManualPaginationHrefSignal(el) {
		if (!el || !(el instanceof Element)) {
			return false;
		}
		const href = String(el.getAttribute("href") || "").trim();
		if (!href) {
			return false;
		}
		return /(?:[?&#](?:page|paged|pageno|pageNo|pageNumber|pageNum|page_index|pageindex|start|offset|skip)=)|\/page\/\d+|\/p\/\d+/i.test(href);
	}

	function hasManualPaginationMetadataSignal(el) {
		if (!el || !(el instanceof Element)) {
			return false;
		}
		const metadata = [
			el.id || "",
			typeof el.className === "string" ? el.className : "",
			el.getAttribute("aria-label") || "",
			el.getAttribute("title") || "",
			el.getAttribute("data-testid") || "",
			el.getAttribute("data-qa") || "",
			el.getAttribute("data-cy") || "",
			el.getAttribute("data-test") || ""
		].join(" ").toLowerCase();
		return /\bpaginat|\bpager\b|\bnext\b|\bprev(?:ious)?\b|\bload[-_\s]?more\b|\bpage[-_](?:nav|btn|button|link|num)\b/.test(metadata);
	}

	function normalizeManualPaginationCandidateNode(candidate) {
		if (!candidate || !(candidate instanceof Element)) {
			return null;
		}
		if (
			candidate.matches &&
			candidate.matches("li,.pagination li,.pager li,[data-numberpage],[data-numberPage],[data-page]")
		) {
			const nested = candidate.querySelector("a[href],button,[role='button'],[role='link'],input[type='button'],input[type='submit']");
			if (nested && isControlVisible(nested) && isEnabled(nested)) {
				return nested;
			}
		}
		return candidate;
	}

	function hasReactOrFrameworkEventHandler(el) {
		// React 16+ stores fiber and props on DOM nodes via randomised keys like
		// __reactFiber$xyz and __reactProps$xyz.  Vue and Angular use similar.
		// Object.getOwnPropertyNames is needed because these are non-enumerable.
		if (!el || !(el instanceof Element)) return false;
		try {
			const keys = Object.getOwnPropertyNames(el);
			for (let i = 0; i < keys.length; i++) {
				const k = keys[i];
				if (k.startsWith("__react") || k.startsWith("_react") ||
					k.startsWith("__vue") || k.startsWith("__ng") ||
					k.startsWith("_nghost") || k.startsWith("__zone")) {
					return true;
				}
			}
		} catch (e) {}
		return false;
	}

	function isButtonShapedElement(el) {
		// A "button-shaped" element: small enough to be a clickable control,
		// not a full-width wrapper.  Used as a fallback for React/SPA controls
		// that have no standard HTML interactivity signals.
		if (!el || !(el instanceof Element)) return false;
		try {
			const rect = el.getBoundingClientRect();
			if (rect.width <= 4 || rect.height <= 4) return false;
			if (rect.height > 90) return false;   // too tall to be a button
			if (rect.width > 500) return false;   // too wide to be a button
			return true;
		} catch (e) { return false; }
	}

	function hasNumericPageText(el) {
		// A small element containing just a number or arrow glyph is almost
		// certainly a page-number or next-arrow button.
		if (!el) return false;
		const t = ((el.innerText || el.textContent || "") + " " + (el.getAttribute("aria-label") || "")).trim();
		if (!t) return false;
		// Pure page number (1-999) or common arrow glyphs
		return /^(\d{1,3}|[›»→>‹«←<])$/.test(t) ||
			/^page\s+\d+$/i.test(t) ||
			/\bnext\b|\bprev/i.test(t) ||
			/^\.\.\.$/.test(t);
	}

	function getManualPaginationCandidateScore(candidate, options) {
		const el = normalizeManualPaginationCandidateNode(candidate);
		const config = options || {};
		if (!el || !isPickableManualPaginationTarget(el) || !isEnabled(el)) {
			return -1000;
		}

		const tokenText = getElementTokenText(el);
		const hasLoadMoreSignal = elementLooksLoadMore(el);
		const hasNextSignal = elementLooksNext(el);
		const hasPreviousSignal = elementLooksPrevious(el);
		const pageNumber = getElementPageNumber(el);
		const hasPageNumberSignal = pageNumber !== null;
		const hasPageWordSignal = /\bpage\b/i.test(tokenText);
		const hasAttributeSignal = hasManualPaginationAttributeSignal(el);
		const hasHrefSignal = hasManualPaginationHrefSignal(el);
		const hasContainerSignal = hasManualPaginationContainerSignal(el);
		const hasMetadataSignal = hasManualPaginationMetadataSignal(el);
		const hasInteractiveAffordance = hasManualPaginationInteractiveAffordance(el);

		// NEW: Framework-synthetic and shape-based signals for React/Vue/Angular SPAs
		const hasFrameworkHandler = hasReactOrFrameworkEventHandler(el);
		const buttonShaped = isButtonShapedElement(el);
		const numericPageText = hasNumericPageText(el);

		// Hard gate: must have at LEAST one signal — but now shape-based signals
		// count too, so React pagination divs are no longer rejected.
		const hasAnySignal =
			hasInteractiveAffordance || hasLoadMoreSignal || hasNextSignal ||
			hasPreviousSignal || hasPageNumberSignal || hasPageWordSignal ||
			hasAttributeSignal || hasHrefSignal || hasContainerSignal ||
			hasMetadataSignal || hasFrameworkHandler ||
			(buttonShaped && numericPageText) ||
			(buttonShaped && hasContainerSignal);

		if (!hasAnySignal) {
			// Last resort: if the element is button-shaped, visible, and small,
			// give it a near-zero score so it CAN be picked if no better
			// candidate exists — but won't beat anything real.
			if (buttonShaped) return 1;
			return -1000;
		}

		let score = 0;

		// Standard interactivity signals
		if (matchesManualPaginationInteractiveSelector(el)) {
			score += 24;
		} else if (hasInteractiveAffordance) {
			score += 14;
		} else if (hasFrameworkHandler) {
			// React/Vue/Angular synthetic event = treated the same as onclick
			score += 14;
		} else if (buttonShaped) {
			// Fallback shape signal: small visible element, might be clickable
			score += 6;
		}

		// Content signals
		if (hasLoadMoreSignal)  score += 70;
		if (hasNextSignal)      score += 64;
		if (hasPageNumberSignal) score += 56;
		if (numericPageText)    score += 20;
		if (hasPreviousSignal)  score += 12;
		if (hasPageWordSignal)  score += 8;

		// Structural signals
		if (hasAttributeSignal) score += 18;
		if (hasHrefSignal)      score += 16;
		if (hasContainerSignal) score += 20;
		if (hasMetadataSignal)  score += 12;
		if (hasFrameworkHandler) score += 8;

		// Explicit event handlers
		if (el.hasAttribute("onclick") || typeof el.onclick === "function") {
			score += 8;
		}

		const tabindexAttr = el.getAttribute("tabindex");
		if (tabindexAttr != null) {
			const parsedTabIndex = Number(tabindexAttr);
			if (Number.isFinite(parsedTabIndex) && parsedTabIndex >= 0) {
				score += 6;
			}
		}

		try {
			const style = window.getComputedStyle(el);
			if (style && style.cursor === "pointer") {
				score += 6;
			}
		} catch (e) {}

		// Penalise previous-only elements (usually less useful than Next)
		if (hasPreviousSignal && !hasNextSignal && !hasLoadMoreSignal && !hasPageNumberSignal && !hasAttributeSignal) {
			score -= 24;
		}

		// Depth and relation penalties
		score -= Math.max(0, Number(config.depth) || 0) * 3;
		score -= Math.max(0, Number(config.relationPenalty) || 0);
		return score;
	}

	function findPaginationContainer(el) {
		if (!el || !(el instanceof Element)) {
			return null;
		}
		const scopedContainer = el.closest("#pagination-list,#map-pagination-list,.pagination,.pager,nav,[role='navigation'],ul,ol");
		if (!scopedContainer) {
			return el.parentElement || null;
		}
		if (isFmolhsHost()) {
			const listContainer = document.querySelector("#pagination-list");
			if (listContainer && scopedContainer.id === "map-pagination-list" && isControlVisible(listContainer)) {
				return listContainer;
			}
		}
		return scopedContainer;
	}

	function resolveSelectionEventTarget(event) {
		if (!event) {
			return null;
		}
		if (selection.mode === "paginationAssist") {
			return elementFromPagePoint(event.clientX, event.clientY);
		}
		const direct = normalizeManualSelectionTarget(event.target);
		if (direct) {
			return direct;
		}
		const pathTarget = resolveManualTargetFromComposedPath(event);
		if (pathTarget) {
			return pathTarget;
		}
		const fromPoint = elementFromPagePoint(event.clientX, event.clientY);
		return normalizeManualSelectionTarget(fromPoint);
	}

	function getSelectionEventElements(event) {
		const elements = [];
		const seen = new Set();
		const addElement = function(node) {
			if (!(node instanceof Element) || seen.has(node)) {
				return;
			}
			seen.add(node);
			elements.push(node);
		};

		if (event && typeof event.composedPath === "function") {
			const path = event.composedPath();
			for (let i = 0; i < path.length; i += 1) {
				const node = path[i];
				if (node instanceof Element) {
					addElement(node);
					continue;
				}
				if (node && node.host instanceof Element) {
					addElement(node.host);
				}
			}
		}
		if (event && event.target instanceof Element) {
			addElement(event.target);
		}
		if (event) {
			const pointElement = elementFromPagePoint(event.clientX, event.clientY);
			if (pointElement) {
				addElement(pointElement);
			}
		}
		return elements;
	}

	function isBroadFieldContainer(el, hostCard) {
		if (!el || !hostCard || el === hostCard) {
			return true;
		}
		const candidateRect = el.getBoundingClientRect();
		const cardRect = hostCard.getBoundingClientRect();
		if (!candidateRect.width || !candidateRect.height || !cardRect.width || !cardRect.height) {
			return false;
		}
		const candidateArea = candidateRect.width * candidateRect.height;
		const cardArea = cardRect.width * cardRect.height;
		if (!candidateArea || !cardArea) {
			return false;
		}
		const areaRatio = candidateArea / cardArea;
		if (areaRatio >= 0.75) {
			return true;
		}
		const widthRatio = candidateRect.width / cardRect.width;
		const heightRatio = candidateRect.height / cardRect.height;
		if (widthRatio > 0.95 && heightRatio > 0.45) {
			return true;
		}
		const candidateText = normalizeLine(el.innerText || el.textContent || "");
		const cardText = normalizeLine(hostCard.innerText || hostCard.textContent || "");
		if (candidateText && cardText && cardText.length > 40 && candidateText.length >= Math.floor(cardText.length * 0.85)) {
			return true;
		}
		return false;
	}

	function looksLikeUtilityFieldElement(el) {
		if (!el || !(el instanceof Element)) {
			return true;
		}
		if (el.matches && el.matches("button,[role='button'],input[type='button'],input[type='submit']")) {
			return true;
		}
		const text = normalizeLine(extractPlainTextFromElement(el));
		if (!text) {
			return false;
		}
		return isBlockedLine(text);
	}

	function isMeaningfulFieldTarget(el, hostCard) {
		if (!el || !hostCard || !hostCard.contains(el)) {
			return false;
		}
		if (!isPickableManualTarget(el)) {
			return false;
		}
		if (isBroadFieldContainer(el, hostCard)) {
			return false;
		}
		if (looksLikeUtilityFieldElement(el)) {
			return false;
		}
		const text = normalizeLine(extractPlainTextFromElement(el));
		if (!text || text.length < 2) {
			return false;
		}
		return true;
	}

	function resolvePreciseFieldTarget(target, hostCard) {
		if (!target || !hostCard || !hostCard.contains(target)) {
			return null;
		}
		let current = target;
		let depth = 0;
		while (current && current !== hostCard && depth < 14) {
			const normalized = normalizeManualSelectionTarget(current);
			if (normalized && hostCard.contains(normalized) && isMeaningfulFieldTarget(normalized, hostCard)) {
				return normalized;
			}
			current = current.parentElement;
			depth += 1;
		}
		return null;
	}

	function resolveFieldSelectionFromEvent(event, cards) {
		const availableCards = Array.isArray(cards) ? cards : getCurrentCards();
		if (!availableCards.length) {
			return {
				cards: availableCards,
				hostCard: null,
				target: null
			};
		}
		const elements = getSelectionEventElements(event);
		let fallbackHostCard = null;
		let fallbackTarget = null;
		for (let i = 0; i < elements.length; i += 1) {
			const normalized = normalizeManualSelectionTarget(elements[i]);
			if (!normalized) {
				continue;
			}
			const hostCard = availableCards.find(function(card) {
				return card.contains(normalized);
			}) || null;
			if (!hostCard) {
				continue;
			}
			const precise = resolvePreciseFieldTarget(normalized, hostCard);
			if (precise) {
				return {
					cards: availableCards,
					hostCard: hostCard,
					target: precise
				};
			}
			if (!fallbackTarget && normalized !== hostCard && isMeaningfulFieldTarget(normalized, hostCard)) {
				fallbackTarget = normalized;
				fallbackHostCard = hostCard;
			}
		}
		return {
			cards: availableCards,
			hostCard: fallbackHostCard,
			target: fallbackTarget
		};
	}

	function resolvePaginationClickableTarget(event, fallbackTarget) {
		const seedEntries = [];
		const seenSeeds = new Set();
		const addSeed = function(node, relationPenalty) {
			if (!(node instanceof Element) || seenSeeds.has(node)) {
				return;
			}
			seenSeeds.add(node);
			seedEntries.push({
				node: node,
				relationPenalty: Math.max(0, Number(relationPenalty) || 0)
			});
		};

		if (event && typeof event.composedPath === "function") {
			const path = event.composedPath();
			for (let i = 0; i < path.length; i += 1) {
				const node = path[i];
				if (node instanceof Element) {
					addSeed(node, Math.min(12, i * 2));
					continue;
				}
				if (node && node.host instanceof Element) {
					addSeed(node.host, Math.min(12, i * 2 + 1));
				}
			}
		}
		if (event && event.target instanceof Element) {
			addSeed(event.target, 0);
		}
		if (event) {
			addSeed(elementFromPagePoint(event.clientX, event.clientY), 0);
		}
		addSeed(fallbackTarget, 0);

		let bestCandidate = null;
		let bestScore = MANUAL_PAGINATION_CANDIDATE_MIN_SCORE - 1;
		const scoredCandidates = new Map();

		seedEntries.forEach(function(entry) {
			let current = entry.node;
			let depth = 0;
			while (current && current instanceof Element && current !== document.documentElement && depth < 10) {
				const candidate = normalizeManualPaginationCandidateNode(current);
				if (candidate) {
					const score = getManualPaginationCandidateScore(candidate, {
						depth: depth,
						relationPenalty: entry.relationPenalty
					});
					const previousScore = scoredCandidates.has(candidate) ? scoredCandidates.get(candidate) : -1000;
					if (score > previousScore) {
						scoredCandidates.set(candidate, score);
					}
				}
				current = current.parentElement;
				depth += 1;
			}
		});

		scoredCandidates.forEach(function(score, candidate) {
			if (!bestCandidate || score > bestScore) {
				bestCandidate = candidate;
				bestScore = score;
			}
		});

		// Size sanity check — if the best candidate is overly wide (e.g. site-wide
		// <nav> that matched the MANUAL_PAGINATION_CONTAINER_SELECTOR), look for a
		// smaller interactive descendant instead. This prevents the hover highlight
		// from covering the entire page width on sites where the pagination sits
		// inside a broader nav element.
		if (bestCandidate && bestCandidate instanceof Element) {
			try {
				const rect = bestCandidate.getBoundingClientRect();
				const viewportWidth = Math.max(1, window.innerWidth || 1);
				const tooWide = rect.width > Math.min(720, viewportWidth * 0.65);
				if (tooWide) {
					// Try to find a more specific interactive pagination child
					const narrowerCandidates = bestCandidate.querySelectorAll
						? bestCandidate.querySelectorAll(MANUAL_PAGINATION_PREFERRED_SELECTOR)
						: [];
					let narrowerBest = null;
					let narrowerBestScore = MANUAL_PAGINATION_CANDIDATE_MIN_SCORE - 1;
					for (let i = 0; i < narrowerCandidates.length; i += 1) {
						const child = narrowerCandidates[i];
						if (!child || !isControlVisible(child) || !isEnabled(child)) continue;
						const childRect = child.getBoundingClientRect();
						if (childRect.width <= 0 || childRect.height <= 0) continue;
						// Skip children that are still too wide
						if (childRect.width > Math.min(480, viewportWidth * 0.5)) continue;
						// Prefer children whose hit point is near the cursor if event exists
						let proximityBonus = 0;
						if (event && typeof event.clientX === "number" && typeof event.clientY === "number") {
							const inside =
								event.clientX >= childRect.left && event.clientX <= childRect.right &&
								event.clientY >= childRect.top && event.clientY <= childRect.bottom;
							if (inside) proximityBonus = 40;
						}
						const childScore = getManualPaginationCandidateScore(child, {
							depth: 0,
							relationPenalty: 0
						}) + proximityBonus;
						if (childScore >= MANUAL_PAGINATION_CANDIDATE_MIN_SCORE && childScore > narrowerBestScore) {
							narrowerBest = child;
							narrowerBestScore = childScore;
						}
					}
					if (narrowerBest) {
						bestCandidate = narrowerBest;
					}
				}
			} catch (e) {
				// size-check failures are non-fatal; keep the original candidate
			}
		}

		return bestCandidate;
	}

	function onPaginationAssistBlockEvent(event) {
		if (isManualRuntimeBlocked()) {
			if (selection.enabled || selection.hovered || selection.selected) {
				setSelectionMode(null);
				setHoveredTarget(null);
				setSelectedTarget(null);
				removeHighlights();
			}
			return;
		}
		if (!selection.enabled || selection.mode !== "paginationAssist") {
			return;
		}
		event.preventDefault();
		event.stopPropagation();
		if (typeof event.stopImmediatePropagation === "function") {
			event.stopImmediatePropagation();
		}
	}

	function onMouseMove(event) {
		if (isManualRuntimeBlocked()) {
			if (selection.enabled || selection.hovered || selection.selected) {
				setSelectionMode(null);
				setHoveredTarget(null);
				setSelectedTarget(null);
				removeHighlights();
			}
			return;
		}
		if (!selection.enabled || !selection.mode) {
			return;
		}
		const target = resolveSelectionEventTarget(event);
		if (selection.mode === "paginationAssist") {
			const clickableTarget = resolvePaginationClickableTarget(event, target);
			if (!clickableTarget) {
				setHoveredTarget(null);
				return;
			}
			emitManualFrameActivityThrottled("pagination_hover", 300);
			setHoveredTarget(clickableTarget);
			return;
		}
		if (selection.mode === "field") {
			const fieldSelection = resolveFieldSelectionFromEvent(event);
			if (!fieldSelection.target || !fieldSelection.hostCard) {
				setHoveredTarget(null);
				// Clear any cross-card field hover highlights
				document.querySelectorAll(".-ls-field-hover-preview").forEach(function(el) {
					el.classList.remove("-ls-field-hover-preview");
				});
				return;
			}
			emitManualFrameActivityThrottled("selection_hover", 500);
			setHoveredTarget(fieldSelection.target);
			// Cross-card highlight: show where this field would be extracted
			// from in ALL other visible cards so the user knows their pick will
			// work across the whole pattern — not just the one they clicked.
			document.querySelectorAll(".-ls-field-hover-preview").forEach(function(el) {
				el.classList.remove("-ls-field-hover-preview");
			});
			const previewCards = fieldSelection.cards || [];
			if (previewCards.length > 1) {
				const previewSel = buildBestFieldSelector(
					fieldSelection.hostCard,
					fieldSelection.target,
					previewCards
				);
				if (previewSel && previewSel !== ":scope") {
					previewCards.forEach(function(card) {
						if (card === fieldSelection.hostCard) return;
						try {
							const el = card.querySelector(previewSel);
							if (el) {
								el.classList.add("-ls-field-hover-preview");
							}
						} catch (e) {}
					});
				}
			}
			return;
		}
		if (!target || !isVisible(target)) {
			return;
		}
		emitManualFrameActivityThrottled("selection_hover", 500);
		setHoveredTarget(target);
	}

	function onSelectionPointerDown(event) {
		if (isManualRuntimeBlocked()) {
			if (selection.enabled || selection.hovered || selection.selected) {
				setSelectionMode(null);
				setHoveredTarget(null);
				setSelectedTarget(null);
				removeHighlights();
			}
			return;
		}
		if (!selection.enabled || selection.mode !== "paginationAssist") {
			return;
		}
		const target = resolveSelectionEventTarget(event);
		const clickableTarget = resolvePaginationClickableTarget(event, target);
		if (!clickableTarget) {
			setHoveredTarget(null);
			return;
		}
		emitManualFrameActivity("pagination_pointerdown");
		event.preventDefault();
		event.stopPropagation();
		if (typeof event.stopImmediatePropagation === "function") {
			event.stopImmediatePropagation();
		}
		setHoveredTarget(clickableTarget);
	}

	function onSelectionClick(event) {
		if (isManualRuntimeBlocked()) {
			if (selection.enabled || selection.hovered || selection.selected) {
				setSelectionMode(null);
				setHoveredTarget(null);
				setSelectedTarget(null);
				removeHighlights();
			}
			return;
		}
		if (!selection.enabled || !selection.mode) {
			return;
		}
		const target = resolveSelectionEventTarget(event);
		emitManualFrameActivity("selection_click");
		if (selection.mode === "paginationAssist") {
			const clickableTarget = resolvePaginationClickableTarget(event, target);
			event.preventDefault();
			event.stopPropagation();
			if (typeof event.stopImmediatePropagation === "function") {
				event.stopImmediatePropagation();
			}
			if (!clickableTarget) {
				setHoveredTarget(null);
				updateSelectionHint("Hover and click the actual Next, page number, or Load More control.");
				return;
			}
			setSelectedTarget(clickableTarget);
			capturePaginationAssistTarget(clickableTarget);
			return;
		}
		if (selection.mode === "field") {
			event.preventDefault();
			event.stopPropagation();
			if (typeof event.stopImmediatePropagation === "function") {
				event.stopImmediatePropagation();
			}
			const fieldSelection = resolveFieldSelectionFromEvent(event);
			const cards = fieldSelection.cards || [];
			if (!cards.length) {
				updateSelectionHint("Select one location card first.");
				return;
			}
			if (!fieldSelection.target || !fieldSelection.hostCard) {
				updateSelectionHint("Pick one detail inside a detected location card.");
				return;
			}
			const hostCard = fieldSelection.hostCard;
			const fieldTarget = fieldSelection.target;
			setSelectedTarget(fieldTarget);
			// Use the smart multi-strategy selector builder — it tests multiple
			// candidate selectors against ALL current cards and picks the one
			// that matches the most, so the field extracts data from every card
			// reliably even when individual cards have slightly different structure.
			const selector = buildBestFieldSelector(hostCard, fieldTarget, cards);
			if (!selector || selector === ":scope") {
				updateSelectionHint("Pick a more specific detail inside the card.");
				return;
			}
			const existing = wizardModel.fields.find(function(field) {
				return field.selector === selector;
			});
			if (existing) {
				highlightFieldMatches(cards, existing);
				updateSelectionHint("That field is already added. Pick a different detail.");
				return;
			}
			const index = wizardModel.fields.length + 1;
			const draftName = normalizeFieldColumnName(selection.fieldDraftName || "");
			const fallbackName = suggestFieldName(fieldTarget, index);
			const resolvedName = resolveUniqueFieldColumnName(draftName || fallbackName, wizardModel.fields);
			const nextField = {
				id: "field_" + index,
				name: resolvedName,
				selector: selector,
				type: fieldType(fieldTarget)
			};
			wizardModel.fields.push(nextField);
			highlightFieldMatches(cards, nextField);
			wizardModel.sampleRows = computeSampleRows(cards, wizardModel.fields, PREVIEW_SAMPLE_LIMIT);
			updateSelectionHint("Field added. Add another field or continue.");
			emitLog("field_added", {
				url: location.href,
				fieldName: nextField.name,
				recordCount: wizardModel.fields.length
			});
			setSelectionMode(null);
			return;
		}
		if (!target || !isVisible(target)) {
			return;
		}
		event.preventDefault();
		event.stopPropagation();
		if (typeof event.stopImmediatePropagation === "function") {
			event.stopImmediatePropagation();
		}

		setSelectedTarget(target);

		if (selection.mode === "card") {
			const picked = findBestCardContainer(target);
			cardElements = picked.cards;
			if (picked.cards.length > 0) {
				wizardModel.cardPattern = buildCardPattern(picked.cardRoot, picked.cards);
				wizardModel.cardsFound = picked.cards.length;
				wizardModel.pagination.patternFailCount = 0;
				wizardModel.pagination.needsCardRepick = false;
				highlightCards(picked.cards);
				wizardModel.sampleRows = wizardModel.fields.length
					? computeSampleRows(picked.cards, wizardModel.fields, PREVIEW_SAMPLE_LIMIT)
					: computeAutoLocationRows(picked.cards, PREVIEW_SAMPLE_LIMIT);
				updateSelectionHint(picked.cards.length >= MIN_CARD_MATCHES
					? "Now select the details you want from each item."
					: "We found a few similar items. You can continue or try again.");
				emitLog("cards_detected", {
					url: location.href,
					recordCount: picked.cards.length
				});
			} else {
				wizardModel.cardsFound = picked.cards.length;
				updateSelectionHint("We could not find similar items from that click. Try again.");
			}
			setSelectionMode(null);
			return;
		}

	}

	function selectionState() {
		return {
			hoveredElementRef: refFor(selection.hovered),
			selectedElementRef: refFor(selection.selected),
			matchedCount: cardElements.length,
			selectorTypeDraft: null,
			isSelecting: selection.enabled,
			activeMode: selection.mode
		};
	}

	function resetWizardSelection(clearWizard) {
		setSelectionMode(null);
		// Call removeHighlights BEFORE nulling the tracked refs so the DOM class
		// sweep in removeHighlights can still see the currently-hovered/selected
		// element references, call clearInlineHighlight on them, and fully restore
		// their original inline styles.  Nulling first was the original bug that
		// caused the "stuck highlight after Reset" symptom.
		removeHighlights();
		selection.hovered = null;
		selection.selected = null;
		cardElements = [];
		if (clearWizard) {
			wizardModel = createDefaultWizardModel();
			paginationState.lastDetection = null;
		}
	}

	function detectPagination() {
		if (wizardModel.pagination.noPagination) {
			wizardModel.pagination.noPagination = false;
		}
		const candidates = [];
		const clickableElements = document.querySelectorAll(PAGINATION_CLICKABLE_SELECTOR);
		const currentPageFromUrl = getCurrentPageFromUrl();
		const listPager = isFmolhsHost() ? document.querySelector("#pagination-list") : null;
		const mapPager = isFmolhsHost() ? document.querySelector("#map-pagination-list") : null;
		const listPagerVisible = !!(listPager && isControlVisible(listPager));

		clickableElements.forEach(function(el) {
			if (!isControlVisible(el) || !isEnabled(el)) {
				return;
			}
			let strategy = null;
			let score = 0;
			const pageNumber = getElementPageNumber(el);
			const pagerContainer = findPaginationContainer(el);
			const href = (el.getAttribute("href") || "").trim();
			const onclick = (el.getAttribute("onclick") || "").trim();
			const className = (el.className && typeof el.className === "string") ? el.className : "";

			if (elementLooksLoadMore(el)) {
				strategy = "clickMore";
				score = 120;
			} else if (elementLooksNext(el)) {
				strategy = "nextLink";
				score = 110;
			} else if (pageNumber !== null && !!pagerContainer) {
				strategy = "numbered";
				score = 95;
			}

			if (!strategy) {
				return;
			}

			if (strategy === "numbered" && currentPageFromUrl !== null && pageNumber !== null && pageNumber > currentPageFromUrl) {
				score += 8;
			}
			if (isParklandHost()) {
				if (/__doPostBack/i.test(href) || /__doPostBack/i.test(onclick)) {
					score += 12;
				}
				if (/cpsty_PagerNextResults/i.test(className) && strategy === "nextLink") {
					score += 20;
				}
			}
			if (isFmolhsHost()) {
				if (el.matches && el.matches("a.page[data-numberpage],a.page[data-numberPage]")) {
					score += 18;
				}
				if (listPager && listPager.contains(el) && listPagerVisible) {
					score += 28;
				}
				if (mapPager && mapPager.contains(el) && listPagerVisible) {
					score -= 20;
				}
			}

			candidates.push({
				strategy: strategy,
				score: score,
				elementRef: refFor(el),
				pagerRef: refFor(pagerContainer)
			});
		});

		if (!candidates.length && document.body.scrollHeight > window.innerHeight * 2) {
			candidates.push({
				strategy: "infiniteScroll",
				score: 55,
				elementRef: null
			});
		}

		candidates.sort(function(a, b) {
			return b.score - a.score;
		});

		const top = candidates[0] || null;
		const second = candidates[1] || null;
		let confidence = "low";
		if (top) {
			if (top.score >= 95 && (!second || top.score - second.score >= 10)) {
				confidence = "high";
			} else if (top.score >= 75) {
				confidence = "medium";
			}
		}

		const detection = {
			strategy: top ? top.strategy : null,
			suggestionLabel: top ? top.strategy : "unknown",
			confidence: confidence,
			needsAssistance: !wizardModel.pagination.assistRef && ((wizardModel.pagination.userFirstSelection !== false) || confidence === "low"),
			candidates: candidates
		};

		paginationState.lastDetection = detection;
		if (detection.strategy && !wizardModel.pagination.assistLocked) {
			wizardModel.pagination.preferredStrategy = detection.strategy;
		}
		applyPaginationProgress(getPaginationProgressFromDom(detection));
		return detection;
	}
	function pageSnapshot() {
		const cards = getCurrentCards();
		const itemCount = cards.length || Array.from(document.querySelectorAll("article,li,.item,.result,.product,.card,tr")).filter(isVisible).length;
		const first = cards[0];
		const last = cards[cards.length - 1];
		const cardsSignature = cards.slice(0, 25).map(function(card) {
			return normalizeLine((card.innerText || card.textContent || "").slice(0, 240));
		}).join("||");
		const links = new Set(Array.from(document.querySelectorAll("a[href]")).map(function(a) {
			return a.href;
		}));
		return {
			url: location.href,
			itemCount: itemCount,
			firstSig: first ? textValue(first) : "",
			lastSig: last ? textValue(last) : "",
			cardsSig: cardsSignature,
			pageText: (document.querySelector(".pagination .active,.pager .active,[aria-current='page']") || {}).textContent || "",
			childLinks: links.size,
			height: document.body ? document.body.scrollHeight : 0
		};
	}

	function verificationSignals(before, after) {
		const urlChangedMeaningfully = before.url !== after.url;
		const resultCountIncreased = after.itemCount > before.itemCount;
		const edgeSignatureChanged = before.firstSig !== after.firstSig || before.lastSig !== after.lastSig;
		const cardsSignatureChanged = before.cardsSig !== after.cardsSig;
		const pageIndicatorChanged = before.pageText !== after.pageText;
		const domSubtreeHashChanged = before.height !== after.height;
		const newlyDiscoveredChildLinks = after.childLinks > before.childLinks;
		const contentSignals = [resultCountIncreased, edgeSignatureChanged, cardsSignatureChanged, pageIndicatorChanged, domSubtreeHashChanged, newlyDiscoveredChildLinks].filter(Boolean).length;
		const strongSameUrlSignal = cardsSignatureChanged || pageIndicatorChanged || edgeSignatureChanged;

		return {
			urlChangedMeaningfully: urlChangedMeaningfully,
			resultCountIncreased: resultCountIncreased,
			edgeSignatureChanged: edgeSignatureChanged,
			cardsSignatureChanged: cardsSignatureChanged,
			pageIndicatorChanged: pageIndicatorChanged,
			domSubtreeHashChanged: domSubtreeHashChanged,
			newlyDiscoveredChildLinks: newlyDiscoveredChildLinks,
			success: (urlChangedMeaningfully && contentSignals >= 1) || contentSignals >= 2 || strongSameUrlSignal
		};
	}

	async function waitForVerificationWindow(before, timeoutMs) {
		const timeout = Math.max(1200, timeoutMs || 4500);
		const deadline = Date.now() + timeout;
		let after = pageSnapshot();
		let verify = verificationSignals(before, after);
		while (!verify.success && Date.now() < deadline) {
			await delay(250);
			after = pageSnapshot();
			verify = verificationSignals(before, after);
		}
		return {
			after: after,
			verify: verify
		};
	}

	function buildCardRefreshSnapshot() {
		const cards = getCurrentCards();
		return {
			count: cards.length,
			signature: cards.slice(0, 12).map(function(card) {
				return normalizeLine((card.innerText || card.textContent || "").slice(0, 200));
			}).join("||")
		};
	}

	async function waitForSettledCardsAfterPagination() {
		const deadline = Date.now() + PAGINATION_CARD_SETTLE_TIMEOUT_MS;
		let previous = buildCardRefreshSnapshot();
		let stableTicks = 0;
		while (Date.now() < deadline) {
			await delay(PAGINATION_CARD_SETTLE_POLL_MS);
			const current = buildCardRefreshSnapshot();
			const sameSnapshot = current.count === previous.count && current.signature === previous.signature;
			if (sameSnapshot && current.count >= MIN_CARD_MATCHES) {
				stableTicks += 1;
				if (stableTicks >= PAGINATION_CARD_SETTLE_STABLE_TICKS) {
					break;
				}
			} else {
				stableTicks = 0;
			}
			previous = current;
		}
		return refreshCardsAfterPagination({
			allowPatternPenalty: true
		});
	}

	function clickByRef(ref) {
		if (!ref || !ref.selector) {
			return {
				clicked: false,
				reason: "not_found",
				postbackInvoked: false
			};
		}
		try {
			const el = document.querySelector(ref.selector);
			if (!el) {
				return {
					clicked: false,
					reason: "not_found",
					postbackInvoked: false
				};
			}
			return executeClickPipeline(el, {
				refMeta: ref,
				allowPostbackFallback: false
			});
		} catch (e) {
			return {
				clicked: false,
				reason: "not_found",
				postbackInvoked: false
			};
		}
	}

	function getElementByRef(ref) {
		if (!ref || !ref.selector) {
			return null;
		}
		try {
			const el = document.querySelector(ref.selector);
			if (!el || !isControlVisible(el) || !isEnabled(el)) {
				return null;
			}
			return el;
		} catch (e) {
			return null;
		}
	}

	function getPostbackPayloadFromElement(el, refMeta) {
		const payloadFromMeta = refMeta && refMeta.postback ? refMeta.postback : null;
		if (payloadFromMeta && payloadFromMeta.target) {
			return payloadFromMeta;
		}
		if (!el || !(el instanceof Element)) {
			return null;
		}
		const href = el.getAttribute("href") || "";
		const onclick = el.getAttribute("onclick") || "";
		return extractPostBackPayload(href) || extractPostBackPayload(onclick);
	}

	function isJavascriptHrefControl(el) {
		if (!el || !(el instanceof Element)) {
			return false;
		}
		const href = (el.getAttribute("href") || "").trim().toLowerCase();
		return href.indexOf("javascript:") === 0;
	}

	function isPostbackControl(el, refMeta) {
		if (!el || !(el instanceof Element)) {
			return false;
		}
		const className = (el.className && typeof el.className === "string") ? el.className : "";
		if (/cpsty_PagerNextResults/i.test(className)) {
			return true;
		}
		return !!getPostbackPayloadFromElement(el, refMeta);
	}

	function ensureHiddenPostBackInput(form, name) {
		let input = form.querySelector("input[name='" + name + "']");
		if (!input) {
			input = document.createElement("input");
			input.type = "hidden";
			input.name = name;
			form.appendChild(input);
		}
		return input;
	}

	function invokePagePostBack(payload) {
		if (!payload || !payload.target) {
			return false;
		}
		try {
			const form = document.querySelector("form#aspnetForm, form[name='aspnetForm'], form");
			if (!form) {
				return false;
			}
			const eventTargetInput = ensureHiddenPostBackInput(form, "__EVENTTARGET");
			const eventArgumentInput = ensureHiddenPostBackInput(form, "__EVENTARGUMENT");
			const lastFocusInput = ensureHiddenPostBackInput(form, "__LASTFOCUS");
			eventTargetInput.value = payload.target || "";
			eventArgumentInput.value = payload.argument || "";
			lastFocusInput.value = "";
			const formAction = document.getElementById("FormAction");
			if (formAction && "value" in formAction && !formAction.value) {
				formAction.value = "ExecuteSearch";
			}
			if (typeof form.requestSubmit === "function") {
				form.requestSubmit();
			} else {
				HTMLFormElement.prototype.submit.call(form);
			}
			return true;
		} catch (e) {
			return false;
		}
	}

	function dispatchSyntheticClick(el, options) {
		if (!el || !(el instanceof Element)) {
			return false;
		}
		const config = options || {};
		let fired = false;
		const eventDefs = [
			["pointerdown", window.PointerEvent],
			["mousedown", window.MouseEvent],
			["pointerup", window.PointerEvent],
			["mouseup", window.MouseEvent],
			["click", window.MouseEvent]
		];
		let preventDefaultHandler = null;
		if (config.preventDefaultClick) {
			preventDefaultHandler = function(evt) {
				evt.preventDefault();
			};
			el.addEventListener("click", preventDefaultHandler, true);
		}
		for (let i = 0; i < eventDefs.length; i += 1) {
			const name = eventDefs[i][0];
			const Ctor = eventDefs[i][1];
			if (!Ctor) {
				continue;
			}
			try {
				const evt = new Ctor(name, {
					bubbles: true,
					cancelable: true,
					composed: true,
					button: 0
				});
				el.dispatchEvent(evt);
				fired = true;
			} catch (e) {
				// continue
			}
		}
		if (preventDefaultHandler) {
			el.removeEventListener("click", preventDefaultHandler, true);
		}
		return fired;
	}

	function executeClickPipeline(el, options) {
		const config = options || {};
		if (!el) {
			return { clicked: false, reason: "not_found", postbackInvoked: false };
		}
		if (!isControlVisible(el)) {
			return { clicked: false, reason: "hidden", postbackInvoked: false };
		}
		if (!isEnabled(el)) {
			return { clicked: false, reason: "disabled", postbackInvoked: false };
		}
		let targetEl = el;
		if (targetEl.tagName !== "A" && targetEl.querySelector) {
			const nestedAnchor = targetEl.querySelector("a[href]");
			if (nestedAnchor && isEnabled(nestedAnchor) && isControlVisible(nestedAnchor)) {
				targetEl = nestedAnchor;
			}
		}
		const javascriptHrefControl = isJavascriptHrefControl(targetEl);
		try {
			if (typeof targetEl.scrollIntoView === "function") {
				targetEl.scrollIntoView({
					behavior: "smooth",
					block: "center",
					inline: "nearest"
				});
			}
		} catch (e) {
			// no-op
		}
		try {
			if (typeof targetEl.focus === "function") {
				targetEl.focus({ preventScroll: true });
			}
		} catch (e) {
			// no-op
		}
		let clicked = false;
		if (javascriptHrefControl) {
			clicked = dispatchSyntheticClick(targetEl, {
				preventDefaultClick: true
			});
		} else {
			try {
				targetEl.click();
				clicked = true;
			} catch (e) {
				clicked = false;
			}
		}
		if (clicked) {
			return { clicked: true, reason: javascriptHrefControl ? "synthetic_click" : "clicked", postbackInvoked: false };
		}
		return { clicked: false, reason: javascriptHrefControl ? "javascript_no_action" : "click_failed", postbackInvoked: false };
	}

	function clickControlElement(el, options) {
		return executeClickPipeline(el, options || {});
	}

	async function waitForMovementSignal(beforeSnapshot, timeoutMs) {
		const timeout = Math.max(5000, timeoutMs || 8000);
		const deadline = Date.now() + timeout;
		let after = pageSnapshot();
		let verify = verificationSignals(beforeSnapshot, after);
		while (Date.now() < deadline) {
			await delay(350);
			after = pageSnapshot();
			verify = verificationSignals(beforeSnapshot, after);
			if (verify.edgeSignatureChanged || verify.resultCountIncreased) {
				await delay(600);
				return {
					moved: true,
					verification: verify,
					after: after
				};
			}
		}
		return {
			moved: !!verify.urlChangedMeaningfully,
			verification: verify,
			after: after
		};
	}

	async function clickResolvedTargetWithVerification(resolvedTarget, options) {
		const config = Object.assign({
			allowPostbackFallback: false,
			verifyWindowMs: PAGINATION_VERIFY_WINDOW_MS
		}, options || {});
		if (!resolvedTarget || !resolvedTarget.element) {
			return {
				actionFired: false,
				moved: false,
				reason: "not_found",
				postbackInvoked: false,
				verification: null
			};
		}
		const element = resolvedTarget.element;
		const refMeta = refFor(element);
		const before = pageSnapshot();
		const shouldPreferPostback = config.allowPostbackFallback && (isPostbackControl(element, refMeta) || isJavascriptHrefControl(element));
		if (shouldPreferPostback) {
			const payload = getPostbackPayloadFromElement(element, refMeta);
			if (payload && invokePagePostBack(payload)) {
				const movementFromPostback = await waitForMovementSignal(before, config.verifyWindowMs);
				return {
					actionFired: true,
					moved: !!movementFromPostback.moved,
					reason: "postback_invoked",
					postbackInvoked: true,
					verification: movementFromPostback.verification || null
				};
			}
		}
		const clickResult = clickControlElement(element, {
			refMeta: refMeta,
			allowPostbackFallback: false
		});
		let movementResult = {
			moved: false,
			verification: null
		};
		let postbackInvoked = false;

		if (clickResult.clicked) {
			movementResult = await waitForMovementSignal(before, config.verifyWindowMs);
		}

		if (
			config.allowPostbackFallback &&
			isPostbackControl(element, refMeta) &&
			(!clickResult.clicked || !movementResult.moved)
		) {
			const payload = getPostbackPayloadFromElement(element, refMeta);
			if (payload && invokePagePostBack(payload)) {
				postbackInvoked = true;
				movementResult = await waitForMovementSignal(before, config.verifyWindowMs);
			}
		}

		const actionFired = !!(clickResult.clicked || postbackInvoked);
		const reason = postbackInvoked
			? "postback_invoked"
			: (clickResult.reason || (actionFired ? "clicked" : "no_action"));
		return {
			actionFired: actionFired,
			moved: !!movementResult.moved,
			reason: reason,
			postbackInvoked: postbackInvoked,
			verification: movementResult.verification || null
		};
	}

	async function resolveAndClickWithRetries(strategy, detection, options) {
		const config = Object.assign({
			maxAttempts: PAGINATION_RETRY_ATTEMPTS,
			backoffMs: PAGINATION_RETRY_DELAY_MS,
			allowPostbackFallback: false,
			verifyWindowMs: PAGINATION_VERIFY_WINDOW_MS,
			rememberOnSuccess: false,
			resolver: null,
			refreshDetectionEachAttempt: true
		}, options || {});
		const attempts = [];
		let lastReason = "no_action";
		let localDetection = detection || null;

		for (let attempt = 1; attempt <= config.maxAttempts; attempt += 1) {
			if (attempt > 1 && config.refreshDetectionEachAttempt) {
				localDetection = detectPagination();
			}
			const resolved = typeof config.resolver === "function"
				? config.resolver(strategy, localDetection, attempt)
				: resolveAssistTarget(strategy, localDetection);
			if (!resolved || !resolved.element) {
				lastReason = "not_found";
				attempts.push({
					attempt: attempt,
					reason: "not_found",
					source: resolved && resolved.source ? resolved.source : null
				});
			} else {
				const resolvedStrategy = resolved.strategy || strategy || null;
				const clickResult = await clickResolvedTargetWithVerification(resolved, {
					allowPostbackFallback: config.allowPostbackFallback,
					verifyWindowMs: config.verifyWindowMs
				});
				lastReason = clickResult.reason || (clickResult.actionFired ? "clicked" : "no_action");
				attempts.push({
					attempt: attempt,
					reason: lastReason,
					source: resolved.source || null,
					moved: !!clickResult.moved,
					postbackInvoked: !!clickResult.postbackInvoked
				});
				if (clickResult.actionFired) {
					if (config.rememberOnSuccess) {
						rememberAssistTarget(resolved.element, resolvedStrategy, resolved.container || null);
					}
					return {
						advanced: true,
						actionReason: lastReason,
						attempts: attempts,
						source: resolved.source || null,
						usedStrategy: resolvedStrategy
					};
				}
			}
			if (attempt < config.maxAttempts) {
				await delay(config.backoffMs);
			}
		}

		return {
			advanced: false,
			actionReason: lastReason || "no_action",
			attempts: attempts,
			source: null,
			usedStrategy: strategy || null
		};
	}

	function rememberAssistTarget(element, strategy, container) {
		if (!element) {
			return;
		}
		wizardModel.pagination.assistRef = refFor(element);
		if (strategy) {
			wizardModel.pagination.assistStrategy = strategy;
			wizardModel.pagination.preferredStrategy = strategy;
		}
		const pagerContainer = container || findPaginationContainer(element);
		wizardModel.pagination.assistPagerRef = refFor(pagerContainer);
		wizardModel.pagination.assistLocked = true;
		const activePage = findActivePageNumber(pagerContainer);
		const currentFromUrl = getCurrentPageFromUrl();
		const currentPage = activePage !== null ? activePage : currentFromUrl;
		wizardModel.pagination.lastPageNumber = Number.isFinite(currentPage) ? currentPage : null;
	}

	function nextLikeScore(el, currentPage) {
		const text = getElementTokenText(el);
		let score = 0;
		if (el.matches && el.matches("a[rel='next']")) {
			score += 120;
		}
		if (NEXT_TOKEN_PATTERN.test(text)) {
			score += 90;
		}
		if (/\bmore\b/.test(text) && !LOAD_MORE_PATTERN.test(text)) {
			score += 30;
		}
		if (isParklandHost() && /next\s+\d+/i.test(text)) {
			score += 20;
		}
		const pageNo = getElementPageNumber(el);
		if (currentPage !== null && pageNo !== null && pageNo > currentPage) {
			score += 20;
		}
		return score;
	}

	function loadMoreScore(el) {
		const text = getElementTokenText(el);
		let score = 0;
		if (LOAD_MORE_PATTERN.test(text)) {
			score += 120;
		}
		if (/more\b/.test(text)) {
			score += 20;
		}
		return score;
	}

	function numberedScore(el, currentPage) {
		const pageNo = getElementPageNumber(el);
		if (pageNo === null) {
			return -1;
		}
		if (currentPage !== null && pageNo <= currentPage) {
			return -1;
		}
		return currentPage === null ? 50 + pageNo : 100 - Math.min(99, pageNo - currentPage);
	}

	function findStrategyCandidateInContainer(container, strategy, expectedPage) {
		if (!container) {
			return null;
		}
		let currentPage = findActivePageNumber(container);
		if (currentPage === null) {
			currentPage = getCurrentPageFromUrl();
		}
		if (currentPage === null) {
			currentPage = wizardModel.pagination.lastPageNumber;
		}
		const candidates = Array.from(container.querySelectorAll(PAGINATION_CLICKABLE_SELECTOR))
			.filter(function(el) {
				return isControlVisible(el) && isEnabled(el);
			});
		if (!candidates.length) {
			return null;
		}
		if (isFmolhsHost() && strategy === "numbered") {
			const numberedCandidates = candidates
				.filter(function(candidate) {
					return candidate.matches && candidate.matches("a.page[data-numberpage],a.page[data-numberPage]");
				})
				.map(function(candidate) {
					return {
						element: candidate,
						pageNo: getElementPageNumber(candidate)
					};
				})
				.filter(function(item) {
					if (item.pageNo === null) {
						return false;
					}
					if (Number.isFinite(expectedPage) && item.pageNo === expectedPage) {
						return true;
					}
					return currentPage === null || item.pageNo > currentPage;
				})
				.sort(function(a, b) {
					return a.pageNo - b.pageNo;
				});
			if (Number.isFinite(expectedPage)) {
				const exactFmolhs = numberedCandidates.find(function(item) {
					return item.pageNo === expectedPage;
				});
				if (exactFmolhs) {
					return exactFmolhs.element;
				}
			}
			if (currentPage !== null) {
				const exactNextFmolhs = numberedCandidates.find(function(item) {
					return item.pageNo === currentPage + 1;
				});
				if (exactNextFmolhs) {
					return exactNextFmolhs.element;
				}
			}
			if (numberedCandidates.length) {
				return numberedCandidates[0].element;
			}
		}
		if (strategy === "numbered") {
			if (Number.isFinite(expectedPage)) {
				const exactExpected = candidates.find(function(candidate) {
					return getElementPageNumber(candidate) === expectedPage;
				});
				if (exactExpected) {
					return exactExpected;
				}
			}
			if (currentPage !== null) {
				const exactNext = candidates.find(function(candidate) {
					return getElementPageNumber(candidate) === currentPage + 1;
				});
				if (exactNext) {
					return exactNext;
				}
			}
		}
		let best = null;
		let bestScore = -1;
		candidates.forEach(function(candidate) {
			let score = -1;
			if (strategy === "clickMore") {
				score = loadMoreScore(candidate);
			} else if (strategy === "numbered") {
				score = numberedScore(candidate, currentPage);
			} else {
				score = nextLikeScore(candidate, currentPage);
			}
			if (score > bestScore) {
				bestScore = score;
				best = candidate;
			}
		});
		return bestScore > 0 ? best : null;
	}

	function pickDetectionCandidateElement(detection, strategy, strictStrategy) {
		if (!detection || !Array.isArray(detection.candidates) || !detection.candidates.length) {
			return null;
		}
		const primary = strategy
			? detection.candidates.filter(function(item) {
				return item && item.strategy === strategy;
			})
			: detection.candidates.slice(0);
		const fallback = strictStrategy ? [] : detection.candidates.slice(0);
		const ordered = primary.concat(fallback).filter(function(item, idx, arr) {
			return !!item && arr.indexOf(item) === idx;
		});
		for (let i = 0; i < ordered.length; i += 1) {
			const candidate = ordered[i];
			const candidateEl = getElementByRef(candidate.elementRef);
			if (candidateEl) {
				return {
					element: candidateEl,
					strategy: candidate.strategy || strategy || null
				};
			}
		}
		return null;
	}

	function resolveAssistTarget(strategy, detection, expectedPage) {
		const container = getAssistPagerContainer();
		if (container) {
			const fromContainer = findStrategyCandidateInContainer(container, strategy || "nextLink", expectedPage);
			if (fromContainer) {
				return {
					element: fromContainer,
					container: container,
					source: "assist_pager"
				};
			}
		}

		const fromAssistRef = getElementByRef(wizardModel.pagination.assistRef);
		if (fromAssistRef) {
			return {
				element: fromAssistRef,
				container: findPaginationContainer(fromAssistRef),
				source: "assist_ref"
			};
		}

		const fromDetection = pickDetectionCandidateElement(detection, strategy, true);
		if (fromDetection && fromDetection.element) {
			return {
				element: fromDetection.element,
				container: findPaginationContainer(fromDetection.element),
				source: "detection"
			};
		}
		return null;
	}

	function getAssistPagerContainer() {
		if (wizardModel.pagination.assistPagerRef && wizardModel.pagination.assistPagerRef.selector) {
			try {
				const byPagerRef = document.querySelector(wizardModel.pagination.assistPagerRef.selector);
				if (byPagerRef && byPagerRef.isConnected && isControlVisible(byPagerRef)) {
					return byPagerRef;
				}
			} catch (e) {
				// ignore invalid selector
			}
		}
		if (wizardModel.pagination.assistRef && wizardModel.pagination.assistRef.selector) {
			try {
				const byAssistRef = document.querySelector(wizardModel.pagination.assistRef.selector);
				if (byAssistRef && byAssistRef.isConnected && isControlVisible(byAssistRef)) {
					const fromAssist = findPaginationContainer(byAssistRef);
					if (fromAssist && isControlVisible(fromAssist)) {
						return fromAssist;
					}
				}
			} catch (e) {
				// ignore invalid selector
			}
		}
		return null;
	}

	function findActivePageNumber(container) {
		if (!container) {
			return null;
		}
		const activeNodes = container.querySelectorAll("[aria-current='page'],.active,.current");
		for (let i = 0; i < activeNodes.length; i += 1) {
			const pageNumber = parsePageNumber(textValue(activeNodes[i]));
			if (pageNumber !== null) {
				return pageNumber;
			}
		}
		return null;
	}

	function collectContainerPageNumbers(container) {
		if (!container) {
			return [];
		}
		return Array.from(container.querySelectorAll(PAGINATION_CLICKABLE_SELECTOR))
			.filter(function(el) {
				return isControlVisible(el) && isEnabled(el);
			})
			.map(function(el) {
				return getElementPageNumber(el);
			})
			.filter(function(pageNumber) {
				return pageNumber !== null;
			});
	}

	function getPaginationProgressFromDom(detection) {
		const assistContainer = getAssistPagerContainer();
		const fallbackContainer = detection && Array.isArray(detection.candidates)
			? (function() {
				for (let i = 0; i < detection.candidates.length; i += 1) {
					const candidate = detection.candidates[i];
					if (!candidate || !candidate.pagerRef) {
						continue;
					}
					const pager = getElementByRef(candidate.pagerRef);
					if (pager) {
						return pager;
					}
				}
				return null;
			})()
			: null;
		const container = assistContainer || fallbackContainer;
		const currentFromContainer = findActivePageNumber(container);
		const currentFromUrl = getCurrentPageFromUrl();
		const currentPage = currentFromContainer !== null
			? currentFromContainer
			: (currentFromUrl !== null ? currentFromUrl : wizardModel.pagination.lastPageNumber);
		const pageNumbers = collectContainerPageNumbers(container);
		const maxPage = pageNumbers.length ? Math.max.apply(null, pageNumbers) : wizardModel.pagination.maxPageNumber;
		return {
			currentPage: currentPage !== null ? currentPage : null,
			maxPage: maxPage !== null && Number.isFinite(maxPage) ? maxPage : null
		};
	}

	function applyPaginationProgress(progress) {
		if (!progress || typeof progress !== "object") {
			return;
		}
		if (progress.currentPage !== null && Number.isFinite(progress.currentPage)) {
			wizardModel.pagination.lastPageNumber = progress.currentPage;
		}
		if (progress.maxPage !== null && Number.isFinite(progress.maxPage)) {
			wizardModel.pagination.maxPageNumber = progress.maxPage;
		}
	}

	function pickFirstPageCandidate(container) {
		if (!container) {
			return null;
		}
		const buttons = Array.from(container.querySelectorAll(PAGINATION_CLICKABLE_SELECTOR))
			.filter(function(el) {
				return isControlVisible(el) && isEnabled(el);
			})
			.map(function(el) {
				return {
					element: el,
					pageNumber: getElementPageNumber(el),
					tokenText: getElementTokenText(el)
				};
			});
		if (!buttons.length) {
			return null;
		}
		const pageOne = buttons.find(function(item) {
			return item.pageNumber === 1;
		});
		if (pageOne) {
			return pageOne.element;
		}
		const looksFirst = buttons.find(function(item) {
			return /\b(first|page\s*1)\b/i.test(item.tokenText || "");
		});
		if (looksFirst) {
			return looksFirst.element;
		}
		const numeric = buttons
			.filter(function(item) {
				return item.pageNumber !== null;
			})
			.sort(function(a, b) {
				return a.pageNumber - b.pageNumber;
			});
		return numeric.length ? numeric[0].element : null;
	}

	async function restorePaginationToFirstPage() {
		const assistContainer = getAssistPagerContainer();
		const detection = paginationState.lastDetection || detectPagination();
		const container = assistContainer || (
			detection && Array.isArray(detection.candidates)
				? (function() {
					for (let i = 0; i < detection.candidates.length; i += 1) {
						const candidate = detection.candidates[i];
						if (!candidate || !candidate.pagerRef) {
							continue;
						}
						const pager = getElementByRef(candidate.pagerRef);
						if (pager) {
							return pager;
						}
					}
					return null;
				})()
				: null
		);
		const activePage = findActivePageNumber(container) !== null
			? findActivePageNumber(container)
			: getCurrentPageFromUrl();
		if (activePage === 1) {
			return {
				ok: true,
				restored: true,
				alreadyOnFirst: true,
				reason: "already_on_first_page"
			};
		}
		const target = pickFirstPageCandidate(container);
		if (!target) {
			return {
				ok: false,
				restored: false,
				alreadyOnFirst: false,
				reason: "no_first_page_target"
			};
		}
		const clickResult = await clickResolvedTargetWithVerification({
			element: target,
			container: container,
			source: "restore_first_page",
			strategy: "numbered"
		}, {
			allowPostbackFallback: true,
			verifyWindowMs: 6000
		});
		if (!clickResult.actionFired) {
			return {
				ok: false,
				restored: false,
				alreadyOnFirst: false,
				reason: clickResult.reason || "no_action"
			};
		}
		wizardModel.pagination.lastPageNumber = 1;
		wizardModel.pagination.assistRef = refFor(target);
		if (container) {
			wizardModel.pagination.assistPagerRef = refFor(container);
		}
		return {
			ok: true,
			restored: true,
			alreadyOnFirst: false,
			reason: clickResult.reason || "restored"
		};
	}

	async function clickLearnedNumberedNext(expectedPage) {
		const container = getAssistPagerContainer();
		if (!container) {
			const fallbackClick = clickByRef(wizardModel.pagination.assistRef);
			return {
				clicked: !!fallbackClick.clicked,
				reason: fallbackClick.clicked ? null : (fallbackClick.reason || "no_action"),
				actionReason: fallbackClick.reason || null
			};
		}

		const buttons = Array.from(container.querySelectorAll(PAGINATION_CLICKABLE_SELECTOR))
			.filter(function(el) {
				return isControlVisible(el) && isEnabled(el);
			})
			.map(function(el) {
				return {
					element: el,
					pageNumber: getElementPageNumber(el)
				};
			})
			.filter(function(item) {
				return item.pageNumber !== null;
			});

		if (!buttons.length) {
			const fallbackClick = clickByRef(wizardModel.pagination.assistRef);
			return {
				clicked: !!fallbackClick.clicked,
				reason: fallbackClick.clicked ? null : (fallbackClick.reason || "no_action"),
				actionReason: fallbackClick.reason || null
			};
		}
		const maxPageNumber = buttons.reduce(function(maxValue, item) {
			return item.pageNumber > maxValue ? item.pageNumber : maxValue;
		}, 0);
		if (maxPageNumber > 0) {
			wizardModel.pagination.maxPageNumber = maxPageNumber;
		}

		let currentPage = findActivePageNumber(container);
		if (currentPage === null) {
			currentPage = wizardModel.pagination.lastPageNumber;
		}
		if (currentPage === null && wizardModel.pagination.assistRef) {
			currentPage = parsePageNumber(wizardModel.pagination.assistRef.text || "");
		}

		let target = null;
		if (Number.isFinite(expectedPage)) {
			target = buttons.find(function(item) {
				return item.pageNumber === expectedPage;
			}) || null;
			if (!target) {
				return {
					clicked: false,
					reason: "expected_page_not_found"
				};
			}
		}
		if (!target && currentPage !== null) {
			const exactNext = buttons.find(function(item) {
				return item.pageNumber === currentPage + 1;
			}) || null;
			target = exactNext || buttons
				.filter(function(item) {
					return item.pageNumber > currentPage;
				})
				.sort(function(a, b) {
					return a.pageNumber - b.pageNumber;
				})[0] || null;
			if (!target) {
				return {
					clicked: false,
					reason: "last_page_reached"
				};
			}
		}
		if (!target) {
			target = buttons.find(function(item) {
				return currentPage === null || item.pageNumber !== currentPage;
			}) || null;
		}
		if (!target) {
			return {
				clicked: false,
				reason: "last_page_reached"
			};
		}

		const clickResult = await clickResolvedTargetWithVerification({
			element: target.element,
			container: container,
			source: "numbered",
			strategy: "numbered"
		}, {
			allowPostbackFallback: true,
			verifyWindowMs: PAGINATION_VERIFY_WINDOW_MS
		});
		if (!clickResult.actionFired) {
			return {
				clicked: false,
				reason: clickResult.reason || "no_action",
				actionReason: clickResult.reason || "no_action"
			};
		}
		wizardModel.pagination.lastPageNumber = target.pageNumber;
		if (maxPageNumber > 0) {
			wizardModel.pagination.maxPageNumber = maxPageNumber;
		}
		wizardModel.pagination.assistRef = refFor(target.element);
		wizardModel.pagination.assistPagerRef = refFor(container);
		return {
			clicked: true,
			reason: null,
			actionReason: clickResult.reason || "clicked"
		};
	}

	async function runPaginationAction(strategy, detection, options) {
		const config = options || {};
		const forceAuto = !!config.forceAuto;
		const expectedPage = Number.isFinite(config.expectedPage) ? config.expectedPage : null;
		const userFirstSelection = wizardModel.pagination.userFirstSelection !== false;
		const buildProgress = function() {
			const progress = getPaginationProgressFromDom(detection || paginationState.lastDetection || null);
			applyPaginationProgress(progress);
			return progress;
		};
		if (wizardModel.pagination.noPagination) {
			return {
				advanced: false,
				usedStrategy: "none",
				paginationProgress: buildProgress()
			};
		}
		if (strategy === "infiniteScroll") {
			window.scrollTo(0, document.body.scrollHeight);
			return {
				advanced: true,
				usedStrategy: strategy,
				paginationProgress: buildProgress()
			};
		}

		const hasAssistContext = !!(
			wizardModel.pagination.assistRef ||
			wizardModel.pagination.assistPagerRef ||
			wizardModel.pagination.assistLocked
		);
		if (hasAssistContext) {
			const assistStrategy = wizardModel.pagination.assistStrategy || wizardModel.pagination.preferredStrategy || strategy || "assisted";
			let actionReason = null;
			let clickedAssist = false;
			let attempts = [];
			if (assistStrategy === "numbered") {
				const numberedClick = await clickLearnedNumberedNext(expectedPage);
				clickedAssist = !!(numberedClick && numberedClick.clicked);
				actionReason = numberedClick && numberedClick.reason ? numberedClick.reason : null;
				if (!clickedAssist && actionReason !== "last_page_reached") {
					const retryResult = await resolveAndClickWithRetries("numbered", detection, {
						allowPostbackFallback: true,
						rememberOnSuccess: true,
						verifyWindowMs: PAGINATION_VERIFY_WINDOW_MS,
						resolver: function(localStrategy, localDetection) {
							return resolveAssistTarget(localStrategy, localDetection, expectedPage);
						}
					});
					clickedAssist = !!retryResult.advanced;
					actionReason = retryResult.actionReason || (clickedAssist ? null : "no_action");
					attempts = retryResult.attempts || [];
				}
			} else {
				const retryResult = await resolveAndClickWithRetries(assistStrategy, detection, {
					allowPostbackFallback: true,
					rememberOnSuccess: true,
					verifyWindowMs: PAGINATION_VERIFY_WINDOW_MS,
					resolver: function(localStrategy, localDetection) {
						return resolveAssistTarget(localStrategy, localDetection, expectedPage);
					}
				});
				clickedAssist = !!retryResult.advanced;
				actionReason = retryResult.actionReason || (clickedAssist ? null : "no_action");
				attempts = retryResult.attempts || [];
			}
			return {
				advanced: clickedAssist,
				usedStrategy: assistStrategy,
				actionReason: actionReason,
				attempts: attempts,
				paginationProgress: buildProgress()
			};
		}

		if (userFirstSelection && !forceAuto) {
			return {
				advanced: false,
				usedStrategy: strategy || null,
				paginationProgress: buildProgress()
			};
		}

		if (detection && detection.candidates && detection.candidates.length) {
			const fallbackStrategy = strategy || detection.strategy || null;
			const retryResult = await resolveAndClickWithRetries(fallbackStrategy, detection, {
				allowPostbackFallback: isParklandHost(),
				rememberOnSuccess: !!(wizardModel.pagination.assistLocked || forceAuto),
				verifyWindowMs: PAGINATION_VERIFY_WINDOW_MS,
				resolver: function(localStrategy, localDetection) {
					const picked = pickDetectionCandidateElement(localDetection, localStrategy, !!wizardModel.pagination.assistLocked);
					if (
						localStrategy === "numbered" &&
						Number.isFinite(expectedPage) &&
						wizardModel.pagination.assistPagerRef &&
						wizardModel.pagination.assistPagerRef.selector
					) {
						try {
							const pager = document.querySelector(wizardModel.pagination.assistPagerRef.selector);
							if (pager) {
								const expectedCandidate = findStrategyCandidateInContainer(pager, "numbered", expectedPage);
								if (expectedCandidate) {
									return {
										element: expectedCandidate,
										container: findPaginationContainer(expectedCandidate),
										source: "detection",
										strategy: "numbered"
									};
								}
							}
						} catch (e) {
							// ignore selector error
						}
					}
					if (!picked || !picked.element) {
						return null;
					}
					return {
						element: picked.element,
						container: findPaginationContainer(picked.element),
						source: "detection",
						strategy: picked.strategy || localStrategy || null
					};
				}
			});
			if (!retryResult.advanced) {
				return {
					advanced: false,
					usedStrategy: retryResult.usedStrategy || fallbackStrategy,
					actionReason: retryResult.actionReason || "no_action",
					attempts: retryResult.attempts || [],
					paginationProgress: buildProgress()
				};
			}
			return {
				advanced: true,
				usedStrategy: retryResult.usedStrategy || fallbackStrategy,
				actionReason: retryResult.actionReason || null,
				attempts: retryResult.attempts || [],
				paginationProgress: buildProgress()
			};
		}

		return {
			advanced: false,
			usedStrategy: strategy || null,
			actionReason: null,
			paginationProgress: buildProgress()
		};
	}

	function refreshCardsAfterPagination(options) {
		const settings = Object.assign({
			allowPatternPenalty: true
		}, options || {});
		const cards = getCurrentCards();
		const qualityOkay = wizardModel.fields.length > 0 || hasStrongAutoCardMatches(cards, 2);
		if (cards.length >= MIN_CARD_MATCHES && qualityOkay) {
			wizardModel.cardsFound = cards.length;
			wizardModel.pagination.patternFailCount = 0;
			wizardModel.pagination.needsCardRepick = false;
			wizardModel.sampleRows = wizardModel.fields.length
				? computeSampleRows(cards, wizardModel.fields, PREVIEW_SAMPLE_LIMIT)
				: computeAutoLocationRows(cards, PREVIEW_SAMPLE_LIMIT);
			highlightCards(cards);
			return {
				needsCardRepick: false,
				cardsFound: cards.length
			};
		}

		wizardModel.cardsFound = cards.length;
		if (!settings.allowPatternPenalty) {
			return {
				needsCardRepick: !!wizardModel.pagination.needsCardRepick,
				cardsFound: cards.length
			};
		}
		wizardModel.pagination.patternFailCount = (wizardModel.pagination.patternFailCount || 0) + 1;
		wizardModel.pagination.needsCardRepick = wizardModel.pagination.patternFailCount >= 2;
		return {
			needsCardRepick: wizardModel.pagination.needsCardRepick,
			cardsFound: cards.length
		};
	}

	function computeGeneralTextRows(cards, limit) {
		if (!cards.length) {
			return [];
		}
		const sourceCards = typeof limit === "number" ? cards.slice(0, Math.max(0, limit)) : cards;
		return sourceCards
			.map(function(card) {
				return buildGeneralTextRow(card);
			})
			.filter(function(row) {
				return !!(row && row.text);
			});
	}

	function buildGeneralTextRow(card) {
		if (!card) return null;
		// Prefer innerText (respects CSS visibility/line-breaks) and fall back
		// to textContent. Collapse whitespace so each repeating element yields
		// a single clean value, no matter how its children are laid out.
		const raw = (card.innerText != null ? card.innerText : (card.textContent || ""));
		const normalized = String(raw).replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
		if (!normalized) return null;
		// Trim very long blobs — the sidebar previews would otherwise overflow.
		const trimmed = trimToLimit(normalized, MAX_TEXT * 3);
		return { text: trimmed };
	}

	function scrapeRowsForCurrentPage() {
		const cards = getCurrentCards();
		const fields = Array.isArray(wizardModel.fields) ? wizardModel.fields : [];
		const fieldsCount = fields.length;
		const cardsFound = cards.length;
		const isGeneralMode = wizardModel && wizardModel.manualMode === "general";

		if (!cardsFound) {
			wizardModel.sampleRows = [];
			return {
				rows: [],
				fieldsCount: fieldsCount,
				cardsFound: 0,
				extractionMode: "no_cards",
				autoDefaultUsed: false
			};
		}

		const autoDefaultUsed = fieldsCount === 0;
		let extractionMode;
		let rows;
		if (autoDefaultUsed) {
			// No user-defined fields: branch on manualMode.
			if (isGeneralMode) {
				extractionMode = "auto_general";
				rows = computeGeneralTextRows(cards);
			} else {
				extractionMode = "auto_location";
				rows = computeAutoLocationRows(cards);
			}
		} else {
			// User defined fields: same field-mapping path in either mode.
			extractionMode = "field_map";
			rows = computeSampleRows(cards, fields);
		}

		wizardModel.sampleRows = rows.slice(0, PREVIEW_SAMPLE_LIMIT);
		return {
			rows: rows,
			fieldsCount: fieldsCount,
			cardsFound: cardsFound,
			extractionMode: extractionMode,
			autoDefaultUsed: autoDefaultUsed
		};
	}

	chrome.runtime.onMessage.addListener(function(request, sender, sendResponse) {
		if (!request || typeof request !== "object") {
			return false;
		}

		const isManualRequest = !!(
			request.selection_start ||
			request.selection_pick ||
			request.selection_preview_matches ||
			request.selection_clear ||
			request.selection_apply_to_selector ||
			request.pagination_detect ||
			request.pagination_advance ||
			request.pagination_restore_first_page ||
			request.wizard_scrape_page
		);
		if (isManualRequest && isManualRuntimeBlocked()) {
			if (selection.enabled || selection.hovered || selection.selected) {
				setSelectionMode(null);
				setHoveredTarget(null);
				setSelectedTarget(null);
				removeHighlights();
			}
			sendResponse({
				ok: false,
				error: "Another mode is active on this tab. Cancel it before using manual mode."
			});
			return true;
		}

		const shouldApplyIncomingModel = !!request.wizardModel && (
			request.selection_start ||
			request.selection_clear ||
			request.pagination_detect ||
			request.pagination_advance ||
			request.pagination_restore_first_page ||
			request.wizard_scrape_page ||
			request.selection_preview_matches ||
			request.selection_apply_to_selector
		);
		if (shouldApplyIncomingModel) {
			applyIncomingWizardModel(request.wizardModel);
		}

		if (request.selection_start) {
			const mode = request.selectionMode || "card";
			const requestedFieldDraftName = mode === "field"
				? normalizeFieldColumnName(request.fieldDraftName || "")
				: "";
			if (mode === "paginationAssist" && request.resetPaginationAssist) {
				clearPaginationAssistSelection(true);
				wizardModel.pagination.noPagination = false;
			}
			if (mode === "card" || mode === "paginationAssist") {
				setSelectionMode(null);
				removeHighlights();
				selection.hovered = null;
				selection.selected = null;
			}
			setSelectionMode(mode);
			if (mode === "card") {
				const isGeneralMode = wizardModel && wizardModel.manualMode === "general";
				updateSelectionHint(isGeneralMode ? "Select one item to scrape." : "Select one location card.");
			}
			if (mode === "field") {
				selection.fieldDraftName = requestedFieldDraftName
					? resolveUniqueFieldColumnName(requestedFieldDraftName, wizardModel.fields)
					: "";
				updateSelectionHint("Now select the details you want from each item.");
			}
			if (mode === "paginationAssist") {
				updateSelectionHint("Hover and click the actual Next, page number, or Load More control.");
			}
			sendResponse({
				ok: true,
				selectionState: selectionState(),
				wizardModel: getWizardModelSnapshot(),
				lastPreviewData: {
					rows: wizardModel.sampleRows
				}
			});
			return true;
		}

		if (request.selection_pick) {
			sendResponse({
				ok: true,
				selectionState: selectionState(),
				wizardModel: getWizardModelSnapshot(),
				lastPreviewData: {
					rows: wizardModel.sampleRows
				}
			});
			return true;
		}

		if (request.selection_preview_matches) {
			removeHighlights();
			if (request.selector) {
				try {
					document.querySelectorAll(request.selector).forEach(function(el) {
						el.classList.add(CLASS_PREVIEW);
					});
				} catch (e) {
					// ignore invalid selector
				}
			}
			sendResponse({
				ok: true,
				selectionState: selectionState(),
				wizardModel: getWizardModelSnapshot(),
				lastPreviewData: {
					rows: wizardModel.sampleRows
				}
			});
			return true;
		}

		if (request.selection_clear) {
			resetWizardSelection(!!request.resetWizard);
			sendResponse({
				ok: true,
				selectionState: selectionState(),
				wizardModel: getWizardModelSnapshot(),
				lastPreviewData: {
					rows: wizardModel.sampleRows
				}
			});
			return true;
		}

		if (request.selection_apply_to_selector) {
			sendResponse({
				ok: true,
				selectionState: selectionState(),
				wizardModel: getWizardModelSnapshot(),
				selectorConfig: request.selectorConfig || null
			});
			return true;
		}

		if (request.pagination_detect) {
			const detection = detectPagination();
			sendResponse({
				ok: true,
				detection: detection,
				wizardModel: getWizardModelSnapshot()
			});
			return true;
		}

		if (request.pagination_advance) {
			activatePopupBlocker();
			(async function() {
				const toPageNumber = function(value) {
					return Number.isFinite(value) ? value : null;
				};
				const isNumberedStrategy = function(value) {
					return value === "numbered";
				};
				const buildSequenceMeta = function(pageBefore, pageAfter, usedStrategy, expectedPage, recovered) {
					const sequence = {
						pageBefore: toPageNumber(pageBefore),
						pageAfter: toPageNumber(pageAfter),
						sequenceOk: null,
						jumpDetected: false,
						recovered: !!recovered
					};
					if (sequence.pageBefore === null || sequence.pageAfter === null) {
						return sequence;
					}
					if (Number.isFinite(expectedPage)) {
						sequence.sequenceOk = sequence.pageAfter === expectedPage;
						sequence.jumpDetected = sequence.pageAfter > expectedPage;
						return sequence;
					}
					if (!isNumberedStrategy(usedStrategy)) {
						return sequence;
					}
					if (sequence.pageAfter === sequence.pageBefore + 1) {
						sequence.sequenceOk = true;
						return sequence;
					}
					sequence.sequenceOk = false;
					sequence.jumpDetected = sequence.pageAfter > sequence.pageBefore + 1;
					return sequence;
				};
				if (wizardModel.pagination.noPagination) {
					sendResponse({
						ok: true,
						advanced: false,
						stopReason: "no_pagination",
						needsAssistance: false,
						pageBefore: null,
						pageAfter: null,
						sequenceOk: null,
						jumpDetected: false,
						recovered: false,
						detection: paginationState.lastDetection || detectPagination(),
						wizardModel: getWizardModelSnapshot(),
						lastPreviewData: {
							rows: wizardModel.sampleRows
						}
					});
					return;
				}
				const detection = paginationState.lastDetection || detectPagination();
				const savedAssistStrategy = wizardModel.pagination.assistRef ? (wizardModel.pagination.assistStrategy || null) : null;
				const manualStrategy = request.strategy || null;
				const strategy = savedAssistStrategy || manualStrategy || wizardModel.pagination.preferredStrategy || (detection ? detection.strategy : null);
				const userFirstSelection = wizardModel.pagination.userFirstSelection !== false;
				const forceAuto = !!request.forceAuto;
				const expectedPage = Number.isFinite(request.expectedPage) ? request.expectedPage : null;
				const beforeProgress = getPaginationProgressFromDom(detection);
				const pageBefore = toPageNumber(beforeProgress && beforeProgress.currentPage);

				if (!forceAuto && userFirstSelection && !wizardModel.pagination.assistRef && strategy !== "infiniteScroll") {
					sendResponse({
						ok: true,
						needsAssistance: true,
						assistantText: "Please click the pagination control once before continuing.",
						pageBefore: pageBefore,
						pageAfter: null,
						sequenceOk: null,
						jumpDetected: false,
						recovered: false,
						detection: detection,
						wizardModel: getWizardModelSnapshot()
					});
					return;
				}

				if (!userFirstSelection && detection && detection.needsAssistance && !forceAuto && !wizardModel.pagination.assistRef) {
					sendResponse({
						ok: true,
						needsAssistance: true,
						assistantText: "Please click the pagination control once so we can continue automatically.",
						pageBefore: pageBefore,
						pageAfter: null,
						sequenceOk: null,
						jumpDetected: false,
						recovered: false,
						detection: detection,
						wizardModel: getWizardModelSnapshot()
					});
					return;
				}

				const before = pageSnapshot();
				let actionResult = await runPaginationAction(strategy, detection, {
					forceAuto: forceAuto,
					expectedPage: expectedPage
				});
				if (actionResult && Array.isArray(actionResult.attempts) && actionResult.attempts.length) {
					emitLog("pagination_click_attempts", {
						url: location.href,
						strategy: actionResult.usedStrategy || strategy || null,
						attempts: actionResult.attempts
					});
				}

				const verifyWindow = forceAuto ? 4200 : 5200;
				let verificationResult = await waitForVerificationWindow(before, verifyWindow);
				let after = verificationResult.after;
				let verify = verificationResult.verify;
				let fallbackStrategy = null;
				let responseDetection = detectPagination();
				let responseProgress = getPaginationProgressFromDom(responseDetection);
				let sequenceMeta = buildSequenceMeta(
					pageBefore,
					toPageNumber(responseProgress && responseProgress.currentPage),
					actionResult ? actionResult.usedStrategy : strategy,
					expectedPage,
					!!request.recoveryAttempt
				);

				if (actionResult && actionResult.actionReason === "last_page_reached") {
					sendResponse({
						ok: true,
						advanced: false,
						strategy: actionResult.usedStrategy,
						stopReason: "last_page_reached",
						needsAssistance: false,
						pageBefore: sequenceMeta.pageBefore,
						pageAfter: sequenceMeta.pageAfter,
						sequenceOk: sequenceMeta.sequenceOk,
						jumpDetected: sequenceMeta.jumpDetected,
						recovered: sequenceMeta.recovered,
						detection: responseDetection,
						verification: verify,
						paginationProgress: actionResult && actionResult.paginationProgress ? actionResult.paginationProgress : null,
						attempts: actionResult && actionResult.attempts ? actionResult.attempts : [],
						needsCardRepick: false,
						cardsFound: wizardModel.cardsFound,
						wizardModel: getWizardModelSnapshot(),
						lastPreviewData: {
							rows: wizardModel.sampleRows
						}
					});
					return;
				}

				if (!forceAuto && userFirstSelection && (!actionResult.advanced || !verify.success)) {
					const currentCards = getCurrentCards();
					const stopReason = actionResult.actionReason || (!actionResult.usedStrategy
						? "no_strategy"
						: (!actionResult.advanced ? "no_action" : "no_new_content"));
					sendResponse({
						ok: true,
						advanced: actionResult.advanced,
						strategy: actionResult.usedStrategy,
						stopReason: stopReason,
						needsAssistance: true,
						assistantText: "We couldn't move to the next page. Click the correct pagination control once.",
						pageBefore: sequenceMeta.pageBefore,
						pageAfter: sequenceMeta.pageAfter,
						sequenceOk: sequenceMeta.sequenceOk,
						jumpDetected: sequenceMeta.jumpDetected,
						recovered: sequenceMeta.recovered,
						detection: responseDetection,
						verification: verify,
						paginationProgress: actionResult && actionResult.paginationProgress ? actionResult.paginationProgress : null,
						attempts: actionResult && actionResult.attempts ? actionResult.attempts : [],
						needsCardRepick: false,
						cardsFound: currentCards.length || wizardModel.cardsFound || 0,
						wizardModel: getWizardModelSnapshot(),
						lastPreviewData: {
							rows: wizardModel.sampleRows
						}
					});
					return;
				}

				if (!forceAuto && !userFirstSelection && !verify.success && detection && detection.candidates && detection.candidates.length > 1) {
					const fallback = detection.candidates.find(function(item) {
						return item.strategy !== actionResult.usedStrategy;
					});
					if (fallback) {
						fallbackStrategy = fallback.strategy;
						actionResult = await runPaginationAction(fallback.strategy, detection, {
							forceAuto: forceAuto,
							expectedPage: expectedPage
						});
						if (actionResult && Array.isArray(actionResult.attempts) && actionResult.attempts.length) {
							emitLog("pagination_click_attempts", {
								url: location.href,
								strategy: actionResult.usedStrategy || fallback.strategy || null,
								attempts: actionResult.attempts
							});
						}
						verificationResult = await waitForVerificationWindow(before, 4200);
						after = verificationResult.after;
						verify = verificationResult.verify;
						responseDetection = detectPagination();
						responseProgress = getPaginationProgressFromDom(responseDetection);
						sequenceMeta = buildSequenceMeta(
							pageBefore,
							toPageNumber(responseProgress && responseProgress.currentPage),
							actionResult ? actionResult.usedStrategy : strategy,
							expectedPage,
							!!request.recoveryAttempt
						);
					}
				}
				responseDetection = responseDetection || detectPagination();
				responseProgress = responseProgress || getPaginationProgressFromDom(responseDetection);
				sequenceMeta = buildSequenceMeta(
					pageBefore,
					toPageNumber(responseProgress && responseProgress.currentPage),
					actionResult ? actionResult.usedStrategy : strategy,
					expectedPage,
					!!request.recoveryAttempt
				);

				let cardRefresh = {
					needsCardRepick: false,
					cardsFound: wizardModel.cardsFound || getCurrentCards().length || 0
				};
				if (verify.success) {
					cardRefresh = await waitForSettledCardsAfterPagination();
					responseDetection = detectPagination();
					responseProgress = getPaginationProgressFromDom(responseDetection);
					sequenceMeta = buildSequenceMeta(
						pageBefore,
						toPageNumber(responseProgress && responseProgress.currentPage),
						actionResult ? actionResult.usedStrategy : strategy,
						expectedPage,
						!!request.recoveryAttempt
					);
				}
				const stopReason = actionResult.actionReason || (!actionResult.usedStrategy ? "no_strategy" : (!actionResult.advanced ? "no_action" : (verify.success ? "advanced" : "no_new_content")));

				emitLog("page_advanced", {
					url: location.href,
					strategy: actionResult.usedStrategy,
					stopReason: stopReason,
					recordCount: wizardModel.cardsFound,
					verification: verify
				});

				sendResponse({
					ok: true,
					advanced: actionResult.advanced,
					strategy: actionResult.usedStrategy,
					fallbackStrategy: fallbackStrategy,
					stopReason: stopReason,
					pageBefore: sequenceMeta.pageBefore,
					pageAfter: sequenceMeta.pageAfter,
					sequenceOk: sequenceMeta.sequenceOk,
					jumpDetected: sequenceMeta.jumpDetected,
					recovered: sequenceMeta.recovered,
					detection: responseDetection,
					verification: verify,
					paginationProgress: actionResult && actionResult.paginationProgress ? actionResult.paginationProgress : null,
					attempts: actionResult && actionResult.attempts ? actionResult.attempts : [],
					needsCardRepick: cardRefresh.needsCardRepick,
					cardsFound: cardRefresh.cardsFound,
					wizardModel: getWizardModelSnapshot(),
					lastPreviewData: {
						rows: wizardModel.sampleRows
					}
				});
			})().catch(function(error) {
				sendResponse({
					ok: false,
					error: error && error.message ? error.message : String(error)
				});
			});
			return true;
		}

		if (request.pagination_restore_first_page) {
			(async function() {
				const result = await restorePaginationToFirstPage();
				sendResponse({
					ok: !!result.ok,
					restored: !!result.restored,
					alreadyOnFirst: !!result.alreadyOnFirst,
					reason: result.reason || null,
					wizardModel: getWizardModelSnapshot(),
					lastPreviewData: {
						rows: wizardModel.sampleRows
					}
				});
			})().catch(function(error) {
				sendResponse({
					ok: false,
					restored: false,
					error: error && error.message ? error.message : String(error),
					wizardModel: getWizardModelSnapshot()
				});
			});
			return true;
		}

		if (request.wizard_scrape_page) {
			activatePopupBlocker();
			const scrapeResult = scrapeRowsForCurrentPage();
			sendResponse({
				ok: true,
				rows: scrapeResult.rows,
				cardsFound: scrapeResult.cardsFound,
				fieldsCount: scrapeResult.fieldsCount,
				extractionMode: scrapeResult.extractionMode,
				autoDefaultUsed: scrapeResult.autoDefaultUsed,
				lastPreviewData: {
					rows: wizardModel.sampleRows
				},
				wizardModel: getWizardModelSnapshot()
			});
			return true;
		}

		return false;
	});

	// Expose a global cleanup hook so that runModeCancelInTab (called when the
	// sidepanel is closed) can remove all hover / selection highlights that live
	// inside this IIFE.  Without this, closing the panel leaves the blue-outline
	// hover styles stuck on page elements because locationScraperCancel() only
	// lives in location_modes_runtime.js and cannot reach removeHighlights() here.
	window.__lsSidebarRuntimeCleanup = function() {
		try {
			setSelectionMode(null);
			setHoveredTarget(null);
			setSelectedTarget(null);
			removeHighlights();
			deactivatePopupBlocker();
		} catch(e) {}
	};

	// Expose popup blocker globally so other content scripts
	// (location_modes_runtime.js for State Links / Dropdown modes)
	// can activate it during their own scrape loops.
	window.__lsActivatePopupBlocker = activatePopupBlocker;
	window.__lsDeactivatePopupBlocker = deactivatePopupBlocker;
	// Expose the v20 address-capture algorithm so the other two modes
	// (State Links, Dropdown) can call it from location_modes_runtime.js.
	// This gives all 3 modes the anchor-based block detection, STREET_STARTER,
	// LANDMARK_STARTER, gap-fill locality logic, etc.
	window.__lsExtractAddressFromElement = extractAddressOnlyText;
	window.__lsExtractNameFromElement = extractNameText;
})();
}




