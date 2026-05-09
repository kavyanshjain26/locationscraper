(function() {
	function respondToWorker(requestId, ok, payload) {
		chrome.runtime.sendMessage({
			__ls_runtime_response: true,
			requestId: requestId,
			ok: ok,
			response: ok ? payload : undefined,
			error: ok ? undefined : payload
		});
	}

	function log(event, payload) {
		if (window.LSRuntimeLogger && window.LSRuntimeLogger.logEvent) {
			window.LSRuntimeLogger.logEvent(event, payload);
		}
	}

	chrome.runtime.onMessage.addListener(function(message, sender, sendResponse) {
		if (message && message.__ls_runtime_ping) {
			sendResponse({
				ok: true,
				host: "runtime"
			});
			return true;
		}

		if (!message || !message.__ls_runtime_request) {
			return false;
		}

		var requestId = message.requestId;
		var request = message.request || {};
		var scrapeRunId = message.scrapeRunId || request.lsRunId || null;

		log("current_url", {
			runId: scrapeRunId,
			requestKey: (function() {
				var keys = Object.keys(request).filter(function(key) {
					return request[key] === true;
				});
				return keys.length ? keys[0] : "unknown";
			})(),
			tabId: message.senderContext ? message.senderContext.tabId : null
		});

		try {
			if (typeof window.lsHandleBackgroundMessage !== "function") {
				throw new Error("Runtime host background handler is not initialized.");
			}

			var completed = false;
			var maybeAsync = window.lsHandleBackgroundMessage(request, sender, function(response) {
				if (completed) {
					return;
				}
				completed = true;
				respondToWorker(requestId, true, response);
			});

			if (maybeAsync !== true && !completed) {
				completed = true;
				respondToWorker(requestId, true, null);
			}
		} catch (e) {
			var errMessage = e && e.message ? e.message : String(e);
			log("scrape_failed", {
				runId: scrapeRunId,
				error: errMessage
			});
			respondToWorker(requestId, false, errMessage);
		}

		return false;
	});

	log("runtime_host_ready", {
		timestamp: new Date().toISOString()
	});

	chrome.runtime.sendMessage({
		__ls_runtime_ready: true
	});
})();
