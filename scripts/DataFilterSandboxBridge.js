var LSDataFilterSandbox = {
	_iframe: null,
	_readyDeferred: null,
	_counter: 0,
	_pending: {},
	_timeoutMs: 8000,
	_channelToken: null,
	_listenerBound: false,

	_buildChannelToken: function() {
		if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
			return "df_" + crypto.randomUUID();
		}
		return "df_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 10);
	},

	_initListener: function() {
		if (this._listenerBound) {
			return;
		}
		this._listenerBound = true;
		window.addEventListener("message", this._onMessage.bind(this));
	},

	_ensureFrameReady: function() {
		if (this._readyDeferred) {
			return this._readyDeferred.promise();
		}

		this._readyDeferred = $.Deferred();
		this._initListener();
		if (!this._channelToken) {
			this._channelToken = this._buildChannelToken();
		}

		var iframe = document.createElement("iframe");
		iframe.style.display = "none";
		iframe.id = "ls-datafilter-sandbox";
		iframe.src = chrome.runtime.getURL("sandbox/datafilter-evaluator.html");
		iframe.onload = function() {
			this._iframe = iframe;
			this._readyDeferred.resolve();
		}.bind(this);

		iframe.onerror = function() {
			this._readyDeferred.reject("sandbox iframe failed to load");
		}.bind(this);

		(document.documentElement || document.body).appendChild(iframe);

		return this._readyDeferred.promise();
	},

	_onMessage: function(event) {
		if (!event || !event.data || event.data.type !== "ls_datafilter_result") {
			return;
		}
		if (!this._iframe || event.source !== this._iframe.contentWindow) {
			return;
		}
		if (!event.data.token || event.data.token !== this._channelToken) {
			return;
		}

		var id = event.data.id;
		var pending = this._pending[id];
		if (!pending) {
			return;
		}

		delete this._pending[id];
		clearTimeout(pending.timer);

		if (event.data.ok) {
			pending.deferred.resolve(event.data.result);
		} else {
			pending.deferred.reject(event.data.error || "unknown sandbox evaluation error");
		}
	},

	evaluate: function(expression, data) {
		var d = $.Deferred();
		this._ensureFrameReady().done(function() {
			var id = "df_" + (++this._counter);
			var timer = setTimeout(function() {
				if (this._pending[id]) {
					delete this._pending[id];
					d.reject("sandbox evaluation timed out");
				}
			}.bind(this), this._timeoutMs);

			this._pending[id] = {
				deferred: d,
				timer: timer
			};

			if (!this._iframe || !this._iframe.contentWindow) {
				delete this._pending[id];
				clearTimeout(timer);
				d.reject("sandbox iframe is unavailable");
				return;
			}

			this._iframe.contentWindow.postMessage({
				type: "ls_datafilter_eval",
				id: id,
				token: this._channelToken,
				expression: expression,
				data: data
			}, "*");
		}.bind(this)).fail(function(error) {
			d.reject(error || "sandbox bridge unavailable");
		});

		return d.promise();
	}
};


