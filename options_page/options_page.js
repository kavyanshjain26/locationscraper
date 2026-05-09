$(function () {
	var config = new Config();
	var saveButton = $("#saveSettingsBtn");
	var isDirty = false;
	var isSaving = false;
	var hasLoaded = false;

	function setStatus(message, type) {
		var badge = $("#saveStatusBadge");
		badge.removeClass("success error pending");
		if (type) {
			badge.addClass(type);
		}
		badge.text(message);
	}

	function toggleStorageSections(type) {
		$("[data-storage-group]").addClass("hidden");
		$("[data-storage-group='" + type + "']").removeClass("hidden");
	}

	function readTemplateJson() {
		var raw = $("#defaultSitemap").val();
		var parsed = JSON.parse(raw);
		return JSON.stringify(parsed);
	}

	function formatTemplateJson(raw) {
		if (typeof raw !== "string") {
			return "";
		}
		try {
			return JSON.stringify(JSON.parse(raw), null, 2);
		} catch (error) {
			return raw;
		}
	}

	function syncSaveButton() {
		if (!saveButton.length) {
			return;
		}
		saveButton.prop("disabled", isSaving || !isDirty);
		if (isSaving) {
			saveButton.text("Saving...");
			return;
		}
		saveButton.text("Save settings");
	}

	function setDirtyState(nextDirty) {
		if (!hasLoaded) {
			return;
		}
		isDirty = !!nextDirty;
		if (isDirty) {
			setStatus("You have unsaved changes.", "pending");
		} else {
			setStatus("All changes saved.");
		}
		syncSaveButton();
	}

	$("#storageType").on("change", function () {
		toggleStorageSections($(this).val());
		setDirtyState(true);
	});

	$("#storage_configuration input, #storage_configuration textarea").on("input", function () {
		setDirtyState(true);
	});

	syncSaveButton();
	config.loadConfiguration(function () {
		var type = config.storageType;
		$("#storageType").val(type);
		$("#sitemapDb").val(config.sitemapDb || "");
		$("#dataDb").val(config.dataDb || "");
		$("#mysqlDB").val(config.mysqlDB || "");
		$("#mysqlSitemap").val(config.mysqlSitemap || "");
		$("#defaultSitemap").val(formatTemplateJson(config.defaultSitemap));
		toggleStorageSections(type);
		hasLoaded = true;
		isDirty = false;
		isSaving = false;
		setStatus("Settings loaded.");
		syncSaveButton();
	});

	$("form#storage_configuration").on("submit", function () {
		if (isSaving) {
			return false;
		}
		if (!isDirty) {
			setStatus("No unsaved changes.", "pending");
			return false;
		}

		var storageType = $("#storageType").val();
		var newConfig;
		var defaultSitemap;

		try {
			defaultSitemap = readTemplateJson();
		} catch (error) {
			setStatus("Default template JSON is invalid. Please fix it before saving.", "error");
			syncSaveButton();
			return false;
		}

		if (storageType === "local") {
			newConfig = {
				storageType: storageType,
				sitemapDb: " ",
				dataDb: " ",
				defaultSitemap: defaultSitemap
			};
		} else if (storageType === "mysql") {
			newConfig = {
				storageType: storageType,
				mysqlDB: $("#mysqlDB").val(),
				mysqlSitemap: $("#mysqlSitemap").val(),
				defaultSitemap: defaultSitemap
			};
		} else {
			newConfig = {
				storageType: storageType,
				sitemapDb: $("#sitemapDb").val(),
				dataDb: $("#dataDb").val(),
				defaultSitemap: defaultSitemap
			};
		}

		isSaving = true;
		syncSaveButton();
		setStatus("Saving settings...", "pending");

		config.updateConfiguration(newConfig, function () {
			isSaving = false;
			if (chrome.runtime && chrome.runtime.lastError) {
				setStatus(chrome.runtime.lastError.message, "error");
				syncSaveButton();
				return;
			}
			isDirty = false;
			setStatus("Settings saved.", "success");
			syncSaveButton();
		});
		return false;
	});

	window.addEventListener("beforeunload", function (event) {
		if (!isDirty || isSaving) {
			return;
		}
		event.preventDefault();
		event.returnValue = "";
	});
});
