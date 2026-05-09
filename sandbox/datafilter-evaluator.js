(function() {
	"use strict";

	var MAX_EXPRESSION_LENGTH = 2000;
	var FORBIDDEN_TOKEN_REGEX = /\b(?:window|document|self|globalThis|chrome|browser|fetch|XMLHttpRequest|WebSocket|Worker|importScripts|Function|eval|location|navigator|postMessage)\b/;
	var FORBIDDEN_CHAR_REGEX = /[`;]/;
	var EXPECTED_PARENT_ORIGIN = (function() {
		try {
			if (!document.referrer) {
				return null;
			}
			return new URL(document.referrer).origin || null;
		} catch (e) {
			return null;
		}
	})();

	function cloneSerializable(value) {
		if (value === undefined) {
			return null;
		}
		return JSON.parse(JSON.stringify(value));
	}

	function validateExpression(expression) {
		if (typeof expression !== "string") {
			throw new Error("Expression must be a string.");
		}
		var trimmed = expression.trim();
		if (!trimmed) {
			throw new Error("Expression cannot be empty.");
		}
		if (trimmed.length > MAX_EXPRESSION_LENGTH) {
			throw new Error("Expression is too long.");
		}
		if (FORBIDDEN_TOKEN_REGEX.test(trimmed) || FORBIDDEN_CHAR_REGEX.test(trimmed)) {
			throw new Error("Expression contains forbidden tokens.");
		}
		return trimmed;
	}

	function runExpression(expression, payload) {
		var source = [
			"\"use strict\";",
			"const window = undefined;",
			"const document = undefined;",
			"const self = undefined;",
			"const globalThis = undefined;",
			"const chrome = undefined;",
			"const browser = undefined;",
			"const fetch = undefined;",
			"const XMLHttpRequest = undefined;",
			"const WebSocket = undefined;",
			"const Worker = undefined;",
			"const importScripts = undefined;",
			"const Function = undefined;",
			"const eval = undefined;",
			"const location = undefined;",
			"const navigator = undefined;",
			"const postMessage = undefined;",
			"return (" + expression + ");"
		].join("\n");

		var evaluator = new Function("data", source);
		return evaluator(payload);
	}

	window.addEventListener("message", function(event) {
		if (!event || !event.data || event.data.type !== "ls_datafilter_eval") {
			return;
		}
		if (
			EXPECTED_PARENT_ORIGIN &&
			event.origin &&
			event.origin !== "null" &&
			event.origin !== EXPECTED_PARENT_ORIGIN
		) {
			return;
		}

		var request = event.data;
		var response = {
			type: "ls_datafilter_result",
			id: request.id,
			token: request && request.token ? request.token : null,
			ok: false
		};

		try {
			if (!request.id || typeof request.id !== "string") {
				throw new Error("Invalid request id.");
			}
			if (!request.token || typeof request.token !== "string") {
				throw new Error("Invalid request token.");
			}

			var expression = validateExpression(request.expression);
			var input = cloneSerializable(request.data);
			var result = runExpression(expression, input);
			response.result = cloneSerializable(result);
			response.ok = true;
		} catch (e) {
			response.error = e && e.message ? e.message : String(e);
		}

		if (event.source && typeof event.source.postMessage === "function") {
			var replyOrigin = (event.origin && event.origin !== "null") ? event.origin : "*";
			event.source.postMessage(response, replyOrigin);
		}
	});
})();
