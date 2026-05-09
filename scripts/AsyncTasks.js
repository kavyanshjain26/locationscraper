(function(global) {
	"use strict";

	async function runSequentialTasks(tasks) {
		var queue = Array.isArray(tasks) ? tasks : [];
		var results = [];

		for (var i = 0; i < queue.length; i += 1) {
			var task = queue[i];
			if (typeof task !== "function") {
				continue;
			}
			try {
				var value = task();
				results.push(await Promise.resolve(value));
			} catch (e) {
				results.push(undefined);
			}
		}

		return results;
	}

	global.runSequentialTasks = runSequentialTasks;
})(typeof window !== "undefined" ? window : self);
