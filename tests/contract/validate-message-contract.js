/* eslint-disable no-console */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const contractPath = path.join(ROOT, "docs", "message-contract.json");
const backgroundPath = path.join(ROOT, "background_page", "background_script.js");
const serviceWorkerPath = path.join(ROOT, "background", "service_worker.js");
const contentPath = path.join(ROOT, "content_script", "content_script.js");
const sidebarRuntimePath = path.join(ROOT, "content_script", "sidebar_runtime.js");

function readFile(filePath) {
	return fs.readFileSync(filePath, "utf8");
}

function containsAny(source, tokens) {
	return tokens.some((token) => source.includes(token));
}

function assertMessageKey(source, key, sourceLabel) {
	const requestDot = `request.${key}`;
	const messageDot = `message.${key}`;
	const requestBracket = `request['${key}']`;
	const requestBracketDouble = `request["${key}"]`;
	const messageBracket = `message['${key}']`;
	const messageBracketDouble = `message["${key}"]`;
	const fallback = `"${key}"`;
	const fallbackSingle = `'${key}'`;
	const bareObjectKey = `${key}:`;

	if (!containsAny(source, [requestDot, messageDot, requestBracket, requestBracketDouble, messageBracket, messageBracketDouble, fallback, fallbackSingle, bareObjectKey])) {
		throw new Error(`Missing message key "${key}" in ${sourceLabel}`);
	}
}

function main() {
	const contract = JSON.parse(readFile(contractPath));
	const backgroundSource = readFile(backgroundPath);
	const workerSource = readFile(serviceWorkerPath);
	const contentSource = readFile(contentPath);
	const sidebarRuntimeSource = readFile(sidebarRuntimePath);

	contract.runtimeMessages.forEach((key) => {
		assertMessageKey(backgroundSource, key, "background_script.js");
	});

	contract.internalMessages.forEach((key) => {
		if (!workerSource.includes(key)) {
			throw new Error(`Missing message key "${key}" in service_worker.js`);
		}
	});

	contract.contentMessages.forEach((key) => {
		assertMessageKey(contentSource + backgroundSource, key, "content/background handlers");
	});

	(contract.sidebarMessages || []).forEach((key) => {
		assertMessageKey(workerSource, key, "service_worker.js (sidebar)");
	});

	(contract.selectionMessages || []).forEach((key) => {
		assertMessageKey(workerSource + sidebarRuntimeSource, key, "worker/sidebar_runtime selection");
	});

	(contract.paginationMessages || []).forEach((key) => {
		assertMessageKey(workerSource + sidebarRuntimeSource, key, "worker/sidebar_runtime pagination");
	});

	(contract.runControlMessages || []).forEach((key) => {
		assertMessageKey(workerSource, key, "service_worker.js (run control)");
	});

	(contract.logMessages || []).forEach((key) => {
		assertMessageKey(workerSource, key, "service_worker.js (logs)");
	});

	console.log("Message contract validation passed.");
}

main();
