import {
	MODE_START_TIMEOUT_MS,
	MODE_CANCEL_TIMEOUT_MS,
	CONTENT_SCRIPT_PING_INITIAL_TIMEOUT_MS,
	CONTENT_SCRIPT_PING_TIMEOUT_MS
} from "./sw_constants.js";

export function withPromiseTimeout(promise, timeoutMs, message) {
	const timeout = Math.max(1000, timeoutMs || MODE_START_TIMEOUT_MS);
	return new Promise(function(resolve, reject) {
		let done = false;
		const timer = setTimeout(function() {
			if (done) {
				return;
			}
			done = true;
			reject(new Error(message || "Operation timed out"));
		}, timeout);
		promise.then(function(value) {
			if (done) {
				return;
			}
			done = true;
			clearTimeout(timer);
			resolve(value);
		}).catch(function(error) {
			if (done) {
				return;
			}
			done = true;
			clearTimeout(timer);
			reject(error);
		});
	});
}

function normalizeFrameIds(frameIds) {
	if (!Array.isArray(frameIds)) {
		return [];
	}
	return frameIds
		.map(function(value) {
			return Number(value);
		})
		.filter(function(value) {
			return Number.isFinite(value) && value >= 0;
		})
		.map(function(value) {
			return Math.floor(value);
		});
}

function buildScriptTarget(tabId, options) {
	const target = { tabId: tabId };
	const frameIds = normalizeFrameIds(options && options.frameIds);
	if (frameIds.length) {
		target.frameIds = frameIds;
		return target;
	}
	if (options && options.allFrames === true) {
		target.allFrames = true;
	}
	return target;
}

function isRuntimeReadyResult(result) {
	return !!(result && result.result === true);
}

export async function ensureLocationModesRuntimeInjected(tabId, runtimeFiles, options) {
	const files = Array.isArray(runtimeFiles) ? runtimeFiles : [];
	const target = buildScriptTarget(tabId, options || {});
	if (!files.length) {
		throw new Error("No runtime files were provided.");
	}
	const probe = await chrome.scripting.executeScript({
		target: target,
		func: function() {
			return typeof window.locationScraperStart === "function" &&
				typeof window.locationScraperCancel === "function";
		}
	}).catch(function() {
		return null;
	});
	let ready = false;
	if (Array.isArray(probe) && probe.length) {
		ready = probe.every(isRuntimeReadyResult);
	}
	if (ready) {
		return;
	}
	await chrome.scripting.executeScript({
		target: target,
		files: files
	});
	const verify = await chrome.scripting.executeScript({
		target: target,
		func: function() {
			return typeof window.locationScraperStart === "function" &&
				typeof window.locationScraperCancel === "function";
		}
	});
	if (!(Array.isArray(verify) && verify.length && verify.every(isRuntimeReadyResult))) {
		throw new Error("Mode runtime is not available on this page.");
	}
}

export async function runModeStartInTab(tabId, mode, setupModeHint, options) {
	const mapModeToRuntimeAlias = options && typeof options.mapModeToRuntimeAlias === "function"
		? options.mapModeToRuntimeAlias
		: null;
	if (!mapModeToRuntimeAlias) {
		throw new Error("Mode mapper is unavailable.");
	}
	const runtimeModeName = mapModeToRuntimeAlias(mode);
	if (!runtimeModeName) {
		throw new Error("Unsupported mode.");
	}
	const normalizedSetupModeHint = setupModeHint === "manual" || setupModeHint === "automatic"
		? setupModeHint
		: null;
	const targetFrameId = Number.isFinite(Number(options && options.targetFrameId))
		? Math.max(0, Math.floor(Number(options.targetFrameId)))
		: null;
	const target = targetFrameId == null
		? { tabId: tabId }
		: { tabId: tabId, frameIds: [targetFrameId] };
	const invocation = chrome.scripting.executeScript({
		target: target,
		func: function(modeName, setupMode) {
			if (typeof window.locationScraperStart !== "function") {
				return { ok: false, error: "Mode runtime is unavailable on this page." };
			}
			try {
				window.locationScraperStart({
					mode: modeName,
					stateLinksSetupMode: setupMode || null
				});
				return { ok: true };
			} catch (e) {
				return { ok: false, error: e && e.message ? e.message : String(e) };
			}
		},
		args: [runtimeModeName, normalizedSetupModeHint]
	});
	const result = await withPromiseTimeout(
		invocation,
		options && options.modeStartTimeoutMs ? options.modeStartTimeoutMs : MODE_START_TIMEOUT_MS,
		"Mode start timed out."
	);
	const payload = result && result[0] ? result[0].result : null;
	if (!payload || payload.ok !== true) {
		throw new Error(payload && payload.error ? payload.error : "Could not start this mode on the current page.");
	}
}

export async function runModeCancelInTab(tabId, options) {
	const target = buildScriptTarget(tabId, Object.assign({ allFrames: true }, options || {}));
	const invocation = chrome.scripting.executeScript({
		target: target,
		func: function() {
			try {
				if (typeof window.locationScraperCancel === "function") {
					window.locationScraperCancel();
				}
				if (window.__SCRAPER_ACTIVE_MODE__ && window.__SCRAPER_ACTIVE_MODE__ !== "manual") {
					window.__SCRAPER_ACTIVE_MODE__ = null;
				}
				// Clear hover / selection highlights that live inside the
				// sidebar_runtime.js IIFE.  locationScraperCancel() cannot reach
				// those, so closing the panel left blue outline styles stuck on
				// page elements.  __lsSidebarRuntimeCleanup is registered at the
				// bottom of sidebar_runtime.js.
				if (typeof window.__lsSidebarRuntimeCleanup === "function") {
					window.__lsSidebarRuntimeCleanup();
				}
				return { ok: true };
			} catch (e) {
				return { ok: false, error: e && e.message ? e.message : String(e) };
			}
		}
	});
	const result = await withPromiseTimeout(invocation, MODE_CANCEL_TIMEOUT_MS, "Mode cancel timed out.");
	const payloads = Array.isArray(result) ? result.map(function(entry) {
		return entry && entry.result ? entry.result : null;
	}).filter(Boolean) : [];
	const firstOk = payloads.find(function(payload) {
		return payload && payload.ok === true;
	});
	if (firstOk) {
		return;
	}
	const firstError = payloads.find(function(payload) {
		return payload && payload.ok === false && payload.error;
	});
	throw new Error(firstError ? firstError.error : "Could not cancel current mode.");
}

export async function ensureContentScriptInjected(tabId, options) {
	const sendTabMessageWithTimeout = options && typeof options.sendTabMessageWithTimeout === "function"
		? options.sendTabMessageWithTimeout
		: null;
	const allFrames = !!(options && options.allFrames === true);
	const asErrorMessage = options && typeof options.asErrorMessage === "function"
		? options.asErrorMessage
		: function(error) {
			return error && error.message ? error.message : String(error);
		};
	const cssFiles = options && Array.isArray(options.contentScriptCss) ? options.contentScriptCss : [];
	const jsFiles = options && Array.isArray(options.contentScriptFiles) ? options.contentScriptFiles : [];
	if (!sendTabMessageWithTimeout) {
		throw new Error("Tab messaging helper is unavailable.");
	}

	if (!allFrames) {
		try {
			const ping = await sendTabMessageWithTimeout(tabId, { pingContentEnv: true }, CONTENT_SCRIPT_PING_INITIAL_TIMEOUT_MS);
			if (ping && ping.ok) {
				return ping;
			}
		} catch (e) {
			console.debug("[LS] Content script ping failed, will inject:", e && e.message ? e.message : String(e));
		}

		try {
			const flagCheck = await chrome.scripting.executeScript({
				target: { tabId: tabId },
				func: function() { return !!window.__LS_CONTENT_SCRIPTS_INJECTED__; }
			});
			if (flagCheck && flagCheck[0] && flagCheck[0].result) {
				const retryPing = await sendTabMessageWithTimeout(tabId, { pingContentEnv: true }, CONTENT_SCRIPT_PING_TIMEOUT_MS);
				if (retryPing && retryPing.ok) {
					return retryPing;
				}
			}
		} catch (e) {
			console.debug("[LS] Idempotency flag check failed:", e && e.message ? e.message : String(e));
		}
	}

	for (let i = 0; i < cssFiles.length; i += 1) {
		try {
			await chrome.scripting.insertCSS({
				target: buildScriptTarget(tabId, { allFrames: allFrames }),
				files: [cssFiles[i]]
			});
		} catch (e) {
			console.debug("[LS] CSS insert skipped (may be duplicate):", cssFiles[i]);
		}
	}

	try {
		await chrome.scripting.executeScript({
			target: buildScriptTarget(tabId, { allFrames: allFrames }),
			files: jsFiles
		});
	} catch (e) {
		throw new Error("Content script injection failed: " + asErrorMessage(e));
	}

	try {
		await chrome.scripting.executeScript({
			target: buildScriptTarget(tabId, { allFrames: allFrames }),
			func: function() { window.__LS_CONTENT_SCRIPTS_INJECTED__ = true; }
		});
	} catch (e) {
		console.debug("[LS] Failed to set idempotency flag:", e && e.message ? e.message : String(e));
	}

	if (allFrames) {
		return { ok: true, allFrames: true };
	}

	const pingAfter = await sendTabMessageWithTimeout(tabId, { pingContentEnv: true }, CONTENT_SCRIPT_PING_TIMEOUT_MS);
	if (!pingAfter || !pingAfter.ok) {
		throw new Error("Content script did not respond after injection");
	}
	return pingAfter;
}
