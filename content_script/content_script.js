chrome.runtime.onMessage.addListener(
	function (request, sender, sendResponse) {
		if (request && request.pingContentEnv) {
			sendResponse({
				ok: true,
				pageUrl: window.location.href,
				timestamp: new Date().toISOString()
			});
			return true;
		}

		if (!request) {
			return;
		}

		if (request.extractData) {
			var extractor = new DataExtractor(request);
			var deferredData = extractor.getData();
			deferredData.done(function(data){
				sendResponse(data);
			});
			return true;
		}
		else if(request.previewSelectorData) {
			var extractor = new DataExtractor(request);
			var deferredData = extractor.getSingleSelectorData(request.parentSelectorIds, request.selectorId);

			deferredData.done(function(data){
				sendResponse(data);
			});
			return true;
		}
		// Universal ContentScript communication handler
		else if(request.contentScriptCall) {
			// Whitelist of allowed function names to prevent arbitrary method invocation
			var ALLOWED_CS_FUNCTIONS = [
				"getHTML", "removeCurrentContentSelector", "selectSelector", "previewSelector"
			];

			var contentScript = getContentScript("ContentScript");
			var fnName = request && typeof request.fn === "string" ? request.fn : "";
			if (!fnName || ALLOWED_CS_FUNCTIONS.indexOf(fnName) === -1 || typeof contentScript[fnName] !== "function") {
				sendResponse({ ok: false, error: "Blocked content script function: " + fnName });
				return true;
			}
			var deferredResponse = contentScript[fnName](request.request);
			deferredResponse.done(function(response) {
				sendResponse(response);
			});
			if (deferredResponse.fail) {
				deferredResponse.fail(function(error) {
					sendResponse({ ok: false, error: String(error || "Content script call failed.") });
				});
			}

			return true;
		}
		else if (request.notice) {
			console.info("[LS]", request.message || "");
		}
	}
);
