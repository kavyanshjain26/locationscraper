Scraper = function (options) {
	this.queue = options.queue;
	this.sitemap = options.sitemap;
	this.store = options.store;
	this.store.browser = options.browser;
	this.browser = options.browser;
	this.resultWriter = null; // db instance for scraped data writing
	this.requestInterval = parseInt(options.requestInterval);
	this.requestIntervalRandomness = parseInt(options.requestIntervalRandomness);
	this.pageLoadDelay = parseInt(options.pageLoadDelay);
	this.size = 0;
	this.current = 0;
	this.resultLength = 0;
	this.urls = [];
	this.runId = options.runId || ("run_" + Date.now().toString(36));
};

Scraper.prototype = {

	/**
	 * Scraping delay between two page opening requests
	 */
	requestInterval: 2000,
	_timeNextScrapeAvailable: 0,

	logEvent: function(event, payload) {
		if (window.LSRuntimeLogger && window.LSRuntimeLogger.logEvent) {
			window.LSRuntimeLogger.logEvent(event, Object.assign({
				runId: this.runId,
				sitemapId: this.sitemap && this.sitemap._id ? this.sitemap._id : null
			}, payload || {}));
		}
	},

	initFirstJobs: function () {
		this.urls = this.sitemap.getStartUrls();
		this.size = this.urls.length;
		this.urls.forEach(function (url) {
			var firstJob = new Job(url, "_root", this);
			this.queue.add(firstJob);
		}.bind(this));
	},

	run: function (executionCallback) {
		var scraper = this;

		// callback when scraping is finished
		this.executionCallback = executionCallback;
		this.logEvent("scrape_started", {
			recordCount: 0,
			queueDepth: 0
		});

		this.initFirstJobs();

		this.store.initSitemapDataDb(this.sitemap._id, function (resultWriter) {
			scraper.resultWriter = resultWriter;
			scraper._run().catch(function(error) {
				scraper.logEvent("scrape_failed", {
					error: error && error.message ? error.message : String(error)
				});
			});
		});
	},

	recordCanHaveChildJobs: function (record) {
		if (record._follow === undefined) {
			return false;
		}

		var selectorId = record._followSelectorId;
		var childSelectors = this.sitemap.getDirectChildSelectors(selectorId);
		if (childSelectors.length === 0) {
			return false;
		}
		else {
			return true;
		}
	},

	getFileFilename: function(url) {

		var parts = url.split("/");
		var filename = parts[parts.length-1];
		filename = filename.replace(/\?/g, "");
		if(filename.length > 130) {
			filename = filename.substr(0, 130);
		}
		return filename;
	},

	/**
	 * Save images for user if the records contains them
	 * @param record
	 */
	saveImages: function(record) {

		var deferredResponse = $.Deferred();
		var deferredImageStoreCalls = [];
		var prefixLength = "_imageBase64-".length;

		for(var attr in record) {
			if(attr.substr(0, prefixLength) === "_imageBase64-") {
				var selectorId = attr.substring(prefixLength, attr.length);
				deferredImageStoreCalls.push(function(selectorId) {

					var imageBase64 = record['_imageBase64-'+selectorId];
					var deferredDownloadDone = $.Deferred();

					var deferredBlob = Base64.base64ToBlob(imageBase64, record['_imageMimeType-'+selectorId]);

					delete record['_imageMimeType-'+selectorId];
					delete record['_imageBase64-'+selectorId];

					deferredBlob.done(function(blob) {

						var downloadUrl =  window.URL.createObjectURL(blob);
						var fileSavePath = this.sitemap._id+'/'+selectorId+'/'+this.getFileFilename(record[selectorId+'-src']);

						// download image using chrome api
						var downloadRequest = {
							url: downloadUrl,
							filename: fileSavePath
						};

						// wait for the download to finish with strict cleanup
						chrome.downloads.download(downloadRequest, function(downloadId) {
							if(chrome.runtime.lastError || downloadId === undefined) {
								window.URL.revokeObjectURL(downloadUrl);
								deferredDownloadDone.reject(chrome.runtime.lastError ? chrome.runtime.lastError.message : "Download failed to start");
								return;
							}

							var timeoutId;
							var cleanedUp = false;
							var cleanup = function() {
								if(cleanedUp) {
									return;
								}
								cleanedUp = true;
								chrome.downloads.onChanged.removeListener(cbDownloaded);
								window.URL.revokeObjectURL(downloadUrl);
								clearTimeout(timeoutId);
							};

							var cbDownloaded = function(downloadItem) {
								if(downloadItem.id === downloadId && downloadItem.state) {
									if(downloadItem.state.current === "complete") {
										cleanup();
										deferredDownloadDone.resolve();
									}
									else if(downloadItem.state.current === "interrupted") {
										cleanup();
										deferredDownloadDone.reject("download interrupted: " + (downloadItem.error || "unknown"));
									}
								}
							};

							chrome.downloads.onChanged.addListener(cbDownloaded);

							timeoutId = setTimeout(function() {
								cleanup();
								chrome.downloads.cancel(downloadId, function() {});
								deferredDownloadDone.reject("download timed out");
							}, 60000);
						});
					}.bind(this));

					return deferredDownloadDone.promise();

				}.bind(this, selectorId));
			}
		}

		runSequentialTasks(deferredImageStoreCalls).then(function() {
			deferredResponse.resolve();
		}).catch(function() {
			deferredResponse.resolve();
		});

		return deferredResponse.promise();
	},

	_sleep: function(ms) {
		return new Promise(function(resolve) {
			setTimeout(resolve, Math.max(0, ms || 0));
		});
	},

	_runSequentialTasks: function(calls) {
		return runSequentialTasks(calls || []);
	},

	_writeDocs: function(records) {
		return new Promise(function(resolve, reject) {
			try {
				this.resultWriter.writeDocs(records, function(tempDoc) {
					resolve(tempDoc || []);
				});
			} catch (e) {
				reject(e);
			}
		}.bind(this));
	},

	_uniqueRecords: function(records) {
		const normalize = function(obj) {
			if (Array.isArray(obj)) {
				return obj.map(normalize);
			}
			if (!obj || typeof obj !== "object") {
				return obj;
			}
			return Object.keys(obj).sort().reduce(function(next, key) {
				next[key] = normalize(obj[key]);
				return next;
			}, {});
		};
		const seen = {};
		return (records || []).filter(function(item) {
			var key = JSON.stringify(normalize(item));
			if (seen[key]) {
				return false;
			}
			seen[key] = true;
			return true;
		});
	},

	_processJob: async function(job, tempDoc) {
		var scrapedRecords = [];
		var deferredDatamanipulations = [];
		var executedJob = await new Promise(function(resolve, reject) {
			var resolved = false;
			var timeout = setTimeout(function() {
				if (resolved) {
					return;
				}
				resolved = true;
				reject(new Error("Job execution timed out."));
			}, 120000);

			try {
				job.execute(this.browser, function(doneJob) {
					if (resolved) {
						return;
					}
					resolved = true;
					clearTimeout(timeout);
					resolve(doneJob);
				}.bind(this));
			} catch (e) {
				clearTimeout(timeout);
				reject(e);
			}
		}.bind(this));

		var records = executedJob.getResults();
		this.logEvent("records_found", {
			url: executedJob.url,
			selectorId: executedJob.parentSelector,
			queueDepth: this.queue.getQueueSize(),
			recordCount: records.length
		});

		if (records.length > 0) {
			records.forEach(function(record) {
				deferredDatamanipulations.push(this.saveImages.bind(this, record));
				if (this.recordCanHaveChildJobs(record)) {
					var followURL = record._follow;
					var followSelectorId = record._followSelectorId;
					delete record._follow;
					delete record._followSelectorId;
					var newJob = new Job(followURL, followSelectorId, this, executedJob, record);
					this.logEvent("child_urls_found", {
						url: followURL,
						selectorId: followSelectorId,
						queueDepth: this.queue.getQueueSize(),
						recordCount: records.length
					});
					if (this.queue.canBeAdded(newJob)) {
						this.queue.add(newJob);
					}
					return;
				}
				if (record._follow !== undefined) {
					delete record._follow;
					delete record._followSelectorId;
				}
				scrapedRecords.push(record);
			}.bind(this));

			await this._runSequentialTasks(deferredDatamanipulations);
			var writtenDocs = await this._writeDocs(scrapedRecords);
			this.logEvent("storage_write_completed", {
				queueDepth: this.queue.getQueueSize(),
				recordCount: scrapedRecords.length
			});
			try {
				tempDoc = this._uniqueRecords(writtenDocs);
			} catch (e) {
				console.log(e);
				tempDoc = writtenDocs || tempDoc || [];
			}
			this.resultLength = tempDoc ? tempDoc.length : this.resultLength;
		}

		this.current++;
		this.logEvent("page_advanced", {
			queueDepth: this.queue.getQueueSize(),
			recordCount: this.resultLength,
			url: executedJob.url
		});

		var now = (new Date()).getTime();
		this._timeNextScrapeAvailable = now + this.requestInterval + Math.random() * this.requestIntervalRandomness;
		var delay = Math.max(0, this._timeNextScrapeAvailable - now);
		if (delay > 0) {
			await this._sleep(delay);
		}

		return tempDoc;
	},

	_run: async function (tempDoc) {
		tempDoc = tempDoc || [];

		while (this.queue.getJobs().length > 0 || this.current < this.size) {
			var jobs = this.queue.getJobs();
			var job = jobs.pop();

			if (job && this.urls.indexOf(job.url) > -1 && this.current == this.size - jobs.length - 1) {
				this.logEvent("current_url", {
					url: job.url,
					selectorId: job.parentSelector,
					queueDepth: jobs.length + 1,
					recordCount: this.resultLength
				});

				try {
					tempDoc = await this._processJob(job, tempDoc);
				} catch (e) {
					this.logEvent("scrape_failed", {
						url: job.url,
						selectorId: job.parentSelector,
						error: e && e.message ? e.message : String(e)
					});
				}
			} else if (this.current === this.size) {
				this.logEvent("scrape_finished", {
					queueDepth: this.queue.getQueueSize(),
					recordCount: tempDoc ? tempDoc.length : 0
				});
				this.browser.sendNotification(tempDoc.length);
				this.executionCallback(tempDoc);
				return;
			}
		}
	}
};

