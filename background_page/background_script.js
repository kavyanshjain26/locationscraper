var config = new Config();
var store = null;
var pendingStoreReadyCalls = [];
var currentChildURLs = null;

function logRuntime(event, payload) {
	if (window.LSRuntimeLogger && window.LSRuntimeLogger.logEvent) {
		window.LSRuntimeLogger.logEvent(event, payload);
	}
}

function flushStoreReadyQueue() {
	var queue = pendingStoreReadyCalls.slice(0);
	pendingStoreReadyCalls = [];
	queue.forEach(function(cb) {
		try {
			cb();
		} catch (e) {
			console.warn("Store ready callback failed", e);
		}
	});
}

function buildStore() {
	store = new Store(config);
	logRuntime("storage_write_completed", {
		eventSource: "store_initialized",
		timestamp: new Date().toISOString()
	});
	flushStoreReadyQueue();
}

function loadConfigurationAndStore() {
	config.loadConfiguration(function () {
		console.log("configuration loaded", config);
		buildStore();
	});
}

function withStoreReady(cb) {
	if (store) {
		cb();
		return;
	}
	pendingStoreReadyCalls.push(cb);
	loadConfigurationAndStore();
}

loadConfigurationAndStore();

chrome.storage.onChanged.addListener(function () {
	config.loadConfiguration(function () {
		console.log("configuration changed", config);
		buildStore();
	});
});

var sendToActiveTab = function(request, callback) {
	chrome.tabs.query({
		active: true,
		currentWindow: true
	}, function (tabs) {
		if (tabs.length < 1) {
			console.log("couldn't find active tab");
		}
		else {
			var tab = tabs[0];
			chrome.tabs.sendMessage(tab.id, request, callback);
		}
	});
};

var lsHandleBackgroundMessage = function (request, sender, sendResponse) {
	console.log("chrome.runtime.onMessage", request);

	var executeWithStore = function() {
		if (request.setCurrentChildURLs) {
			currentChildURLs = request.urls;
			sendResponse(request);
			return true;
		}
		else if (request.getCurrentChildURLs) {
			request.urls = currentChildURLs;
			sendResponse(request);
			return true;
		}
		else if (request.createSitemap) {
			store.createSitemap(request.sitemap, sendResponse);
			return true;
		}
		else if (request.saveSitemap) {
			store.saveSitemap(request.sitemap, sendResponse);
			return true;
		}
		else if (request.deleteSitemap) {
			store.deleteSitemap(request.sitemap, sendResponse);
			return true;
		}
		else if (request.getAllSitemaps) {
			store.getAllSitemaps(sendResponse);
			return true;
		}
		else if (request.sitemapExists) {
			store.sitemapExists(request.sitemapId, sendResponse);
			return true;
		}
		else if (request.findSitemap) {
			store.findSitemap(request.sitemapId, sendResponse);
			return true;
		}
		else if (request.getSitemapData) {
			store.getSitemapData(new Sitemap(request.sitemap), sendResponse);
			return true;
		}
		else if (request.scrapeSitemap) {
			var sitemap = new Sitemap(request.sitemap);
			var queue = new Queue();
			var scrapeRunId = request.lsRunId || ("run_" + Date.now().toString(36));
			var browser = new ChromePopupBrowser({
				pageLoadDelay: request.pageLoadDelay,
				scrollToBottom: request.scrollToBottom,
				urls: sitemap.getStartUrls(),
				runId: scrapeRunId
			});

			var scraper = new Scraper({
				queue: queue,
				sitemap: sitemap,
				browser: browser,
				store: store,
				requestInterval: request.requestInterval,
				runId: scrapeRunId
			});

			logRuntime("scrape_started", {
				runId: scrapeRunId,
				sitemapId: sitemap._id,
				tabId: sender && sender.tab ? sender.tab.id : null
			});

			try {
				const callback = function() {
					chrome.notifications.create("scraping-finished", {
						type: "basic",
						iconUrl: "assets/images/icon128.png",
						title: "Scraping finished!",
						message: "Finished scraping " + sitemap._id
					}, function() {});

					logRuntime("scrape_finished", {
						runId: scrapeRunId,
						sitemapId: sitemap._id
					});
					sendResponse({ runId: scrapeRunId });
				};

				const finalize = function(finalResult) {
					store.removeDuplicate(sitemap._id, request.distinct, finalResult);
					logRuntime("storage_write_completed", {
						runId: scrapeRunId,
						sitemapId: sitemap._id,
						recordCount: finalResult ? finalResult.length : 0
					});
					callback();
				};

				scraper.run(finalize);
			}
			catch (e) {
				logRuntime("scrape_failed", {
					runId: scrapeRunId,
					sitemapId: sitemap._id,
					error: e && e.message ? e.message : String(e)
				});
				console.log("Scraper execution cancelled", e);
				sendResponse({
					error: e && e.message ? e.message : String(e),
					runId: scrapeRunId
				});
			}

			return true;
		}
		else if (request.previewSelectorData) {
			chrome.tabs.query({
				active: true,
				currentWindow: true
			}, function (tabs) {
				if (tabs.length < 1) {
					console.log("couldn't find active tab");
				}
				else {
					var tab = tabs[0];
					chrome.tabs.sendMessage(tab.id, request, sendResponse);
				}
			});
			return true;
		}
		else if (request.backgroundScriptCall) {
			// Whitelist of allowed function names to prevent arbitrary method invocation
			var ALLOWED_BG_FUNCTIONS = [
				"dummy", "getActiveTabId", "executeContentScript"
			];

			var backgroundScript = getBackgroundScript("BackgroundScript");
			var fnName = request && typeof request.fn === "string" ? request.fn : "";
			if (!fnName || ALLOWED_BG_FUNCTIONS.indexOf(fnName) === -1 || typeof backgroundScript[fnName] !== "function") {
				sendResponse({ ok: false, error: "Blocked background script function: " + fnName });
				return true;
			}
			var deferredResponse = backgroundScript[fnName](request.request);
			deferredResponse.done(function(response) {
				sendResponse(response);
			});
			return true;
		}

		sendResponse(null);
		return false;
	};

	if (request && (request.setCurrentChildURLs || request.getCurrentChildURLs)) {
		return executeWithStore();
	}

	withStoreReady(executeWithStore);
	return true;
};

window.lsHandleBackgroundMessage = lsHandleBackgroundMessage;

chrome.runtime.onMessage.addListener(function(request, sender, sendResponse) {
	if (!request || !request.__ls_allow_runtime_direct) {
		return false;
	}
	return lsHandleBackgroundMessage(request.payload || {}, sender, sendResponse);
});
