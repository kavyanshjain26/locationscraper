DataExtractor = function (options) {

	if (options.sitemap instanceof Sitemap) {
		this.sitemap = options.sitemap;
	}
	else {
		this.sitemap = new Sitemap(options.sitemap);
	}

	this.parentSelectorId = options.parentSelectorId;
	this.parentElement = options.parentElement || $("html")[0];
};

DataExtractor.prototype = {

	cloneObjectDeep: function(value) {
		if (value === null || value === undefined) {
			return value;
		}
		if (typeof structuredClone === "function") {
			try {
				return structuredClone(value);
			} catch (e) {
				// fallback below
			}
		}
		return JSON.parse(JSON.stringify(value));
	},

	mergeObjectsDeep: function(target, source) {
		var output = target && typeof target === "object" ? target : {};
		if (!source || typeof source !== "object") {
			return output;
		}
		Object.keys(source).forEach(function(key) {
			var incoming = source[key];
			if (Array.isArray(incoming)) {
				output[key] = this.cloneObjectDeep(incoming);
				return;
			}
			if (incoming && typeof incoming === "object") {
				var base = output[key] && typeof output[key] === "object" && !Array.isArray(output[key])
					? output[key]
					: {};
				output[key] = this.mergeObjectsDeep(base, incoming);
				return;
			}
			output[key] = incoming;
		}.bind(this));
		return output;
	},

	/**
	 * Returns a list of independent selector lists. follow=true splits selectors in trees.
	 * Two side by side type=multiple selectors split trees.
	 */
	findSelectorTrees: function () {
		return this._findSelectorTrees(this.parentSelectorId, new SelectorList());
	},

	/**
	 * the selector cannot return multiple records and it also cannot create new jobs. Also all of its child selectors
	 * must have the same features
	 * @param selector
	 * @returns {boolean}
	 */
	selectorIsCommonToAllTrees: function (selector) {

		// selectors which return mutiple items cannot be common to all 
		// selectors
		if (selector.willReturnMultipleRecords()) {
			return false;
		}

		// Link selectors which will follow to a new page also cannot be common 
		// to all selectors
		if (selector.canCreateNewJobs()
			&& this.sitemap.getDirectChildSelectors(selector.id).length > 0) {
			return false;
		}

		// also all child selectors must have the same features
		var childSelectors = this.sitemap.getAllSelectors(selector.id);
		for (var i in childSelectors) {
			var childSelector = childSelectors[i];
			if (!this.selectorIsCommonToAllTrees(childSelector)) {
				return false;
			}
		}
		return true;
	},

	getSelectorsCommonToAllTrees: function (parentSelectorId) {
		var commonSelectors = [];
		var childSelectors = this.sitemap.getDirectChildSelectors(parentSelectorId);

		childSelectors.forEach(function (childSelector) {

			if (this.selectorIsCommonToAllTrees(childSelector)) {
				commonSelectors.push(childSelector);
				// also add all child selectors which. Child selectors were also checked

				var selectorChildSelectors = this.sitemap.getAllSelectors(childSelector.id);
				selectorChildSelectors.forEach(function (selector) {
					if (commonSelectors.indexOf(selector) === -1) {
						commonSelectors.push(selector);
					}
				});

			}
		}.bind(this));

		return commonSelectors;
	},

	_findSelectorTrees: function (parentSelectorId, commonSelectorsFromParent) {

		var commonSelectors = commonSelectorsFromParent.concat(this.getSelectorsCommonToAllTrees(parentSelectorId));

		// find selectors that will be making a selector tree
		var selectorTrees = [];
		var childSelectors = this.sitemap.getDirectChildSelectors(parentSelectorId);
		childSelectors.forEach(function (selector) {

			if (!this.selectorIsCommonToAllTrees(selector)) {
				// this selector will be making a new selector tree. But this selector might contain some child
				// selectors that are making more trees so here should be a some kind of seperation for that
				if (!selector.canHaveLocalChildSelectors()) {
					var selectorTree = commonSelectors.concat([selector]);
					selectorTrees.push(selectorTree);
				}
				else {
					// find selector tree within this selector
					var commonSelectorsFromParent = commonSelectors.concat([selector]);
					var childSelectorTrees = this._findSelectorTrees(selector.id, commonSelectorsFromParent);
					selectorTrees = selectorTrees.concat(childSelectorTrees);
				}
			}
		}.bind(this));

		// it there were not any selectors that make a separate tree then all common selectors make up a single selector tree
		if (selectorTrees.length === 0) {
			return [commonSelectors];
		}
		else {
			return selectorTrees;
		}
	},

	executeDataFilter: function(expression, inputData) {
		var deferred = $.Deferred();
		if (!expression) {
			deferred.resolve(inputData);
			return deferred.promise();
		}

		if (typeof LSDataFilterSandbox !== "undefined" && LSDataFilterSandbox.evaluate) {
			LSDataFilterSandbox.evaluate(expression, inputData).done(function(result) {
				deferred.resolve(result);
			}).fail(function() {
				deferred.resolve(inputData);
			});
		}
		else {
			deferred.resolve(inputData);
		}

		return deferred.promise();
	},

	applyDataFilterPerField: function(expression, record) {
		var deferred = $.Deferred();
		if (!record || typeof record !== "object") {
			deferred.resolve(record);
			return deferred.promise();
		}

		var keys = Object.keys(record);
		var deferredCalls = [];
		keys.forEach(function(key) {
			deferredCalls.push(function() {
				var d = $.Deferred();
				this.executeDataFilter(expression, record[key]).done(function(result) {
					record[key] = result;
					d.resolve();
				}).fail(function() {
					d.resolve();
				});
				return d.promise();
			}.bind(this));
		}.bind(this));

		runSequentialTasks(deferredCalls).then(function() {
			deferred.resolve(record);
		}).catch(function() {
			deferred.resolve(record);
		});

		return deferred.promise();
	},

	getSelectorTreeCommonData: function (selectors, parentSelectorId, parentElement) {//Grouped

		var childSelectors = selectors.getDirectChildSelectors(parentSelectorId);
		var deferredDataCalls = [];

		childSelectors.forEach(function (selector) {
			if (!selectors.willReturnMultipleRecords(selector.id)) {
				deferredDataCalls.push(this.getSelectorCommonData.bind(this,selectors, selector, parentElement));
			}
		}.bind(this));

		var deferredResponse = $.Deferred();
		runSequentialTasks(deferredDataCalls).then(function(responses) {
			var commonData = {};
			responses.forEach(function(data) {
				if (!data || typeof data !== "object") {
					return;
				}
				commonData = this.mergeObjectsDeep(commonData, data);
			}.bind(this));
			deferredResponse.resolve(commonData);
		}.bind(this));

		return deferredResponse;
	},

	getSelectorCommonData: function(selectors, selector, parentElement) {//TODO

		var d = $.Deferred();
		var deferredData = selector.getData(parentElement);
		deferredData.done(function(data) {
			if (selector.willReturnElements()) {
				var newParentElement = data[0];
				var deferredChildCommonData = this.getSelectorTreeCommonData(selectors, selector.id, newParentElement);
				deferredChildCommonData.done(function(data){
					d.resolve(data);
				});
			}
			else {
				if (selector.datafilter) {
					this.applyDataFilterPerField(selector.datafilter, data[0]).done(function(filtered) {
						d.resolve(filtered);
					}).fail(function() {
						d.resolve(data[0]);
					});
				}
				else {
					d.resolve(data[0]);
				}
			}
		}.bind(this));

		return d;
	},

	/**
	 * Returns all data records for a selector that can return multiple records
	 */
	getMultiSelectorData: function(selectors, selector, parentElement, commonData) {

		var deferredResponse = $.Deferred();

		// if the selector is not an Element selector then its fetched data is the result.
		if (!selector.willReturnElements()) {
			var deferredData = selector.getData(parentElement);
			deferredData.done(function(selectorData) {
				var newCommonData = this.cloneObjectDeep(commonData);
				var resultData = [];

				selectorData.forEach(function (record) {
					this.mergeObjectsDeep(record, newCommonData);
					resultData.push(record);
				}.bind(this));

				if(selector.datafilter){
					this.executeDataFilter(selector.datafilter, resultData).done(function(filteredResult) {
						deferredResponse.resolve(filteredResult);
					}).fail(function() {
						deferredResponse.resolve(resultData);
					});
				}
				else {
					deferredResponse.resolve(resultData);
				}

			}.bind(this));

		}

		// handle situation when this selector is an elementSelector
		var deferredData = selector.getData(parentElement);
		deferredData.done(function(selectorData) {
			var deferredDataCalls = [];

			selectorData.forEach(function (element) {

				var newCommonData = this.cloneObjectDeep(commonData);
				var childRecordDeferredCall = this.getSelectorTreeData.bind(this, selectors, selector.id, element, newCommonData);
				deferredDataCalls.push(childRecordDeferredCall);
			}.bind(this));

			runSequentialTasks(deferredDataCalls).then(function(responses) {
				var resultData = [];
				responses.forEach(function(childRecordList) {
					if (!Array.isArray(childRecordList)) {
						return;
					}
                    childRecordList.forEach(function(childRecord){
						var rec = new Object();
						this.mergeObjectsDeep(rec, childRecord);
						resultData.push(rec);
					}.bind(this));
				}.bind(this));
				deferredResponse.resolve(resultData);
			}.bind(this));
		}.bind(this));

		return deferredResponse;
	},

	getSelectorTreeData: function (selectors, parentSelectorId, parentElement, commonData) {

		var childSelectors = selectors.getDirectChildSelectors(parentSelectorId);
		var childCommonDataDeferred = this.getSelectorTreeCommonData(selectors, parentSelectorId, parentElement);
		var deferredResponse = $.Deferred();

		childCommonDataDeferred.done(function(childCommonData) {
			commonData = this.mergeObjectsDeep(commonData, childCommonData);

			var dataDeferredCalls = [];

			childSelectors.forEach(function (selector) {
				if (selectors.willReturnMultipleRecords(selector.id)) {

					var newCommonData = this.cloneObjectDeep(commonData);
					var dataDeferredCall = this.getMultiSelectorData.bind(this, selectors, selector, parentElement, newCommonData);
					dataDeferredCalls.push(dataDeferredCall);
				}
			}.bind(this));

			// merge all data records together
			runSequentialTasks(dataDeferredCalls).then(function(responses) {
				var resultData = [];
				responses.forEach(function(childRecords) {
					if (!Array.isArray(childRecords)) {
						return;
					}
                    childRecords.forEach(function(childRecord){
						var rec = new Object();
						this.mergeObjectsDeep(rec, childRecord);
						resultData.push(rec);
					}.bind(this));
				}.bind(this));

				if (resultData.length === 0) {
					// If there are no multi record groups then return common data.
					// In a case where common data is empty return nothing.
					if(Object.keys(commonData).length === 0) {
						deferredResponse.resolve([]);
					}
					else {
						deferredResponse.resolve([commonData]);
					}
				}
				else {
					deferredResponse.resolve(resultData);
				}

			}.bind(this));
		}.bind(this));

		return deferredResponse;
	},

	getData: function () {//TODO

		var selectorTrees = this.findSelectorTrees();
		var dataDeferredCalls = [];
		var commonFilterExpression = "";
		
		selectorTrees.forEach(function (selectorTree) {
			var deferredTreeDataCall = this.getSelectorTreeData.bind(this, selectorTree, this.parentSelectorId, this.parentElement, {});
			dataDeferredCalls.push(deferredTreeDataCall);

			selectorTree.forEach((selector) => {
				if(selector.datafilter && selector.willReturnElements()){
					commonFilterExpression = selector.datafilter;
				}
			});
		}.bind(this));

		var responseDeferred = $.Deferred();
		runSequentialTasks(dataDeferredCalls).then(function(responses) {
			var results = [];
			responses.forEach(function(dataResults) {
				if (Array.isArray(dataResults)) {
					results = results.concat(dataResults);
				}
			}.bind(this));

			if(commonFilterExpression){
				this.executeDataFilter(commonFilterExpression, results).done(function(filteredData) {
					responseDeferred.resolve(filteredData);
				}).fail(function() {
					responseDeferred.resolve(results);
				});
			}
			else{
				responseDeferred.resolve(results);
			}
		}.bind(this));
		return responseDeferred;
	},

	getSingleSelectorData: function(parentSelectorIds, selectorId) {

		// to fetch only single selectors data we will create a sitemap that only contains this selector, his
		// parents and all child selectors
		var sitemap = this.sitemap;
		var selector = this.sitemap.selectors.getSelector(selectorId);
		var childSelectors = sitemap.selectors.getAllSelectors(selectorId);
		var parentSelectors = [];
		for(var i = parentSelectorIds.length-1;i>=0;i--) {
			var id = parentSelectorIds[i];
			if(id === '_root') break;
			var parentSelector = this.sitemap.selectors.getSelector(id);
			parentSelectors.push(parentSelector);
		}

		// merge all needed selectors together
		var selectors = parentSelectors.concat(childSelectors);
		selectors.push(selector);
		sitemap.selectors = new SelectorList(selectors);

		var parentSelectorId;
		// find the parent that leaded to the page where required selector is being used
		for(var i = parentSelectorIds.length-1;i>=0;i--) {
			var id = parentSelectorIds[i];
			if(id === '_root') {
				parentSelectorId = id;
				break;
			}
			var parentSelector = this.sitemap.selectors.getSelector(parentSelectorIds[i]);
			if(!parentSelector.willReturnElements()) {
				parentSelectorId = id;
				break;
			}
		}
		this.parentSelectorId = parentSelectorId;

		return this.getData();
	}
};

