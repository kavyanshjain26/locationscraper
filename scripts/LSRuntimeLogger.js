(function(global) {
	function getNowIso() {
		return new Date().toISOString();
	}

	function sanitizePayload(payload) {
		if (!payload || typeof payload !== "object") {
			return payload;
		}
		try {
			return JSON.parse(JSON.stringify(payload));
		} catch (e) {
			return { serializationError: true };
		}
	}

	function emitToWorker(event, payload) {
		try {
			chrome.runtime.sendMessage({
				__ls_log_event: true,
				event: event,
				payload: payload
			});
		} catch (e) {
			// no-op
		}
	}

	var runtimeLogger = {
		logEvent: function(event, payload) {
			var entry = Object.assign({
				event: event,
				timestamp: getNowIso()
			}, sanitizePayload(payload) || {});

			console.log("[LS-RUNTIME]", entry);
			emitToWorker(event, entry);
			return entry;
		}
	};

	global.LSRuntimeLogger = runtimeLogger;
})(typeof self !== "undefined" ? self : this);


