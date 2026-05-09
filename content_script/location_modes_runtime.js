// Imported from location_scraper_v1_8_0/content.js for state_links/drop_links modes only.
// content.js - Location Scraper (guided modes + state-links multi-step)

if (!window.__locationScraperGuided) {
  window.__locationScraperGuided = true;

  (function () {
      // ---------- Constants & globals ----------

    let isScrapePaused = false;
    let scrapePauseResolver = null;
    let currentScrapeRecordsRef = [];
    let statusOverlayMode = "running";
    let statusOverlayLiveDetail = "";

    async function checkPause() {
      if (!isScrapePaused) return;
      return new Promise(resolve => {
        scrapePauseResolver = resolve;
      });
    }

    // Throws a named error when cancelCurrentScrape() has set scraping=false.
    // Call this at every loop boundary in long-running scrape loops so that a
    // cancel request actually stops the loop instead of being silently ignored.
    function checkCancel() {
      if (!scraping) {
        const err = new Error("Scrape cancelled.");
        err.isCancelError = true;
        throw err;
      }
    }

    // Combined pause + cancel check — use this inside scrape loops.
    async function checkPauseAndCancel() {
      checkCancel();
      await checkPause();
      checkCancel(); // re-check after unpausing in case cancel arrived while paused
    }

    function togglePause() {
      if (statusOverlayMode === "completed") {
        hideStatusOverlay();
        return;
      }

      isScrapePaused = !isScrapePaused;
      if (!isScrapePaused && scrapePauseResolver) {
        const resolve = scrapePauseResolver;
        scrapePauseResolver = null;
        resolve();
      }
      syncStatusOverlayControls();
    }

    function getWebsiteNameForFilename() {
      try {
        const host = new URL(window.location.href).hostname || "website";
        const withoutWww = host.replace(/^www\./i, "");
        const parts = withoutWww.split(".").filter(Boolean);
        let base = withoutWww;
        if (parts.length >= 2) {
          const last = (parts[parts.length - 1] || "").toLowerCase();
          const secondLast = (parts[parts.length - 2] || "").toLowerCase();
          const commonSecondLevel = new Set(["co", "com", "org", "net", "gov", "edu", "ac"]);
          if (parts.length >= 3 && last.length === 2 && commonSecondLevel.has(secondLast)) {
            base = parts[parts.length - 3] || parts[0];
          } else {
            base = parts[parts.length - 2] || parts[0];
          }
        }
        const safe = base
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "_")
          .replace(/^_+|_+$/g, "");
        return safe || "website";
      } catch (e) {
        return "website";
      }
    }

    function makeExportFilename(ext, count) {
      const websiteName = getWebsiteNameForFilename();
      const total = Number.isFinite(Number(count)) ? Number(count) : 0;
      return `${websiteName}_locations_${total}.${ext}`;
    }

    function uint8ToBase64(bytes) {
      const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
      let binary = "";
      const chunkSize = 0x8000;
      for (let i = 0; i < arr.length; i += chunkSize) {
        const end = Math.min(i + chunkSize, arr.length);
        let chunk = "";
        for (let j = i; j < end; j++) chunk += String.fromCharCode(arr[j]);
        binary += chunk;
      }
      return btoa(binary);
    }

    function textToBase64(text) {
      const value = String(text || "");
      if (typeof TextEncoder !== "undefined") {
        try {
          return uint8ToBase64(new TextEncoder().encode(value));
        } catch (e) {}
      }
      try {
        return btoa(unescape(encodeURIComponent(value)));
      } catch (e) {
        return "";
      }
    }

    function arrayBufferToBase64(buffer) {
      try {
        return uint8ToBase64(new Uint8Array(buffer || new ArrayBuffer(0)));
      } catch (e) {
        return "";
      }
    }

    async function tryExtensionDownloadBase64(filename, mimeType, base64Payload) {
      if (!base64Payload) return false;
      if (
        typeof chrome === "undefined" ||
        !chrome.runtime ||
        typeof chrome.runtime.sendMessage !== "function"
      ) {
        return false;
      }

      try {
        const response = await new Promise((resolve) => {
          let settled = false;
          const timeoutId = setTimeout(() => {
            if (settled) return;
            settled = true;
            resolve({ ok: false, error: "timeout" });
          }, 15000);

          chrome.runtime.sendMessage(
            {
              type: "lsDownloadFile",
              filename,
              mimeType,
              payload: base64Payload
            },
            (res) => {
              if (settled) return;
              settled = true;
              clearTimeout(timeoutId);
              if (chrome.runtime && chrome.runtime.lastError) {
                resolve({ ok: false, error: chrome.runtime.lastError.message || "runtime_error" });
                return;
              }
              resolve(res || { ok: false, error: "empty_response" });
            }
          );
        });

        return !!(response && response.ok);
      } catch (e) {
        return false;
      }
    }

    async function downloadRecordsAsCSV(records) {
      const cleanedRows = buildCleanExportRows(records);
      if (!cleanedRows || !cleanedRows.length) {
        alertOnce("Finished but no locations were found to download.");
        return;
      }
      const keys = EXPORT_COLUMNS;
      const csv = [
        keys.map(k => `"${k.replace(/"/g, '""')}"`).join(","),
        ...cleanedRows.map(row =>
          keys.map(k => {
            let val = row[k] === null || row[k] === undefined ? "" : String(row[k]);
            return `"${val.replace(/"/g, '""')}"`;
          }).join(",")
        )
      ].join("\n");

      const filename = makeExportFilename("csv", cleanedRows.length);
      const mimeType = "text/csv;charset=utf-8";
      const downloadedByExtension = await tryExtensionDownloadBase64(
        filename,
        mimeType,
        textToBase64(csv)
      );
      if (downloadedByExtension) return;

      try {
        const blob = new Blob(["\ufeff" + csv], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        a.style.display = "none";
        (document.body || document.documentElement).appendChild(a);
        a.click();
        setTimeout(function() {
          try { URL.revokeObjectURL(url); } catch (e) {}
          try { a.remove(); } catch (e) {}
        }, 2000);
        return;
      } catch (blobErr) {
        safeConsoleError("CSV Blob fallback failed:", blobErr);
      }

      alertOnce("CSV download failed. Please try again.", { tone: "warning" });
    }

    function syncStatusOverlayControls() {
      if (shouldUseSidebarHostedSessionUi()) {
        startSidebarSessionControlLoop();
        publishSidebarControlsOnly().catch(() => {});
        return;
      }
      if (!statusOverlay || !statusOverlay.pauseBtn || !statusOverlay.dlGroup || !statusOverlay.cancelBtn) return;

      if (statusOverlayMode === "completed") {
        statusOverlay.pauseBtn.innerText = "Close";
        statusOverlay.pauseBtn.onclick = () => hideStatusOverlay();
        statusOverlay.cancelBtn.style.display = "none";
        statusOverlay.dlGroup.style.display = currentScrapeRecordsRef && currentScrapeRecordsRef.length ? "flex" : "none";
        return;
      }

      statusOverlay.cancelBtn.style.display = "inline-flex";
      statusOverlay.cancelBtn.innerText = "Cancel";
      statusOverlay.cancelBtn.onclick = () => cancelCurrentScrape();
      statusOverlay.pauseBtn.innerText = isScrapePaused ? "Resume" : "Pause";
      statusOverlay.pauseBtn.onclick = togglePause;
      statusOverlay.dlGroup.style.display = isScrapePaused ? "flex" : "none";
    }

    function setStatusOverlayCompleted(isCompleted) {
      statusOverlayMode = isCompleted ? "completed" : "running";
      syncStatusOverlayControls();
    }


    const UNICODE_LETTER_RE = /[\p{L}]/u;
    const UNICODE_DIGIT_RE = /[\p{N}]/u;
    const PHONE_REGEX = /\+?[\p{N}][\p{N}\-\s().]{6,}[\p{N}]/u;
    const ADDRESS_HINT_REGEX =
      /(street|st\.?|road|rd\.?|ave\.?|avenue|suite|blvd|lane|ln\.?|zip|postal|pincode|drive|dr\.?|way|court|ct\.?|place|pl\.?|square|sq\.?|boulevard|highway|hwy|pike|bldg|building|floor|fl\.?|ste\.?|unit|apt|apartment|turnpike|tpke|parkway|pkwy|expressway|freeway|fwy|route|rte|circle|cir|block|sector|phase|colony|nagar|district|near|opposite|opp\.?|locality|village|township|estate|complex|shop|plot|house|flat|office|room|gala|kiosk|counter|stall|mall|arcade|tower|centre|center|chambers|chowk|bazaar|bazar|market|junction|vihar|puram|gaon|pura|gunj|bagh|kunj|heights?|hills?|park|gardens?|layout|extension|quarters?|cross|main|bypass|metro|station|beside|behind|adjacent|facing)\b/i;

    // Keep names for compatibility; internals are region-neutral.
    const CITY_STATE_RE = /,\s*[\p{L}][\p{L}\p{M} .'-]{1,40}(?:,\s*[\p{L}][\p{L}\p{M} .'-]{1,40}){0,4}(?:\s+[\p{L}\p{N}][\p{L}\p{N}\- ]{2,10})?(?:\b|$)/u;
    const CITY_STATE_FULL_RE = CITY_STATE_RE;
    const POSTAL_CODE_RE = /\b(?=[\p{L}\p{N}\- ]{4,10}\b)(?=.*[\p{N}])[\p{L}\p{N}]+(?:[ -][\p{L}\p{N}]+){0,2}\b/iu;
    const INTERNATIONAL_LOCALITY_RE = CITY_STATE_RE;
    const EXTRA_ADDRESS_HINT_RE =
      /\b(nagar|colony|sector|phase|block|opp\.?|opposite|near|district|taluk|tehsil|taluka|locality|ward|prefecture|province|county)\b/i;
    const ADDRESS_NUMBER_RE = /\b(?:[\p{L}]\s*[-/]?\s*)?[\p{N}]{1,6}(?:[-/][\p{N}]{1,6})?\b/u;

    function hasLetter(text) {
      return UNICODE_LETTER_RE.test((text || "").toString());
    }

    function hasDigit(text) {
      return UNICODE_DIGIT_RE.test((text || "").toString());
    }

    function hasPostalLikeToken(text) {
      const t = (text || "").toString();
      if (!t) return false;
      const tokens = t.match(/\b[\p{L}\p{N}][\p{L}\p{N}\- ]{2,11}[\p{L}\p{N}]\b/gu) || [];
      return tokens.some((token) => {
        const compact = token.replace(/[\s-]/g, "");
        if (compact.length < 4 || compact.length > 10) return false;
        if (/^\d{1,2}(?:am|pm)$/i.test(compact)) return false;
        const digits = (compact.match(/[\p{N}]/gu) || []).length;
        const letters = (compact.match(/[\p{L}]/gu) || []).length;
        if (!digits) return false;
        if (!letters) return digits >= 4 && digits <= 8;
        if (digits <= 2) return false;
        return compact.length >= 5 && compact.length <= 8;
      });
    }

    function hasAddressNumberContext(text) {
      const t = (text || "").toString();
      if (!t || !ADDRESS_NUMBER_RE.test(t)) return false;
      return ADDRESS_HINT_REGEX.test(t) || EXTRA_ADDRESS_HINT_RE.test(t) || /,/.test(t);
    }

    function looksLikeLocalityChain(text) {
      const t = (text || "").toString().replace(/\s+/g, " ").trim();
      if (!t || !t.includes(",") || !hasLetter(t)) return false;
      const parts = t.split(",").map((part) => part.trim()).filter(Boolean);
      if (parts.length < 2 || parts.length > 6) return false;
      let localityParts = 0;
      let postalParts = 0;
      parts.forEach((part) => {
        if (!part) return;
        if (hasPostalLikeToken(part) && !hasLetter(part)) {
          postalParts += 1;
          return;
        }
        if (!hasLetter(part)) return;
        if (part.length < 2 || part.length > 56) return;
        const words = part.split(/\s+/).filter(Boolean);
        if (words.length < 1 || words.length > 9) return;
        if (words.some((word) => /^[\p{N}]+$/u.test(word))) return;
        localityParts += 1;
      });
      return localityParts >= 2 || (localityParts >= 1 && postalParts >= 1);
    }

    function hasPhoneLikeSignal(text) {
      const t = (text || "").toString();
      if (!t) return false;
      if (/\b(phone|tel|fax|mobile|mob|whatsapp|call)\b/i.test(t)) return true;
      const match = t.match(PHONE_REGEX);
      if (!match) return false;
      const digits = (String(match[0] || "").match(/[\p{N}]/gu) || []).length;
      return digits >= 7 && digits <= 15;
    }

    function hasCityStateSignal(text) {
      const t = (text || "").toString().replace(/\s+/g, " ").trim();
      if (!t) return false;
      return CITY_STATE_RE.test(t) || CITY_STATE_FULL_RE.test(t) || looksLikeLocalityChain(t);
    }

    function hasAddressSignal(text) {
      const t = (text || "").toString().replace(/\s+/g, " ").trim();
      if (!t) return false;

      const keywordSignal = ADDRESS_HINT_REGEX.test(t) || EXTRA_ADDRESS_HINT_RE.test(t);
      const localitySignal = hasCityStateSignal(t) || INTERNATIONAL_LOCALITY_RE.test(t);
      const postalSignal = hasPostalLikeToken(t) || POSTAL_CODE_RE.test(t);
      const numberSignal = hasAddressNumberContext(t);

      if (keywordSignal) return true;
      if (localitySignal && (postalSignal || numberSignal || /,/.test(t))) return true;
      if (postalSignal && (/,/.test(t) || numberSignal || (hasLetter(t) && !hasPhoneLikeSignal(t)))) return true;
      if (numberSignal && hasLetter(t) && !hasPhoneLikeSignal(t)) return true;
      return false;
    }


    const TEXT_BREAK_TAGS = new Set([
      "ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "BR", "CAPTION", "DD", "DIV", "DL", "DT",
      "FIELDSET", "FIGCAPTION", "FIGURE", "FOOTER", "FORM", "H1", "H2", "H3", "H4", "H5", "H6",
      "HEADER", "HR", "LI", "MAIN", "NAV", "OL", "P", "PRE", "SECTION", "TABLE", "TBODY", "TD",
      "TFOOT", "TH", "THEAD", "TR", "UL"
    ]);

    function normalizeTextPreservingBreaks(text) {
      return (text || "")
        .replace(/\r/g, "")
        .replace(/\u00a0/g, " ")
        .replace(/[ \t\f\v]+\n/g, "\n")
        .replace(/\n[ \t\f\v]+/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .replace(/[ \t\f\v]{2,}/g, " ")
        .trim();
    }

    function buildElementTextFromNodes(root) {
      if (!root) return "";

      const parts = [];
      function pushBreak() {
        if (!parts.length || parts[parts.length - 1] === "\n") return;
        parts.push("\n");
      }

      function walk(node) {
        if (!node) return;
        const nodeType = Number(node.nodeType) || 0;

        if (nodeType === 3) {
          const value = String(node.nodeValue || "").replace(/\s+/g, " ").trim();
          if (value) parts.push(value);
          return;
        }

        if (nodeType !== 1) return;

        const tag = String(node.tagName || "").toUpperCase();
        if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT" || tag === "TEMPLATE") return;
        if (tag === "BR") {
          pushBreak();
          return;
        }

        const isBlock = TEXT_BREAK_TAGS.has(tag);
        if (isBlock) pushBreak();

        for (const child of Array.from(node.childNodes || [])) {
          walk(child);
        }

        if (isBlock) pushBreak();
      }

      walk(root);
      return normalizeTextPreservingBreaks(parts.join(" "));
    }

    function getElementText(el, options) {
      const opts = options || {};
      if (!el) return "";

      const preferred = !opts.forceTextContent && typeof el.innerText === "string"
        ? normalizeTextPreservingBreaks(el.innerText)
        : "";
      if (preferred) return preferred;

      const ownerDoc = el.ownerDocument || null;
      const isLiveElement =
        !opts.forceTextContent &&
        ownerDoc &&
        ownerDoc === document &&
        document.documentElement &&
        document.documentElement.contains(el);

      if (isLiveElement) {
        const fallback = normalizeTextPreservingBreaks(String(el.textContent || ""));
        return opts.allowHiddenTextFallback ? fallback : "";
      }

      const built = buildElementTextFromNodes(el);
      if (built) return built;
      return normalizeTextPreservingBreaks(String(el.textContent || ""));
    }

    function getElementTextLines(el, options) {
      return getElementText(el, options)
        .split(/\n+/)
        .map((line) => line.replace(/\s+/g, " ").trim())
        .filter(Boolean);
    }



    // ---------- Card/container detection helpers (NEW) ----------

    // Escape for CSS selectors (fallback if CSS.escape not available)
    function cssEscape(s) {
      if (window.CSS && CSS.escape) return CSS.escape(s);
      return String(s).replace(/([^\w-])/g, "\\$1");
    }

    // Builds a *stable* "item selector" (NO nth-of-type) for sibling matching.
    // IMPORTANT: skip state/interaction classes (active, selected, hover, etc.) that
    // may only apply to the *clicked* card - using them would produce a selector that
    // matches only 1 card instead of all siblings.
    const STATE_CLASS_RE = /^(active|selected|current|checked|open|expanded|focused|hover|hovered|highlighted|visible|show|shown|in|disabled|enabled|is-active|is-selected|is-current|is-open|is-expanded|is-visible|is-checked|is-disabled|is-focused|is-hover)$/i;

    function isStableClass(c) {
      return !!(
        c &&
        !STATE_CLASS_RE.test(c) &&
        !/^(css-|sc-|jsx-|Mui|chakra-|ant-|ng-tns-)/i.test(c) &&
        !/^[a-f0-9]{6,}$/i.test(c)
      );
    }

    function getElementFingerprint(el) {
      return {
        tag: (el?.tagName || "").toLowerCase(),
        id: el?.id || "",
        role: el?.getAttribute?.("role") || "",
        aria: el?.getAttribute?.("aria-label") || "",
        title: el?.getAttribute?.("title") || "",
        classes: Array.from(el?.classList || []).filter(isStableClass).slice(0, 4),
        selector: buildCssSelector(el)
      };
    }

    function scoreElementAgainstFingerprint(el, fp) {
      if (!el || !fp) return -999;
      let score = 0;
      if (fp.tag && (el.tagName || "").toLowerCase() === fp.tag) score += 6;
      if (fp.id && el.id === fp.id) score += 80;
      if (fp.role && (el.getAttribute?.("role") || "") === fp.role) score += 12;
      if (fp.aria && (el.getAttribute?.("aria-label") || "") === fp.aria) score += 14;
      if (fp.title && (el.getAttribute?.("title") || "") === fp.title) score += 8;
      if (fp.classes && fp.classes.length) {
        for (const c of fp.classes) {
          if (el.classList?.contains(c)) score += 8;
        }
      }
      return score;
    }

    function findBestElementByFingerprint(rootDoc, fp, opts) {
      const doc = rootDoc || document;
      if (!fp) return null;
      if (fp.id) {
        const byId = doc.getElementById?.(fp.id);
        if (byId) return byId;
      }

      const options = opts || {};
      const selector = options.selector || (fp.tag ? fp.tag : "*");
      let candidates = [];
      try {
        candidates = Array.from(doc.querySelectorAll(selector));
      } catch (e) {
        candidates = Array.from(doc.querySelectorAll("*"));
      }

      let best = null;
      let bestScore = -999;
      for (const el of candidates) {
        if (doc === document && options.visibleOnly && !isVisible(el)) continue;
        let score = scoreElementAgainstFingerprint(el, fp);
        if (typeof options.scoreFn === "function") score += options.scoreFn(el) || 0;
        if (score > bestScore) {
          best = el;
          bestScore = score;
        }
      }
      return bestScore >= (options.minScore || 10) ? best : null;
    }

    function resolveElementReference(ref, rootDoc, opts) {
      const doc = rootDoc || document;
      const options = opts || {};
      if (!ref) return null;
      if (typeof ref === "string") {
        try { return doc.querySelector(ref); } catch (e) { return null; }
      }
      if (ref && typeof ref === "object" && ref.tag) {
        if (ref.selector) {
          try {
            const bySelector = doc.querySelector(ref.selector);
            if (bySelector && (!options.visibleOnly || doc !== document || isVisible(bySelector))) {
              return bySelector;
            }
          } catch (e) { }
        }
        return findBestElementByFingerprint(doc, ref, opts);
      }
      return null;
    }

    function resolveElementsReference(ref, rootDoc, opts) {
      const doc = rootDoc || document;
      if (!ref) return [];
      if (typeof ref === "string") {
        try { return Array.from(doc.querySelectorAll(ref)); } catch (e) { return []; }
      }
      if (ref && typeof ref === "object" && ref.tag) {
        const single = resolveElementReference(ref, doc, opts);
        return single ? [single] : [];
      }
      return [];
    }

    function buildSharedItemSelector(item, parent) {
      if (!item || !parent) return item?.tagName?.toLowerCase() || "";
      const siblings = Array.from(parent.children || [])
        .filter((el) => (el.tagName || "") === (item.tagName || ""))
        .filter((el) => (parent.ownerDocument || document) !== document || isVisible(el));

      const freq = new Map();
      for (const sib of siblings) {
        for (const c of Array.from(sib.classList || []).filter(isStableClass)) {
          freq.set(c, (freq.get(c) || 0) + 1);
        }
      }

      const shared = Array.from(freq.entries())
        .filter(([, n]) => n >= Math.max(2, Math.ceil(Math.max(1, siblings.length) * 0.6)))
        .sort((a, b) => b[1] - a[1])
        .map(([c]) => c)
        .slice(0, 2);

      const tag = item.tagName.toLowerCase();
      return `${tag}${shared.map((c) => "." + cssEscape(c)).join("")}`;
    }

    function buildSpecificItemSelector(item) {
      if (!item || !item.tagName) return "";

      const tag = item.tagName.toLowerCase();
      let selector = tag;
      const stableClasses = Array.from(item.classList || []).filter(isStableClass).slice(0, 2);
      if (stableClasses.length) {
        selector += stableClasses.map((c) => "." + cssEscape(c)).join("");
        return selector;
      }

      const role = item.getAttribute?.("role");
      if (role) {
        selector += `[role="${String(role).replace(/"/g, '\"')}"]`;
        return selector;
      }

      const dataAttr = Array.from(item.attributes || []).find(
        (attr) => /^data-/.test(attr.name) && attr.value && attr.value.length < 80
      );
      if (dataAttr) {
        selector += `[${dataAttr.name}="${String(dataAttr.value).replace(/"/g, '\"')}"]`;
        return selector;
      }

      const aria = item.getAttribute?.("aria-label");
      if (aria && aria.length < 80) {
        selector += `[aria-label="${String(aria).replace(/"/g, '\"')}"]`;
      }

      return selector;
    }

    function buildStableItemSelector(el) {
      const shared = buildSharedItemSelector(el, el?.parentElement);
      const tag = el?.tagName?.toLowerCase() || "";
      if (!shared || shared === tag) {
        const specific = buildSpecificItemSelector(el);
        return specific || shared || tag;
      }
      return shared;
    }

    function getDirectMatchingChildren(containerEl, itemSelector) {
      const kids = Array.from(containerEl?.children || []).filter(
        (ch) => getElementText(ch, { allowHiddenTextFallback: true }).length > 0
      );
      if (!itemSelector) return kids;

      if (typeof itemSelector === "string") {
        const selector = itemSelector.trim();
        if (!selector) return kids;

        const matched = kids.filter((ch) => {
          try {
            return ch.matches(selector);
          } catch (e) {
            return false;
          }
        });
        if (matched.length) return matched;

        // If direct-child matching fails but selector is specific, allow a scoped
        // descendant match. This helps layouts where each row contains a small
        // subset of cards (e.g. 2-column rows) and the real list spans many rows.
        const isSpecificSelector = /[.#\[]/.test(selector);
        if (isSpecificSelector && containerEl?.querySelectorAll) {
          let deepMatched = [];
          try {
            deepMatched = Array.from(containerEl.querySelectorAll(selector)).filter(
              (el) =>
                el &&
                el !== containerEl &&
                getElementText(el, { allowHiddenTextFallback: true }).length > 0
            );
          } catch (e) {
            deepMatched = [];
          }

          if (deepMatched.length >= 2) {
            deepMatched = filterNestedCandidateElements(deepMatched);
            const probe = deepMatched.slice(0, Math.min(12, deepMatched.length));
            const evidence = probe.filter((el) => {
              if (parseManualRecordFromElement(el)) return true;
              return Math.max(0, locationLikeScore(el)) >= 2;
            }).length;
            if (evidence >= Math.max(1, Math.ceil(probe.length * 0.25))) {
              return deepMatched;
            }
          }
        }

        const tagOnly = selector.split(/[\.\[:\s#]/)[0] || "";
        if (tagOnly && tagOnly !== "*") {
          return kids.filter(
            (ch) => (ch.tagName || "").toLowerCase() === tagOnly.toLowerCase()
          );
        }
        return [];
      }

      if (itemSelector && typeof itemSelector === "object" && itemSelector.tag) {
        const matched = kids.filter((ch) => scoreElementAgainstFingerprint(ch, itemSelector) >= 10);
        if (matched.length) return matched;
        return kids.filter(
          (ch) => (ch.tagName || "").toLowerCase() === (itemSelector.tag || "").toLowerCase()
        );
      }

      return kids;
    }

    // Quick "looks like a location card" heuristic
    function locationLikeScore(el) {
      if (!el || el.nodeType !== 1) return 0;
      const t = getElementText(el, { allowHiddenTextFallback: true }).trim();
      if (t.length < 10) return 0;

      let score = 0;
      if (PHONE_REGEX.test(t)) score += 3;
      if (hasAddressSignal(t)) score += 2;
      if (POSTAL_CODE_RE.test(t)) score += 1;

      const lines = getElementTextLines(el, { allowHiddenTextFallback: true });
      if (lines.length >= 2) score += 1;
      else if (lines.length === 1 && el.querySelectorAll("span, div, p").length >= 3) score += 1;

      const uiControlCount = el.querySelectorAll(
        "select, input, button, textarea, option, [role='combobox'], [role='listbox'], [role='button']"
      ).length;
      if (uiControlCount && !PHONE_REGEX.test(t) && !hasAddressSignal(t)) {
        score -= Math.min(8, uiControlCount * 2);
      }
      if (
        /select\s+(market|country|state|province|city|location)|click map|search\s+(stores?|locations?)|\bgo\b/i.test(t) &&
        !PHONE_REGEX.test(t) &&
        !hasAddressSignal(t)
      ) {
        score -= 6;
      }
      if (
        el.querySelector("svg, canvas, iframe") &&
        lines.length <= 4 &&
        !PHONE_REGEX.test(t) &&
        !hasAddressSignal(t)
      ) {
        score -= 4;
      }

      const justButtons =
        lines.length <= 2 &&
        /find out more|book online|learn more|details/i.test(t) &&
        !hasAddressSignal(t) &&
        !PHONE_REGEX.test(t) &&
        !POSTAL_CODE_RE.test(t);
      if (justButtons) score -= 5;

      const firstLine = lines.find(l => l.length > 3) || "";
      if (NON_DATA_LINE_RE.test(firstLine) && lines.length <= 6) score -= 4;

      return score;
    }

    /**
     * Find best repeating "cards container" from a clicked element.
     * Returns:
     *  - containerEl: element that contains many card siblings
     *  - itemSelector: stable selector to select card items under container (":scope > ...")
     */
    function findBestCardsContainerFromClick(clickedEl) {
      if (!clickedEl) return null;

      // Special-case tables: if the user clicked inside a cell, treat the row as the "card".
      const clickedRow = clickedEl.closest && clickedEl.closest("tr");
      if (clickedRow) {
        // Prefer the immediate row-group container (tbody) when present.
        const rowGroup = clickedRow.parentElement;
        if (rowGroup && rowGroup.nodeName && /TBODY|THEAD|TFOOT/i.test(rowGroup.nodeName)) {
          return { containerEl: rowGroup, itemSelector: "tr" };
        }
        // Fallback to table element.
        const table = clickedRow.closest && clickedRow.closest("table");
        if (table) return { containerEl: table, itemSelector: "tr" };
        return { containerEl: clickedRow.parentElement, itemSelector: "tr" };
      }

      // Prefer a "card root" if click was deep inside.
      const cardRoot =
        clickedEl.closest(
          "article, li, .location, .store, .office, .card, [data-location], [data-store], [data-office], [class*='location'], [class*='store'], [class*='office']"
        ) || clickedEl;

      // Walk ancestors; for each, evaluate the sibling group that contains cardRoot.
      let best = null;
      let singleBest = null;

      let node = cardRoot;
      for (let up = 0; up < 10 && node; up++) {
        const parent = node.parentElement;
        if (!parent) break;

        // Skip page-level wrappers that are never a good card container
        const parentTag = (parent.tagName || "").toLowerCase();
        if (parentTag === "body" || parentTag === "html") {
          break;
        }

        const item = node;
        const sharedSelector = buildSharedItemSelector(item, parent);
        const stableSelector = buildStableItemSelector(item);
        const tagOnly = item.nodeName ? item.nodeName.toLowerCase() : "";

        let itemSelector = sharedSelector || stableSelector || tagOnly;
        if (!itemSelector) {
          node = parent;
          continue;
        }

        let siblings = getDirectMatchingChildren(parent, itemSelector);

        // If the shared selector is too generic (often just "div"), prefer a more specific one.
        if ((itemSelector === tagOnly || siblings.length <= 1) && stableSelector && stableSelector !== itemSelector) {
          const specificSiblings = getDirectMatchingChildren(parent, stableSelector);
          if (specificSiblings.length >= siblings.length) {
            siblings = specificSiblings;
            itemSelector = stableSelector;
          }
        }

        if (siblings.length < 2 && tagOnly) {
          const tagSibs = Array.from(parent.children).filter(
            (ch) => (ch.nodeName || "").toLowerCase() === tagOnly
          );
          if (tagSibs.length > siblings.length) {
            siblings = tagSibs;
            itemSelector = tagOnly;
          }
        }

        let nonEmpty = siblings.filter((s) => (s.innerText || "").trim().length > 0);
        let count = nonEmpty.length;

        if (count >= 2) {
          const avgLike =
            nonEmpty.reduce((sum, s) => sum + Math.max(0, locationLikeScore(s)), 0) / count;
          const parseProbe = nonEmpty.slice(0, Math.min(24, nonEmpty.length));
          const parseableCount = parseProbe.filter((s) => parseManualRecordFromElement(s) != null).length;
          const parseRate = parseProbe.length ? (parseableCount / parseProbe.length) : 0;

          // Reject: one child holds >70% of all text (wrapper, not a list)
          const totalTextLen = nonEmpty.reduce((s, el) => s + (el.innerText || "").trim().length, 0);
          const maxChildLen = Math.max(...nonEmpty.map((el) => (el.innerText || "").trim().length));
          if (totalTextLen > 0 && maxChildLen / totalTextLen > 0.7 && count <= 3) {
            node = parent;
            continue;
          }

          // Reject: container is mostly buttons/links with no address/phone density
          const linkOnlyCount = nonEmpty.filter((el) => {
            const t = (el.innerText || "").trim();
            return t.length < 40 && !PHONE_REGEX.test(t) && !ADDRESS_HINT_REGEX.test(t);
          }).length;
          if (linkOnlyCount > count * 0.8 && avgLike < 1) {
            node = parent;
            continue;
          }

          // Require 4+ siblings, OR 2-3 with strong location evidence
          const accepted =
            (count >= 4 && (avgLike >= 0.8 || parseableCount >= 2 || parseRate >= 0.25)) ||
            (count >= 2 && (avgLike >= 2 || parseableCount >= 2 || parseRate >= 0.6));
          if (!accepted) {
            node = parent;
            continue;
          }

          // Score: cap count bonus to prevent huge wrappers from dominating,
          // and weight location-likeness density heavily.
          const cappedCount = Math.min(count, 60);
          const totalScore = cappedCount * 2 + avgLike * 15;

          // Penalize containers where most children don't look like location cards
          const likelyCards = nonEmpty.filter((s) => locationLikeScore(s) >= 2).length;
          const cardDensity = count > 0 ? likelyCards / count : 0;
          const densityPenalty = cardDensity < 0.3 ? -40 : (cardDensity < 0.5 ? -15 : 0);

          // Penalize section-wrapper containers: children start with a section heading
          // (e.g. "EM Physician Jobs"), not actual location data
          const headingChildren = nonEmpty.filter((s) => {
            const firstLine = cleanMeaningfulLines(((s.innerText || "").split("\n")))[0] || "";
            return NON_DATA_LINE_RE.test(firstLine);
          }).length;
          const sectionHeadingPenalty = headingChildren > count * 0.4 ? -60 : 0;

          // Penalize super-generic tag-only selectors so we don't widen to all nested divs later.
          const selectorPenalty = itemSelector === tagOnly ? 18 : 0;
          const parseBonus = parseableCount * 10 + parseRate * 30;
          const parsePenalty = parseRate < 0.1 ? -60 : (parseRate < 0.2 ? -25 : 0);
          const finalScore =
            totalScore +
            densityPenalty +
            sectionHeadingPenalty -
            selectorPenalty +
            parseBonus +
            parsePenalty;

          if (!best || finalScore > best.totalScore) {
            best = { parent, itemSelector, totalScore: finalScore, count, avgLike };
          }
        } else if (count === 1 && nonEmpty[0] === item) {
          // Single visible card/row preview. Accept it when the picked item itself looks like
          // a location card and the selector is specific enough. This avoids climbing up to a
          // page-level wrapper when the current filter only shows 1 result.
          const only = nonEmpty[0];
          const parseable = parseManualRecordFromElement(only);
          const like = Math.max(0, locationLikeScore(only));
          const itemTextLen = (only.innerText || "").trim().length;
          const parentTextLen = (parent.innerText || "").trim().length;
          const textShare = itemTextLen / Math.max(1, parentTextLen);
          const parentChildren = Array.from(parent.children || []).filter(
            (ch) => (ch.innerText || "").trim().length > 0
          ).length;
          const parentControlCount = parent.querySelectorAll(
            "select, input, button, textarea, [role='combobox'], [role='listbox'], [role='button']"
          ).length;
          const specificSelector = stableSelector || itemSelector || tagOnly;
          const selectorPenalty = (!specificSelector || specificSelector === tagOnly) ? 12 : 0;
          const bigWrapperPenalty = parentChildren > 8 ? 12 : 0;
          const controlPenalty = parentControlCount > 4 ? 8 : parentControlCount * 1.5;

          const reasonable =
            (parseable || like >= 2) &&
            itemTextLen >= 24 &&
            textShare >= 0.2 &&
            (specificSelector !== tagOnly || parentChildren <= 2);

          if (reasonable) {
            const score = like * 15 + (parseable ? 14 : 0) + Math.min(10, Math.floor(itemTextLen / 40)) - selectorPenalty - bigWrapperPenalty - controlPenalty;
            if (!singleBest || score > singleBest.totalScore) {
              singleBest = { parent, itemSelector: specificSelector, totalScore: score };
            }
          }
        }

        node = parent;
      }

      if (best) {
        // Row-trap escape hatch: if the local group is tiny but the same selector
        // appears many times across the page with location-like evidence, widen.
        if (
          best.count <= 3 &&
          typeof best.itemSelector === "string" &&
          /[.#\[]/.test(best.itemSelector)
        ) {
          try {
            const globalMatches = filterNestedCandidateElements(
              Array.from(document.querySelectorAll(best.itemSelector))
                .filter((el) => isVisible(el))
                .filter((el) => getElementText(el, { allowHiddenTextFallback: false }).length > 0)
            );
            const probe = globalMatches.slice(0, Math.min(12, globalMatches.length));
            const evidence = probe.filter((el) => {
              if (parseManualRecordFromElement(el)) return true;
              return Math.max(0, locationLikeScore(el)) >= 2;
            }).length;
            const hasStrongGlobalPattern =
              globalMatches.length >= best.count + 4 &&
              evidence >= Math.max(2, Math.ceil(probe.length * 0.25));

            if (hasStrongGlobalPattern) {
              return { containerEl: document.body, itemSelector: best.itemSelector };
            }
          } catch (e) {}
        }
        try {
          const widened = broadenToDocumentWideItemsIfSinglePage(
            best.parent,
            best.itemSelector,
            document
          );
          if (widened) return widened;
        } catch (e) {}
        return { containerEl: best.parent, itemSelector: best.itemSelector };
      }
      if (singleBest) return { containerEl: singleBest.parent, itemSelector: singleBest.itemSelector, single: true };
      return null;
    }

    function validatePickedContainer(containerEl, itemSelector) {
      if (!containerEl) return { valid: false, count: 0, parsed: 0, items: [], reason: "no_container" };

      let items = getDirectMatchingChildren(containerEl, itemSelector);
      if (!items.length) items = Array.from(containerEl.children || []);
      items = items.filter((el) => (el.innerText || "").trim().length > 0);

      if (items.length === 1) {
        const only = items[0];
        const singleParsed = parseManualRecordFromElement(only);
        const singleLike = Math.max(0, locationLikeScore(only));
        if (!singleParsed && singleLike < 2) {
          const discovered = discoverRepeatingCards(only);
          if (discovered && discovered.length >= 2) {
            items = discovered;
          }
        }
      }

      items = filterNestedCandidateElements(items);

      const parsedRecords = items
        .map((el) => parseManualRecordFromElement(el))
        .filter(Boolean);
      const parsed = parsedRecords.length;
      const parseRate = items.length ? parsed / items.length : 0;

      let valid = false;
      let reason = "";
      if (items.length === 1 && parsed === 1) {
        const rec = parsedRecords[0] || {};
        const hasAddress = hasAddressSignal(rec.raw_text || "");
        if (rec.phone || rec.address || rec.email || hasAddress) {
          valid = true;
        } else {
          reason = "single_item_low_evidence";
        }
      } else if (items.length >= 4 && parsed >= 3) {
        valid = true;
      } else if (items.length >= 2 && parseRate >= 0.6 && parsed >= 2) {
        valid = true;
      } else if (parsed >= 3) {
        const sampleText = items.slice(0, 6).map((el) => (el.innerText || "").trim()).join(" ");
        const hasPhone = PHONE_REGEX.test(sampleText);
        const hasAddr = hasAddressSignal(sampleText);
        if (hasPhone || hasAddr) valid = true;
        else reason = "low_structure_evidence";
      } else if (items.length >= 2 && parsed >= 1) {
        if (parseRate >= 0.5) valid = true;
        else reason = "low_parse_rate";
      } else {
        reason = parsed === 0 ? "no_parseable_items" : "too_few_items";
      }

      const previewNames = [];
      const previewItems = items.length <= 6 ? items : [...items.slice(0, 3), ...items.slice(-3)];
      for (const el of previewItems) {
        const rec =
          parseManualRecordFromElement(el) ||
          buildFallbackRecordFromElement(el, window.location.href);
        if (rec) previewNames.push((rec.name || rec.raw_text || "").slice(0, 60));
      }

      return { valid, count: items.length, parsed, parseRate, items, previewNames, reason };
    }


    let lastRecordsContainer = null;


    // ---------- Resume state (select mode) ----------
    const LS_KEY = "location_scraper_resume_state_v2";

    function saveState(state) {
      try { sessionStorage.setItem(LS_KEY, JSON.stringify(state)); } catch (e) { }
    }

    function loadState() {
      try {
        const raw = sessionStorage.getItem(LS_KEY);
        return raw ? JSON.parse(raw) : null;
      } catch (e) { return null; }
    }

    function clearState() {
      try { sessionStorage.removeItem(LS_KEY); } catch (e) { }
    }

    // State-links config key in sessionStorage
    const STATE_LINKS_CONFIG_KEY = "__ls_state_links_cfg";
    const STATE_LINKS_RUNTIME_KEY = "__ls_state_links_runtime_v1";
    const STATE_LINKS_MANUAL_SETUP_KEY = "__ls_state_links_manual_setup";

    // state-links runtime globals
    let stateLinksCardPattern = null;      // { tag, classes[] }
    let stateLinksInnerLinkPattern = null; // { tag, classes[] }
    let stateLinksHasInnerLinks = false;

    // ---------- Basic helpers ----------

    async function sleep(ms) {
      const total = Math.max(0, Number(ms) || 0);
      const started = Date.now();
      while (Date.now() - started < total) {
        await checkPause();
        const remaining = total - (Date.now() - started);
        await new Promise((resolve) => setTimeout(resolve, Math.min(200, Math.max(0, remaining))));
      }
    }

    function isVisible(el) {
      if (!el) return false;

      const ownerDoc = el.ownerDocument || null;
      const isLiveElement =
        ownerDoc === document &&
        !!document.documentElement &&
        document.documentElement.contains(el);

      // Fetched / detached documents do not have layout metrics. Treat them as visible
      // so heuristics can still evaluate pagination, link groups, and cards.
      if (!isLiveElement) return true;

      if (el.offsetParent === null) return false;
      const r = el.getBoundingClientRect?.();
      if (r && (r.width === 0 || r.height === 0)) return false;
      const style = window.getComputedStyle(el);
      return (
        style.visibility !== "hidden" &&
        style.display !== "none" &&
        style.opacity !== "0"
      );
    }

    function isDisabled(el) {
      if (!el) return true;
      if (el.disabled) return true;
      if (el.getAttribute?.("disabled") != null) return true;
      const aria = (el.getAttribute?.("aria-disabled") || "").toLowerCase();
      if (aria === "true") return true;
      const cls = (el.className || "").toString();
      if (/(disabled|is-disabled|coveo-disabled)/i.test(cls)) return true;
      const style = window.getComputedStyle(el);
      if (style.pointerEvents === "none") return true;
      return false;
    }

    function normalize(str) {
      return (str || "").toLowerCase().replace(/\s+/g, " ").trim();
    }

    function recordKey(rec) {
      const name = normalize(rec.name);
      const address = normalize(rec.address);
      const phone = normalize(rec.phone);
      // When we have at least address OR phone, the standard key is unique enough.
      if (address || phone) {
        return [name, address, phone].join("|");
      }
      // Fallback: if only a name was parsed (no contact info), use the full raw text
      // so cards that merely share a name are NOT incorrectly collapsed into one record.
      return normalize(rec.raw_text || name);
    }

    // ==== CLEAN EXPORT HELPERS ====

    const JUNK_NAME_PATTERNS = [
      /\bfaq\b/i,
      /\bfrequently asked questions?\b/i,
      /\bprivacy\b/i,
      /\bterms\b/i,
      /\bcookie\b/i,
      /\bhelp\b/i,
      /\bsupport\b/i,
      /\baccessibility\b/i,
      /\bnearby stores?\b/i,
      /\bview all stores?\b/i,
      /\bstore details?\b/i,
      /\bdirections?\b/i,
      /\bget directions?\b/i,
      /\bopen until\b/i,
      /\bclosed\b/i,
      /\bhours?\b/i,
      /\bfacebook\b/i,
      /\brecent reviews?\b/i,
      /\breviews?\b/i,
      /\bexplore\b/i,
      /\bexplore more\b/i,
      /^share$/i,
      /^share this location$/i,
      /^share location$/i,
      // Navigation / UI elements
      /^all stores$/i,
      /^find items/i,
      /^find a store/i,
      /^top deals$/i,
      /^deal of the day$/i,
      /^view store page$/i,
      /^view store$/i,
      /^back to /i,
      /^submit$/i,
      /^search$/i,
      /^toggle /i,
      /^menu$/i,
      /^sign in$/i,
      /^log in$/i,
      /^my account$/i,
      /^cart$/i,
      // Product categories (not locations)
      /^computers & tablets$/i,
      /^tv & home theater$/i,
      /^video games$/i,
      /^cell phones$/i,
      /^audio$/i,
      /^appliances$/i,
      /^smart home/i,
      /^cameras/i,
      /^wearable/i,
      /^health/i,
      /^home, furniture/i,
      /^toys, games/i,
      // Services / features (not locations)
      /^apple authorized/i,
      /^geek squad$/i,
      /^trade-in$/i,
      /^get connected$/i,
      /^shop with an expert$/i,
      /^shop open box$/i,
      /^products and services$/i,
      /^specialty shops/i,
      /^services offered/i,
      // Footer / legal
      /\bin-store pricing may vary\b/i,
      /\bprices and offers are subject\b/i,
      /\ball rights reserved\b/i,
      /\bcopyright\b/i,
      /\bterms & conditions\b/i,
      /\bprivacy policy\b/i,
      /\bdo not sell my\b/i,
      /\btargeted advertising\b/i,
      /\bcalifornia supply chain\b/i,
      /\banalytics\s*Q\b/i,
      // Social / reviews
      /^instagram/i,
      /^twitter/i,
      /^response from /i,
      /\binstagram:\s*@/i,
      /\btwitter\/x:\s*@/i,
      // Rating fragments
      /^\d+\.\d+\s*\($/,
      /^\d+\s*reviews?\)?$/i,
      // URLs as names
      /^https?:\/\//i,
      /^www\./i,
      /\.com$/i,
      /\.org$/i,
      /\.net$/i,
      // Generic content fragments
      /^on this page/i,
      /^more to explore/i,
      /^save with open/i,
      /^see what/i,
      /^visit our /i,
      /^check your /i,
      /^order & purchases$/i,
      /^payment options$/i,
      /^rewards & membership$/i,
      /^partnerships$/i,
      /^about best buy$/i,
      /^corporate information$/i,
      /^careers$/i
    ];

    const ADDRESS_HINT_RE =
      /\b(?:[\p{N}]{1,6}(?:[-/][\p{N}]{1,6})?\s+)?[\p{L}\p{N}.'#/\-]+(?:\s+[\p{L}\p{N}.'#/\-]+){0,10}\s+(?:street|st|avenue|ave|road|rd|boulevard|blvd|lane|ln|drive|dr|way|court|ct|circle|cir|highway|hwy|parkway|pkwy|place|pl|suite|ste|unit|floor|fl|block|sector|phase|colony|nagar|district|locality|estate|complex)\b/iu;

    const CITY_STATE_ZIP_RE =
      /,\s*[\p{L}][\p{L}\p{M} .'-]{1,40}(?:,\s*[\p{L}][\p{L}\p{M} .'-]{1,40}){0,4}(?:\s+[\p{L}\p{N}][\p{L}\p{N}\- ]{2,10})?(?:\b|$)/u;

    function cleanInlineWhitespace(value) {
      return String(value || "").replace(/\s+/g, " ").trim();
    }

    function normalizeStoreName(value) {
      let s = cleanInlineWhitespace(value);
      s = s.replace(/\s*\([^)]*\)\s*$/g, "").trim(); // remove trailing counts like (22)
      s = s.replace(/\s*[-|]\s*(directions|hours|store details|view store)\s*$/i, "").trim();
      return s;
    }

    function looksLikeJunkName(value) {
      const s = cleanInlineWhitespace(value);
      if (!s) return true;
      if (s.length < 2) return true;
      return JUNK_NAME_PATTERNS.some((re) => re.test(s));
    }

    function looksLikeAddressOnlyName(name) {
      const s = cleanInlineWhitespace(name);
      if (!s) return false;
      if (!hasDigit(s)) return false;
      const hasStreetHint = ADDRESS_HINT_RE.test(s) || ADDRESS_HINT_REGEX.test(s);
      const hasPostal = hasPostalLikeToken(s);
      const hasStateZip = CITY_STATE_ZIP_RE.test(s) || hasCityStateSignal(s);
      const hasNumberContext = hasAddressNumberContext(s);
      return hasStreetHint || (hasPostal && hasStateZip) || (hasNumberContext && (hasPostal || hasStateZip));
    }

    function splitNameAndAddress(rawName, rawAddress, rawText) {
      let name = cleanInlineWhitespace(rawName);
      let address = cleanInlineWhitespace(rawAddress);

      const combined = cleanInlineWhitespace(
        [name, address, rawText || ""].filter(Boolean).join(" ")
      );

      // If address already looks good, just clean the name.
      if (address && (hasAddressSignal(address) || ADDRESS_HINT_RE.test(address) || CITY_STATE_ZIP_RE.test(address))) {
        name = normalizeStoreName(name.replace(address, " "));
        return { name, address };
      }

      // Address leaked into name: split at first street-like token.
      const addrMatch = name.match(ADDRESS_HINT_RE);
      if (addrMatch) {
        const idx = addrMatch.index || 0;
        const extracted = name.slice(idx).trim();
        const left = name.slice(0, idx).trim();
        if (left) name = left;
        if (!address) address = extracted;
      }

      // Fill from combined raw text when missing.
      if (!address) {
        const addrCandidates = combined
          .split(/\s*\|\s*|;\s*/)
          .map((part) => cleanInlineWhitespace(part))
          .filter((part) => part && part.length >= 8 && part.length <= 180 && hasAddressSignal(part));
        if (addrCandidates.length) address = addrCandidates[0];
      }

      // Remove address from name again if still duplicated.
      if (address) {
        const escaped = address.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        name = cleanInlineWhitespace(name.replace(new RegExp(escaped, "i"), " "));
      }

      name = normalizeStoreName(name);

      return { name, address };
    }

    function canonicalAddress(value) {
      return cleanInlineWhitespace(value);
    }

    function extractCoreAddress(value) {
      // Extract just the core street address from potentially long text.
      // For "4863 Montgomery Hwy, Dothan, AL 36303, GEEK SQUADBest Buy..."
      // returns "4863 montgomery hwy dothan al 36303".
      const t = cleanInlineWhitespace(value).toLowerCase();
      if (!t) return "";
      // Try to find City State ZIP and cut there
      const csz = t.match(/[\p{L}][\p{L} .'-]{1,40},?\s+[a-z]{2}\s+\d{5}(?:-\d{4})?/u);
      if (csz) {
        return t.slice(0, csz.index + csz[0].length)
          .replace(/[^a-z0-9\s]/g, " ")
          .replace(/\s+/g, " ")
          .trim();
      }
      // Try to find a postal code and cut there
      const postal = t.match(/\b\d{5,6}(?:[-\s]\d{3,4})?\b/);
      if (postal) {
        return t.slice(0, postal.index + postal[0].length)
          .replace(/[^a-z0-9\s]/g, " ")
          .replace(/\s+/g, " ")
          .trim();
      }
      // Fallback: first 120 chars
      return t.slice(0, 120)
        .replace(/[^a-z0-9\s]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    }

    function canonicalKey(rec) {
      // Use ADDRESS-ONLY dedup so that multiple records scraped from
      // different parts of the same page (e.g. "GEEK SQUAD" header,
      // "Best Buy Dothan" card, "Find Items" blob) that share the same
      // physical address are collapsed into one row.
      const address = extractCoreAddress(rec.address || "");
      if (address && address.length >= 10) {
        return address;
      }
      // Fallback for records without a strong address: use name + address
      const name = normalizeStoreName(rec.name || "").toLowerCase();
      return [name, address].join("|");
    }

    // ── Positive-signal location scoring ──────────────────────────────
    // Instead of trying to enumerate infinite junk patterns (blacklist),
    // this algorithm scores each candidate on how much it LOOKS LIKE a
    // real physical location.  Unknown/novel junk naturally scores low
    // because it lacks the positive signals.  Real locations naturally
    // score high regardless of the specific website's chrome.

    // Precise US street address: "5201 Highway 280" / "4863 Montgomery Hwy"
    const REAL_STREET_RE = /\b\d{1,6}(?:[-/]\d{1,4})?\s+[\w\s.'\-]{2,40}\s+(?:street|st\.?|avenue|ave\.?|road|rd\.?|boulevard|blvd\.?|drive|dr\.?|lane|ln\.?|highway|hwy\.?|court|ct\.?|place|pl\.?|parkway|pkwy\.?|way|circle|cir\.?|terrace|trail|pike|square|sq\.?|loop|run|path|ridge|crossing|crescent|vista|row|pass|cove|glen|meadow|alley|aly)\b/i;
    // City, State ZIP: "Birmingham, AL 35242" / "Tyler TX 75701"
    const CITY_STATE_ZIP_FULL_RE = /[\p{L}][\p{L}\p{M} .'-]{1,40},?\s+[A-Z]{2}\s+\d{5}(?:-\d{4})?/u;
    // International: "Sector 12A, Gurugram - 122001" / "Civil Lines, Delhi 110001"
    const INTL_ADDR_RE = /\b(?:no\.?\s*)?[\d]{1,6}[-/]?[\d]{0,4}\s*,?\s*[\w\s.'-]{2,40},\s*[\w\s.'-]{2,30}\s*[-–]?\s*\d{4,6}\b/i;

    function scoreLocationRecord(rec) {
      if (!rec) return -100;
      const name = normalizeStoreName(rec.name || "");
      const address = cleanInlineWhitespace(rec.address || "");
      const rawText = cleanInlineWhitespace(rec.raw_text || rec.text || rec.card_text || "");
      const combined = address || rawText;

      let score = 0;

      // ── Positive signals ──
      // Has a recognizable street number + street type
      if (REAL_STREET_RE.test(combined))                     score += 40;
      // Has City, State ZIP pattern (US)
      if (CITY_STATE_ZIP_FULL_RE.test(combined))             score += 30;
      // Has any postal/ZIP code
      if (hasPostalLikeToken(combined))                      score += 20;
      // Has international address pattern
      if (INTL_ADDR_RE.test(combined))                       score += 25;
      // Has a city-comma-state/locality chain
      if (CITY_STATE_RE.test(address) || hasCityStateSignal(address)) score += 15;
      // Has a phone number in raw text (locations usually have one)
      if (PHONE_REGEX.test(rawText))                         score += 8;
      // Address is compact (real addresses are under ~200 chars)
      if (address && address.length > 10 && address.length < 200) score += 10;
      // Name is a plausible business name (short, not a sentence)
      if (name.length >= 3 && name.length <= 80)             score += 5;
      // Address has basic address-keyword signal
      if (address && hasAddressSignal(address))              score += 12;
      // Has email or website (profile-style record)
      if (rec.website || rec.email)                          score += 15;

      // ── Negative signals (proportional penalties) ──
      // Address is way too long (page content, not an address)
      if (address.length > 400)                              score -= 50;
      if (address.length > 200)                              score -= 15;
      // Raw text is enormous (entire page captured)
      if (rawText.length > 2000)                             score -= 40;
      if (rawText.length > 800)                              score -= 10;
      // Name is too long (probably a sentence or paragraph)
      if (name.length > 100)                                 score -= 25;
      // Name is empty or trivially short
      if (!name || name.length < 2)                          score -= 30;
      // Address has zero street/postal signal
      if (address && !hasAddressSignal(address) && !hasPostalLikeToken(address) &&
          !REAL_STREET_RE.test(address) && !CITY_STATE_RE.test(address))
                                                             score -= 30;
      // Multiple sentences in address (reviews, FAQ, marketing)
      const sentenceCount = (address.match(/[.!?]\s+[A-Z]/g) || []).length;
      if (sentenceCount >= 2)                                score -= 20;
      if (sentenceCount >= 4)                                score -= 20;

      return score;
    }

    function likelyValidRecord(rec) {
      if (!rec) return false;
      const name = normalizeStoreName(rec.name || "");
      // Keep the junk-name pattern list as a fast pre-filter (cheap check),
      // but the real gate is the score.
      if (looksLikeJunkName(name)) return false;
      if (!name) return false;
      // Score the record — threshold 35 is calibrated so that a record with
      // a real street address (40 pts) + compact length (10 pts) easily passes,
      // while a record with no street signal (-30 pts) + long text (-15 pts)
      // is rejected even if it accidentally has a postal code (+20 pts).
      return scoreLocationRecord(rec) >= 35;
    }

    function cleanAndDedupeRecords(records) {
      const out = [];
      const bestByKey = new Map(); // key → { index, score }

      for (const item of records || []) {
        const rec = { ...(item || {}) };

        // remove phone permanently
        delete rec.phone;
        delete rec.telephone;
        delete rec.tel;
        delete rec.contact;

        const rawText = cleanInlineWhitespace(
          rec.raw_text || rec.text || rec.card_text || ""
        );

        const originalAddress = cleanInlineWhitespace(rec.address || "");
        const split = splitNameAndAddress(rec.name, originalAddress, rawText);
        rec.name = split.name;
        // Keep explicit address as-is (aside from whitespace cleanup). Only backfill if missing.
        rec.address = originalAddress || cleanInlineWhitespace(split.address || "");

        rec.state = cleanInlineWhitespace(rec.state || "");
        rec.source_url = cleanInlineWhitespace(rec.source_url || rec.page_url || rec.url || "");

        if (!likelyValidRecord(rec)) continue;

        const key = canonicalKey(rec);
        const score = scoreLocationRecord(rec);

        // Address-based dedup: keep the highest-scoring record for each
        // canonical address.  This ensures "Best Buy Dothan" (score 105)
        // wins over "GEEK SQUAD" (score 105) when both share
        // "4863 Montgomery Hwy, Dothan AL 36303" — and the first one with
        // the best name is preferred.
        const existing = bestByKey.get(key);
        if (existing) {
          // Prefer shorter, cleaner names at equal score
          const existingNameLen = (out[existing.index]?.name || "").length;
          const newNameLen = (rec.name || "").length;
          const betterScore = score > existing.score;
          const equalScoreBetterName = score === existing.score && newNameLen > 3 &&
            newNameLen < existingNameLen && !/^(view|all|find|top|geek)/i.test(rec.name);
          if (betterScore || equalScoreBetterName) {
            // Replace the existing record with this better one
            out[existing.index] = {
              name: rec.name,
              address: rec.address,
              state: rec.state,
              source_url: rec.source_url,
              lat: Number.isFinite(Number(rec.lat)) ? Number(rec.lat) : "",
              lng: Number.isFinite(Number(rec.lng)) ? Number(rec.lng) : "",
              provider: cleanInlineWhitespace(rec.provider || ""),
              extract_mode: cleanInlineWhitespace(rec.extract_mode || ""),
              confidence: cleanInlineWhitespace(rec.confidence || ""),
              frame_id: Number.isFinite(Number(rec.frame_id)) ? Math.floor(Number(rec.frame_id)) : "",
              map_index: Number.isFinite(Number(rec.map_index)) ? Math.floor(Number(rec.map_index)) : "",
              source_kind: cleanInlineWhitespace(rec.source_kind || "")
            };
            bestByKey.set(key, { index: existing.index, score: Math.max(score, existing.score) });
          }
          continue;
        }

        const idx = out.length;
        bestByKey.set(key, { index: idx, score: score });

        out.push({
          name: rec.name,
          address: rec.address,
          state: rec.state,
          source_url: rec.source_url,
          lat: Number.isFinite(Number(rec.lat)) ? Number(rec.lat) : "",
          lng: Number.isFinite(Number(rec.lng)) ? Number(rec.lng) : "",
          provider: cleanInlineWhitespace(rec.provider || ""),
          extract_mode: cleanInlineWhitespace(rec.extract_mode || ""),
          confidence: cleanInlineWhitespace(rec.confidence || ""),
          frame_id: Number.isFinite(Number(rec.frame_id)) ? Math.floor(Number(rec.frame_id)) : "",
          map_index: Number.isFinite(Number(rec.map_index)) ? Math.floor(Number(rec.map_index)) : "",
          source_kind: cleanInlineWhitespace(rec.source_kind || "")
        });
      }

      return out;
    }

    function toExportRow(rec) {
      return {
        name: rec.name || "",
        address: rec.address || "",
        state: rec.state || "",
        source_url: rec.source_url || "",
        lat: rec.lat === 0 || rec.lat ? rec.lat : "",
        lng: rec.lng === 0 || rec.lng ? rec.lng : "",
        provider: rec.provider || "",
        extract_mode: rec.extract_mode || "",
        confidence: rec.confidence || "",
        frame_id: rec.frame_id === 0 || rec.frame_id ? rec.frame_id : "",
        map_index: rec.map_index === 0 || rec.map_index ? rec.map_index : "",
        source_kind: rec.source_kind || ""
      };
    }

    function buildCleanExportRows(records) {
      return cleanAndDedupeRecords(records).map((r) => toExportRow(r));
    }

    const EXPORT_COLUMNS = [
      "name",
      "address",
      "state"
    ];

    function sanitizeRecordsForExport(records) {
      // Compatibility wrapper delegates to cleanAndDedupeRecords
      // but also passes through records that have no address (for backward compat with
      // simple manual-picker mode which may not always have addresses).
      const list = Array.isArray(records) ? records : [];
      const seen = new Set();
      const finalRecords = [];

      for (const rec of list) {
        if (!rec) continue;
        const name = normalize(rec.name);
        const raw = normalize(rec.raw_text);
        const address = normalize(rec.address);
        const hasCityState = hasCityStateSignal(rec.raw_text || "");

        if (!name && !address && !hasCityState) continue;

        if (
          /^(faq|faqs|help|help center|customer service|support|contact us|about us|about|privacy policy|privacy|terms|terms of use|terms and conditions|learn more|view details|details|more info|get directions|directions|book now|schedule|appointments?|visit site|facebook|recent reviews?|reviews?|explore|explore more)$/.test(name)
        ) {
          continue;
        }

        if (
          /(faq|frequently asked questions|privacy policy|terms and conditions|customer service|help center|support center)/.test(raw) &&
          !address &&
          !hasCityState
        ) {
          continue;
        }

        // Dedup by name + address (patch 6)
        const dedupeKey = `${normalizeStoreName(rec.name || "").toLowerCase()}|${canonicalAddress(rec.address || "").toLowerCase()}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);

        finalRecords.push(rec);
      }

      return finalRecords;
    }

    const EXCEL_MAX_CELL_TEXT = 32767;

    function truncateForExcelCell(value) {
      const text = value == null ? "" : String(value);
      if (text.length <= EXCEL_MAX_CELL_TEXT) return text;
      return text.slice(0, EXCEL_MAX_CELL_TEXT);
    }

    function sanitizeRecordsForExcel(records) {
      const list = Array.isArray(records) ? records : [];
      return list.map((rec) => {
        const out = {};
        for (const key of Object.keys(rec || {})) {
          const val = rec[key];
          if (val == null) {
            out[key] = val;
            continue;
          }
          if (typeof val === "string") {
            out[key] = truncateForExcelCell(val);
            continue;
          }
          if (typeof val === "number" || typeof val === "boolean") {
            out[key] = val;
            continue;
          }
          try {
            out[key] = truncateForExcelCell(JSON.stringify(val));
          } catch (e) {
            out[key] = truncateForExcelCell(val);
          }
        }
        return out;
      });
    }

    function safeConsoleCall(method, ...args) {
      try {
        if (typeof console === "undefined" || !console) return;
        const fn = console[method];
        if (typeof fn !== "function") return;
        fn.apply(console, args);
      } catch (e) {}
    }

    function log(msg) {
      safeConsoleCall("log", "[LocationScraper]", msg);
    }

    function safeConsoleError(...args) {
      safeConsoleCall("log", "[LocationScraper caught]", ...args);
    }

    let scraping = false;
    let scrapedData = [];

    const LS_UI_STYLE_ID = "location-scraper-ui-styles";
    const LS_TOAST_STACK_ID = "location-scraper-toast-stack";
    const LS_NAV_INTENT_KEY = "__ls_resume_navigation_intent_v2";
    const LS_NAV_INTENT_TTL_MS = 120000;

    function ensureUiStyles() {
      if (document.getElementById(LS_UI_STYLE_ID)) return;
      const style = document.createElement("style");
      style.id = LS_UI_STYLE_ID;
      style.textContent = `
        .ls-ui-host, .ls-ui-host *, .ls-ui-host *::before, .ls-ui-host *::after { box-sizing: border-box !important; }
        .ls-ui-host {
          font-family: Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif !important;
          color: #0f172a !important;
          text-transform: none !important;
          letter-spacing: normal !important;
          font-style: normal !important;
          -webkit-font-smoothing: antialiased;
          text-rendering: optimizeLegibility;
        }
        .ls-ui-modal, .ls-ui-modal *,
        .ls-ui-toast, .ls-ui-toast *,
        .ls-status-overlay, .ls-status-overlay *,
        .ls-pick-hud, .ls-pick-hud * {
          font-family: Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif !important;
        }
        .ls-ui-backdrop {
          position: fixed;
          inset: 0;
          z-index: 2147483646;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 20px;
          background: rgba(15, 23, 42, 0.56);
          backdrop-filter: blur(6px);
        }
        .ls-ui-modal {
          width: min(520px, calc(100vw - 32px));
          border-radius: 22px;
          background: linear-gradient(180deg, rgba(255,255,255,0.98), rgba(248,250,252,0.98));
          border: 1px solid rgba(148, 163, 184, 0.24);
          box-shadow: 0 28px 90px rgba(15, 23, 42, 0.28);
          overflow: hidden;
          color: #0f172a !important;
        }
        .ls-ui-modal__header {
          padding: 18px 20px 10px;
          background: linear-gradient(135deg, #eff6ff 0%, #ffffff 100%);
          border-bottom: 1px solid rgba(148, 163, 184, 0.16);
        }
        .ls-ui-modal__eyebrow {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          padding: 6px 10px;
          border-radius: 999px;
          background: #dbeafe;
          color: #1d4ed8;
          font-size: 11px;
          font-weight: 800;
          letter-spacing: 0.08em;
          text-transform: uppercase;
        }
        .ls-ui-modal__title {
          margin: 12px 0 0;
          font-size: 20px;
          line-height: 1.2;
          font-weight: 800;
          letter-spacing: -0.03em;
          color: #0f172a !important;
        }
        .ls-ui-modal__body {
          padding: 18px 20px 20px;
        }
        .ls-ui-modal__text {
          margin: 0;
          white-space: pre-wrap;
          color: #334155;
          font-size: 14px;
          line-height: 1.65;
          font-weight: 600;
          text-transform: none !important;
        }
        .ls-ui-modal__actions {
          display: flex;
          gap: 12px;
          margin-top: 18px;
        }
        .ls-ui-btn {
          appearance: none;
          border: none;
          border-radius: 14px;
          padding: 12px 16px;
          font-size: 14px;
          font-weight: 800;
          line-height: 1.2;
          text-transform: none !important;
          letter-spacing: normal !important;
          font-style: normal !important;
          cursor: pointer;
          transition: transform 120ms ease, box-shadow 120ms ease, opacity 120ms ease;
        }
        .ls-ui-btn:hover { transform: translateY(-1px); }
        .ls-ui-btn:active { transform: translateY(0); }
        .ls-ui-btn--primary {
          flex: 1;
          background: linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%);
          color: #fff !important;
          box-shadow: 0 16px 30px rgba(37, 99, 235, 0.24);
        }
        .ls-ui-btn--secondary {
          flex: 1;
          background: #eef2ff;
          color: #1e3a8a !important;
          border: 1px solid rgba(99, 102, 241, 0.18);
        }
        .ls-ui-toast-stack {
          position: fixed;
          top: 18px;
          left: 50%;
          transform: translateX(-50%);
          display: flex;
          flex-direction: column;
          gap: 10px;
          width: min(520px, calc(100vw - 28px));
          z-index: 2147483647;
          pointer-events: none;
        }
        .ls-ui-toast {
          pointer-events: none;
          padding: 14px 16px;
          border-radius: 18px;
          color: #eff6ff;
          background: linear-gradient(135deg, rgba(15,23,42,0.98), rgba(30,41,59,0.98));
          box-shadow: 0 20px 40px rgba(15, 23, 42, 0.2);
          border: 1px solid rgba(148, 163, 184, 0.15);
          opacity: 0;
          transform: translateY(-6px);
          transition: opacity 180ms ease, transform 180ms ease;
          white-space: pre-wrap;
          line-height: 1.5;
          font-size: 13px;
        }
        .ls-ui-toast.is-visible { opacity: 1; transform: translateY(0); }
        .ls-ui-toast--success { background: linear-gradient(135deg, rgba(5,150,105,0.98), rgba(4,120,87,0.98)); }
        .ls-ui-toast--warning { background: linear-gradient(135deg, rgba(180,83,9,0.98), rgba(146,64,14,0.98)); }
        .ls-ui-toast--danger { background: linear-gradient(135deg, rgba(185,28,28,0.98), rgba(153,27,27,0.98)); }
        .ls-status-overlay {
          position: fixed;
          right: 18px;
          bottom: 18px;
          z-index: 2147483645;
          width: min(360px, calc(100vw - 24px));
          border-radius: 20px;
          padding: 16px;
          color: #e2e8f0;
          background: linear-gradient(180deg, rgba(15,23,42,0.98), rgba(30,41,59,0.98));
          border: 1px solid rgba(148, 163, 184, 0.16);
          box-shadow: 0 24px 60px rgba(15, 23, 42, 0.35);
          pointer-events: auto;
        }
        .ls-status-overlay__top {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          margin-bottom: 10px;
        }
        .ls-status-overlay__title {
          font-size: 14px;
          font-weight: 800;
          letter-spacing: -0.02em;
        }
        .ls-status-overlay__pill {
          display: inline-flex;
          align-items: center;
          padding: 5px 8px;
          border-radius: 999px;
          background: rgba(37, 99, 235, 0.18);
          color: #bfdbfe;
          font-size: 10px;
          font-weight: 800;
          letter-spacing: 0.08em;
          text-transform: uppercase;
        }
        .ls-status-overlay__bar {
          height: 8px;
          border-radius: 999px;
          background: rgba(148, 163, 184, 0.2);
          overflow: hidden;
        }
        .ls-status-overlay__bar > span {
          display: block;
          height: 100%;
          width: 0%;
          border-radius: 999px;
          background: linear-gradient(135deg, #22c55e 0%, #14b8a6 100%);
          transition: width 220ms ease;
        }
        .ls-status-overlay__text {
          margin-top: 12px;
          color: #cbd5e1;
          font-size: 12.5px;
          line-height: 1.5;
        }
        .ls-status-overlay__main {
          color: #f8fafc;
          font-weight: 700;
          margin-bottom: 2px;
        }
        .ls-status-overlay__sub { opacity: 0.88; }
        .ls-status-overlay__live {
          margin-top: 4px;
          color: rgba(203, 213, 225, 0.72);
          font-size: 11px;
          line-height: 1.35;
          font-weight: 500;
          letter-spacing: 0.01em;
        }
        .ls-status-overlay__controls {
          display: flex;
          gap: 8px;
          margin-top: 14px;
        }
        .ls-status-overlay__controls button {
          appearance: none;
          border: none;
          border-radius: 12px;
          padding: 10px 12px;
          cursor: pointer;
          font-size: 12px;
          font-weight: 800;
          text-transform: none !important;
          letter-spacing: normal !important;
          font-style: normal !important;
        }
        .ls-status-overlay__cancel {
          flex: 1;
          background: #ef4444;
          color: #fff !important;
        }
        .ls-status-overlay__pause { flex: 1; background: #facc15; color: #111827 !important; }
        .ls-status-overlay__downloads {
          flex: 1.45;
          display: flex;
          gap: 8px;
        }
        .ls-status-overlay__downloads button:first-child { flex: 1; background: #2563eb; color: #fff !important; }
        .ls-status-overlay__downloads button:last-child { flex: 1; background: #10b981; color: #fff !important; }
        .ls-pick-hud {
          position: fixed;
          top: 18px;
          left: 50%;
          transform: translateX(-50%);
          z-index: 2147483647;
          width: min(620px, calc(100vw - 24px));
          border-radius: 22px;
          background: linear-gradient(135deg, rgba(15,23,42,0.98), rgba(30,41,59,0.98));
          color: #e2e8f0;
          border: 1px solid rgba(148, 163, 184, 0.16);
          box-shadow: 0 26px 70px rgba(15, 23, 42, 0.34);
          padding: 16px;
          pointer-events: none;
        }
        .ls-pick-hud__eyebrow {
          display: inline-flex;
          align-items: center;
          padding: 6px 10px;
          border-radius: 999px;
          background: rgba(34, 197, 94, 0.14);
          color: #86efac;
          font-size: 10px;
          font-weight: 800;
          letter-spacing: 0.08em;
          text-transform: uppercase;
        }
        .ls-pick-hud__title {
          margin: 10px 0 6px;
          color: #f8fafc;
          font-size: 18px;
          font-weight: 800;
          letter-spacing: -0.03em;
        }
        .ls-pick-hud__body {
          margin: 0;
          white-space: pre-wrap;
          color: #cbd5e1;
          font-size: 13.5px;
          line-height: 1.6;
        }
        .ls-pick-hud__tip {
          margin-top: 12px;
          padding-top: 12px;
          border-top: 1px solid rgba(148, 163, 184, 0.14);
          color: #93c5fd;
          font-size: 12px;
          font-weight: 700;
        }
        /* Notion consistency override */
        .ls-ui-modal {
          border-radius: 12px;
          background: #ffffff;
          border: 1px solid #e8e6e2;
          box-shadow: 0 12px 34px -26px rgba(15, 15, 15, 0.3);
          color: #191919 !important;
        }
        .ls-ui-modal__header {
          background: #f7f7f5;
          border-bottom: 1px solid #ecebe8;
        }
        .ls-ui-modal__eyebrow {
          background: #edf3ff;
          color: #3566cc;
          letter-spacing: 0;
          text-transform: none;
          font-weight: 700;
        }
        .ls-ui-modal__title {
          color: #111111 !important;
          font-size: 18px;
          letter-spacing: -0.02em;
          font-weight: 700;
        }
        .ls-ui-modal__text {
          color: #5f5b54;
          font-size: 13px;
          line-height: 1.55;
          font-weight: 500;
        }
        .ls-ui-btn {
          border-radius: 8px;
          font-weight: 700;
          padding: 10px 14px;
        }
        .ls-ui-btn--primary {
          background: #111111;
          color: #ffffff !important;
          box-shadow: none;
        }
        .ls-ui-btn--secondary {
          background: #ffffff;
          color: #242424 !important;
          border: 1px solid #dddad3;
        }
        .ls-ui-toast {
          border-radius: 10px;
          background: #ffffff;
          color: #232323;
          border: 1px solid #e8e6e2;
          box-shadow: 0 12px 24px -20px rgba(15, 15, 15, 0.22);
          font-size: 12.5px;
          line-height: 1.5;
        }
        .ls-ui-toast--success,
        .ls-ui-toast--warning,
        .ls-ui-toast--danger {
          background: #ffffff;
          color: #232323;
        }
        .ls-status-overlay {
          border-radius: 12px;
          background: #ffffff;
          color: #2a2926;
          border: 1px solid #e8e6e2;
          box-shadow: 0 12px 34px -24px rgba(15, 15, 15, 0.24);
        }
        .ls-status-overlay__title,
        .ls-status-overlay__main {
          color: #171717;
          letter-spacing: -0.01em;
        }
        .ls-status-overlay__pill {
          background: #f7f7f5;
          color: #5f5b54;
          border: 1px solid #e4e2dd;
          letter-spacing: 0;
          text-transform: none;
          font-weight: 700;
        }
        .ls-status-overlay__bar {
          background: #ecebe8;
        }
        .ls-status-overlay__bar > span {
          background: #111111;
        }
        .ls-status-overlay__text,
        .ls-status-overlay__sub,
        .ls-status-overlay__live {
          color: #646059;
          opacity: 1;
          letter-spacing: 0;
        }
        .ls-status-overlay__controls button {
          border-radius: 8px;
          font-weight: 700;
        }
        .ls-status-overlay__cancel,
        .ls-status-overlay__pause,
        .ls-status-overlay__downloads button:first-child,
        .ls-status-overlay__downloads button:last-child {
          background: #111111;
          color: #ffffff !important;
          border: 1px solid #111111;
        }
        .ls-pick-hud {
          border-radius: 12px;
          background: #ffffff;
          color: #2a2926;
          border: 1px solid #e8e6e2;
          box-shadow: 0 12px 34px -24px rgba(15, 15, 15, 0.24);
        }
        .ls-pick-hud__eyebrow {
          background: #f7f7f5;
          color: #5f5b54;
          letter-spacing: 0;
          text-transform: none;
          font-weight: 700;
        }
        .ls-pick-hud__title {
          color: #171717;
          font-size: 16px;
          letter-spacing: -0.01em;
        }
        .ls-pick-hud__body,
        .ls-pick-hud__tip {
          color: #646059;
        }
      `;
      (document.head || document.documentElement || document.body).appendChild(style);
    }

    function ensureToastStack() {
      ensureUiStyles();
      let stack = document.getElementById(LS_TOAST_STACK_ID);
      if (stack && document.body.contains(stack)) return stack;
      stack = document.createElement("div");
      stack.id = LS_TOAST_STACK_ID;
      stack.className = "ls-ui-host ls-ui-toast-stack";
      (document.body || document.documentElement).appendChild(stack);
      return stack;
    }

    function alertOnce(msg, options) {
      log(msg);
      const opts = options || {};
      if (shouldUseSidebarHostedSessionUi()) {
        startSidebarSessionControlLoop();
        publishSidebarNotice(msg, opts.tone || "info").catch(() => {});
        return;
      }
      if (!document.body) return;

      const stack = ensureToastStack();
      const toast = document.createElement("div");
      const tone = opts.tone || "success";
      toast.className = `ls-ui-host ls-ui-toast ls-ui-toast--${tone}`;
      toast.textContent = String(msg || "");
      stack.appendChild(toast);

      requestAnimationFrame(() => toast.classList.add("is-visible"));

      const visibleMs = Math.max(2200, Number(opts.durationMs) || 5200);
      setTimeout(() => {
        toast.classList.remove("is-visible");
        setTimeout(() => toast.remove(), 220);
      }, visibleMs);
    }

    const SIDEBAR_PROMPT_POLL_MS = 280;
    const SIDEBAR_SESSION_CONTROL_POLL_MS = 420;
    let sidebarPromptSequence = 0;
    let sidebarPromptQueue = Promise.resolve();
    let sidebarSessionSequence = 0;
    let sidebarSessionId = null;
    let sidebarSessionPatchQueue = Promise.resolve();
    let sidebarSessionControlTimer = null;
    let sidebarSessionControlBusy = false;
    let sidebarSessionLastHandledControlId = null;
    let cachedSidebarActiveMode = null;
    const SIDEBAR_MODE_HINT_KEY = "__ls_sidebar_mode_hint";
    const sidebarSessionStatus = {
      progressPct: 0,
      mainLine: "",
      subLine: "",
      linksIdentified: null,
      locationsCollected: null
    };

    function getSidebarPromptModeContext() {
      let hintedMode = "";
      try {
        hintedMode = String(sessionStorage.getItem(SIDEBAR_MODE_HINT_KEY) || "").toLowerCase();
      } catch (e) {
        hintedMode = "";
      }
      const workerMode = String(cachedSidebarActiveMode || "").toLowerCase();
      const activeMode = String(window.__SCRAPER_ACTIVE_MODE__ || "").toLowerCase();
      return {
        activeMode,
        workerMode,
        hintedMode
      };
    }

    function hasSessionStorageKey(key) {
      if (!key) return false;
      try {
        return !!sessionStorage.getItem(key);
      } catch (e) {
        return false;
      }
    }

    function setSidebarModeHint(mode) {
      const normalized = String(mode || "").toLowerCase();
      if (normalized !== "state_links" && normalized !== "drop_links") {
        return;
      }
      try {
        sessionStorage.setItem(SIDEBAR_MODE_HINT_KEY, normalized);
      } catch (e) {}
    }

    function isStateLinksPromptContext() {
      const modeContext = getSidebarPromptModeContext();
      if (modeContext.activeMode === "state_links") return true;
      if (modeContext.workerMode === "state_links") return true;
      if (modeContext.hintedMode === "state_links") return true;
      if (hasSessionStorageKey(STATE_LINKS_RUNTIME_KEY)) return true;
      if (hasSessionStorageKey(STATE_LINKS_CONFIG_KEY)) return true;
      if (hasSessionStorageKey(STATE_LINKS_MANUAL_SETUP_KEY)) return true;
      return false;
    }

    function shouldUseSidebarHostedPrompt() {
      if (isStateLinksPromptContext()) {
        return true;
      }
      const modeContext = getSidebarPromptModeContext();
      if (modeContext.activeMode === "drop_links") {
        return true;
      }
      if (modeContext.workerMode === "drop_links") {
        return true;
      }
      if (modeContext.workerMode && modeContext.workerMode !== "drop_links") {
        return false;
      }
      if (modeContext.hintedMode === "drop_links") {
        return true;
      }
      return false;
    }

    function shouldUseSidebarHostedSessionUi() {
      return shouldUseSidebarHostedPrompt();
    }

    function buildSidebarPromptId() {
      sidebarPromptSequence += 1;
      return "sidebar_prompt_" + Date.now().toString(36) + "_" + sidebarPromptSequence.toString(36);
    }

    function buildSidebarSessionId() {
      sidebarSessionSequence += 1;
      return "mode_session_" + Date.now().toString(36) + "_" + sidebarSessionSequence.toString(36);
    }

    function sendRuntimeMessageSafe(payload) {
      return new Promise((resolve) => {
        if (
          typeof chrome === "undefined" ||
          !chrome.runtime ||
          typeof chrome.runtime.sendMessage !== "function"
        ) {
          resolve({ ok: false, error: "runtime_unavailable" });
          return;
        }
        try {
          chrome.runtime.sendMessage(payload, (response) => {
            if (chrome.runtime && chrome.runtime.lastError) {
              resolve({ ok: false, error: chrome.runtime.lastError.message || "runtime_error" });
              return;
            }
            resolve(response || { ok: false, error: "empty_response" });
          });
        } catch (e) {
          resolve({ ok: false, error: e && e.message ? e.message : String(e) });
        }
      });
    }

    sendRuntimeMessageSafe({ sidebar_get_state: true }).then((response) => {
      if (response && response.ok && response.state && response.state.activeMode) {
        cachedSidebarActiveMode = String(response.state.activeMode || "").toLowerCase();
      }
    }).catch(() => {});

    async function getPreferredStateLinksSetupMode() {
      const response = await sendRuntimeMessageSafe({ sidebar_get_state: true });
      if (!response || response.ok === false || !response.state) {
        return null;
      }
      const preferred = String(response.state.stateLinksSetupMode || "").toLowerCase();
      if (preferred === "automatic" || preferred === "manual") {
        return preferred;
      }
      return null;
    }

    function enqueueSidebarPrompt(task) {
      const run = sidebarPromptQueue.then(task, task);
      sidebarPromptQueue = run.then(() => null, () => null);
      return run;
    }

    function enqueueSidebarSessionPatch(task) {
      const run = sidebarSessionPatchQueue.then(task, task);
      sidebarSessionPatchQueue = run.then(() => null, () => null);
      return run;
    }

    function ensureSidebarSessionId() {
      if (!sidebarSessionId) {
        sidebarSessionId = buildSidebarSessionId();
      }
      return sidebarSessionId;
    }

    function getSessionBadgeText() {
      if (statusOverlayMode === "completed") {
        return "Completed";
      }
      return isScrapePaused ? "Paused" : "Running";
    }

    function getSidebarSessionControlsState() {
      const hasRows = Array.isArray(currentScrapeRecordsRef) && currentScrapeRecordsRef.length > 0;
      const canPause = statusOverlayMode !== "completed";
      const canCancel = statusOverlayMode !== "completed";
      const canDownload = hasRows && (isScrapePaused || statusOverlayMode === "completed");
      return {
        canPause: canPause,
        canCancel: canCancel,
        canDownload: canDownload,
        hasRows: hasRows
      };
    }

    function toSidebarStatusCount(value) {
      const numeric = Number(value);
      if (!Number.isFinite(numeric)) return null;
      return Math.max(0, Math.floor(numeric));
    }

    function extractSidebarCountFromLines(lines, patterns) {
      const safeLines = Array.isArray(lines) ? lines : [];
      for (let p = 0; p < patterns.length; p += 1) {
        const pattern = patterns[p];
        for (let i = 0; i < safeLines.length; i += 1) {
          const line = String(safeLines[i] || "");
          const match = line.match(pattern);
          if (!match || typeof match[1] === "undefined") continue;
          const parsed = toSidebarStatusCount(match[1]);
          if (parsed != null) return parsed;
        }
      }
      return null;
    }

    function deriveLinksIdentifiedFromStatus(mainLine, subLine, liveDetail, explicitValue) {
      const explicitCount = toSidebarStatusCount(explicitValue);
      if (explicitCount != null) return explicitCount;
      const parsed = extractSidebarCountFromLines([mainLine, subLine, liveDetail], [
        /found\s+(\d+)\s+top[-\s]?level\s+links?/i,
        /\bstate\s+\d+\s*\/\s*(\d+)\b/i,
        /\b(\d+)\s+top[-\s]?level\s+links?/i
      ]);
      return parsed != null ? parsed : null;
    }

    function deriveLocationsCollectedFromStatus(mainLine, subLine, liveDetail, explicitValue) {
      const explicitCount = toSidebarStatusCount(explicitValue);
      if (explicitCount != null) return explicitCount;
      const parsed = extractSidebarCountFromLines([mainLine, subLine, liveDetail], [
        /locations?\s*(?:so\s*far|collected)?\s*[:=]\s*(\d+)/i,
        /\b(\d+)\s+locations?\b/i
      ]);
      return parsed != null ? parsed : null;
    }

    function publishSidebarSessionPatch(patch, options) {
      const opts = options || {};
      return enqueueSidebarSessionPatch(async () => {
        const modeSessionPatch = Object.assign({}, patch || {}, {
          sessionId: opts.sessionId || ensureSidebarSessionId(),
          updatedAt: new Date().toISOString()
        });
        await sendRuntimeMessageSafe({
          sidebar_update_state: true,
          statePatch: {
            modeSessionUi: modeSessionPatch
          }
        });
      });
    }

    function clearSidebarSessionUi() {
      return enqueueSidebarSessionPatch(async () => {
        stopSidebarSessionControlLoop();
        sidebarSessionId = null;
        sidebarSessionLastHandledControlId = null;
        sidebarSessionStatus.progressPct = 0;
        sidebarSessionStatus.mainLine = "";
        sidebarSessionStatus.subLine = "";
        sidebarSessionStatus.linksIdentified = null;
        sidebarSessionStatus.locationsCollected = null;
        try {
          sessionStorage.removeItem(SIDEBAR_MODE_HINT_KEY);
        } catch (e) {}
        await sendRuntimeMessageSafe({
          sidebar_update_state: true,
          statePatch: {
            modeSessionUi: null,
            modePrompt: null
          }
        });
      });
    }

    function publishSidebarStatus(mainLine, subLine, percent, options) {
      const opts = options || {};
      const maybePct = Number(percent);
      if (Number.isFinite(maybePct)) {
        sidebarSessionStatus.progressPct = Math.max(0, Math.min(100, maybePct));
      }
      if (typeof mainLine === "string") {
        sidebarSessionStatus.mainLine = mainLine;
      }
      if (typeof subLine === "string") {
        sidebarSessionStatus.subLine = subLine;
      }
      const nextLiveDetail = statusOverlayLiveDetail || "";
      const derivedLinksIdentified = deriveLinksIdentifiedFromStatus(
        sidebarSessionStatus.mainLine,
        sidebarSessionStatus.subLine,
        nextLiveDetail,
        opts.linksIdentified
      );
      const derivedLocationsCollected = deriveLocationsCollectedFromStatus(
        sidebarSessionStatus.mainLine,
        sidebarSessionStatus.subLine,
        nextLiveDetail,
        opts.locationsCollected
      );
      if (derivedLinksIdentified != null) {
        sidebarSessionStatus.linksIdentified = derivedLinksIdentified;
      }
      if (derivedLocationsCollected != null) {
        sidebarSessionStatus.locationsCollected = derivedLocationsCollected;
      }
      const statusPatch = {
        badge: getSessionBadgeText(),
        progressPct: sidebarSessionStatus.progressPct,
        mainLine: sidebarSessionStatus.mainLine || "",
        subLine: sidebarSessionStatus.subLine || "",
        liveDetail: nextLiveDetail,
        isPaused: isScrapePaused,
        linksIdentified: sidebarSessionStatus.linksIdentified,
        locationsCollected: sidebarSessionStatus.locationsCollected
      };
      const sessionPatch = {
        status: statusPatch,
        controls: getSidebarSessionControlsState()
      };
      if (opts.clearNotice) {
        sessionPatch.notice = null;
      }
      return publishSidebarSessionPatch(sessionPatch);
    }

    function publishSidebarNotice(msg, tone) {
      return publishSidebarSessionPatch({
        notice: {
          tone: tone || "info",
          text: String(msg || ""),
          at: new Date().toISOString()
        }
      });
    }

    function publishSidebarInstruction(instructionText) {
      return publishSidebarSessionPatch({
        instructionText: String(instructionText || "")
      });
    }

    function publishSidebarControlsOnly() {
      const hasRows = Array.isArray(currentScrapeRecordsRef) && currentScrapeRecordsRef.length > 0;
      // Send a small preview sample so the sidebar can show what's been collected
      // while paused. Limit columns to name/address/phone/state to keep the
      // payload small; full export uses the download buttons.
      const PREVIEW_COLS = ["name", "address", "phone", "state", "city"];
      const pausePreviewRows = (isScrapePaused && hasRows)
        ? (currentScrapeRecordsRef || []).slice(0, 10).map((rec) => {
            const out = {};
            PREVIEW_COLS.forEach((col) => { if (rec[col] != null && rec[col] !== "") out[col] = rec[col]; });
            return out;
          }).filter((r) => Object.keys(r).length > 0)
        : [];
      return publishSidebarSessionPatch({
        status: {
          badge: getSessionBadgeText(),
          liveDetail: statusOverlayLiveDetail || "",
          isPaused: isScrapePaused,
          linksIdentified: sidebarSessionStatus.linksIdentified,
          locationsCollected: sidebarSessionStatus.locationsCollected
        },
        controls: getSidebarSessionControlsState(),
        pausePreviewRows: pausePreviewRows,
        pausePreviewTotal: Array.isArray(currentScrapeRecordsRef) ? currentScrapeRecordsRef.length : 0
      });
    }

    async function handleSidebarSessionControlAction(request) {
      const action = request && request.action ? String(request.action) : "";
      if (!action) {
        throw new Error("Missing control action");
      }
      if (action === "state_links_manual_add_field") {
        await stateLinksManualAddFieldFromSidebar();
        return;
      }
      if (action === "state_links_manual_reset_preview") {
        await stateLinksManualResetPreviewFromSidebar();
        return;
      }
      if (action === "state_links_manual_done_preview") {
        await stateLinksManualDonePreviewFromSidebar();
        return;
      }
      if (action === "state_links_manual_pick_next_level") {
        await stateLinksManualPickNextLevelFromSidebar();
        return;
      }
      if (action === "state_links_manual_location_visible") {
        await stateLinksManualLocationVisibleFromSidebar();
        return;
      }
      if (action === "pause_resume") {
        togglePause();
        return;
      }
      if (action === "cancel") {
        cancelCurrentScrape();
        return;
      }
      if (action === "download_csv") {
        await downloadRecordsAsCSV(currentScrapeRecordsRef || []);
        return;
      }
      if (action === "download_xlsx") {
        await downloadRecordsAsExcel(currentScrapeRecordsRef || []);
        return;
      }
      throw new Error("Unsupported control action: " + action);
    }

    async function pollSidebarSessionControls() {
      if (sidebarSessionControlBusy) {
        return;
      }
      if (!shouldUseSidebarHostedSessionUi()) {
        return;
      }
      if (!sidebarSessionId) {
        return;
      }
      sidebarSessionControlBusy = true;
      try {
        const stateResp = await sendRuntimeMessageSafe({ sidebar_get_state: true });
        if (!stateResp || stateResp.ok === false) {
          return;
        }
        const state = stateResp.state || {};
        cachedSidebarActiveMode = String(state.activeMode || "").toLowerCase();
        const modeSessionUi = state.modeSessionUi || null;
        if (!modeSessionUi || modeSessionUi.sessionId !== sidebarSessionId) {
          return;
        }
        const request = modeSessionUi.controlRequest || null;
        if (!request || !request.requestId || !request.action) {
          return;
        }
        if (request.requestId === sidebarSessionLastHandledControlId) {
          return;
        }
        sidebarSessionLastHandledControlId = request.requestId;
        let ok = true;
        let errorText = "";
        try {
          await handleSidebarSessionControlAction(request);
        } catch (e) {
          ok = false;
          errorText = e && e.message ? e.message : String(e);
        }
        const postActionControls = request.action === "cancel"
          ? {
              canPause: false,
              canCancel: false,
              canDownload: false,
              hasRows: Array.isArray(currentScrapeRecordsRef) && currentScrapeRecordsRef.length > 0
            }
          : getSidebarSessionControlsState();
        await publishSidebarSessionPatch({
          controlRequest: null,
          controlAck: {
            requestId: request.requestId,
            action: request.action,
            ok: ok,
            error: errorText,
            at: new Date().toISOString()
          },
          controls: postActionControls
        });
      } finally {
        sidebarSessionControlBusy = false;
      }
    }

    function startSidebarSessionControlLoop() {
      if (!shouldUseSidebarHostedSessionUi()) {
        return;
      }
      if (sidebarSessionControlTimer) {
        return;
      }
      sidebarSessionControlTimer = setInterval(() => {
        pollSidebarSessionControls().catch(() => {});
      }, SIDEBAR_SESSION_CONTROL_POLL_MS);
    }

    function stopSidebarSessionControlLoop() {
      if (sidebarSessionControlTimer) {
        clearInterval(sidebarSessionControlTimer);
      }
      sidebarSessionControlTimer = null;
      sidebarSessionControlBusy = false;
    }

    function beginSidebarSession(modeLabel) {
      if (!shouldUseSidebarHostedSessionUi()) {
        return;
      }
      try {
        const activeMode = String(window.__SCRAPER_ACTIVE_MODE__ || "").toLowerCase();
        if (activeMode === "state_links" || activeMode === "drop_links") {
          sessionStorage.setItem(SIDEBAR_MODE_HINT_KEY, activeMode);
        }
      } catch (e) {}
      sidebarSessionId = buildSidebarSessionId();
      sidebarSessionLastHandledControlId = null;
      sidebarSessionStatus.progressPct = 0;
      sidebarSessionStatus.mainLine = "";
      sidebarSessionStatus.subLine = "";
      sidebarSessionStatus.linksIdentified = null;
      sidebarSessionStatus.locationsCollected = null;
      statusOverlayLiveDetail = "";
      startSidebarSessionControlLoop();
      publishSidebarSessionPatch({
        mode: modeLabel || "",
        instructionText: "",
        status: {
          badge: getSessionBadgeText(),
          progressPct: 0,
          mainLine: "",
          subLine: "",
          liveDetail: "",
          isPaused: isScrapePaused,
          linksIdentified: 0,
          locationsCollected: 0
        },
        notice: null,
        manualSetup: null,
        dropdownSetup: null,
        controls: getSidebarSessionControlsState(),
        controlRequest: null,
        controlAck: null
      }, { sessionId: sidebarSessionId }).catch(() => {});
    }

    async function clearSidebarPromptIfCurrent(promptId) {
      const stateResp = await sendRuntimeMessageSafe({ sidebar_get_state: true });
      if (!stateResp || stateResp.ok === false) return;
      const state = stateResp.state || {};
      const modePrompt = state.modePrompt || null;
      if (modePrompt && modePrompt.id === promptId) {
        await sendRuntimeMessageSafe({
          sidebar_update_state: true,
          statePatch: { modePrompt: null }
        });
      }
    }

    function clearSidebarPromptState() {
      return sendRuntimeMessageSafe({
        sidebar_update_state: true,
        statePatch: { modePrompt: null }
      });
    }

    async function runSidebarPromptConfirm(msg, options) {
      const opts = options || {};
      const promptId = buildSidebarPromptId();
      const promptPayload = {
        id: promptId,
        status: "pending",
        createdAt: new Date().toISOString(),
        eyebrow: String(opts.eyebrow || "Location Scraper"),
        title: String(opts.title || "Please confirm"),
        message: String(msg || ""),
        okText: String(opts.okText || "Continue"),
        cancelText: String(opts.cancelText || "Cancel"),
        choice: null
      };

      const patchResp = await sendRuntimeMessageSafe({
        sidebar_update_state: true,
        statePatch: {
          modePrompt: promptPayload
        }
      });

      if (!patchResp || patchResp.ok === false) {
        alertOnce("Could not open the sidebar prompt. Please keep the sidebar open and try again.", {
          tone: "warning"
        });
        return false;
      }

      while (true) {
        await sleep(SIDEBAR_PROMPT_POLL_MS);
        const stateResp = await sendRuntimeMessageSafe({ sidebar_get_state: true });
        if (!stateResp || stateResp.ok === false) {
          continue;
        }

        const state = stateResp.state || {};
        const activeMode = String(state.activeMode || "").toLowerCase();
        const modePrompt = state.modePrompt || null;

        if (activeMode !== "state_links" && activeMode !== "drop_links") {
          await clearSidebarPromptIfCurrent(promptId);
          return false;
        }

        if (!modePrompt || modePrompt.id !== promptId) {
          continue;
        }

        if (modePrompt.status === "resolved") {
          const choice = modePrompt.choice === true;
          await sendRuntimeMessageSafe({
            sidebar_update_state: true,
            statePatch: { modePrompt: null }
          });
          return choice;
        }
      }
    }

    function customConfirm(msg, options) {
      if (isStateLinksPromptContext()) {
        return enqueueSidebarPrompt(() => runSidebarPromptConfirm(msg, options));
      }
      if (shouldUseSidebarHostedPrompt()) {
        return enqueueSidebarPrompt(() => runSidebarPromptConfirm(msg, options));
      }
      return new Promise((resolve) => {
        if (!document.body) {
          resolve(confirm(msg));
          return;
        }

        ensureUiStyles();
        const opts = options || {};
        const bg = document.createElement("div");
        bg.id = "location-scraper-confirm-bg";
        bg.className = "ls-ui-host ls-ui-backdrop";

        const box = document.createElement("div");
        box.className = "ls-ui-modal";
        box.setAttribute("role", "dialog");
        box.setAttribute("aria-modal", "true");

        const header = document.createElement("div");
        header.className = "ls-ui-modal__header";

        const eyebrow = document.createElement("div");
        eyebrow.className = "ls-ui-modal__eyebrow";
        eyebrow.textContent = opts.eyebrow || "Location Scraper";

        const title = document.createElement("h2");
        title.className = "ls-ui-modal__title";
        title.textContent = opts.title || "Please confirm";

        header.appendChild(eyebrow);
        header.appendChild(title);

        const body = document.createElement("div");
        body.className = "ls-ui-modal__body";

        const text = document.createElement("p");
        text.className = "ls-ui-modal__text";
        text.textContent = String(msg || "");

        const btnContainer = document.createElement("div");
        btnContainer.className = "ls-ui-modal__actions";

        const cancelBtn = document.createElement("button");
        cancelBtn.className = "ls-ui-btn ls-ui-btn--secondary";
        cancelBtn.textContent = opts.cancelText || "Cancel";

        const okBtn = document.createElement("button");
        okBtn.className = "ls-ui-btn ls-ui-btn--primary";
        okBtn.textContent = opts.okText || "Continue";

        const cleanup = (result) => {
          document.removeEventListener("keydown", onKeydown, true);
          bg.remove();
          resolve(result);
        };

        const onKeydown = (event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            cleanup(false);
          } else if (event.key === "Enter") {
            event.preventDefault();
            cleanup(true);
          }
        };

        cancelBtn.onclick = () => cleanup(false);
        okBtn.onclick = () => cleanup(true);
        bg.addEventListener("click", (event) => {
          if (event.target === bg) cleanup(false);
        });

        btnContainer.appendChild(cancelBtn);
        btnContainer.appendChild(okBtn);
        body.appendChild(text);
        body.appendChild(btnContainer);
        box.appendChild(header);
        box.appendChild(body);
        bg.appendChild(box);
        document.body.appendChild(bg);
        document.addEventListener("keydown", onKeydown, true);
        setTimeout(() => okBtn.focus(), 0);
      });
    }

    function getNavigationIntentSnapshot() {
      try {
        const raw = sessionStorage.getItem(LS_NAV_INTENT_KEY);
        return raw ? JSON.parse(raw) : null;
      } catch (e) {
        return null;
      }
    }

    function clearExpectedNavigation(mode) {
      try {
        const existing = getNavigationIntentSnapshot();
        if (mode && existing && existing.mode && existing.mode !== mode) return;
        sessionStorage.removeItem(LS_NAV_INTENT_KEY);
      } catch (e) { }
    }

    function urlLooselyMatches(expectedUrl, currentUrl) {
      if (!expectedUrl) return true;
      try {
        const expected = new URL(expectedUrl, window.location.href);
        const current = new URL(currentUrl || window.location.href, window.location.href);
        const normalizePath = (pathname) => (pathname || "/").replace(/\/+$/g, "") || "/";
        return (
          expected.origin === current.origin &&
          normalizePath(expected.pathname) === normalizePath(current.pathname)
        );
      } catch (e) {
        return false;
      }
    }

    function markExpectedNavigation(meta) {
      const info = meta || {};
      const payload = {
        mode: info.mode || "unknown",
        url: info.url ? normalizeUrl(info.url, window.location.href) : "",
        reason: info.reason || "",
        createdAt: Date.now(),
        expiresAt: Date.now() + Math.max(5000, Number(info.ttlMs) || LS_NAV_INTENT_TTL_MS)
      };
      try {
        sessionStorage.setItem(LS_NAV_INTENT_KEY, JSON.stringify(payload));
      } catch (e) {
        log(`navigation intent save skipped (${e?.message || "unknown"})`);
      }
    }

    function consumeExpectedNavigation(mode, currentUrl) {
      const payload = getNavigationIntentSnapshot();
      if (!payload) return false;
      if (payload.expiresAt && Date.now() > payload.expiresAt) {
        clearExpectedNavigation();
        return false;
      }
      if (mode && payload.mode && payload.mode !== mode) {
        return false;
      }
      if (!urlLooselyMatches(payload.url || "", currentUrl || window.location.href)) {
        return false;
      }
      clearExpectedNavigation();
      return true;
    }

    function cancelCurrentScrape(options) {
      const opts = options || {};
      clearExpectedNavigation();
      clearState();
      try { clearStateLinksArtifacts(); } catch (e) { }
      if (shouldUseSidebarHostedPrompt()) {
        clearSidebarPromptState().catch(() => {});
      }
      if (shouldUseSidebarHostedSessionUi()) {
        publishSidebarSessionPatch({
          instructionText: "",
          manualSetup: null,
          dropdownSetup: null
        }).catch(() => {});
      }
      hideStatusOverlay();
      stopSinglePick(true);
      try { removeMapPinNavigationGuard(); } catch (e) {}
      currentScrapeRecordsRef = Array.isArray(scrapedData) ? scrapedData : [];
      scraping = false;
      scrapedData = Array.isArray(scrapedData) ? scrapedData : [];
      if (!opts.silent) {
        alertOnce(opts.message || "Cancelled the current run.", { tone: "warning", durationMs: 3200 });
      }
    }

    // ---------- Status overlay ----------

    let statusOverlay = null;

    function ensureStatusOverlay() {
      if (
        statusOverlay &&
        statusOverlay.wrapper &&
        document.body.contains(statusOverlay.wrapper)
      ) {
        return statusOverlay;
      }

      ensureUiStyles();
      const wrapper = document.createElement("div");
      wrapper.id = "location-scraper-status-overlay";
      wrapper.className = "ls-ui-host ls-status-overlay";

      const top = document.createElement("div");
      top.className = "ls-status-overlay__top";

      const title = document.createElement("div");
      title.className = "ls-status-overlay__title";
      title.textContent = "Location Scraper";

      const pill = document.createElement("div");
      pill.className = "ls-status-overlay__pill";
      pill.textContent = "Running";

      top.appendChild(title);
      top.appendChild(pill);

      const barOuter = document.createElement("div");
      barOuter.className = "ls-status-overlay__bar";

      const barInner = document.createElement("span");
      barOuter.appendChild(barInner);

      const text = document.createElement("div");
      text.className = "ls-status-overlay__text";

      const controlsRow = document.createElement("div");
      controlsRow.className = "ls-status-overlay__controls";

      const cancelBtn = document.createElement("button");
      cancelBtn.id = "ls-cancel-btn";
      cancelBtn.className = "ls-status-overlay__cancel";
      cancelBtn.textContent = "Cancel";
      cancelBtn.onclick = () => cancelCurrentScrape();

      const pauseBtn = document.createElement("button");
      pauseBtn.id = "ls-pause-btn";
      pauseBtn.className = "ls-status-overlay__pause";
      pauseBtn.textContent = isScrapePaused ? "Resume" : "Pause";
      pauseBtn.onclick = togglePause;

      const dlGroup = document.createElement("div");
      dlGroup.id = "ls-dl-group";
      dlGroup.className = "ls-status-overlay__downloads";
      dlGroup.style.display = isScrapePaused ? "flex" : "none";

      const csvBtn = document.createElement("button");
      csvBtn.textContent = "CSV";
      csvBtn.onclick = () => { void downloadRecordsAsCSV(currentScrapeRecordsRef); };

      const xlsxBtn = document.createElement("button");
      xlsxBtn.textContent = "XLSX";
      xlsxBtn.onclick = () => {
        if (typeof window.XLSX !== "undefined" || typeof XLSX !== "undefined") {
          void downloadRecordsAsExcel(currentScrapeRecordsRef);
        } else {
          alertOnce("XLSX library not found. Please use CSV instead.", { tone: "warning" });
        }
      };

      dlGroup.appendChild(csvBtn);
      dlGroup.appendChild(xlsxBtn);
      controlsRow.appendChild(pauseBtn);
      controlsRow.appendChild(cancelBtn);
      controlsRow.appendChild(dlGroup);

      wrapper.appendChild(top);
      wrapper.appendChild(barOuter);
      wrapper.appendChild(text);
      wrapper.appendChild(controlsRow);

      document.body.appendChild(wrapper);

      statusOverlay = {
        wrapper,
        bar: barInner,
        text,
        cancelBtn,
        pauseBtn,
        dlGroup,
        pill
      };
      syncStatusOverlayControls();
      return statusOverlay;
    }

    function setStatusOverlayLiveDetail(detailLine) {
      const nextText = String(detailLine || "").trim();
      statusOverlayLiveDetail = nextText;
      if (shouldUseSidebarHostedSessionUi()) {
        startSidebarSessionControlLoop();
        publishSidebarStatus(undefined, undefined, undefined).catch(() => {});
        return;
      }
      if (!statusOverlay || !statusOverlay.text) return;

      let live = statusOverlay.text.querySelector(".ls-status-overlay__live");
      if (!nextText) {
        if (live && live.parentNode) live.parentNode.removeChild(live);
        return;
      }

      if (!live) {
        live = document.createElement("div");
        live.className = "ls-status-overlay__live";
        statusOverlay.text.appendChild(live);
      }
      live.textContent = nextText;
    }

    function updateStatusOverlay(percent, mainLine, subLine) {
      if (shouldUseSidebarHostedSessionUi()) {
        startSidebarSessionControlLoop();
        publishSidebarStatus(mainLine, subLine, percent).catch(() => {});
        return;
      }
      const ov = ensureStatusOverlay();
      if (typeof percent === "number" && isFinite(percent)) {
        const clamped = Math.max(0, Math.min(100, percent));
        ov.bar.style.width = clamped.toFixed(1) + "%";
      }

      ov.text.innerHTML = "";
      if (mainLine) {
        const main = document.createElement("div");
        main.className = "ls-status-overlay__main";
        main.textContent = mainLine;
        ov.text.appendChild(main);
      }
      if (subLine) {
        const sub = document.createElement("div");
        sub.className = "ls-status-overlay__sub";
        sub.textContent = subLine;
        ov.text.appendChild(sub);
      }
      if (statusOverlayLiveDetail) {
        const live = document.createElement("div");
        live.className = "ls-status-overlay__live";
        live.textContent = statusOverlayLiveDetail;
        ov.text.appendChild(live);
      }

      ov.pill.textContent = statusOverlayMode === "completed" ? "Completed" : (isScrapePaused ? "Paused" : "Running");
      syncStatusOverlayControls();
    }

    function showStatusOverlay() {
      if (shouldUseSidebarHostedSessionUi()) {
        startSidebarSessionControlLoop();
        publishSidebarStatus(undefined, undefined, undefined).catch(() => {});
        return;
      }
      ensureStatusOverlay();
      syncStatusOverlayControls();
    }

    function hideStatusOverlay() {
      if (shouldUseSidebarHostedSessionUi()) {
        if (sidebarSessionId) {
          publishSidebarSessionPatch({
            instructionText: "",
            status: {
              badge: "",
              progressPct: 0,
              mainLine: "",
              subLine: "",
              liveDetail: "",
              isPaused: false
            },
            controls: {
              canPause: false,
              canCancel: false,
              canDownload: false,
              hasRows: Array.isArray(currentScrapeRecordsRef) && currentScrapeRecordsRef.length > 0
            }
          }).catch(() => {});
        }
      }
      if (
        statusOverlay &&
        statusOverlay.wrapper &&
        statusOverlay.wrapper.parentNode
      ) {
        statusOverlay.wrapper.parentNode.removeChild(statusOverlay.wrapper);
      }
      statusOverlay = null;
      statusOverlayMode = "running";
      statusOverlayLiveDetail = "";
      sidebarSessionStatus.progressPct = 0;
      sidebarSessionStatus.mainLine = "";
      sidebarSessionStatus.subLine = "";
      sidebarSessionStatus.linksIdentified = null;
      sidebarSessionStatus.locationsCollected = null;
      if (isScrapePaused) {
        isScrapePaused = false;
        if (scrapePauseResolver) {
          const resolve = scrapePauseResolver;
          scrapePauseResolver = null;
          resolve();
        }
      }
    }

    // ---------- Element picking (hover + click) ----------

    let pickActive = false;
    let pickCallback = null;
    let pickOptions = null;
    let highlightEl = null;
    let moveListener = null;
    let clickListener = null;
    let keyListener = null;
    let pointerDownListener = null;
    let mouseDownListener = null;
    let touchStartListener = null;
    let pickBanner = null;

    function clearHighlight() {
      if (highlightEl) {
        highlightEl.style.outline = "";
        highlightEl.style.boxShadow = "";
        highlightEl = null;
      }
    }

    function stopSinglePick(silent) {
      if (!pickActive && !pickBanner) {
        if (shouldUseSidebarHostedSessionUi()) {
          publishSidebarInstruction("").catch(() => {});
        }
        return;
      }
      pickActive = false;
      document.removeEventListener("mousemove", moveListener, true);
      document.removeEventListener("click", clickListener, true);
      document.removeEventListener("keydown", keyListener, true);
      document.removeEventListener("pointerdown", pointerDownListener, true);
      document.removeEventListener("mousedown", mouseDownListener, true);
      document.removeEventListener("touchstart", touchStartListener, true);
      clearHighlight();
      if (pickBanner && pickBanner.parentNode) pickBanner.parentNode.removeChild(pickBanner);
      pickBanner = null;
      moveListener = null;
      clickListener = null;
      keyListener = null;
      pointerDownListener = null;
      mouseDownListener = null;
      touchStartListener = null;
      pickCallback = null;
      pickOptions = null;
      if (shouldUseSidebarHostedSessionUi()) {
        publishSidebarInstruction("").catch(() => {});
      }
      if (!silent) {
        alertOnce("Selection cancelled.", { tone: "warning", durationMs: 2600 });
      }
    }

    function buildCssSelector(el) {
      if (!el || el.nodeType !== 1) return "";
      if (el.id) {
        if (window.CSS && CSS.escape) {
          return "#" + CSS.escape(el.id);
        }
        return "#" + el.id.replace(/([^\\w-])/g, "\\$1");
      }

      const parts = [];
      let node = el;
      while (node && node.nodeType === 1 && parts.length < 4) {
        let selector = node.nodeName.toLowerCase();

        let usedClass = "";
        if (node.classList && node.classList.length) {
          const clsArr = Array.from(node.classList).filter(c => !STATE_CLASS_RE.test(c));
          if (clsArr.length > 0) {
            usedClass = clsArr[0];
            if (window.CSS && CSS.escape) {
              selector += "." + CSS.escape(usedClass);
            } else {
              selector += "." + usedClass.replace(/([^\w-])/g, "\\$1");
            }
          }
        }

        if (node.parentElement) {
          const siblings = Array.from(node.parentElement.children);
          const sameSelector = siblings.filter((n) => {
            try { return n.matches(selector); } catch (e) { return false; }
          });

          if (sameSelector.length > 1) {
            const sameTag = siblings.filter((n) => n.nodeName === node.nodeName);
            const idx = sameTag.indexOf(node) + 1;
            if (idx > 0) selector += `:nth-of-type(${idx})`;
          }
        }
        parts.unshift(selector);
        node = node.parentElement;
      }
      return parts.join(" > ");
    }

    /**
     * options:
     *  - allowPageClick: if false, we preventDefault/stopPropagation
     */
    function startSinglePick(instructionText, onPicked, options) {
      stopSinglePick(true);
      ensureUiStyles();

      pickActive = true;
      pickCallback = onPicked || null;
      pickOptions = options || {};
      const useSidebarUi = shouldUseSidebarHostedSessionUi();
      if (useSidebarUi) {
        startSidebarSessionControlLoop();
        publishSidebarInstruction(instructionText || "").catch(() => {});
      }

      if (!useSidebarUi) {
        pickBanner = document.createElement("div");
        pickBanner.id = "location-scraper-pick-banner";
        pickBanner.className = "ls-ui-host ls-pick-hud";

        const eyebrow = document.createElement("div");
        eyebrow.className = "ls-pick-hud__eyebrow";
        eyebrow.textContent = "Pick a sample element";

        const title = document.createElement("div");
        title.className = "ls-pick-hud__title";
        title.textContent = "Move your mouse, then click once";

        const body = document.createElement("p");
        body.className = "ls-pick-hud__body";
        body.textContent = instructionText;

        const tip = document.createElement("div");
        tip.className = "ls-pick-hud__tip";
        tip.textContent = "Press Esc to cancel. The page will not be clicked unless this mode needs it.";

        pickBanner.appendChild(eyebrow);
        pickBanner.appendChild(title);
        pickBanner.appendChild(body);
        pickBanner.appendChild(tip);
        document.body.appendChild(pickBanner);
      }

      moveListener = function (e) {
        if (!pickActive) return;
        const el = document.elementFromPoint(e.clientX, e.clientY);
        if (el && el !== highlightEl) {
          clearHighlight();
          highlightEl = el;
          highlightEl.style.outline = "2px solid #22c55e";
          highlightEl.style.boxShadow = "0 0 0 4px rgba(34,197,94,0.18)";
        }
      };

      clickListener = function (e) {
        if (!pickActive) return;

        const allow = !!(pickOptions && pickOptions.allowPageClick);
        if (!allow) {
          try {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
          } catch (err) { }
        }

        const el = e.target || highlightEl;
        const selector = buildCssSelector(el);
        const preview = ((getElementText(el, { allowHiddenTextFallback: true }) || "").trim()).slice(0, 120);

        stopSinglePick(true);

        if (!el) {
          alertOnce("Could not detect the clicked element. Please try again.", { tone: "danger" });
          return;
        }

        log("Picked element: " + selector + " | " + preview);

        if (typeof onPicked === "function") {
          onPicked({ element: el, selector, preview });
        }
      };

      keyListener = function (e) {
        if (!pickActive) return;
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          stopSinglePick(false);
        }
      };

      const suppressInteraction = function (e) {
        if (!pickActive) return;
        const allow = !!(pickOptions && pickOptions.allowPageClick);
        if (allow) return;
        try {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
        } catch (err) { }
      };
      pointerDownListener = suppressInteraction;
      mouseDownListener = suppressInteraction;
      touchStartListener = suppressInteraction;

      document.addEventListener("mousemove", moveListener, true);
      document.addEventListener("click", clickListener, true);
      document.addEventListener("keydown", keyListener, true);
      document.addEventListener("pointerdown", pointerDownListener, true);
      document.addEventListener("mousedown", mouseDownListener, true);
      document.addEventListener("touchstart", touchStartListener, { capture: true, passive: false });
    }




    // ---------- Parsing helpers ----------

    const NON_DATA_LINE_RE = /^(closed( today)?|open( today| now)?|office info|schedule|book( now| online)?|request appointment|get directions|view details|call now|hours?|directions?|map|website|visit website|share( this location)?|[\w\s]+ (physician|provider|clinician|nurse|np|pa|md|do|advanced practice)s? jobs?|[\w\s]+ jobs?|apply( to .+)?|inquire( about .+)?|\d+ selected|0 selected|all filters?|ed visits?|acep accreditation|em residency|fm residency|facility type|annual ed visits?|residency program|learn more|view (profile|listing|location|details?))$/i;

    function isNoiseLine(line) {
      const txt = (line || "").replace(/\s+/g, " ").trim();
      if (!txt) return true;
      if (NON_DATA_LINE_RE.test(txt)) return true;
      if (txt.length <= 2) return true;
      return false;
    }

    function cleanMeaningfulLines(lines) {
      return (lines || [])
        .map((l) => (l || "").replace(/\s+/g, " ").trim())
        .filter((l) => l && !isNoiseLine(l));
    }

    function looksLikeCommaSeparatedServiceName(text) {
      const txt = cleanInlineWhitespace(text);
      if (!txt || txt.length < 4) return false;
      if (!txt.includes(",")) return false;
      if (hasDigit(txt)) return false;
      if (hasCityStateSignal(txt)) return false;
      if (ADDRESS_HINT_REGEX.test(txt)) return false;

      const parts = txt
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean);
      if (parts.length < 2 || parts.length > 4) return false;

      for (const part of parts) {
        if (!hasLetter(part)) return false;
        if (part.split(/\s+/).length > 8) return false;
      }

      return true;
    }

    function looksLikeAddressOnlyText(value) {
      const txt = cleanInlineWhitespace(value);
      if (!txt) return false;

      if (hasAddressSignal(txt)) return true;
      if (hasCityStateSignal(txt)) return true;
      if (ADDRESS_NUMBER_RE.test(txt) && (ADDRESS_HINT_REGEX.test(txt) || /,/.test(txt))) return true;
      if (hasPostalLikeToken(txt) && hasLetter(txt)) return true;

      const addrHints =
        txt.match(/\b(street|st\.?|road|rd\.?|ave\.?|avenue|suite|ste\.?|blvd|lane|ln\.?|drive|dr\.?|way|court|ct\.?|place|pl\.?|boulevard|highway|hwy|parkway|pkwy|route|rte|circle|cir|floor|fl\.?|building|bldg|block|sector|phase|colony|nagar|district|locality)\b/ig) || [];
      if (addrHints.length >= 2) return true;
      if (addrHints.length >= 1 && hasDigit(txt)) return true;

      return false;
    }

    function isLikelyNameValue(value) {
      const txt = cleanInlineWhitespace(value);
      if (!txt) return false;
      if (txt.length < 2) return false;
      if (NON_DATA_LINE_RE.test(txt)) return false;
      if (looksLikeJunkName(txt)) return false;
      if (PHONE_REGEX.test(txt)) return false;
      if (looksLikeAddressOnlyText(txt) && !looksLikeCommaSeparatedServiceName(txt)) return false;
      if (!hasLetter(txt)) return false;
      return true;
    }

    function pickBestNameCandidateFromElement(el) {
      if (!el) return "";
      const selectors = [
        "h1, h2, h3, h4, h5, h6",
        "[itemprop='name']",
        "a[href][class*='name']",
        "a[href][class*='title']",
        "[class*='name']",
        "[class*='title']",
        "a[href]"
      ];
      const seen = new Set();

      for (const selector of selectors) {
        const nodes = Array.from(el.querySelectorAll(selector));
        for (const node of nodes) {
          const text = cleanInlineWhitespace(
            getElementText(node, { allowHiddenTextFallback: true })
          );
          const key = normalize(text);
          if (!text || seen.has(key)) continue;
          seen.add(key);
          if (isLikelyNameValue(text)) return text;
        }
      }
      return "";
    }

    function splitInlineLocationSummary(text) {
      const raw = (text || "").replace(/\s+/g, " ").trim();
      if (!raw || raw.length < 16) return null;

      const statusMatch = raw.match(/\b(?:opening soon|open(?: now)?|closed|closes at|opens at|hours?)\b/i);
      const trimmed = statusMatch && Number.isFinite(statusMatch.index)
        ? raw.slice(0, statusMatch.index).trim()
        : raw;

      const firstNumber = trimmed.match(/\b\d{1,6}(?:-\d{1,6})?\b/);
      if (!firstNumber || !Number.isFinite(firstNumber.index)) return null;

      const name = trimmed.slice(0, firstNumber.index).replace(/[\s,;|\---]+$/g, "").trim();
      const address = trimmed.slice(firstNumber.index).replace(/^[\s,;|\---]+/g, "").trim();

      if (!name || !address) return null;
      if (!hasAddressSignal(address)) return null;
      if (name.length < 3 || address.length < 8) return null;

      return { name, address };
    }

    function chooseBestWebsiteLink(el) {
      const links = Array.from(el.querySelectorAll("a[href]"));
      if (!links.length) return "";

      const scored = links
        .map((a) => {
          const href = (a.getAttribute("href") || "").trim();
          const text = (a.innerText || a.textContent || "").replace(/\s+/g, " ").trim();
          if (!href || /^javascript:/i.test(href) || /^mailto:/i.test(href) || /^tel:/i.test(href) || href === "#") {
            return null;
          }

          let score = 0;
          if (/office info|details|location|office/i.test(text)) score += 8;
          if (/schedule|appointment|book/i.test(text)) score -= 4;
          if (/^https?:/i.test(href)) score += 2;
          if (/^\//.test(href)) score += 1;
          if (text) score += 1;
          return { href, score };
        })
        .filter(Boolean)
        .sort((a, b) => b.score - a.score);

      return scored.length ? scored[0].href : "";
    }

    function filterNestedCandidateElements(items) {
      const filtered = [];
      const sorted = Array.from(new Set(items)).sort((a, b) => {
        const aLen = getElementText(a, { allowHiddenTextFallback: true }).length;
        const bLen = getElementText(b, { allowHiddenTextFallback: true }).length;
        return bLen - aLen;
      });

      for (const item of sorted) {
        if (!item || !item.isConnected) continue;
        if (filtered.some((kept) => kept.contains(item))) continue;
        filtered.push(item);
      }

      // Keep extraction order aligned with visual/document order on the page.
      return filtered.sort((a, b) => {
        if (a === b) return 0;
        try {
          const pos = a.compareDocumentPosition(b);
          if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
          if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
        } catch (e) {}

        try {
          const ra = a.getBoundingClientRect?.();
          const rb = b.getBoundingClientRect?.();
          if (ra && rb) {
            if (Math.abs(ra.top - rb.top) > 1) return ra.top - rb.top;
            if (Math.abs(ra.left - rb.left) > 1) return ra.left - rb.left;
          }
        } catch (e) {}
        return 0;
      });
    }

    function parseRecordFromElement(el) {
      if (!el) return null;
      if (isJunkContainer(el)) return null;

      const heading = el.querySelector?.("h1, h2, h3, h4, h5, h6");
      const headingText = cleanInlineWhitespace(heading?.innerText || heading?.textContent || "");
      if (/(nearby stores|recommended|you may also like)/i.test(headingText)) return null;

      const rawLines = getElementTextLines(el, { allowHiddenTextFallback: true });
      if (!rawLines.length && !el.querySelector("a[href^='tel:']")) {
        return null;
      }

      const lines = cleanMeaningfulLines(rawLines);
      if (!lines.length) return null;

      let name = "";
      let phone = "";
      let email = "";
      let website = "";
      const addressLines = [];

      name = pickBestNameCandidateFromElement(el);

      const phoneEl = el.querySelector("a[href^='tel:'], .phone, [class*='phone']");
      if (phoneEl) {
        const txt = (getElementText(phoneEl, { allowHiddenTextFallback: true }) || phoneEl.getAttribute("href") || "").trim();
        const m = txt.match(PHONE_REGEX);
        if (m) phone = m[0];
        else if (/^tel:/i.test(txt)) phone = txt.replace(/^tel:/i, "").trim();
      }

      const addrEls = Array.from(el.querySelectorAll("address, .address, [class*='address'], [itemprop*='address']"));
      for (const addrEl of addrEls) {
        addressLines.push(...cleanMeaningfulLines(getElementTextLines(addrEl, { allowHiddenTextFallback: true })));
      }

      const mailtoEl = el.querySelector("a[href^='mailto:']");
      if (mailtoEl) {
        email = (mailtoEl.getAttribute("href") || "").replace(/^mailto:/i, "").split("?")[0].trim();
      }

      website = chooseBestWebsiteLink(el);

      for (const line of lines) {
        if (!phone && PHONE_REGEX.test(line)) {
          const m = line.match(PHONE_REGEX);
          if (m) {
            phone = m[0];
            continue;
          }
        }

        if (!name && isLikelyNameValue(line)) {
          name = line;
          continue;
        }

        if (line !== name && !NON_DATA_LINE_RE.test(line)) {
          if (hasAddressSignal(line) || hasAddressNumberContext(line)) {
            addressLines.push(line);
          }
        }
      }

      const dedupedAddressLines = Array.from(new Set(addressLines.filter((l) => l && l !== name && l !== phone)));
      let address = dedupedAddressLines.join(", ");
      const rawText = lines.join(" | ");

      if (!address) {
        const inlineParts = splitInlineLocationSummary(rawText.replace(/\s*\|\s*/g, " "));
        if (inlineParts && !name) name = inlineParts.name;
        if (inlineParts && inlineParts.address) address = inlineParts.address;
      }

      if (!name && address) {
        name = lines.find((line) => line !== address && isLikelyNameValue(line)) || "";
      }

      const split = splitNameAndAddress(name, address, rawText);
      name = split.name;
      address = split.address;

      if (!isLikelyNameValue(name)) {
        const recovered = lines.find((line) => line !== address && isLikelyNameValue(line));
        if (recovered) name = recovered;
      }

      const hasAddressEvidence = hasAddressSignal(rawText);
      if (!isLikelyNameValue(name) || (!address && !hasAddressEvidence)) {
        return null;
      }

      // Try the v20 anchor-based address extractor from Manual Picker for
      // a better address.  parseRecordFromElement is called from MANY places
      // (some bypass parseManualRecordFromElement), so the bridge must live
      // here to cover all code paths in State Links, Dropdown, and fetch modes.
      if (typeof window.__lsExtractAddressFromElement === "function") {
        try {
          const v20Addr = window.__lsExtractAddressFromElement(el) || "";
          if (v20Addr && v20Addr.length > address.length) {
            address = v20Addr;
          }
        } catch (e) {}
      }

      const res = {
        name: split.name,
        address: address || split.address,
        state: "",
        website: website || "",
        email: email || "",
        source_url: window.location.href,
        raw_text: rawText
      };

      return res;
    }

    function parseOneLineLocationText(line, pageUrl = "") {
      const text = cleanInlineWhitespace(line);
      if (!text) return null;

      const normalized = text.replace(/[|\u2022\u00B7]/g, "|");
      const pipeParts = normalized.split(/\s*\|\s*/).map((part) => cleanInlineWhitespace(part)).filter(Boolean);
      if (pipeParts.length >= 2) {
        const candidateName = normalizeStoreName(pipeParts[0]);
        const candidateAddress = cleanInlineWhitespace(pipeParts.slice(1).join(", "));
        if (candidateName && candidateAddress && hasAddressSignal(candidateAddress) && !looksLikeJunkName(candidateName)) {
          return {
            name: candidateName,
            address: candidateAddress,
            state: "",
            website: "",
            email: "",
            source_url: pageUrl || "",
            raw_text: text
          };
        }
      }

      const numberStart = text.search(/\b(?:[\p{L}]\s*[-/]?\s*)?[\p{N}]{1,6}(?:[-/][\p{N}]{1,6})?\s+/u);
      if (numberStart > 1) {
        const candidateName = normalizeStoreName(text.slice(0, numberStart));
        const candidateAddress = cleanInlineWhitespace(text.slice(numberStart));
        if (candidateName && candidateAddress && hasAddressSignal(candidateAddress) && !looksLikeJunkName(candidateName)) {
          return {
            name: candidateName,
            address: candidateAddress,
            state: "",
            website: "",
            email: "",
            source_url: pageUrl || "",
            raw_text: text
          };
        }
      }

      const bestSplit = [];
      for (let idx = 1; idx < pipeParts.length; idx += 1) {
        const left = normalizeStoreName(pipeParts.slice(0, idx).join(" "));
        const right = cleanInlineWhitespace(pipeParts.slice(idx).join(", "));
        if (!left || !right) continue;
        if (!hasAddressSignal(right) || looksLikeJunkName(left)) continue;
        bestSplit.push({ name: left, address: right });
      }
      if (bestSplit.length) {
        const top = bestSplit.sort((a, b) => a.address.length - b.address.length)[0];
        return {
          name: top.name,
          address: top.address,
          state: "",
          website: "",
          email: "",
          source_url: pageUrl || "",
          raw_text: text
        };
      }

      return null;
    }

    function parseManualRecordFromElement(el) {
      const rec = parseRecordFromElement(el);

      // Always try the v20 anchor-based address extractor from Manual Picker
      // to IMPROVE the address, even when parseRecordFromElement succeeded.
      // parseRecordFromElement uses the old hasAddressSignal line-by-line
      // filter which misses "Shop No 10", "Plot No 1", "Near X", "Palam
      // Vihar", etc.  The v20 extractor (exposed via sidebar_runtime.js)
      // uses STREET_STARTER, LANDMARK_STARTER, gap-fill locality detection,
      // and produces much more complete addresses.
      if (typeof window.__lsExtractAddressFromElement === "function") {
        try {
          const betterAddr = window.__lsExtractAddressFromElement(el) || "";
          if (betterAddr) {
            if (rec) {
              // Replace if the v20 extractor found a better address
              const existing = cleanInlineWhitespace(rec.address || "");
              if (!existing || betterAddr.length > existing.length) {
                rec.address = betterAddr;
              }
            }
          }
        } catch (e) {}
      }
      // Also try the v20 name extractor
      if (typeof window.__lsExtractNameFromElement === "function") {
        try {
          const betterName = window.__lsExtractNameFromElement(el) || "";
          if (betterName && rec) {
            const existingName = cleanInlineWhitespace(rec.name || "");
            // Only replace if current name is empty/junk and v20 found something
            if (!existingName || looksLikeJunkName(existingName)) {
              rec.name = betterName;
            }
          }
        } catch (e) {}
      }

      if (rec) return rec;

      const rawLines = cleanMeaningfulLines(getElementTextLines(el, { allowHiddenTextFallback: true }));
      const raw = rawLines.join(" | ");
      if (!raw || raw.length < 8) return null;

      let name = "";
      name = pickBestNameCandidateFromElement(el);

      if (!name) {
        name = rawLines.find((line) => isLikelyNameValue(line)) || "";
      }
      if (!name) {
        name = (raw.split("|")[0] || "").trim();
      }
      if (!isLikelyNameValue(name)) {
        // Try one-line parse as a last resort
        const oneLineFull = (el?.innerText || el?.textContent || "").replace(/\s+/g, " ").trim();
        const oneLineParsed = parseOneLineLocationText(oneLineFull, window.location.href);
        if (oneLineParsed) return oneLineParsed;
        return null;
      }

      // Use the v20 anchor-based address extractor from Manual Picker mode when
      // it is available (sidebar_runtime.js exposes it globally via
      // window.__lsExtractAddressFromElement).  This gives State Links and
      // Dropdown the same STREET_STARTER / LANDMARK_STARTER / gap-fill
      // locality detection instead of the older hasAddressSignal line filter.
      let address = "";
      if (typeof window.__lsExtractAddressFromElement === "function") {
        try {
          address = window.__lsExtractAddressFromElement(el) || "";
        } catch (e) { address = ""; }
      }

      // Fallback to the original line-filter approach when the global isn't set.
      if (!address) {
        const addressParts = rawLines.filter((line) => {
          if (!line || line === name) return false;
          return hasAddressSignal(line) || hasAddressNumberContext(line);
        });
        address = Array.from(new Set(addressParts)).join(", ");
      }

      if (!address) {
        const inlineParts = splitInlineLocationSummary(raw.replace(/\s*\|\s*/g, " "));
        if (inlineParts) {
          if (!name || name === raw || name === rawLines[0]) name = inlineParts.name;
          address = inlineParts.address || address;
        }
      }

      // Try one-line parse if still no address
      if (!address) {
        const oneLineFull = (el?.innerText || el?.textContent || "").replace(/\s+/g, " ").trim();
        const oneLineParsed = parseOneLineLocationText(oneLineFull, window.location.href);
        if (oneLineParsed) return oneLineParsed;
      }

      const hasAddressEvidence = hasAddressSignal(raw);

      const mailtoEl = el?.querySelector?.("a[href^='mailto:']");
      const email = mailtoEl
        ? (mailtoEl.getAttribute("href") || "").replace(/^mailto:/i, "").split("?")[0].trim()
        : "";
      const website = chooseBestWebsiteLink(el);

      const split = splitNameAndAddress(name, address, raw);
      name = split.name;
      address = split.address;

      if (!isLikelyNameValue(name)) {
        const recovered = rawLines.find((line) => isLikelyNameValue(line));
        if (recovered) name = recovered;
      }

      // Keep profile-style cards (name + profile link) even when there is no
      // postal address/phone signal on the card itself.
      if (!address && !hasAddressEvidence && !email && !website) {
        return null;
      }

      const result = {
        name,
        address,
        state: "",
        website: website || "",
        email: email || "",
        raw_text: raw,
        source_url: window.location.href
      };

      return result;
    }

    // Patch 5: isJunkContainer - filters out FAQ/nearby-store/related-location sections
    function buildFallbackRecordFromElement(el, sourceUrl) {
      if (!el) return null;

      const rawLines = cleanMeaningfulLines(
        getElementTextLines(el, { allowHiddenTextFallback: true })
      );
      const raw = rawLines.join(" | ");
      if (!raw || raw.length < 8) return null;

      let name = pickBestNameCandidateFromElement(el);
      if (!name) {
        name = rawLines.find((line) => isLikelyNameValue(line)) || rawLines[0] || "";
      }
      name = normalizeStoreName(name);

      if (!isLikelyNameValue(name) && locationLikeScore(el) < 2) {
        return null;
      }

      const addressParts = rawLines.filter((line) => {
        if (!line || line === name) return false;
        return (
          hasAddressSignal(line) ||
          hasAddressNumberContext(line)
        );
      });
      let address = Array.from(new Set(addressParts)).join(", ");
      if (!address) {
        const inlineParts = splitInlineLocationSummary(raw.replace(/\s*\|\s*/g, " "));
        if (inlineParts?.address) address = inlineParts.address;
      }
      // Try the v20 anchor-based address extractor for a better result
      if (typeof window.__lsExtractAddressFromElement === "function") {
        try {
          const betterAddr = window.__lsExtractAddressFromElement(el) || "";
          if (betterAddr && (!address || betterAddr.length > address.length)) {
            address = betterAddr;
          }
        } catch (e) {}
      }

      const mailtoEl = el?.querySelector?.("a[href^='mailto:']");
      const email = mailtoEl
        ? (mailtoEl.getAttribute("href") || "").replace(/^mailto:/i, "").split("?")[0].trim()
        : "";
      const website = chooseBestWebsiteLink(el);

      if (!isLikelyNameValue(name)) {
        return null;
      }

      if (!address && !hasAddressSignal(raw) && !email && !website && locationLikeScore(el) < 3) {
        return null;
      }

      return {
        name,
        address,
        state: "",
        website: website || "",
        email: email || "",
        raw_text: raw,
        source_url: sourceUrl || window.location.href
      };
    }

    function isJunkContainer(el) {
      const text = cleanInlineWhitespace(el?.innerText || el?.textContent || "");
      if (!text) return true;
      const headingText = cleanInlineWhitespace(
        el?.querySelector?.("h1, h2, h3, h4, h5, h6, [role='heading']")?.innerText ||
        el?.querySelector?.("h1, h2, h3, h4, h5, h6, [role='heading']")?.textContent ||
        ""
      );
      const basis = headingText || text;

      if (el?.closest?.("header, footer, nav")) return true;
      if (/frequently asked questions?/i.test(basis)) return true;
      if (/nearby stores?/i.test(basis)) return true;
      if (/related locations?/i.test(basis)) return true;
      if (/you may also like|recommended/i.test(basis)) return true;
      if (/privacy|terms|cookie|accessibility|help|support/i.test(basis)) return true;

      // Allow real location cards that include CTA copy like "Get Directions".
      // Only apply generic junk patterns for very short, utility-like blocks.
      if (text.length <= 72 && JUNK_NAME_PATTERNS.some((re) => re.test(text))) return true;
      return false;
    }


    function discoverRepeatingCards(root) {
      if (!root) return [];

      // Prefer obvious table rows
      const tbody = root.querySelector?.("tbody");
      if (tbody) {
        try {
          const rows = Array.from(tbody.querySelectorAll(":scope > tr"));
          if (rows.length >= 2) return rows;
        } catch (e) {
          const rowsFallback = Array.from(tbody.querySelectorAll("tr"));
          if (rowsFallback.length >= 2) return rowsFallback;
        }
      }

      // Candidate parents: nodes where many siblings share the same tag
      const parents = Array.from(root.querySelectorAll("*"))
        .filter((p) => p.children && p.children.length >= 2)
        .slice(0, 800); // safety cap

      let bestItems = [];
      let bestScore = 0;

      for (const p of parents) {
        const kids = Array.from(p.children);
        if (kids.length < 2) continue;

        // group by tagName
        const byTag = new Map();
        for (const k of kids) {
          const tag = k.tagName;
          byTag.set(tag, (byTag.get(tag) || 0) + 1);
        }

        // choose most common tag among children
        let commonTag = null;
        let commonCount = 0;
        for (const [tag, count] of byTag.entries()) {
          if (count > commonCount) {
            commonTag = tag;
            commonCount = count;
          }
        }
        if (!commonTag || commonCount < 2) continue;

        const candidate = kids.filter((k) => k.tagName === commonTag);
        let score = 0;
        try {
          score = scoreCandidateItems(candidate);
        } catch (e) {
          score = 0;
        }

        if (score > bestScore) {
          bestScore = score;
          bestItems = candidate;
        }
      }

      return bestItems || [];
    }

    function scoreCandidateItems(items) {
      if (!items || items.length < 2) return 0;

      let richness = 0;
      let parseBonus = 0;
      let uiPenalty = 0;

      for (const el of items.slice(0, 12)) {
        const text = getElementText(el, { allowHiddenTextFallback: true }).trim();
        if (!text) continue;

        const lines = getElementTextLines(el, { allowHiddenTextFallback: true });
        const len = text.length;
        richness += Math.min(10, lines.length) + Math.min(20, Math.floor(len / 40));

        if (parseManualRecordFromElement(el)) parseBonus += 14;
        const controls = el.querySelectorAll(
          "select, input, button, textarea, [role='combobox'], [role='listbox'], [role='button']"
        ).length;
        if (controls) uiPenalty += Math.min(8, controls * 2);
      }

      const sizeFactor = Math.min(30, items.length);
      return richness + sizeFactor + parseBonus - uiPenalty;
    }

    function getStableContainerClassSignature(el) {
      if (!el) return [];
      return Array.from(el.classList || [])
        .filter(isStableClass)
        .slice(0, 3)
        .sort();
    }

    function containersShareStableSignature(a, b) {
      if (!a || !b) return false;
      if ((a.tagName || "").toLowerCase() !== (b.tagName || "").toLowerCase()) return false;
      const aSig = getStableContainerClassSignature(a);
      const bSig = getStableContainerClassSignature(b);
      if (!aSig.length || !bSig.length) return false;
      return aSig.every((cls) => bSig.includes(cls));
    }

    function containerHasItemsForSelector(container, itemSelector) {
      if (!container) return false;

      let items = [];
      if (itemSelector) {
        try {
          items = getDirectMatchingChildren(container, itemSelector);
        } catch (e) {
          items = [];
        }
      }

      if (!items.length) {
        items = Array.from(container.children || []);
      }

      items = items.filter((el) => {
        const text = getElementText(el, { allowHiddenTextFallback: true }).trim();
        return text.length > 0;
      });

      if (!items.length) return false;

      const probe = items.slice(0, Math.min(6, items.length));
      const evidence = probe.filter((el) => {
        if (parseManualRecordFromElement(el)) return true;
        if (locationLikeScore(el) >= 2) return true;
        return false;
      }).length;

      return evidence >= 1;
    }

    function broadenToDocumentWideItemsIfSinglePage(containerEl, itemSelector, rootDoc) {
      const doc = rootDoc || containerEl?.ownerDocument || document;
      if (!containerEl || !itemSelector || !doc || typeof doc.querySelectorAll !== "function") return null;

      let pagerScope = null;
      try {
        pagerScope = typeof resolvePagerScopeForSelectMode === "function"
          ? resolvePagerScopeForSelectMode(null, null, doc)
          : null;
      } catch (e) {
        pagerScope = null;
      }

      let hasPagination = false;
      try {
        const scope = pagerScope || doc;
        const hasLoadMore =
          typeof findLoadMoreControl === "function" &&
          !!findLoadMoreControl(scope);
        const hasNext =
          typeof findNextPageControlInScope === "function" &&
          !!findNextPageControlInScope(scope);
        const maxPage =
          typeof getMaxPageNumberFromScope === "function"
            ? Number(getMaxPageNumberFromScope(scope) || 0)
            : 0;
        hasPagination = hasLoadMore || hasNext || maxPage > 1;
      } catch (e) {
        hasPagination = false;
      }
      if (hasPagination) return null;

      let localItems = [];
      try {
        localItems = getDirectMatchingChildren(containerEl, itemSelector);
      } catch (e) {
        localItems = [];
      }
      localItems = filterNestedCandidateElements(localItems);

      let globalItems = [];
      try {
        globalItems = Array.from(doc.querySelectorAll(itemSelector))
          .filter((el) => (doc !== document || isVisible(el)))
          .filter((el) => getElementText(el, { allowHiddenTextFallback: doc !== document }).trim().length > 0);
      } catch (e) {
        globalItems = [];
      }
      globalItems = filterNestedCandidateElements(globalItems);

      if (globalItems.length <= localItems.length + 2) return null;

      const probe = globalItems.slice(0, Math.min(20, globalItems.length));
      const parseable = probe.filter((el) => parseManualRecordFromElement(el)).length;
      const parseRate = probe.length ? parseable / probe.length : 0;

      if (parseable >= 3 || parseRate >= 0.35) {
        return {
          containerEl: doc.body || doc.documentElement || containerEl,
          itemSelector
        };
      }

      return null;
    }

    function expandContainersBySiblingPattern(containers, itemSelector, doc) {
      if (!Array.isArray(containers) || containers.length !== 1) return containers;
      const base = containers[0];
      if (!base) return containers;

      const parent = base.parentElement;
      if (!parent) return containers;

      const siblingMatches = Array.from(parent.children || [])
        .filter((el) => el && el !== base)
        .filter((el) => containersShareStableSignature(base, el))
        .filter((el) => containerHasItemsForSelector(el, itemSelector));

      if (!siblingMatches.length) return containers;

      const merged = [base, ...siblingMatches];
      const deduped = [];
      const seen = new Set();
      for (const el of merged) {
        if (!el || seen.has(el)) continue;
        seen.add(el);
        deduped.push(el);
      }

      log(
        `Expanded records container from 1 to ${deduped.length} sibling groups (same section pattern).`
      );
      return deduped;
    }

    function extractRecordsFromContainer(containerSelector, itemSelector, rootDoc, options) {
      const doc = rootDoc || document;
      const opts = options || {};
      let containers = resolveElementsReference(containerSelector, doc, {
        visibleOnly: doc === document,
        selector: "main, section, div, article, ul, ol, table, tbody",
        minScore: 8,
        scoreFn: (el) => {
          const kids = Array.from(el.children || []).filter(
            (ch) => getElementText(ch, { allowHiddenTextFallback: doc !== document }).length > 0
          );
          return Math.min(20, kids.length);
        }
      });

      containers = expandContainersBySiblingPattern(containers, itemSelector, doc);

      if (!containers.length) {
        log("Records container not found for selector: " + containerSelector);
        return [];
      }

      if (!rootDoc) lastRecordsContainer = containers[0];

      const allRecords = [];

      for (const container of containers) {
        let items = [];

        if (itemSelector) {
          try {
            items = getDirectMatchingChildren(container, itemSelector);

            const tagOnly = typeof itemSelector === "string"
              ? ((itemSelector || "").trim().split(/[\.\[:\s#]/)[0] || "")
              : ((itemSelector && itemSelector.tag) || "");

            if (!items.length && tagOnly && tagOnly !== "*") {
              items = Array.from(container.children || []).filter(
                (ch) => (ch.tagName || "").toLowerCase() === tagOnly.toLowerCase()
              );
            }

            if (!items.length) {
              items = Array.from(container.children || []);
            }

            let currentParseable = items.filter((el) => parseManualRecordFromElement(el) != null).length;

            // When only 1-2 items found, ALWAYS try discoverRepeatingCards on
            // the single item — even when it IS parseable.  The prior guard
            // `if (!parsedSingle && singleLike < 2)` was the root cause of
            // "dropdown only picks first card": if the first card was
            // parseable we bailed out of discovery and missed all the others.
            if (items.length <= 2) {
              const singleRoot = items[0];
              if (singleRoot) {
                const discovered = discoverRepeatingCards(singleRoot);
                if (discovered && discovered.length >= 2) {
                  items = discovered;
                  currentParseable = items.filter((el) => parseManualRecordFromElement(el) != null).length;
                }
              }
            }

            if (items.length < 10) {
              const discovered = discoverRepeatingCards(container);
              if (discovered && discovered.length > items.length) {
                const discoveredParseable = discovered.filter((el) => parseManualRecordFromElement(el) != null).length;
                const shouldBroaden =
                  !items.length ||
                  (currentParseable === 0 && discoveredParseable > 0) ||
                  // NEW: Very few items found but many more discoverable — trust discovery
                  (items.length <= 2 && discovered.length >= Math.max(3, items.length * 3) && discoveredParseable > 0) ||
                  (items.length < 3 && currentParseable < Math.ceil(items.length / 2) && discoveredParseable > currentParseable) ||
                  (items.length >= 2 && discovered.length > items.length * 1.5 && discoveredParseable >= currentParseable + 2);

                if (shouldBroaden) {
                  items = discovered;
                }
              }
            }
          } catch (e) {
            items = Array.from(container.children || []);
          }
        }

        if (!items.length && (container.tagName || "").toUpperCase() === "TABLE") {
          items = Array.from(container.querySelectorAll("tbody tr"));
        }

        if (!items.length) items = Array.from(container.children || []);

        items = filterNestedCandidateElements(
          items.filter((ch) => getElementText(ch, { allowHiddenTextFallback: doc !== document }).length > 0)
        );

        const pageSeen = new Set();
        for (const item of items) {
          let rec = opts.allowManualFallback ? parseManualRecordFromElement(item) : parseRecordFromElement(item);
          if (!rec) {
            const oneLineParsed = parseOneLineLocationText(
              item.innerText || item.textContent || "",
              doc === document ? window.location.href : (doc.URL || "")
            );
            if (oneLineParsed) {
              rec = oneLineParsed;
            }
          }
          if (!rec && opts.allowManualFallback) {
            rec = buildFallbackRecordFromElement(
              item,
              doc === document ? window.location.href : (doc.URL || "")
            );
          }
          if (!rec) continue;
          const key = recordKey(rec);
          if (pageSeen.has(key)) continue;
          pageSeen.add(key);
          allRecords.push(rec);
        }
      }

      return allRecords;
    }


    function extractRecordsHeuristic() {
      const candidates = Array.from(
        document.querySelectorAll("table, ul, ol, div, section, article")
      );

      let best = null;
      let bestScore = -1;

      for (const el of candidates) {
        const children = Array.from(el.children).filter(
          (ch) => getElementText(ch).length > 0
        );
        if (children.length < 3) continue;

        let score = 0;
        for (const ch of children) {
          const text = getElementText(ch);
          if (PHONE_REGEX.test(text)) score += 2;
          if (ADDRESS_HINT_REGEX.test(text)) score += 1;
        }
        if (score > bestScore) {
          bestScore = score;
          best = el;
        }
      }

      if (!best) return [];

      lastRecordsContainer = best;

      const records = [];
      const pageSeen = new Set();
      for (const child of filterNestedCandidateElements(Array.from(best.children))) {
        const rec = parseRecordFromElement(child);
        if (!rec) continue;
        const key = recordKey(rec);
        if (pageSeen.has(key)) continue;
        pageSeen.add(key);
        records.push(rec);
      }
      return records;
    }


    function collectRecordsForPage(filterLabel, seenKeys, containerSelector, itemSelector, rootDoc, options) {
      const pageRecords = containerSelector
        ? extractRecordsFromContainer(containerSelector, itemSelector, rootDoc, options)
        : extractRecordsHeuristic(); // heuristic is for live page only

      const newRecords = [];
      for (const rec of pageRecords) {
        if (filterLabel && !rec.state) rec.state = filterLabel;

        const key = recordKey(rec);
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          newRecords.push(rec);
        }
      }
      return newRecords;
    }

    // Wait until the results container changes (new cards appear) or timeout elapses.
    // Falls back gracefully if the container doesn't exist yet.
    function waitForContainerUpdate(containerSelector, timeoutMs) {
      return new Promise((resolve) => {
        const timeout = timeoutMs || 5000;

        function getContainer() {
          try { return resolveElementReference(containerSelector, document); } catch (e) { return null; }
        }

        function getSnapshot(el) {
          if (!el) return "";
          try {
            const snap = getCardsSnapshot(el, null, null);
            return [snap.count, snap.head, snap.tail, snap.scrollHeight].join("|");
          } catch (e) {
            return el.innerHTML.length + "|" + (el.innerText || "").trim().slice(0, 300);
          }
        }

        const initialEl = getContainer();
        const initial = getSnapshot(initialEl);

        if (!initialEl || !initial) {
          setTimeout(resolve, timeout);
          return;
        }

        let done = false;
        let bodyObs;
        let containerObs;

        const check = () => {
          if (done) return;
          const currentEl = getContainer();
          if (!currentEl) return;
          if (getSnapshot(currentEl) !== initial) {
            done = true;
            cleanup();
            resolve();
          }
        };

        try {
          containerObs = new MutationObserver(check);
          containerObs.observe(initialEl, { childList: true, subtree: true, characterData: true, attributes: true });
        } catch (e) { }

        if (initialEl !== document.body) {
          try {
            bodyObs = new MutationObserver(check);
            bodyObs.observe(document.body, { childList: true, subtree: true, characterData: true });
          } catch (e) { }
        }

        const iv = setInterval(check, 200);
        const to = setTimeout(() => {
          if (!done) { done = true; cleanup(); resolve(); }
        }, timeout);

        function cleanup() {
          try { containerObs && containerObs.disconnect(); } catch (e) { }
          try { bodyObs && bodyObs.disconnect(); } catch (e) { }
          clearInterval(iv);
          clearTimeout(to);
        }

        check();
      });
    }


    async function scrapeAllPagesForCurrentFilter(
      filterLabel,
      seenKeys,
      containerSelector,
      itemSelector,
      paginationSelector,
      maxPages,
      options
    ) {
      // Activate popup blocker for all scraping modes
      if (typeof window.__lsActivatePopupBlocker === "function") {
        try { window.__lsActivatePopupBlocker(); } catch(e) {}
      }
      const runOpts = options || {};
      const container = resolveElementReference(containerSelector, document, {
        visibleOnly: true,
        selector: "main, section, div, article, ul, ol, table, tbody",
        minScore: 8
      });
      const pagerScope = getLikelyPaginationScope(container, paginationSelector, document);
      const fetchNextUrl = paginationSelector
        ? findNextPageHrefInDoc(document, window.location.href, paginationSelector, containerSelector)
        : null;

      const liveRecords = collectRecordsForPage(
        filterLabel,
        seenKeys,
        containerSelector,
        itemSelector,
        document,
        runOpts
      );

      if (!paginationSelector) {
        return liveRecords;
      }

      // #6: Only use fetch mode when the URL is clearly trustworthy
      let useFetch = false;
      if (fetchNextUrl) {
        try {
          const nextUrlObj = new URL(fetchNextUrl, window.location.href);
          const isSameOrigin = nextUrlObj.origin === window.location.origin;
          const isRealHref = /^https?:/.test(nextUrlObj.protocol) && fetchNextUrl !== "#" && !/^javascript:/i.test(fetchNextUrl);
          // Check if pager uses anchor-based navigation (not JS-only buttons).
          // Handle the case where the picked pager scope is itself an <a>.
          const pagerHasAnchors = pagerScope
            ? (
              ((pagerScope.tagName || "").toUpperCase() === "A" &&
                pagerScope.hasAttribute?.("href") &&
                !isBadPaginationHref(pagerScope.getAttribute("href")))
              ||
              Array.from(pagerScope.querySelectorAll?.("a[href]") || [])
                .filter((a) => !isBadPaginationHref(a.getAttribute("href"))).length >= 1
            )
            : false;

          if (isSameOrigin && isRealHref && pagerHasAnchors) {
            // Trial fetch: verify the fetched DOM actually produces parseable records
            try {
              const trialDoc = await fetchHtmlDocument(fetchNextUrl);
              const trialRecords = extractRecordsFromContainer(containerSelector, itemSelector, trialDoc, runOpts);
              if (trialRecords.length >= 1) {
                useFetch = true;
              } else {
                log("Fetch trial produced 0 records - falling back to live DOM pagination.");
              }
            } catch (e) {
              log("Fetch trial failed - falling back to live DOM pagination: " + e);
            }
          } else {
            log("Fetch URL not trustworthy (sameOrigin=" + isSameOrigin + ", realHref=" + isRealHref + ", pagerAnchors=" + pagerHasAnchors + ") - using live DOM.");
          }
        } catch (e) {
          log("Fetch URL parse error - using live DOM: " + e);
        }
      }

      if (useFetch && fetchNextUrl) {
        const fetchedRecords = await scrapeAllPagesByFetching({
          filterLabel: filterLabel || "",
          seenKeys,
          containerSelector,
          itemSelector,
          maxPages: maxPages || 200,
          startAtPage: 2,
          pagerSelector: paginationSelector,
          containerRef: containerSelector,
          parseMode: runOpts.allowManualFallback ? "manual" : "default"
        });
        return [...liveRecords, ...fetchedRecords];
      }

      const result = await scrapePaginatedResultsDom({
        filterLabel: filterLabel || "",
        seenKeys,
        allRecords: [...liveRecords],
        containerSelector,
        itemSelector,
        pagerSelector: paginationSelector,
        maxPages: maxPages || 200,
        progressPrefix: "Scraping filtered results",
        allowManualFallback: !!runOpts.allowManualFallback
      });

      return result.records.length ? result.records : liveRecords;
    }

    function scorePagerAncestor(el) {
      if (!el || !el.tagName) return -999;
      let score = 0;
      const tag = (el.tagName || "").toLowerCase();
      const role = (el.getAttribute?.("role") || "").toLowerCase();
      const aria = (el.getAttribute?.("aria-label") || "").toLowerCase();
      const cls = (el.className || "").toString().toLowerCase();

      if (tag === "nav" || role === "navigation") score += 12;
      if (/pagination|pager/.test(aria) || /pagination|pager/.test(cls)) score += 15;

      // Check for real pagination signals inside
      if (el.querySelector?.("a[rel='next']")) score += 15;
      if (el.querySelector?.("[aria-current='page']")) score += 12;
      const numericEls = Array.from(el.querySelectorAll?.("a, button, span") || []).filter((c) => parseVisiblePageNumber(c) != null);
      if (numericEls.length >= 2) score += 15;
      const innerText = paginationNorm(el.innerText || el.textContent || "");
      if (/\b(next|load more|show more|previous|prev)\b/.test(innerText)) score += 8;

      // Penalize huge wrappers
      const childCount = el.children ? el.children.length : 0;
      if (childCount > 40) score -= 15;
      if (tag === "body" || tag === "html" || tag === "main") score -= 50;
      if (tag === "header" || tag === "footer") score -= 10;

      return score;
    }

    function findBestPagerAncestor(clickedEl) {
      let best = null;
      let bestScore = -999;
      let node = clickedEl;
      for (let hop = 0; hop < 8 && node; hop++) {
        const score = scorePagerAncestor(node);
        if (score > bestScore) {
          bestScore = score;
          best = node;
        }
        node = node.parentElement;
      }
      // Require a minimum score of 10 to accept (must have real pagination signals)
      return bestScore >= 10 ? best : null;
    }

    async function askForPaginationSelector(onDone, options) {
      const hooks = options && typeof options === "object" ? options : {};
      const wants = await customConfirm(
        "Does this results list have pagination (page numbers, Next/Prev, or Load More)?\n\n" +
        "Select OK to identify the pagination controls, or Cancel if all results are on one page."
      );

      if (!wants) {
        if (typeof hooks.onDecision === "function") {
          try { hooks.onDecision(false); } catch (e) {}
        }
        return onDone(null);
      }
      if (typeof hooks.onDecision === "function") {
        try { hooks.onDecision(true); } catch (e) {}
      }

      startSinglePick(
        "Click anywhere inside the pagination controls area (page numbers, Next/Prev, or Load More).\n\n" +
        "This is only to identify the pagination container.",
        async ({ element }) => {
          // Walk up ancestors, score each for real pagination signals
          let pager = findBestPagerAncestor(element);

          if (!pager) {
            // No good scope found - ask user to click the next control directly
            const retry = await customConfirm(
              "I couldn't detect a clear pagination area around that element.\n\n" +
              "Would you like to try clicking the Next button (or a page number) directly instead?"
            );
            if (retry) {
              return askForPaginationSelector(onDone, hooks);
            }
            return onDone(null);
          }

          const model = detectPaginationModel({ pagerScope: pager, container: lastRecordsContainer, itemSelector: null });
          const nextControl = model.nextPageEl || model.nextEl || model.loadMoreEl ||
            findBestPaginationControl(pager, "page_number", { currentPage: model.currentPage || 1 });

          // Highlight the pager scope
          const prevPagerOutline = pager.style.outline;
          pager.style.outline = "3px dashed #3b82f6";

          // Highlight the inferred next control
          let prevControlOutline = "";
          if (nextControl) {
            prevControlOutline = nextControl.style.outline;
            nextControl.style.outline = "3px solid #f43f5e";
            try { nextControl.scrollIntoView({ block: "center", behavior: "smooth" }); } catch (e) { }
          }

          const modelLabel = (model.type || "unknown").replace(/_/g, " ");
          const controlText = nextControl ? (nextControl.innerText || nextControl.textContent || "").trim().slice(0, 40) : "none";
          const confirmMsg = `Pagination area highlighted in blue dashes.` +
            (nextControl ? `\nNext action (pink): "${controlText}" (${modelLabel}).` : `\nNo next control found.`) +
            `\n\nDoes this look correct?`;

          const isCorrect = await customConfirm(confirmMsg);
          pager.style.outline = prevPagerOutline;
          if (nextControl) nextControl.style.outline = prevControlOutline;

          if (!isCorrect) {
            alertOnce("Please try picking the pagination area again, or Cancel if there isn't one.");
            return askForPaginationSelector(onDone, hooks);
          }

          const fingerprint = getElementFingerprint(pager);
          if (typeof hooks.onPicked === "function") {
            try { hooks.onPicked(fingerprint); } catch (e) {}
          }
          onDone(fingerprint);
        },
        { allowPageClick: false }
      );
    }

    // ---------- XLSX export ----------

    async function downloadRecordsAsExcel(records, options) {
      const opts = options || {};
      const cleanedRows = buildCleanExportRows(records);
      const excelRecords = sanitizeRecordsForExcel(cleanedRows);
      if (!cleanedRows || !cleanedRows.length) {
        alertOnce("Finished but no locations were found to download.");
        updateStatusOverlay(100, "Scraping finished.", "No locations were found to export.");
        setStatusOverlayCompleted(false);
        return;
      }

      if (typeof XLSX === "undefined" && typeof window.XLSX === "undefined") {
        alertOnce(
          "XLSX library not loaded. Please make sure xlsx.full.min.js is included."
        );
        updateStatusOverlay(100, "Scraping finished.", "XLSX export is unavailable. Use CSV below.");
        setStatusOverlayCompleted(true);
        return;
      }

      try {
        const XLSXLib = (typeof XLSX !== "undefined" ? XLSX : window.XLSX);
        const wb = XLSXLib.utils.book_new();
        const ws = XLSXLib.utils.json_to_sheet(excelRecords, { header: EXPORT_COLUMNS });

        if (ws["!ref"]) {
          ws["!autofilter"] = { ref: ws["!ref"] };
        }

        try {
          for (let c = 0; c < EXPORT_COLUMNS.length; c++) {
            const ref = XLSXLib.utils.encode_cell({ r: 0, c });
            if (!ws[ref]) ws[ref] = { t: "s", v: EXPORT_COLUMNS[c] };
            ws[ref].s = ws[ref].s || {};
            ws[ref].s.font = Object.assign({}, ws[ref].s.font || {}, { bold: true });
          }
        } catch (e) {}

        XLSXLib.utils.book_append_sheet(wb, ws, "Locations");

        const wbout = XLSXLib.write(wb, {
          bookType: "xlsx",
          type: "array",
          cellStyles: true
        });

        const filename = makeExportFilename("xlsx", cleanedRows.length);
        const mimeType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

        // Primary: use extension download API (background service worker)
        let downloaded = false;
        try {
          downloaded = await tryExtensionDownloadBase64(
            filename,
            mimeType,
            arrayBufferToBase64(wbout)
          );
        } catch (e) { downloaded = false; }

        // Fallback: create a Blob URL and trigger download via <a> click.
        // This works in both content-script and sidebar contexts and handles
        // large files that exceed Chrome's data-URL size limit (~2 MB).
        if (!downloaded) {
          try {
            const blob = new Blob([wbout], { type: mimeType });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = filename;
            a.style.display = "none";
            (document.body || document.documentElement).appendChild(a);
            a.click();
            setTimeout(function() {
              try { URL.revokeObjectURL(url); } catch (e) {}
              try { a.remove(); } catch (e) {}
            }, 2000);
            downloaded = true;
          } catch (blobErr) {
            downloaded = false;
          }
        }

        if (!downloaded) {
          alertOnce("XLSX export failed. Please use CSV download instead.");
          updateStatusOverlay(100, "Scraping finished.", "XLSX export failed. Use CSV below.");
          setStatusOverlayCompleted(true);
          return;
        }
      } catch (e) {
        safeConsoleError("XLSX export failed:", e);
        alertOnce("XLSX export failed. Please use CSV download.");
        updateStatusOverlay(100, "Scraping finished.", "XLSX export failed. Use CSV below.");
        setStatusOverlayCompleted(true);
        return;
      }

      currentScrapeRecordsRef = cleanedRows;
      setStatusOverlayCompleted(true);
      updateStatusOverlay(
        100,
        "Scraping finished.",
        opts.message || "Excel file downloaded. You can also use the CSV/XLSX buttons below."
      );

      if (opts.hideAfterMs > 0) {
        setTimeout(hideStatusOverlay, opts.hideAfterMs);
      }
    }

    async function finishExtraction(records) {
      const cleanedRows = buildCleanExportRows(records);
      currentScrapeRecordsRef = Array.isArray(cleanedRows) ? cleanedRows : [];

      if (!cleanedRows || !cleanedRows.length) {
        alertOnce(
          "Finished scraping, but I could not find any locations in the page layout."
        );
        updateStatusOverlay(100, "Scraping finished.", "No locations were found to export.");
        setStatusOverlayCompleted(false);
        return;
      }

      setStatusOverlayCompleted(true);
      updateStatusOverlay(
        100,
        "Scraping finished.",
        `Total locations: ${cleanedRows.length}. XLSX will download automatically. CSV/XLSX buttons remain available below.`
      );

      alertOnce(
        "Done! I found " +
        cleanedRows.length +
        " locations. The XLSX file will download now."
      );

      await downloadRecordsAsExcel(records, {
        message: `Total locations: ${cleanedRows.length}. Auto-downloaded XLSX. CSV/XLSX buttons remain available below.`
      });
    }
    // ---------- Shared pagination core ----------

    function paginationNorm(s) {
      return (s || "").toString().toLowerCase().replace(/\s+/g, " ").trim();
    }

    function absolutizeUrl(href, baseUrl) {
      try {
        return new URL(href, baseUrl || window.location.href).toString();
      } catch (e) {
        return href || "";
      }
    }

    function getPageNumberFromUrl(url) {
      try {
        const u = new URL(url, window.location.href);
        const raw =
          u.searchParams.get("page") ||
          u.searchParams.get("p") ||
          u.searchParams.get("pg") ||
          u.searchParams.get("paged");
        const n = raw ? parseInt(raw, 10) : NaN;
        if (Number.isFinite(n) && n >= 0) return n;
      } catch (e) { }
      const m =
        String(url || "").match(/[?&](?:page|p|pg|paged)=(\d{1,6})/i) ||
        String(url || "").match(/\/page\/(\d{1,6})(?:\/|$)/i);
      return m ? parseInt(m[1], 10) : null;
    }

    function isBadPaginationHref(href) {
      const h = (href || "").trim();
      if (!h) return true;
      if (h === "#") return true;
      if (/^javascript:/i.test(h)) return true;
      if (/^mailto:/i.test(h) || /^tel:/i.test(h)) return true;
      return false;
    }

    function isNextLikePaginationText(text) {
      const t = paginationNorm(text);
      if (!t) return false;
      if (/\b(next|next page|go to next|older|more pages|forward)\b/.test(t)) return true;
      if (/[\u203a\u00bb??]/.test(t)) return true;
      if (/(^|\s)(>>|>)(\s|$)/.test(t)) return true;
      return false;
    }

    function isPrevLikePaginationText(text) {
      const t = paginationNorm(text);
      if (!t) return false;
      if (/\b(prev|previous|back)\b/.test(t)) return true;
      if (/[\u2039\u00ab]/.test(t)) return true;
      if (/(^|\s)(<<|<)(\s|$)/.test(t)) return true;
      return false;
    }

    function scorePaginationScope(el, rootDoc) {
      if (!el || !isVisible(el)) return -999;
      if (isPaginationNoiseContext(el)) return -50;

      let score = 0;
      const tag = (el.tagName || "").toLowerCase();
      const role = (el.getAttribute("role") || "").toLowerCase();
      const aria = (el.getAttribute("aria-label") || "").toLowerCase();
      const cls = (el.className || "").toString().toLowerCase();

      if (tag === "nav" || role === "navigation") score += 5;
      if (aria.includes("pagination") || aria.includes("pager")) score += 10;
      if (/\b(pagination|pager|paging|page-link|page-item|paginationjs|pager-next)\b/.test(cls) || /pager__item--next/.test(cls)) score += 10;

      const buttons = Array.from(
        el.querySelectorAll("a[href], a.page-link, a[onclick], a[rel='next'], a[title*='next page' i], button, [role='button'], [data-num], [data-page], [data-pagenumber], li[class*='paginationjs'], li.pager__item--next, li.pager-next")
      );
      const numericButtons = buttons.filter((b) => parseVisibleOnlyPageNumber(b) != null);
      if (numericButtons.length >= 2) score += 15;
      if (numericButtons.length >= 5) score += 5;

      const hasNext = buttons.some((b) => {
        const txt = [
          b.innerText || b.textContent || "",
          b.getAttribute?.("aria-label") || "",
          b.getAttribute?.("title") || ""
        ].join(" ");
        const clsTxt = paginationNorm((b.className || "") + " " + (b.parentElement?.className || ""));
        return (
          /\b(load more|show more)\b/i.test(txt) ||
          isNextLikePaginationText(txt) ||
          /\bgo to next page\b/i.test(txt) ||
          /\bpager__item--next|pager-next|paginationjs-next\b/.test(clsTxt)
        );
      });
      if (hasNext) score += 10;

      if (el.querySelector("[aria-current='page'], .current, .active")) score += 10;

      // Penalties structural
      if (tag === "header" || tag === "footer") score -= 20;
      if (el.closest("header, footer")) score -= 20;

      return score;
    }

    function getPaginationScopeCandidates(container, rootDoc) {
      const doc = rootDoc || document;
      const results = new Set();

      // Look ascending from container
      let node = container || null;
      for (let hop = 0; node && hop < 6; hop++, node = node.parentElement) {
        if (node.tagName && !/^(TR|TD|TBODY|THEAD|TFOOT|TABLE)$/i.test(node.tagName)) {
          results.add(node);
        }
      }

      // Look globally for common hints
      const hints = [
        "nav[aria-label*='pagination' i]",
        "[role='navigation'][aria-label*='pagination' i]",
        ".pagination",
        ".pager",
        ".page-link",
        "[class*='page-link']",
        ".paginationjs",
        "[class*='paginationjs']",
        ".pager__item--next",
        ".pager-next",
        "a[rel='next']",
        "a[title*='next page' i]"
      ];
      for (const sel of hints) {
        try {
          doc.querySelectorAll(sel).forEach((el) => {
            if (el.matches?.("a, button, span, li")) {
              results.add(el.closest("nav, ul, ol, div, section, article") || el.parentElement || el);
            } else {
              results.add(el);
            }
          });
        } catch (e) { }
      }

      return Array.from(results);
    }

    function getLikelyPaginationScope(container, explicitSelector, rootDoc) {
      const doc = rootDoc || document;
      const explicit = resolveElementReference(explicitSelector, doc, {
        visibleOnly: doc === document,
        selector: "nav, [role='navigation'], .pagination, .pager, div, section",
        minScore: 6,
        scoreFn: (el) => {
          // Prefer elements that actually contain pagination signals
          return Math.max(0, scorePaginationScope(el, doc));
        }
      });
      if (explicit) return explicit;

      const candidates = getPaginationScopeCandidates(container, doc);
      let best = null;
      let bestScore = 0;

      for (const el of candidates) {
        const score = scorePaginationScope(el, doc);
        
        // Proximity bonus
        let proximityBonus = 0;
        if (container) {
          if (container.contains(el)) proximityBonus = 5;
          else if (el.parentElement === container.parentElement) proximityBonus = 8;
          else if (container.parentElement && el.parentElement === container.parentElement.parentElement) proximityBonus = 4;
        }

        let totalScore = score + proximityBonus;

        // Massive override if this element matches the explicit selector provided by user
        if (typeof explicitSelector === "string" && explicitSelector && el.matches?.(explicitSelector)) {
          totalScore += 1000;
        }

        if (totalScore >= 10 && (!best || totalScore > bestScore)) {
          best = el;
          bestScore = totalScore;
        }
      }

      return best;
    }

    function getPaginationScope(opts) {
      const options = opts || {};
      return getLikelyPaginationScope(
        options.resultsContainer || options.container || null,
        options.pagerContainerSelector || options.explicitSelector || null,
        options.rootDoc || document
      );
    }

    function getPaginationItems(container, itemSelector) {
      if (!container) return [];

      let items = [];
      if (itemSelector) {
        try { items = Array.from(container.querySelectorAll(itemSelector)); } catch (e) { }

        const tagOnly = (itemSelector || "").trim().split(/[\.\[:\s#]/)[0] || "";
        if ((items.length < 2 || items.length < 10) && tagOnly && tagOnly !== "*") {
          let tagItems = [];
          try {
            tagItems = Array.from(container.querySelectorAll(`:scope > ${tagOnly}`));
          } catch (e) {
            tagItems = Array.from(container.children).filter(
              (ch) => (ch.tagName || "").toLowerCase() === tagOnly.toLowerCase()
            );
          }
          if (tagItems.length > items.length) items = tagItems;
        }
      }

      if (!items.length) items = Array.from(container.children || []);

      if (items.length === 1) {
        const discovered = discoverRepeatingCards(items[0]);
        if (discovered && discovered.length >= 2) items = discovered;
      }

      if (items.length < 10) {
        const discovered = discoverRepeatingCards(container);
        if (discovered && discovered.length > items.length) items = discovered;
      }

      items = filterNestedCandidateElements(
        items.filter((el) => el && (el.innerText || "").trim().length > 0)
      );

      return items;
    }

    function getStableItemFingerprint(el) {
      if (!el) return "";
      try {
        const rec = parseRecordFromElement(el);
        if (rec) return recordKey(rec);
      } catch (e) { }
      const raw = cleanMeaningfulLines(((el.innerText || el.textContent || "") + "").split("\n")).join(" | ");
      return normalize(raw).slice(0, 300);
    }

    function getActivePageText(scope) {
      const root = scope || document;
      const active =
        root.querySelector?.("[aria-current='page']") ||
        root.querySelector?.(".is-active, .active, .current, .selected");
      return paginationNorm(active ? (active.innerText || active.textContent || "") : "");
    }

    function getCardsSnapshot(container, itemSelector, pagerScope) {
      if (!container) {
        return {
          count: 0,
          head: "",
          tail: "",
          scrollHeight: 0,
          activePage: getActivePageText(pagerScope),
          url: location.href
        };
      }

      const items = getPaginationItems(container, itemSelector);
      const keys = items.map(getStableItemFingerprint).filter(Boolean);
      const head = keys.slice(0, 3).join("|");
      const tail = keys.slice(-3).join("|");

      return {
        count: items.length,
        head,
        tail,
        scrollHeight: container.scrollHeight || 0,
        activePage: getActivePageText(pagerScope),
        url: location.href
      };
    }

    function getPageSignature(opts) {
      const options = opts || {};
      const container = options.container || null;
      const itemSelector = options.itemSelector || null;
      const pagerScope = options.pagerScope || null;
      const snap = getCardsSnapshot(container, itemSelector, pagerScope);
      // Incorporate head and tail keys into the signature to prevent loops where
      // the DOM looks new but the actual extracted data items are repeating.
      return JSON.stringify({
        url: snap.url,
        activePage: snap.activePage,
        count: snap.count,
        head: snap.head,
        tail: snap.tail
      });
    }

    function parsePageNumberSmart(el) {
      if (!el) return null;
      const host =
        el.closest?.("[data-num], [data-page], [data-pagenumber], li[class*='paginationjs']") ||
        el.parentElement ||
        null;
      const samples = [
        el.getAttribute?.("data-num"),
        el.getAttribute?.("data-page"),
        el.getAttribute?.("data-pagenumber"),
        host?.getAttribute?.("data-num"),
        host?.getAttribute?.("data-page"),
        host?.getAttribute?.("data-pagenumber"),
        el.getAttribute?.("aria-label"),
        el.getAttribute?.("title"),
        host?.getAttribute?.("aria-label"),
        host?.getAttribute?.("title"),
        el.innerText,
        el.textContent,
        host?.innerText,
        host?.textContent
      ].filter(Boolean).map(paginationNorm);

      for (const raw of samples) {
        if (/^\d{1,6}$/.test(raw)) return Number(raw);
        const m = raw.match(/(?:page|go to page)\s*(\d{1,6})/i);
        if (m) return Number(m[1]);
      }

      const href = (el.getAttribute?.("href") || "").trim();
      const hm =
        href.match(/[?&](?:page|p|pg|paged)=(\d{1,6})/i) ||
        href.match(/\/page\/(\d{1,6})(?:\/|$)/i);
      return hm ? Number(hm[1]) : null;
    }

    function parseVisiblePageNumber(el) {
      return parsePageNumberSmart(el);
    }

    function parseVisibleOnlyPageNumber(el) {
      // Like parsePageNumberSmart but does NOT fall back to href.
      // Used to count VISIBLE numeric page buttons (1, 2, 3...) for pagination type detection.
      // This prevents Previous/Next links with href=/page/2/ from being misclassified as page number buttons.
      if (!el) return null;
      const host =
        el.closest?.("[data-num], [data-page], [data-pagenumber], li[class*='paginationjs']") ||
        el.parentElement ||
        null;
      const samples = [
        el.getAttribute?.("data-num"),
        el.getAttribute?.("data-page"),
        el.getAttribute?.("data-pagenumber"),
        host?.getAttribute?.("data-num"),
        host?.getAttribute?.("data-page"),
        host?.getAttribute?.("data-pagenumber"),
        el.getAttribute?.("aria-label"),
        el.getAttribute?.("title"),
        host?.getAttribute?.("aria-label"),
        host?.getAttribute?.("title"),
        el.innerText,
        el.textContent,
        host?.innerText,
        host?.textContent
      ].filter(Boolean).map(paginationNorm);

      for (const raw of samples) {
        if (/^\d{1,6}$/.test(raw)) return Number(raw);
        const tokens = raw.match(/\d{1,4}/g) || [];
        if (tokens.length === 1) return Number(tokens[0]);
      }
      return null;
    }

    function parsePageNumberFromElement(el) {
      return parsePageNumberSmart(el);
    }

    function isPaginationNoiseContext(el) {
      return !!el?.closest?.(
        ".carousel, .slider, .gallery, .reviews, .review, .testimonial, .photo, .image-gallery, .swiper, .slick-slider"
      );
    }

    const CARD_ACTION_CONTROL_RE =
      /\b(make an appointment|appointment|book( now| online)?|schedule|directions?|get directions|call( now)?|contact|visit site|view profile|store details?|office details?|location details?)\b/i;

    function looksLikeCardActionControl(el) {
      if (!el) return false;
      const host = el.parentElement || null;
      const text = paginationNorm((el.innerText || el.textContent || "") + " " + (host?.innerText || host?.textContent || ""));
      const aria = paginationNorm((el.getAttribute?.("aria-label") || "") + " " + (host?.getAttribute?.("aria-label") || ""));
      const title = paginationNorm((el.getAttribute?.("title") || "") + " " + (host?.getAttribute?.("title") || ""));
      const cls = paginationNorm((el.className || "") + " " + (host?.className || ""));
      const rel = paginationNorm(el.getAttribute?.("rel") || "");
      const href = ((el.getAttribute?.("href") || host?.getAttribute?.("href") || "") + "").toLowerCase().trim();
      const combo = [text, aria, title, cls, rel].join(" ");
      const hasPaginationSignal =
        isNextLikePaginationText(combo) ||
        /\b(load more|show more|more results|page|pagination|pager|page-link|page-item|paginationjs|pager-next|pager__item--next)\b/.test(combo) ||
        parseVisiblePageNumber(el) != null ||
        /[?&](page|p|pg|paged|offset|cursor|after)=|\/page\/\d+/i.test(href) ||
        rel === "next";

      if (hasPaginationSignal) return false;
      return CARD_ACTION_CONTROL_RE.test(combo);
    }

    function isUnsafePaginationTarget(target, opts) {
      const options = opts || {};
      const container = options.container || null;
      const pagerScope = options.pagerScope || null;
      const strictNoUnsafeClicks = !!options.strictNoUnsafeClicks;
      const hasExplicitPager = !!options.hasExplicitPager;

      if (!target) return true;
      if (looksLikeCardActionControl(target)) return true;
      if (container && container.contains(target) && (!pagerScope || !pagerScope.contains(target))) {
        return true;
      }
      if (strictNoUnsafeClicks) {
        if (!hasExplicitPager) return true;
        if (!pagerScope || pagerScope === document) return true;
        if (!pagerScope.contains(target)) return true;
      }
      return false;
    }

    function scorePaginationCandidate(el, scope, kind) {
      if (!el || !isVisible(el) || isDisabled(el)) return -999;
      if (isPaginationNoiseContext(el)) return -50;
      if (looksLikeCardActionControl(el)) return -60;

      const host =
        el.closest?.("[data-num], [data-page], [data-pagenumber], li[class*='paginationjs'], [class*='pagination']") ||
        el.parentElement ||
        null;
      const text = paginationNorm((el.innerText || el.textContent || "") + " " + (host?.innerText || host?.textContent || ""));
      const aria = paginationNorm((el.getAttribute?.("aria-label") || "") + " " + (host?.getAttribute?.("aria-label") || ""));
      const title = paginationNorm((el.getAttribute?.("title") || "") + " " + (host?.getAttribute?.("title") || ""));
      const rel = paginationNorm(el.getAttribute?.("rel") || "");
      const cls = paginationNorm((el.className || "") + " " + (host?.className || ""));
      const combo = [text, aria, title, rel, cls].join(" ");
      const ownText = paginationNorm(el.innerText || el.textContent || "");
      const ownAria = paginationNorm(el.getAttribute?.("aria-label") || "");
      const ownTitle = paginationNorm(el.getAttribute?.("title") || "");
      const ownCls = paginationNorm(el.className || "");
      const ownCombo = [ownText, ownAria, ownTitle, rel, ownCls].join(" ");
      const isCurrent = !!(
        el.matches?.("[aria-current='page'], .is-active, .active, .current, .selected") ||
        host?.matches?.("[aria-current='page'], .is-active, .active, .current, .selected") ||
        el.closest?.("[aria-current='page']")
      );
      const dataPageRaw =
        el.getAttribute?.("data-num") ||
        el.getAttribute?.("data-page") ||
        el.getAttribute?.("data-pagenumber") ||
        host?.getAttribute?.("data-num") ||
        host?.getAttribute?.("data-page") ||
        host?.getAttribute?.("data-pagenumber") ||
        "";
      const dataPage = /^\d{1,6}$/.test(String(dataPageRaw).trim()) ? Number(dataPageRaw) : null;

      let score = 0;

      if (scope && (el.closest("nav, [role='navigation'], .pagination, .pager, .paginationjs, .pager__item--next, .pager-next") || scope === el || scope.contains(el))) {
        score += 2;
      } else if (scope && scope !== document) {
        score -= 8;
      }
      if (/pagination|pager|paginationjs/.test(cls)) score += 3;
      if (/\bpager__item--next|pager-next\b/.test(cls)) score += 6;
      if (/\b(page-link|page-item)\b/.test(cls)) score += 6;
      if (/\bpaginationjs\b/.test(cls)) score += 8;

      if (kind === "load_more") {
        if (/\b(load more|show more|more results|view more|more locations|see more)\b/.test(ownCombo)) score += 12;
        if (isNextLikePaginationText(ownCombo)) score -= 3;
        if (/\bnext\b/.test(ownCombo) || /[\u203a\u00bb]/.test(ownText)) score -= 3;
      }

      if (kind === "next") {
        if (el.matches?.("a[rel='next'], a[title*='next page' i], .pager__item--next a, .pager-next a")) score += 15;
        if (isNextLikePaginationText(ownCombo)) score += 10;
        if (/\b(next|next page|go to next|go to next page|older|more pages)\b/.test(ownCombo)) score += 10;
        if (/[\u203a\u00bb]/.test(ownText)) score += 6;
        if (/\b(load more|show more)\b/.test(ownCombo)) score -= 4;
        if (/\bpaginationjs-next\b/.test(cls)) score += 18;
        if (/\bpager__item--next|pager-next\b/.test(cls)) score += 15;
      }

      const num = parseVisiblePageNumber(el);
      if (kind === "page_number" && num != null) score += 10 + Math.max(0, 4 - Math.abs(num));
      if (kind === "page_number" && dataPage != null) score += 8;
      if (kind !== "page_number" && num != null) score -= 5;
      if (kind === "page_number" && isCurrent) score -= 30;
      if (kind === "next" && isCurrent && num != null) score -= 30;

      if (/review|article|photo|gallery|slide|carousel|image/.test(combo)) score -= 10;
      if (/prev|previous/.test(combo) && kind !== "prev") score -= 3;
      if (kind === "next" && /\bpaginationjs-prev\b/.test(cls)) score -= 25;

      // Href pattern scoring
      const href = (el.getAttribute?.("href") || host?.getAttribute?.("href") || "").toLowerCase();
      if (href && !isBadPaginationHref(href)) {
        if (/[?&](page|p|offset|start|cursor|after)=/.test(href)) score += 15;
        if (/\/page\/\d+/i.test(href)) score += 15;
        if (kind === "page_number" && /[?&](page|p|pg|paged)=|\/page\/\d+/i.test(href)) score += 8;
      } else if ((kind === "page_number" || kind === "next") && el.tagName && el.tagName.toLowerCase() === "a") {
        score -= 10;
        const jsDrivenPageControl =
          dataPage != null ||
          /\b(page-link|page-item|paginationjs-page|paginationjs-next)\b/.test(cls) ||
          isNextLikePaginationText(ownCombo);
        if (jsDrivenPageControl) score += 8; // net anchor penalty becomes -2 for JS-driven pagers
      }

      return score;
    }

    function getPreferredPaginationChild(el) {
      if (!el || !el.querySelectorAll) return null;
      const children = Array.from(
        el.querySelectorAll("a[href], a.page-link, a[onclick], a[rel='next'], a[title*='next page' i], button, [role='button'], [role='link']")
      );
      for (const child of children) {
        if (isVisible(child) && !isDisabled(child)) return child;
      }
      return null;
    }

    function resolvePaginationActionTarget(el) {
      if (!el) return null;
      if (el.matches?.("li[data-num], li[data-page], li[data-pagenumber], li[class*='paginationjs'], li.pager__item--next, li.pager-next")) {
        return getPreferredPaginationChild(el) || el;
      }
      if (el.matches?.("a[href], a.page-link, a[onclick], a[rel='next'], a[title*='next page' i], button, [role='button'], [role='link'], [data-num], [data-page], [data-pagenumber]")) return el;
      const nested = el.querySelector?.("li[data-num], li[data-page], li[data-pagenumber], li[class*='paginationjs'], li.pager__item--next, li.pager-next, a[href], a.page-link, a[onclick], a[rel='next'], a[title*='next page' i], button, [role='button'], [role='link'], [data-num], [data-page], [data-pagenumber]");
      if (!nested) return el;
      if (nested.matches?.("li[data-num], li[data-page], li[data-pagenumber], li[class*='paginationjs'], li.pager__item--next, li.pager-next")) {
        return getPreferredPaginationChild(nested) || nested;
      }
      return nested;
    }

    function getPaginationCandidates(scope, rootDoc) {
      const root = scope || document;
      const seen = new Set();
      const out = [];
      const raws = Array.from(
        root.querySelectorAll("a[href], a.page-link, a[onclick], a[rel='next'], a[title*='next page' i], button, [role='button'], [role='link'], [data-num], [data-page], [data-pagenumber], [aria-current='page'], li, span, div")
      );
      if (root.matches?.("a[href], a.page-link, a[onclick], a[rel='next'], a[title*='next page' i], button, [role='button'], [role='link'], [data-num], [data-page], [data-pagenumber]")) {
        raws.unshift(root);
      }
      for (const raw of raws) {
        const el = resolvePaginationActionTarget(raw);
        if (!el || seen.has(el)) continue;
        seen.add(el);
        if ((rootDoc || document) === document && !isVisible(el)) continue;
        out.push(el);
      }
      return out;
    }

    function findPaginationCandidates(scope) {
      return getPaginationCandidates(scope, document);
    }

    function findBestPaginationControl(scope, kind, opts) {
      const options = opts || {};
      const currentPage = Number.isFinite(options.currentPage) ? options.currentPage : null;
      const candidates = findPaginationCandidates(scope);
      const scored = [];

      for (const el of candidates) {
        let score = scorePaginationCandidate(el, scope, kind);
        if (kind === "page_number") {
          const num = parseVisiblePageNumber(el);
          if (num == null) continue;
          if (currentPage != null) {
            if (num === currentPage + 1) score += 50; // overwhelming preference for exactly NEXT logically
            else if (num > currentPage) score += Math.max(0, 8 - Math.abs(num - currentPage));
            else score -= 50; // penalize previous pages heavily
            if (num > currentPage + 1) {
              score -= Math.min(80, (num - (currentPage + 1)) * 20); // avoid big jumps like 1 -> 5
            }
          }
        }
        if (score > -20) scored.push({ el, score });
      }

      scored.sort((a, b) => b.score - a.score);
      return scored.length && scored[0].score >= 3 ? scored[0].el : null;
    }

    function estimateTotalPages(opts) {
      const options = opts || {};
      const pagerScope = options.pagerScope || null;
      const container = options.container || null;
      const itemSelector = options.itemSelector || null;
      const currentPage = options.currentPage || 1;
      const text = paginationNorm(pagerScope ? pagerScope.innerText || pagerScope.textContent || "" : "");

      const pageOfMatch = text.match(/page\s+(\d{1,6})\s+of\s+(\d{1,6})/i);
      if (pageOfMatch) {
        return { exact: parseInt(pageOfMatch[2], 10), estimate: null, source: "page_of_y" };
      }

      const itemsPerPage = Math.max(1, getPaginationItems(container, itemSelector).length || 1);
      const showingMatch = text.match(/(?:showing|displaying)\s*(\d{1,6})\s*(?:-|to)\s*(\d{1,6})\s*(?:of|out of)\s*(\d{1,6})/i);
      if (showingMatch) {
        const total = parseInt(showingMatch[3], 10);
        if (Number.isFinite(total) && total > 0) {
          return {
            exact: null,
            estimate: Math.ceil(total / itemsPerPage),
            source: "results_count"
          };
        }
      }

      if (pagerScope) {
        const nums = Array.from(pagerScope.querySelectorAll("a, button, span, li"))
          .map(parseVisiblePageNumber)
          .filter((n) => Number.isFinite(n));
        if (nums.length) {
          const maxNum = Math.max(...nums);
          const hasEllipsis = /\.\.\.|\u2026/.test(pagerScope.innerText || pagerScope.textContent || "");
          if (!hasEllipsis && nums.includes(1) && maxNum >= currentPage) {
            return { exact: maxNum, estimate: null, source: "visible_numbers" };
          }
          return { exact: null, estimate: maxNum, source: "visible_numbers" };
        }
      }

      return { exact: null, estimate: null, source: "traverse_until_end" };
    }

    function detectInfiniteScrollPotential(opts) {
      const options = opts || {};
      const container = options.container || null;
      const pagerScope = options.pagerScope || null;
      if (!container || pagerScope) return { likely: false, score: 0, scrollEl: null };

      const scrollEl = findScrollableAncestor(container) || document.scrollingElement || document.documentElement;
      let score = 0;
      if (scrollEl && scrollEl.scrollHeight > scrollEl.clientHeight + 100) score += 5;

      const textBlob = paginationNorm((container.innerText || "").slice(-400));
      if (/loading|load more|show more|more results|infinite/.test(textBlob)) score += 5;
      if (container.querySelector?.(".loading, .loader, .spinner, [aria-busy='true'], [data-loading='true'], .is-loading")) score += 5;

      return { likely: score >= 6, score, scrollEl };
    }

    function detectPaginationModel(opts) {
      const options = opts || {};
      const container = options.container || null;
      const itemSelector = options.itemSelector || null;
      const pagerScope = options.pagerScope || null;

      let currentPage = 1;
      const pageEls = [];
      if (pagerScope) {
        for (const el of Array.from(pagerScope.querySelectorAll("a, button, span, li"))) {
          // Only count elements with VISIBLE page numbers (text/aria/title).
          // Do NOT use href-based page numbers here - that would misclassify
          // Previous/Next links (e.g. href=/page/2/) as numbered page buttons.
          const n = parseVisibleOnlyPageNumber(el);
          if (n != null) pageEls.push(el);
        }

        const activeText = getActivePageText(pagerScope);
        const activeNum = parseInt(activeText, 10);
        if (Number.isFinite(activeNum)) currentPage = activeNum;
        else {
          const currentEl = pagerScope.querySelector?.("[aria-current='page'], .is-active, .active, .current, .selected");
          const inferred = parseVisiblePageNumber(currentEl);
          if (inferred != null) currentPage = inferred;
          else {
            // Fall back to URL-based current page - critical for Next-only pagination
            // where there is no active indicator in the DOM (e.g. quotes.toscrape.com /page/3/)
            const fromUrl = getPageNumberFromUrl(location.href);
            if (fromUrl != null && fromUrl >= 0) currentPage = fromUrl;
          }
        }
      }

      const nextPageEl = pagerScope ? findBestPaginationControl(pagerScope, "page_number", { currentPage }) : null;
      const nextEl = pagerScope ? findBestPaginationControl(pagerScope, "next", { currentPage }) : null;
      const loadMoreEl = pagerScope ? findBestPaginationControl(pagerScope, "load_more", { currentPage }) : null;
      const infinite = detectInfiniteScrollPotential({ container, pagerScope, itemSelector });

      let type = "unknown";
      if (pageEls.length >= 2 && (nextPageEl || nextEl || pageEls.length >= 3)) type = "numbered";
      else if (loadMoreEl && nextEl) type = "hybrid";
      else if (loadMoreEl) type = "load_more";
      else if (nextEl) type = "next";
      else if (infinite.likely) type = "infinite_scroll";


      const totals = estimateTotalPages({ pagerScope, container, itemSelector, currentPage });

      let confidence = "Low";
      let hints = 0;
      if (pageEls.length > 0) hints += 2;
      if (nextEl) hints += 1;
      if (loadMoreEl) hints += 1;
      if (pagerScope && pagerScope.matches?.("nav, [role='navigation'], .pagination")) hints += 2;
      
      if (hints >= 3) confidence = "High";
      else if (hints === 2) confidence = "Medium";

      return {
        type,
        confidence,
        scope: pagerScope,
        nextPageEl,
        nextEl,
        loadMoreEl,
        pageEls,
        currentPage,
        scrollEl: infinite.scrollEl,
        totalPagesExact: totals.exact,
        totalPagesEstimate: totals.estimate,
        totalPagesSource: totals.source
      };
    }

    function reacquireElementInScope(el, scope, kind) {
      if (!el) return null;
      if (el.isConnected && document.contains(el)) return el;
      const root = scope || document;
      const candidates = getPaginationCandidates(root, document);
      if (!candidates.length) return null;
      const fp = getElementFingerprint(el);
      const wantedNumber = parsePageNumberFromElement(el);
      const currentPage = parsePageNumberFromElement(root.querySelector?.("[aria-current='page'], .is-active, .active, .current, .selected"));
      let best = null;
      let bestScore = -999;

      for (const cand of candidates) {
        let score = scoreElementAgainstFingerprint(cand, fp) + scorePaginationCandidate(cand, root, kind || "next");
        const candNum = parsePageNumberFromElement(cand);
        if (kind === "page_number") {
          if (Number.isFinite(wantedNumber) && candNum === wantedNumber) score += 60;
          if (Number.isFinite(currentPage) && candNum === currentPage + 1) score += 40;
        }
        if (score > bestScore) {
          best = cand;
          bestScore = score;
        }
      }
      return bestScore >= 6 ? best : null;
    }

    function resolveClickablePaginationElement(el) {
      if (!el) return null;
      if (el.matches?.("li[data-num], li[data-page], li[data-pagenumber], li[class*='paginationjs'], li.pager__item--next, li.pager-next")) {
        return getPreferredPaginationChild(el) || el;
      }
      if (el.matches?.("a[href], a.page-link, a[onclick], a[rel='next'], a[title*='next page' i], button, [role='button'], [data-num], [data-page], [data-pagenumber], input[type='button'], input[type='submit']")) return el;
      const nested = el.querySelector?.("li[data-num], li[data-page], li[data-pagenumber], li[class*='paginationjs'], li.pager__item--next, li.pager-next, a[href], a.page-link, a[onclick], a[rel='next'], a[title*='next page' i], button, [role='button'], [data-num], [data-page], [data-pagenumber], input[type='button'], input[type='submit']");
      if (!nested) return el;
      if (nested.matches?.("li[data-num], li[data-page], li[data-pagenumber], li[class*='paginationjs'], li.pager__item--next, li.pager-next")) {
        return getPreferredPaginationChild(nested) || nested;
      }
      return nested;
    }

    function getDirectNavigationHref(el, baseUrl) {
      if (!el || !el.getAttribute) return null;
      const href = (el.getAttribute("href") || "").trim();
      if (!href || isBadPaginationHref(href)) return null;
      return absolutizeUrl(href, baseUrl || location.href);
    }

    function findHardNextControl(scope) {
      const root = scope || document;
      const sels = [
        "a[rel='next']",
        "a[title='Go to next page']",
        "a[title*='next page' i]",
        ".paginationjs-next a",
        "li.paginationjs-next",
        ".pager__item--next a",
        ".pager-next a",
        "li.next a",
        "a.next",
        ".next > a",
        ".next"
      ];
      const seen = new Set();
      const out = [];
      for (const sel of sels) {
        try {
          root.querySelectorAll(sel).forEach((el) => {
            if (!el || seen.has(el)) return;
            seen.add(el);
            out.push(el);
          });
        } catch (e) { }
      }
      if (!out.length) return null;

      let best = null;
      let bestScore = -999;
      for (const el of out) {
        let score = 0;
        const host = el.closest?.("li, a, button") || el;
        const combo = paginationNorm(
          (el.innerText || el.textContent || "") + " " +
          (el.getAttribute?.("aria-label") || "") + " " +
          (el.getAttribute?.("title") || "") + " " +
          ((el.className || "").toString()) + " " +
          ((host.className || "").toString())
        );
        if (isVisible(el) || isVisible(host)) score += 10;
        if (/\b(next|next page|go to next page|older|forward)\b/.test(combo)) score += 20;
        if (/\bpaginationjs-next|pager__item--next|pager-next|\bnext\b/.test(combo)) score += 15;
        if (isDisabled(el) || isDisabled(host)) score -= 50;
        if (score > bestScore) {
          best = el;
          bestScore = score;
        }
      }
      return bestScore >= 8 ? best : null;
    }

    async function robustHumanClick(el, scope, kind) {
      const clickKind = String(kind || "").toLowerCase();
      let target = reacquireElementInScope(el, scope, kind) || el;
      if (clickKind !== "map_target") {
        target = resolveClickablePaginationElement(target);
      }
      if (!target || !isVisible(target) || isDisabled(target)) return false;
      const skipNativeClick = clickKind === "map_target";

      const alternateTarget =
        target.matches?.("li, div, span") &&
          !target.matches?.("a, button, input[type='button'], input[type='submit']")
          ? (target.querySelector?.("a[href], a.page-link, a[onclick], button, [role='button'], [role='link']") || null)
          : null;

      try {
        target.scrollIntoView({ block: "center", inline: "center", behavior: "auto" });
      } catch (e) {
        try { target.scrollIntoView({ block: "center", inline: "center" }); } catch (e2) { }
      }

      try { target.focus?.({ preventScroll: true }); } catch (e) { }
      await sleep(80);

      const rect = target.getBoundingClientRect?.();
      const cx = rect ? Math.max(2, Math.min(rect.width - 2, rect.width / 2)) + rect.left : 10;
      const cy = rect ? Math.max(2, Math.min(rect.height - 2, rect.height / 2)) + rect.top : 10;
      const opts = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy };

      const events = ["pointerover", "mouseover", "pointerdown", "mousedown", "pointerup", "mouseup", "click"];
      for (const type of events) {
        try {
          const ev = type.startsWith("pointer")
            ? new PointerEvent(type, { ...opts, pointerId: 1, pointerType: "mouse" })
            : new MouseEvent(type, opts);
          target.dispatchEvent(ev);
        } catch (e) { }
      }

      if (!skipNativeClick) {
        try { target.click(); } catch (e) { }
      }
      if (!skipNativeClick && alternateTarget && alternateTarget !== target && !isDisabled(alternateTarget)) {
        try { alternateTarget.focus?.({ preventScroll: true }); } catch (e) { }
        try { alternateTarget.click(); } catch (e) { }
      }
      return true;
    }

    function findScrollableAncestor(el, maxHops = 12) {
      let node = el;
      for (let i = 0; i < maxHops && node; i++) {
        const st = getComputedStyle(node);
        const oy = st.overflowY;
        const canScroll = (oy === "auto" || oy === "scroll") && node.scrollHeight > node.clientHeight + 20;
        if (canScroll) return node;
        node = node.parentElement;
      }
      return null;
    }

    async function scrollForMore(container, itemSelector, scrollElOverride) {
      const scrollEl = scrollElOverride || findScrollableAncestor(container);
      const before = getCardsSnapshot(container, itemSelector, null);

      if (scrollEl) {
        for (let i = 0; i < 6; i++) {
          scrollEl.scrollTop = scrollEl.scrollHeight;
          await sleep(250);
        }
      } else {
        const startY = window.scrollY;
        for (let i = 0; i < 5; i++) {
          window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "auto" });
          await sleep(250);
        }
        if (window.scrollY === startY) {
          window.scrollTo(0, document.documentElement.scrollHeight);
          await sleep(250);
        }
      }

      const after = getCardsSnapshot(container, itemSelector, null);
      return after.count !== before.count || after.head !== before.head || after.tail !== before.tail || after.scrollHeight > before.scrollHeight + 20;
    }

    function findLikelyLoadingElement(root) {
      const scope = root || document;
      return scope.querySelector?.(
        ".loading, .loader, .spinner, [aria-busy='true'], [data-loading='true'], .is-loading"
      ) || null;
    }

    function getElementActionFingerprint(el) {
      if (!el) return "";
      const text = paginationNorm(el.innerText || el.textContent || "");
      const aria = paginationNorm(el.getAttribute?.("aria-label") || "");
      const title = paginationNorm(el.getAttribute?.("title") || "");
      const rel = paginationNorm(el.getAttribute?.("rel") || "");
      const href = (el.getAttribute?.("href") || "").trim();
      return [el.tagName || "", href, text.slice(0, 80), aria.slice(0, 80), title.slice(0, 80), rel].join("|");
    }

    function waitForPaginationTransition(opts) {
      const options = opts || {};
      const getContainer = options.getContainer || (() => null);
      const getPagerScope = options.getPagerScope || (() => null);
      const itemSelector = options.itemSelector || null;
      const timeoutMs = options.timeoutMs || 25000;
      const beforeUrl = options.beforeUrl || location.href;
      const beforePager = getPagerScope();
      const beforeContainer = getContainer();
      const beforeSnap = getCardsSnapshot(beforeContainer, itemSelector, beforePager);
      const beforeActiveText = options.beforeActiveText || beforeSnap.activePage || "";
      const beforeSignature = options.beforeSignature || getPageSignature({
        container: beforeContainer,
        itemSelector,
        pagerScope: beforePager
      });
      const hadSpinner = !!findLikelyLoadingElement(beforeContainer || beforePager || document.body);

      return new Promise((resolve) => {
        let done = false;
        let sawMutation = false;
        let sawLoading = false;
        let stabilityTimer = null;
        const cleanupFns = [];

        const finish = (changed, reason) => {
          if (done) return;
          done = true;
          cleanup();
          resolve({ changed, reason: reason || "timeout" });
        };

        const attemptVerify = (reason) => {
          if (stabilityTimer) clearTimeout(stabilityTimer);
          stabilityTimer = setTimeout(() => {
            if (done) return;
            finish(true, reason);
          }, 1500); // 1.5 second stability window for React/Vue/Drupal
        };

        const observeNode = (node) => {
          if (!node || !node.nodeType) return;
          try {
            const obs = new MutationObserver(() => {
              sawMutation = true;
              if (stabilityTimer) clearTimeout(stabilityTimer);
              check();
            });
            obs.observe(node, { childList: true, subtree: true, characterData: true, attributes: true });
            cleanupFns.push(() => obs.disconnect());
          } catch (e) { }
        };

        const check = () => {
          if (done) return;
          const container = getContainer();
          const pagerScope = getPagerScope();
          const afterSnap = getCardsSnapshot(container, itemSelector, pagerScope);
          const activeChanged = !!(afterSnap.activePage && afterSnap.activePage !== beforeActiveText);
          const hasSpinner = !!findLikelyLoadingElement(container || pagerScope || document.body);
          if (hasSpinner) sawLoading = true;

          // DO NOT treat URL change as completion for SPA routing.
          if (afterSnap.head !== beforeSnap.head || afterSnap.tail !== beforeSnap.tail) return attemptVerify("items_changed");
          if (activeChanged || afterSnap.activePage !== beforeSnap.activePage) return attemptVerify("active_page_changed");
          if (hadSpinner && !hasSpinner && sawLoading) return attemptVerify("spinner_finished");
        };

        observeNode(beforeContainer);
        observeNode(beforePager);
        if (!cleanupFns.length) observeNode(document.body);

        const iv = setInterval(check, 250);
        const to = setTimeout(() => finish(false, "timeout"), timeoutMs);
        cleanupFns.push(() => clearInterval(iv));
        cleanupFns.push(() => clearTimeout(to));

        function cleanup() {
          cleanupFns.forEach((fn) => {
            try { fn(); } catch (e) { }
          });
          cleanupFns.length = 0;
          if (stabilityTimer) clearTimeout(stabilityTimer);
        }

        check();
      });
    }

    async function goToNextPageByModel(opts) {
      const options = opts || {};
      const model = options.model || { type: "unknown" };
      const pagerScope = options.pagerScope || model.scope || null;
      const container = options.container || null;
      const itemSelector = options.itemSelector || null;
      const currentPage = model.currentPage || 1;
      const navigationMode = options.navigationMode || "select";
      const strictNoUnsafeClicks = !!options.strictNoUnsafeClicks;
      const hasExplicitPager = !!options.hasExplicitPager;

      let target = null;
      let action = "none";

      if (model.type === "numbered") {
        target = findBestPaginationControl(pagerScope, "page_number", { currentPage }) || model.nextPageEl || model.nextEl;
        action = target && parseVisiblePageNumber(target) != null ? "page_number" : "next";
      } else if (model.type === "next") {
        target = model.nextEl;
        action = "next";
      } else if (model.type === "load_more") {
        target = model.loadMoreEl;
        action = "load_more";
      } else if (model.type === "hybrid") {
        // #4: Prefer numeric next page when visible page numbers exist
        const numericNext = findBestPaginationControl(pagerScope, "page_number", { currentPage });
        if (numericNext && model.pageEls && model.pageEls.length >= 2) {
          // Numbered pages are present - prefer exact numeric click
          target = numericNext;
          action = "page_number";
        } else if (model.loadMoreEl) {
          // No numbered pages or cumulative mode - use load-more
          target = model.loadMoreEl;
          action = "load_more";
        } else {
          target = model.nextPageEl || model.nextEl;
          action = target === model.nextEl ? "next" : "page_number";
        }
      } else if (model.type === "infinite_scroll") {
        // #8: Enhanced infinite-scroll: scroll ? check load-more ? scroll again
        const scrolled = await scrollForMore(container, itemSelector, model.scrollEl);
        if (scrolled) return { success: true, action: "scroll" };
        // After scroll, check if a load-more button appeared
        const postScrollModel = detectPaginationModel({ pagerScope, container, itemSelector });
        if (postScrollModel.loadMoreEl) {
          const clicked = await robustHumanClick(postScrollModel.loadMoreEl, pagerScope, "load_more");
          if (clicked) return { success: true, action: "scroll_then_load_more", target: postScrollModel.loadMoreEl };
        }
        return { success: false, action: "none" };
      } else {
        if (!strictNoUnsafeClicks) {
          target = findBestPaginationControl(pagerScope || document, "load_more", { currentPage }) ||
            findBestPaginationControl(pagerScope || document, "next", { currentPage }) ||
            findBestPaginationControl(pagerScope || document, "page_number", { currentPage });
          action = target ? "fallback_click" : "none";
        } else {
          target = null;
          action = "none";
        }
      }

      // If scoped search found nothing, try a document-wide fallback before scrolling.
      // This handles cases where pagerScope resolved to the wrong element.
      if (!target && !strictNoUnsafeClicks && pagerScope && pagerScope !== document) {
        target = findBestPaginationControl(document, "page_number", { currentPage }) ||
          findBestPaginationControl(document, "next", { currentPage }) ||
          findBestPaginationControl(document, "load_more", { currentPage });
        if (target) action = "fallback_global";
      }

      function getSemanticNext(scope) {
        const candidates = Array.from((scope || document).querySelectorAll("a, button, [role='button'], li, span"));
        for (const el of candidates) {
          if (!isVisible(el) || isDisabled(el)) continue;
          const txt = (el.innerText || "").toLowerCase().trim();
          const aria = (el.getAttribute("aria-label") || "").toLowerCase().trim();
          if (["next", "next page", "?", "?", ">"].includes(txt) || aria.includes("next")) {
            return el;
          }
        }
        return null;
      }

      if (target && action === "page_number") {
        const semanticTarget = getSemanticNext((strictNoUnsafeClicks ? pagerScope : (pagerScope || document)) || document);
        if (semanticTarget && semanticTarget !== target) {
          console.log("[Scraper Fix] Overriding structural page number with semantic Next button.");
          target = semanticTarget;
          action = "next";
        }
      }

      if (target && action === "page_number") {
        const targetNum = parseVisiblePageNumber(target);
        if (Number.isFinite(currentPage) && Number.isFinite(targetNum) && targetNum > currentPage + 1) {
          const nextLike =
            getSemanticNext(pagerScope || document) ||
            findBestPaginationControl((strictNoUnsafeClicks ? pagerScope : (pagerScope || document)) || document, "next", { currentPage }) ||
            (!strictNoUnsafeClicks ? findBestPaginationControl(document, "next", { currentPage }) : null);
          if (nextLike) {
            console.log("[Scraper Fix] Preventing page jump " + currentPage + " -> " + targetNum + "; using Next-like control.");
            target = nextLike;
            action = "next";
          }
        }
      }

      if (!target) {
        // #8: Before giving up, try scroll ? load-more sequence
        const scrolled = await scrollForMore(container, itemSelector);
        if (scrolled) return { success: true, action: "scroll_fallback" };
        // Check if load-more appeared after scroll
        const postScrollModel = detectPaginationModel({ pagerScope, container, itemSelector });
        if (postScrollModel.loadMoreEl) {
          const clicked = await robustHumanClick(postScrollModel.loadMoreEl, pagerScope, "load_more");
          if (clicked) return { success: true, action: "scroll_then_load_more", target: postScrollModel.loadMoreEl };
        }
        return { success: false, action: "none" };
      }

      // 1. Mandatory re-acquiring: check if element is attached
      const actionKind =
        action === "page_number" ? "page_number" :
          action === "load_more" ? "load_more" :
            "next";
      const possibleScope = getPaginationScope({
        rootDoc: document,
        resultsContainer: container,
        pagerContainerSelector: pagerScope || model.scope || null
      }) || pagerScope || model.scope || (strictNoUnsafeClicks ? null : document);
      if (!possibleScope) {
        return { success: false, action: "no_pagination_scope" };
      }
      const actualTarget = reacquireElementInScope(target, possibleScope, actionKind) || target;
      const clickableTarget = resolveClickablePaginationElement(actualTarget) || actualTarget;
      if (isUnsafePaginationTarget(clickableTarget, {
        container,
        pagerScope: possibleScope,
        strictNoUnsafeClicks,
        hasExplicitPager
      })) {
        return { success: false, action: "unsafe_target_rejected", target: clickableTarget };
      }
      const clickedHref = getDirectNavigationHref(clickableTarget, location.href);

      markExpectedNavigation({
        mode: navigationMode,
        url: clickedHref || "",
        reason: `pagination_${actionKind}`
      });

      let unloading = false;
      const onUnload = () => { unloading = true; };
      window.addEventListener("beforeunload", onUnload);
      window.addEventListener("unload", onUnload);

      const success = document.body.contains(clickableTarget)
        ? await robustHumanClick(clickableTarget, possibleScope, actionKind)
        : false;

      if (success) {
        await sleep(1500);
      }

      window.removeEventListener("beforeunload", onUnload);
      window.removeEventListener("unload", onUnload);

      const navigated = unloading;
      return { success, action, target: clickableTarget, navigated, href: clickedHref || null };
    }

    function getFetchedDocSignature(doc, url, pagerSelector, containerRef) {
      const resultsContainer = resolveElementReference(containerRef, doc, { selector: "main, section, div, article, ul, ol, table, tbody", minScore: 6 });
      const pagerScope = getLikelyPaginationScope(resultsContainer, pagerSelector, doc);
      const activePage = getActivePageText(pagerScope || doc);
      const bodyNode = doc?.body || doc?.documentElement || null;
      const bodyText = paginationNorm(getElementText(bodyNode, { forceTextContent: true, allowHiddenTextFallback: true })).slice(0, 1500);
      return JSON.stringify({ url: url || "", activePage, bodyText });
    }

    function findNextPageHrefInDoc(rootDoc, baseUrl, pagerSelector, resultsContainerRef, opts) {
      const options = opts || {};
      const strictNoUnsafeClicks = !!options.strictNoUnsafeClicks;
      const hasExplicitPager = !!options.hasExplicitPager;
      if (strictNoUnsafeClicks && !hasExplicitPager) return null;
      const doc = rootDoc || document;
      const resultsContainer = resolveElementReference(resultsContainerRef, doc, {
        selector: "main, section, div, article, ul, ol, table, tbody",
        minScore: 6,
        scoreFn: (el) => {
          const kids = Array.from(el.children || []).filter((ch) => (ch.innerText || "").trim().length > 0);
          return Math.min(20, kids.length);
        }
      });
      const explicitPager = getLikelyPaginationScope(resultsContainer, pagerSelector, doc);
      const relNext = doc.querySelector?.("a[rel='next'][href], .pager__item--next a[href], .pager-next a[href], a[title='Go to next page'][href], a[title*='next page' i][href]");
      const pagerScope = explicitPager || doc;

      if (relNext) {
        const relHref = relNext.getAttribute("href");
        if (!isBadPaginationHref(relHref)) return absolutizeUrl(relHref, baseUrl);
      }

      const activeEl = pagerScope.querySelector?.("[aria-current='page'], .is-active, .active, .current, .selected");
      const currentPage = parseVisiblePageNumber(activeEl) || getPageNumberFromUrl(baseUrl) || 1;

      const anchorsInScope = Array.from((pagerScope || doc).querySelectorAll("a[href]"))
        .filter((a) => !isBadPaginationHref(a.getAttribute("href")))
        .filter((a) => !looksLikeCardActionControl(a));

      const numericNext = anchorsInScope
        .map((a) => ({ a, num: parseVisiblePageNumber(a), score: scorePaginationCandidate(a, pagerScope, "page_number") }))
        .filter((x) => x.num != null && x.num > currentPage)
        .sort((a, b) => (a.num - b.num) || (b.score - a.score));
      if (numericNext.length && numericNext[0].num === currentPage + 1) {
        return absolutizeUrl(numericNext[0].a.getAttribute("href"), baseUrl);
      }

      const scored = anchorsInScope
        .map((a) => ({ a, score: scorePaginationCandidate(a, pagerScope, "next") }))
        .filter((x) => x.score >= 3)
        .sort((a, b) => b.score - a.score);

      if (scored.length) {
        const href = scored[0].a.getAttribute("href");
        const abs = absolutizeUrl(href, baseUrl);
        if (abs && abs !== baseUrl) return abs;
      }

      if (numericNext.length) {
        return absolutizeUrl(numericNext[0].a.getAttribute("href"), baseUrl);
      }

      const canUseGlobalFallback = !pagerSelector && !strictNoUnsafeClicks && !hasExplicitPager;
      if (canUseGlobalFallback) {
        const allAnchors = Array.from(doc.querySelectorAll("a[href]"))
          .filter((a) => !isBadPaginationHref(a.getAttribute("href")))
          .filter((a) => !looksLikeCardActionControl(a))
          .map((a) => {
            let score = scorePaginationCandidate(a, pagerScope, "next");
            if (resultsContainer) {
              const inSameParent = a.parentElement && resultsContainer.parentElement && a.parentElement === resultsContainer.parentElement;
              if (inSameParent) score += 8;
              if (resultsContainer.contains(a) || a.contains(resultsContainer)) score += 6;
              const relPos = resultsContainer.compareDocumentPosition(a);
              if (relPos & Node.DOCUMENT_POSITION_FOLLOWING) score += 5;
              if (relPos & Node.DOCUMENT_POSITION_PRECEDING) score -= 10;
            }
            return { a, score };
          })
          .filter((x) => x.score >= 10)
          .sort((a, b) => b.score - a.score);

        if (allAnchors.length) {
          return absolutizeUrl(allAnchors[0].a.getAttribute("href"), baseUrl);
        }
      }

      // Final fallback for standard numbered pagination:
      // search the whole document for page-param links and prefer exactly current+1.
      if (canUseGlobalFallback) {
        const globalNumericNext = Array.from(doc.querySelectorAll("a[href]"))
          .filter((a) => !isBadPaginationHref(a.getAttribute("href")))
          .map((a) => {
            const num = parseVisiblePageNumber(a);
            if (num == null || num <= currentPage) return null;
            let score = scorePaginationCandidate(a, doc, "page_number");
            if (resultsContainer) {
              const inSameParent = a.parentElement && resultsContainer.parentElement && a.parentElement === resultsContainer.parentElement;
              if (inSameParent) score += 10;
              const relPos = resultsContainer.compareDocumentPosition(a);
              if (relPos & Node.DOCUMENT_POSITION_FOLLOWING) score += 6;
              if (relPos & Node.DOCUMENT_POSITION_PRECEDING) score -= 10;
            }
            const href = a.getAttribute("href") || "";
            if (/[?&](?:page|p|pg|paged)=/i.test(href) || /\/page\/\d+/i.test(href)) score += 20;
            if (num === currentPage + 1) score += 50;
            return { a, num, score };
          })
          .filter(Boolean)
          .sort((a, b) => (b.score - a.score) || (a.num - b.num));

        if (globalNumericNext.length && globalNumericNext[0].score >= 20) {
          return absolutizeUrl(globalNumericNext[0].a.getAttribute("href"), baseUrl);
        }
      }

      return null;
    }

    async function collectPaginatedDocumentsByFetching(opts) {
      const options = opts || {};
      let currentUrl = options.startUrl || window.location.href;
      let doc = options.startDoc || document;
      const pagerSelector = options.pagerSelector || null;
      const containerRef = options.containerRef || null;
      const maxPages = options.maxPages || 40;
      const docs = [];
      const seen = new Set();
      const seenUrls = new Set();

      for (let page = 1; page <= maxPages; page++) {
        const signature = getFetchedDocSignature(doc, currentUrl, pagerSelector, containerRef);
        if (seen.has(signature) || seenUrls.has(currentUrl)) break;
        seen.add(signature);
        seenUrls.add(currentUrl);
        docs.push({ page, url: currentUrl, doc });

        const nextUrl = findNextPageHrefInDoc(doc, currentUrl, pagerSelector, containerRef);
        if (!nextUrl || nextUrl === currentUrl || seenUrls.has(nextUrl)) break;

        try {
          doc = await fetchHtmlDocument(nextUrl);
          currentUrl = nextUrl;
          await sleep(120);
        } catch (e) {
          break;
        }
      }

      return docs;
    }

    async function scrapePaginatedResultsDom(opts) {
      // Activate popup blocker for all scraping modes
      if (typeof window.__lsActivatePopupBlocker === "function") {
        try { window.__lsActivatePopupBlocker(); } catch(e) {}
      }
      const options = opts || {};
      const filterLabel = options.filterLabel || "";
      const seenKeys = options.seenKeys || new Set();
      const allRecords = Array.isArray(options.allRecords) ? options.allRecords : [];
      const containerSelector = options.containerSelector;
      const itemSelector = options.itemSelector || null;
      const navigationMode = options.navigationMode || "select";
      const strictNoUnsafeClicks = !!options.strictNoUnsafeClicks;

      let pagerSelector = options.pagerSelector || null;
      function cleanSelector(sel) {
        if (!sel) return null;
        let cleaned = sel.replace(/(>|\s)*[a-zA-Z0-9_\-\.]*:(nth-child|nth-of-type|first-child|last-child)(\(\d+\))?.*$/i, "").trim();
        return (cleaned === "*" || cleaned === "") ? null : cleaned;
      }

      if (pagerSelector) {
        if (typeof pagerSelector === "string") {
          pagerSelector = cleanSelector(pagerSelector);
        } else if (typeof pagerSelector === "object" && pagerSelector.selector) {
          pagerSelector = { ...pagerSelector, selector: cleanSelector(pagerSelector.selector) };
          if (!pagerSelector.selector) pagerSelector = null;
        }
      }
      const hasExplicitPager = !!pagerSelector;
      const maxPages = options.maxPages || 200;
      let steps = options.startStep || 0;
      const seenPageSignatures = options.seenPageSignatures || new Set();
      const seenPageUrls = options.seenPageUrls || new Set();
      const checkpoint = typeof options.checkpoint === "function" ? options.checkpoint : null;
      const progressPrefix = options.progressPrefix || "Scraping";
      const allowManualFallback = !!options.allowManualFallback;

      let failedTransitions = 0;
      let zeroGainLoops = 0;
      let lastActionHref = null;
      let lastActionSignature = null;
      let lastActionTargetId = null;

      for (let loop = 0; loop < maxPages; loop++) {
        currentScrapeRecordsRef = allRecords;
        await checkPause();

        const containerResolveOpts = {
          visibleOnly: true,
          selector: "main, section, div, article, ul, ol, table, tbody",
          minScore: 6,
          scoreFn: (el) => {
            const kids = Array.from(el.children || []).filter((ch) => (ch.innerText || "").trim().length > 0);
            return Math.min(20, kids.length);
          }
        };
        const container = resolveElementReference(containerSelector, document, containerResolveOpts);
        if (!container) break;

        const pagerScope = getPaginationScope({
          rootDoc: document,
          resultsContainer: container,
          pagerContainerSelector: pagerSelector
        });
        const pageSignature = getPageSignature({ container, itemSelector, pagerScope });
        if (seenPageSignatures.has(pageSignature)) {
          console.log("Repeated page signature detected. Stopping pagination.");
          break;
        }

        seenPageSignatures.add(pageSignature);
        seenPageUrls.add(location.href);

        const beforeCount = seenKeys.size;
        const newRecords = collectRecordsForPage(filterLabel, seenKeys, containerSelector, itemSelector, document, { allowManualFallback });
        allRecords.push(...newRecords);
        const gained = seenKeys.size - beforeCount;

        // If page 1 has no records, avoid expensive next-page probing loops.
        if (steps === 0 && gained === 0 && allRecords.length === 0) {
          log("No records found on the first page. Skipping pagination for this filter combination.");
          break;
        }

        const model = detectPaginationModel({ pagerScope, container, itemSelector });
        const totals = estimateTotalPages({ pagerScope, container, itemSelector, currentPage: model.currentPage });

        if (checkpoint) {
          checkpoint({
            phase: "collected",
            steps,
            gained,
            seenKeys,
            allRecords,
            seenPageSignatures,
            seenPageUrls,
            containerSelector,
            itemSelector,
            pagerSelector,
            model,
            totals
          });
        }

        const totalLabel = totals.exact || totals.estimate || "?";
        const modelLabel = (model.type || "unknown").replace(/_/g, " ");
        updateStatusOverlay(
          Math.min(99, ((steps + 1) / Math.max(1, maxPages)) * 100),
          `${progressPrefix} ? page ${steps + 1}`,
          `Mode: ${modelLabel} ? Pages: ${totalLabel} ? +${gained} new ? Total: ${seenKeys.size}`
        );

        if (gained === 0) {
          zeroGainLoops++;
          if (zeroGainLoops >= 2) {
            console.log("Zero new records found for 2 consecutive loops. Continuing because pagination change detection will prevent loops.");
          }
        } else {
          zeroGainLoops = 0;
        }

        const beforeSignature = pageSignature;

        if (checkpoint) {
          checkpoint({
            phase: "beforeNavigate",
            steps: steps + 1,
            gained,
            seenKeys,
            allRecords,
            seenPageSignatures,
            seenPageUrls,
            containerSelector,
            itemSelector,
            pagerSelector,
            model,
            totals
          });
        }

        const beforeUrl = location.href;
        const beforeActiveText = getActivePageText(pagerScope);
        const action = await goToNextPageByModel({
          model,
          pagerScope,
          container,
          itemSelector,
          navigationMode,
          strictNoUnsafeClicks,
          hasExplicitPager
        });


        if (action.navigated) {
          await sleep(30000);
          return { records: allRecords, steps, seenPageSignatures, seenPageUrls, navigated: true };
        }

        // Helper: try direct URL navigation as a last resort
        const tryDirectNavigation = () => {
          const nextHref = findNextPageHrefInDoc(document, location.href, pagerSelector, containerSelector, {
            strictNoUnsafeClicks,
            hasExplicitPager
          });
          if (nextHref && nextHref !== location.href && !seenPageUrls.has(nextHref)) {
            console.log("Falling back to direct URL navigation: " + nextHref);
            markExpectedNavigation({ mode: navigationMode, url: nextHref, reason: "pagination_direct_navigation" });
            // State was already saved at "beforeNavigate" checkpoint - auto-resume will continue
            window.location.assign(nextHref);
            // Return true to signal we're navigating (JS context will be destroyed)
            return true;
          }
          return false;
        };

        if (!action.success) {
          // Click-based pagination failed - try direct URL navigation
          if (tryDirectNavigation()) {
            // Page is navigating - return what we have; auto-resume picks up on new page
            await sleep(30000); // keep alive until page unloads
            return { records: allRecords, steps, seenPageSignatures, seenPageUrls, navigated: true };
          }
          clearExpectedNavigation(navigationMode);
          break;
        }

        if (action.target) {
          const rawActionHref = (action.target.getAttribute?.("href") || "").trim();
          const actionHref =
            rawActionHref && !isBadPaginationHref(rawActionHref)
              ? absolutizeUrl(rawActionHref, location.href)
              : null;
          const actionTargetId = action.target.id || action.target.className || action.target.tagName;
          
          if (
            actionHref && actionHref === lastActionHref ||
            (lastActionTargetId === actionTargetId && lastActionSignature === beforeSignature)
          ) {
            console.log("Repeated action pattern detected. Stopping pagination to prevent loop.");
            break;
          }
          lastActionHref = actionHref;
          lastActionSignature = beforeSignature;
          lastActionTargetId = actionTargetId;
        }

        const transition = await waitForPaginationTransition({
          getContainer: () => resolveElementReference(containerSelector, document, containerResolveOpts),
          getPagerScope: () => getPaginationScope({
            rootDoc: document,
            resultsContainer: resolveElementReference(containerSelector, document, containerResolveOpts),
            pagerContainerSelector: pagerSelector
          }),
          itemSelector,
          beforeUrl,
          beforeActiveText,
          beforeSignature,
          timeoutMs: 25000
        });

        if (!transition.changed) {
          failedTransitions++;
          if (failedTransitions >= 2) {
            // Transition failed twice - try direct URL navigation as last resort
            if (tryDirectNavigation()) {
              await sleep(30000);
              return { records: allRecords, steps, seenPageSignatures, seenPageUrls, navigated: true };
            }
            clearExpectedNavigation(navigationMode);
            break;
          }
        } else {
          failedTransitions = 0;
          clearExpectedNavigation(navigationMode);
        }

        steps += 1;
      }

      clearExpectedNavigation(navigationMode);
      return {
        records: allRecords,
        steps,
        seenPageSignatures,
        seenPageUrls
      };
    }

    function findNextCandidate(scope) {
      const root = scope || document;
      const model = detectPaginationModel({ pagerScope: root, container: lastRecordsContainer, itemSelector: null });
      return model.loadMoreEl || model.nextEl || findBestPaginationControl(root, "page_number", { currentPage: model.currentPage || 1 }) || null;
    }
    // ---------- Guided: select locations (no filters) ----------


    // ---------- Fetch-based pagination (no clicks, no reload) ----------

    async function fetchHtmlDocument(url) {
      // Hard 15-second timeout per request; one retry on transient errors.
      const FETCH_TIMEOUT_MS = 15000;
      const RETRY_DELAY_MS = 600;
      const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);

      async function attemptFetch() {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
        try {
          const res = await fetch(url, { credentials: "include", signal: controller.signal });
          clearTimeout(timer);
          if (!res.ok) {
            const err = new Error(`Fetch failed ${res.status} for ${url}`);
            err._status = res.status;
            throw err;
          }
          const html = await res.text();
          return new DOMParser().parseFromString(html, "text/html");
        } catch (e) {
          clearTimeout(timer);
          throw e;
        }
      }

      try {
        return await attemptFetch();
      } catch (firstErr) {
        const isTimeout = firstErr && firstErr.name === "AbortError";
        const isRetryable = firstErr && RETRYABLE_STATUSES.has(firstErr._status);
        const isNetworkErr = firstErr && !firstErr._status && !isTimeout;
        if (isTimeout || isRetryable || isNetworkErr) {
          await sleep(RETRY_DELAY_MS);
          return await attemptFetch();
        }
        throw firstErr;
      }
    }

    async function scrapeAllPagesByFetching({
      filterLabel,
      seenKeys,
      containerSelector,
      itemSelector,
      maxPages,
      startAtPage = 1,
      pagerSelector = null,
      startUrl = ""
    }) {
      const allRecords = [];
      const limit = maxPages || 200;

      const normalizedStartUrl =
        (typeof normalizeUrl === "function"
          ? normalizeUrl(startUrl || "", window.location.href)
          : "") || window.location.href;

      let currentUrl = normalizedStartUrl;
      let doc = document;
      if (normalizedStartUrl !== window.location.href) {
        doc = await fetchHtmlDocument(normalizedStartUrl);
      }

      for (let page = 1; page < startAtPage; page++) {
        const nextUrl = findNextPageHrefInDoc(doc, currentUrl, pagerSelector, containerSelector);
        if (!nextUrl || nextUrl === currentUrl) return allRecords;
        currentUrl = nextUrl;
        doc = await fetchHtmlDocument(currentUrl);
        await sleep(250);
      }

      for (let page = startAtPage; page <= limit; page++) {
        currentScrapeRecordsRef = allRecords;
        await checkPause();
        updateStatusOverlay(
          Math.min(99, (page / limit) * 100),
          `Scraping? page ${page}`,
          `URL: ${currentUrl}`
        );

        const newRecs = collectRecordsForPage(filterLabel, seenKeys, containerSelector, itemSelector, doc, {
          allowManualFallback: true
        });

        // Set source_url to the page we fetched (very important)
        for (const r of newRecs) r.source_url = currentUrl;

        allRecords.push(...newRecs);

        const nextUrl = findNextPageHrefInDoc(doc, currentUrl, pagerSelector, containerSelector);
        if (!nextUrl) {
          log("No next page link found. Stopping.");
          break;
        }

        // Prevent infinite loops if "next" returns same URL
        if (nextUrl === currentUrl) {
          log("Next URL equals current URL. Stopping.");
          break;
        }

        // Fetch next page HTML instead of clicking
        currentUrl = nextUrl;
        doc = await fetchHtmlDocument(currentUrl);

        await sleep(250); // small polite delay
      }

      return allRecords;
    }

    async function runGuidedSelectLocations(recordsContainerSelector, itemSelector, paginationSelector) {
      const seenKeys = new Set();

      updateStatusOverlay(0, "Starting scraping?", "Fetching pages without clicking pagination.");

      const records = await scrapeAllPagesByFetching({
        filterLabel: "",
        seenKeys,
        containerSelector: recordsContainerSelector,
        itemSelector,
        maxPages: 200,
        pagerSelector: paginationSelector
      });

      const finalCount =
        typeof cleanAndDedupeRecords === "function"
          ? cleanAndDedupeRecords(records).length
          : records.length;
      updateStatusOverlay(100, "Scraping finished.", `Total locations: ${finalCount}`);

      return records;
    }
// ---------- Shared heuristics for state-links parsing ----------

    function isLikelyLocationRecord(rec) {
      if (!rec) return false;

      const rawText = rec.raw_text || "";
      const raw = rawText.toLowerCase();
      const hasPhone = !!rec.phone;
      const hasAddress = !!rec.address;
      const hasCityState = hasCityStateSignal(rawText);
      const hasMeaningfulName = !!(rec.name && rec.name.trim().length >= 3);

      if (!hasMeaningfulName) return false;
      if (/(learn more|view details|book now|get directions|schedule appointment)/i.test(raw) && !hasPhone && !hasAddress && !hasCityState) {
        return false;
      }

      return hasPhone || hasAddress || hasCityState;
    }

    // ---------- Patch 3: state-count helpers ----------

    function extractExpectedCountFromText(text) {
      const m = String(text || "").match(/\((\d{1,5})\)\s*$/);
      return m ? Number(m[1]) : null;
    }

    function cleanStateLabel(text) {
      return String(text || "").replace(/\(\d{1,5}\)\s*$/, "").trim();
    }

    function collectSiblingStateLinksFromPickedAnchor(pickedAnchor) {
      if (!pickedAnchor) return [];
      const anchors = Array.from(document.querySelectorAll("a[href]"));
      const pickedHref = new URL(pickedAnchor.href, location.href).href;

      const siblingCandidates = anchors.filter((a) => {
        const href = a.href ? new URL(a.href, location.href).href : "";
        if (!href) return false;
        if (a.closest("header, footer, nav")) return false;

        const txt = cleanInlineWhitespace(a.innerText || a.textContent || "");
        if (!txt) return false;

        // keep same visual cluster / similar URL depth
      return hasLetter(txt);
      });

      const pickedPathParts = new URL(pickedHref).pathname.split("/").filter(Boolean).length;

      return siblingCandidates
        .map((a) => {
          const href = new URL(a.href, location.href).href;
          const txt = cleanInlineWhitespace(a.innerText || a.textContent || "");
          const url = new URL(href);
          const depth = url.pathname.split("/").filter(Boolean).length;
          const expectedCount = extractExpectedCountFromText(txt);
          const name = cleanStateLabel(txt);

          return {
            name,
            href,
            expectedCount,
            depth,
            isPicked: href === pickedHref,
            label: name || href,
            url: href
          };
        })
        .filter((x) => Math.abs(x.depth - pickedPathParts) <= 1)
        .filter((x) => x.name && !looksLikeJunkName(x.name))
        .filter((x, i, arr) => arr.findIndex((y) => y.href === x.href) === i);
    }

    function buildStateCountMessage(stateName, expectedCount, actualCount) {
      if (!expectedCount) return `${stateName}: scraped ${actualCount}`;
      if (expectedCount === actualCount) return `${stateName}: matched expected ${expectedCount}`;
      if (actualCount < expectedCount) return `${stateName}: scraped ${actualCount}/${expectedCount} (undercount)`;
      return `${stateName}: scraped ${actualCount}/${expectedCount} (overcount trimmed/needs review)`;
    }

    function shouldForceDomFallback(expectedCount, currentCount, foundInnerLinks, foundCards) {
      if (!expectedCount) return !foundInnerLinks && !foundCards;
      if (currentCount === 0) return true;
      if (currentCount < expectedCount && !foundInnerLinks) return true;
      if (currentCount < Math.max(1, Math.floor(expectedCount * 0.65))) return true;
      return false;
    }

    function getSyncedStatusCount(records, fallbackCount) {
      try {
        if (Array.isArray(records)) {
          if (typeof cleanAndDedupeRecords === "function") {
            return cleanAndDedupeRecords(records).length;
          }
          return records.length;
        }
      } catch (e) {}
      return Number(fallbackCount) || 0;
    }

    // ---------- End Patch 3 ----------

    function extractRecordsHeuristicFromDoc(doc, filterLabel, seenKeys) {
      const results = [];
      const body = doc.body || doc.documentElement;
      if (!body) return results;

      function addRecordFromElement(el) {
        let rec = parseRecordFromElement(el);
        if (!rec) {
          rec = parseOneLineLocationText(el.innerText || el.textContent || "", doc.URL || window.location.href);
        }
        if (!rec) return;
        if (!isLikelyLocationRecord(rec)) return;
        if (filterLabel && !rec.state) rec.state = filterLabel;
        const key = recordKey(rec);
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          results.push(rec);
        }
      }

      const CLASS_HINT =
        /(location|locations|office|clinic|practice|store|center|centre|result|listing|card|item)/i;

      if (stateLinksCardPattern && stateLinksCardPattern.tag) {
        try {
          const pat = stateLinksCardPattern;
          const tagName = (pat.tag || "DIV").toLowerCase();
          const patternClasses = Array.from(pat.classes || []);
          const classSet = new Set(patternClasses);
          const candidates = Array.from(body.querySelectorAll(tagName));

          const matched = candidates.filter((el) => {
            let score = 0;
            const cls = Array.from(el.classList || []);
            if (patternClasses.length && cls.some((c) => classSet.has(c))) score += 6;
            if (pat.fingerprint) score += Math.max(0, scoreElementAgainstFingerprint(el, pat.fingerprint));
            score += Math.max(0, locationLikeScore(el)) * 2;
            if (parseManualRecordFromElement(el)) score += 10;
            return score >= 8;
          });

          matched.forEach(addRecordFromElement);
        } catch (e) {
          log(`state-links: user card pattern skipped (${e?.message || "unknown"})`);
        }
      }

      try {
        const repeatedItems = discoverRepeatingCards(body);
        if (repeatedItems && repeatedItems.length >= 2) {
          filterNestedCandidateElements(repeatedItems).forEach(addRecordFromElement);
        }
      } catch (e) {
        log(`state-links: repeated-card discovery skipped (${e?.message || "unknown"})`);
      }

      const classCardSet = new Set();
      Array.from(body.querySelectorAll("div, li, article, section"))
        .filter((el) => !isJunkContainer(el))
        .forEach((el) => {
          const cls = (el.className || "").toString();
          if (CLASS_HINT.test(cls)) {
            const txt = getElementText(el, { allowHiddenTextFallback: true }).trim();
            if (txt.length > 20) {
              classCardSet.add(el);
            }
          }
        });
      classCardSet.forEach(addRecordFromElement);

      const anchorCardSet = new Set();
      Array.from(body.querySelectorAll("a[href]")).slice(0, 1800).forEach((el) => {
        if (el.closest("header, footer, nav")) return;
        if (isJunkContainer(el)) return;
        const text = getElementText(el, { allowHiddenTextFallback: true });
        if (!text || text.length < 24 || text.length > 900) return;
        const parsed = parseManualRecordFromElement(el);
        const score = (parsed ? 6 : 0) + Math.max(0, locationLikeScore(el));
        if (score >= 4) {
          anchorCardSet.add(el);
        }
      });
      anchorCardSet.forEach(addRecordFromElement);

      if (results.length < 2) {
        const genericCandidates = [];
        const elements = Array.from(body.querySelectorAll("a[href], li, article, section, div"))
          .filter((el) => !isJunkContainer(el))
          .slice(0, 2500);

        for (const el of elements) {
          if (el.closest("header, footer, nav")) continue;
          const text = getElementText(el, { allowHiddenTextFallback: true });
          if (text.length < 18 || text.length > 900) continue;

          const manual = parseManualRecordFromElement(el);
          const score = (manual ? 8 : 0) + Math.max(0, locationLikeScore(el));
          if (!manual && score < 3) continue;

          const childParseable = Array.from(el.children || []).some((child) => {
            const childText = getElementText(child, { allowHiddenTextFallback: true });
            if (!childText || childText.length < 10 || childText.length >= text.length) return false;
            return !!parseManualRecordFromElement(child) || Math.max(0, locationLikeScore(child)) >= 3;
          });
          if (childParseable) continue;

          genericCandidates.push({
            el,
            score: score + Math.min(8, Math.floor(text.length / 80))
          });
        }

        genericCandidates
          .sort((a, b) => (b.score || 0) - (a.score || 0))
          .slice(0, 250)
          .forEach(({ el }) => addRecordFromElement(el));
      }

      const allEls = Array.from(body.querySelectorAll("*"));
      const phoneEls = allEls.filter((el) => {
        const text = getElementText(el, { allowHiddenTextFallback: true });
        if (PHONE_REGEX.test(text)) return true;
        if (el.querySelector && el.querySelector("a[href^='tel:']")) return true;
        return false;
      });

      const phoneCardSet = new Set();

      phoneEls.forEach((el) => {
        let node = el;
        let depth = 0;

        while (node && node !== body && depth < 6) {
          if (classCardSet.has(node)) {
            phoneCardSet.add(node);
            break;
          }
          const tag = node.tagName;
          const cls = (node.className || "").toString().toLowerCase();
          if (tag === "LI" || tag === "ARTICLE" || CLASS_HINT.test(cls)) {
            phoneCardSet.add(node);
            break;
          }
          node = node.parentElement;
          depth++;
        }

        if (!phoneCardSet.has(node)) {
          node = el.parentElement;
          depth = 0;
          while (node && node !== body && depth < 4) {
            if (/^(DIV|SECTION|ARTICLE|LI)$/.test(node.tagName)) {
              phoneCardSet.add(node);
              break;
            }
            node = node.parentElement;
            depth++;
          }
        }
      });

      phoneCardSet.forEach(addRecordFromElement);

      const containerCandidates = Array.from(
        body.querySelectorAll("table, ul, ol, div, section, article")
      );

      let best = null;
      let bestScore = -1;

      for (const el of containerCandidates) {
        const children = Array.from(el.children).filter(
          (ch) => getElementText(ch, { allowHiddenTextFallback: true }).length > 0
        );

        let score = 0;

        if (children.length) {
          for (const ch of children) {
            const text = getElementText(ch, { allowHiddenTextFallback: true });
            if (PHONE_REGEX.test(text)) score += 2;
            if (ADDRESS_HINT_REGEX.test(text)) score += 1;
            if (hasCityStateSignal(text)) score += 1;
            if (parseManualRecordFromElement(ch)) score += 4;
          }
        } else {
          const text = getElementText(el, { allowHiddenTextFallback: true });
          if (PHONE_REGEX.test(text)) score += 1;
          if (ADDRESS_HINT_REGEX.test(text)) score += 0.5;
        }

        if (score > bestScore) {
          bestScore = score;
          best = el;
        }
      }

      if (best && bestScore > 0) {
        const children = Array.from(best.children).filter(
          (ch) => getElementText(ch, { allowHiddenTextFallback: true }).length > 0
        );

        if (children.length >= 2) {
          children.forEach(addRecordFromElement);
        } else {
          addRecordFromElement(best);
        }
      }

      if (!results.length) {
        const rec = parseRecordFromElement(body);
        if (rec && (rec.address || hasCityStateSignal(rec.raw_text || ""))) {
          if (filterLabel && !rec.state) rec.state = filterLabel;
          const key = recordKey(rec);
          if (!seenKeys.has(key)) {
            seenKeys.add(key);
            results.push(rec);
          }
        }
      }

      return results;
    }

    // ---------- State-links helpers (multi-step wizard + fetch) ----------

    function buildCardPattern(el) {
      if (!el) return null;
      const cardRoot =
        (el.closest &&
          el.closest("tr, article, li, [data-location], .location, .store, .office, .card")) ||
        el;
      return {
        tag: cardRoot.tagName,
        classes: Array.from(cardRoot.classList || []).filter(isStableClass).slice(0, 6),
        fingerprint: getElementFingerprint(cardRoot),
        itemSelector: buildStableItemSelector(cardRoot),
        minTextLength: getElementText(cardRoot, { allowHiddenTextFallback: true }).length || 0
      };
    }

    function buildLinkPattern(el) {
      if (!el) return null;
      const linkRoot =
        (el.closest &&
          el.closest(
            "a[href], [role='link'], button, [onclick], [data-href], [data-url], [data-link], [data-target-url], [data-redirect]"
          )) ||
        el;
      return {
        tag: linkRoot.tagName,
        classes: Array.from(linkRoot.classList || []).filter(isStableClass).slice(0, 6),
        fingerprint: getElementFingerprint(linkRoot)
      };
    }

    function isBadNavText(text) {
      const t = (text || "").toLowerCase().trim();
      if (!t) return false;

      // Use word-boundary tests (\b) for terms that are common substrings of
      // real place names ("map" → Birmingham, "contact" → Contact NM,
      // "press" → Preston, "search" → no real cities but was safe as-is).
      // Whole-string / prefix tests are kept where the substring is unambiguous.
      const WB = (word) => new RegExp("\\b" + word + "\\b", "i").test(t);

      // Exact-inclusion terms safe to use as substrings
      if (t.includes("privacy") || t.includes("terms of") || t.includes("login") ||
          t.includes("sign in") || t.includes("signin") || t.includes("register") ||
          t.includes("facebook") || t.includes("twitter") || t.includes("linkedin") ||
          t.includes("instagram") || t.includes("youtube") || t.includes("tiktok") ||
          t.includes("accessibility") || t.includes("sitemap") || t.includes("cookie")) {
        return true;
      }

      // Word-boundary tests for terms that are substrings of real place names
      if (WB("faq") || WB("careers") || WB("jobs") || WB("news") ||
          WB("blog") || WB("press") || WB("help") || WB("support") ||
          WB("about") || WB("contact") || WB("search")) {
        // But allow compound geographic terms like "near" + place, or "about X miles"
        // Accept if the whole label is clearly a place (geo-like after removing the word)
        const stripped = t.replace(/\b(faq|careers|jobs|news|blog|press|help|support|about|contact|search)\b/gi, "").trim();
        if (!stripped) return true; // pure bad-nav label
        // If what remains after stripping is a place label, keep it
        const remainingWords = stripped.split(/\s+/).filter(Boolean).length;
        if (remainingWords === 0) return true;
      }

      // Whole-phrase matches (safe, no place-name risk)
      if (/\b(nearby locations|store locator|find a location|find a store)\b/i.test(t)) return true;
      if (/\b(view map|show map)\b/i.test(t)) return true;
      if (/\b(cookie policy|cookie settings)\b/i.test(t)) return true;

      return false;
    }

    // =====================
    // GENERIC LINK HELPERS
    // =====================

    // Recognize "link-like" elements beyond <a>.
    // data-state/region/city/slug/path are common in React/Angular SPA directory pages
    // where JS handles navigation instead of standard href attributes.
    const LINKLIKE_SELECTOR = [
      "a[href]",
      "[role='link']",
      "button",
      "[onclick]",
      "[data-href]",
      "[data-url]",
      "[data-link]",
      "[data-target-url]",
      "[data-redirect]",
      "[data-state]",
      "[data-region]",
      "[data-city]",
      "[data-location]",
      "[data-slug]",
      "[data-path]"
    ].join(",");

    function getRawHrefFromElement(el) {
      if (!el) return "";

      // Prefer explicit href
      if (el.tagName === "A") {
        const href = el.getAttribute("href");
        if (href) return href;
      }

      // Common data-* URL-carrier patterns (href variants + SPA routing attributes)
      const dataAttrs = [
        "data-href", "data-url", "data-link", "data-target-url", "data-redirect",
        "data-path", "data-slug", "data-location", "data-city", "data-region", "data-state"
      ];
      for (const attr of dataAttrs) {
        const v = el.getAttribute(attr);
        if (v) {
          // Only use the value if it looks like a navigable path or URL.
          // Plain values like "California" or "active" are not URLs.
          if (/^https?:\/\//i.test(v) || v.startsWith("/") || v.startsWith("./") || v.startsWith("../")) {
            return v;
          }
        }
      }

      // Sometimes URL is stored in aria-label/title (rare, but happens)
      const maybe = (el.getAttribute("aria-label") || el.getAttribute("title") || "").trim();
      if (/^https?:\/\//i.test(maybe) || maybe.startsWith("/")) return maybe;

      return "";
    }

    function extractUrlFromOnclick(el) {
      if (!el) return "";

      const oc = (el.getAttribute("onclick") || "").trim();
      if (!oc) return "";

      const m =
        oc.match(/location(?:\.href)?\s*=\s*['"]([^'"]+)['"]/i) ||
        oc.match(/location\.assign\(\s*['"]([^'"]+)['"]\s*\)/i) ||
        oc.match(/window\.open\(\s*['"]([^'"]+)['"]/i);

      return m ? m[1] : "";
    }

    function getElementUrl(el) {
      if (!el) return "";

      const linkLike = el.closest ? el.closest(LINKLIKE_SELECTOR) : el;
      if (!linkLike) return "";

      let raw = getRawHrefFromElement(linkLike);
      if (!raw) raw = extractUrlFromOnclick(linkLike);
      if (!raw && linkLike.tagName === "A" && linkLike.href) raw = linkLike.href;

      return (raw || "").trim();
    }

    function normalizeUrl(url, base) {
      try {
        const u = new URL(url, base || window.location.href);

        // drop hash
        u.hash = "";

        // remove common tracking params
        const kill = [
          "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
          "gclid", "fbclid", "yclid", "msclkid"
        ];
        kill.forEach((k) => u.searchParams.delete(k));

        // trim trailing slash (but keep root "/")
        if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, "");

        return u.href;
      } catch (e) {
        return "";
      }
    }

    function isProbablySamePage(urlA, urlB) {
      try {
        const a = new URL(urlA, window.location.href);
        const b = new URL(urlB, window.location.href);
        a.hash = "";
        b.hash = "";
        return a.origin === b.origin && a.pathname === b.pathname && a.search === b.search;
      } catch (e) {
        return false;
      }
    }

    function isBadHref(hrefAttr) {
      const h = (hrefAttr || "").trim();
      if (!h) return true;
      if (h === "#") return true;
      if (/^mailto:/i.test(h) || /^tel:/i.test(h) || /^javascript:/i.test(h)) return true;
      return false;
    }

    function looksTooGenericStateLabel(text) {
      const t = (text || "").trim().toLowerCase();
      if (!t) return true;

      if (
        /^(learn more|view details|details|more info|contact us|book now|get directions|directions|schedule|appointments?|call now|visit site)$/.test(t)
      ) {
        return true;
      }

      const words = t.split(/\s+/).filter(Boolean);
      if (words.length > 6) return true;

      return false;
    }

    function samePathDepth(urlA, urlB) {
      try {
        const a = new URL(urlA, window.location.href);
        const b = new URL(urlB, window.location.href);
        const da = a.pathname.split("/").filter(Boolean).length;
        const db = b.pathname.split("/").filter(Boolean).length;
        return da === db;
      } catch (e) {
        return false;
      }
    }

    function stripTrailingDirectoryCount(text) {
      return (text || "")
        .replace(/\s*\(\d+\)\s*$/g, "")
        .replace(/\s+/g, " ")
        .trim();
    }

    function looksLikeGenericDirectoryActionText(text) {
      const t = stripTrailingDirectoryCount(text).toLowerCase();
      if (!t) return true;

      if (
        /^(office info|store info|location info|view details?|details|learn more|more info|get directions|directions|schedule|book( now| online)?|request appointment|appointments?|call( now)?|visit site|website|hours?|show map|map|contact us)$/.test(t)
      ) {
        return true;
      }

      if (
        t.length <= 48 &&
        /(office info|store info|location info|view details?|learn more|more info|get directions|schedule|appointment|book now|request appointment|call now|show map)/.test(t)
      ) {
        return true;
      }

      return false;
    }

    function looksLikeLocaleSwitcherText(text) {
      const t = (text || "").replace(/\s+/g, " ").trim();
      if (!t) return false;
      return /\b(?:english|spanish|espanol|french|francais|deutsch|german|portuguese|italian|nederlands|swedish|magyar|polski|cestina|turkish|russian|bokmal|catalan|japanese|chinese|arabic|korean|thai)\b/i.test(t);
    }

    function looksLikeDirectLocationSummaryText(text) {
      const t = (text || "").replace(/\s+/g, " ").trim();
      if (!t) return false;
      const wordCount = t.split(/\s+/).filter(Boolean).length;

      // Must have opening-hours signal AND address signal together — a label
      // like "New York (45 stores)" has a number but is clearly a directory link.
      const hoursSignal = /\b(?:opening soon|open(?: now)?|closed|closes at|opens at|mon|tue|wed|thu|fri|sat|sun)\b/i.test(t);
      // Require a real address street keyword, not just a digit or city name.
      const streetSignal = ADDRESS_HINT_REGEX.test(t);
      // Multi-field signals: phone + address combination, or very long summary blob.
      const hasPhone = PHONE_REGEX.test(t);

      // A true location-card summary needs at least 2 of: street address, phone,
      // hours — or be an unambiguously long location description.
      const fieldCount = (streetSignal ? 1 : 0) + (hasPhone ? 1 : 0) + (hoursSignal ? 1 : 0);
      if (fieldCount >= 2) return true;

      // Long blobs with city+state are likely inline location cards, not nav links.
      if (t.length >= 120 && hasCityStateSignal(t) && streetSignal) return true;

      // Directory-count suffixes are NOT a location signal ("California (45)" is a nav link).
      // Only treat it as direct if it also has a street address.
      if (streetSignal && wordCount >= 10) return true;

      return false;
    }

    function elementLooksLikeDirectLocationLink(el) {
      if (!el) return false;
      const text = getElementText(el, { allowHiddenTextFallback: true });
      if (looksLikeDirectLocationSummaryText(text)) return true;

      const parsed = parseManualRecordFromElement(el);
      if (parsed && (parsed.address || parsed.phone || hasCityStateSignal(parsed.raw_text || ""))) {
        return true;
      }

      return Math.max(0, locationLikeScore(el)) >= 4 && hasCityStateSignal(text || "");
    }

    function getUrlInfoForComparison(url, base) {
      try {
        const u = new URL(url, base || window.location.href);
        const pathname = (u.pathname || "/").replace(/\/+$/, "") || "/";
        return {
          url: u,
          origin: u.origin,
          pathname,
          segments: pathname.split("/").filter(Boolean)
        };
      } catch (e) {
        return null;
      }
    }

    function getUrlRelationship(baseUrl, candidateUrl) {
      const base = getUrlInfoForComparison(baseUrl, window.location.href);
      const candidate = getUrlInfoForComparison(candidateUrl, baseUrl || window.location.href);

      if (!base || !candidate) {
        return {
          sameOrigin: false,
          samePath: false,
          sameParent: false,
          isChildPath: false,
          isAncestorPath: false,
          depthDelta: 0,
          sharedPrefixCount: 0,
          baseDepth: 0,
          candidateDepth: 0,
          baseParentPath: "",
          candidateParentPath: "",
          baseTailStem: "",
          candidateTailStem: "",
          baseStemPath: "",
          candidateStemPath: "",
          fileToFolderTransition: false,
          candidateLooksDerivedFromBase: false
        };
      }

      const baseParentPath = base.pathname === "/"
        ? "/"
        : base.pathname.replace(/\/[^/]*$/, "") || "/";
      const candidateParentPath = candidate.pathname === "/"
        ? "/"
        : candidate.pathname.replace(/\/[^/]*$/, "") || "/";

      let sharedPrefixCount = 0;
      const max = Math.min(base.segments.length, candidate.segments.length);
      while (
        sharedPrefixCount < max &&
        base.segments[sharedPrefixCount] === candidate.segments[sharedPrefixCount]
      ) {
        sharedPrefixCount++;
      }

      const baseTailStem = ((base.segments[base.segments.length - 1] || "").replace(/\.[a-z0-9]+$/i, "")) || "";
      const candidateTailStem = ((candidate.segments[candidate.segments.length - 1] || "").replace(/\.[a-z0-9]+$/i, "")) || "";
      const baseStemPath = (base.pathname || "/").replace(/\.[a-z0-9]+$/i, "");
      const candidateStemPath = (candidate.pathname || "/").replace(/\.[a-z0-9]+$/i, "");

      const normalizedBaseStemPath = baseStemPath.replace(/\/+$/, "") || "/";
      const fileToFolderTransition =
        !!baseTailStem &&
        candidate.pathname !== base.pathname &&
        (
          candidate.pathname.startsWith(`${normalizedBaseStemPath}/`) ||
          candidate.pathname.includes(`/${baseTailStem}/`) ||
          (candidate.segments.length > 0 && candidate.segments[0] === baseTailStem)
        );

      const candidateLooksDerivedFromBase =
        !!baseTailStem &&
        !!candidateTailStem &&
        (
          candidateTailStem === baseTailStem ||
          candidateTailStem.startsWith(`${baseTailStem}-`) ||
          candidateTailStem.endsWith(`-${baseTailStem}`) ||
          candidateStemPath.includes(`/${baseTailStem}/`)
        );

      return {
        sameOrigin: base.origin === candidate.origin,
        samePath: base.pathname === candidate.pathname && base.url.search === candidate.url.search,
        sameParent: baseParentPath === candidateParentPath,
        isChildPath:
          candidate.pathname !== base.pathname &&
          candidate.pathname.startsWith(base.pathname === "/" ? "/" : `${base.pathname}/`),
        isAncestorPath:
          candidate.pathname !== base.pathname &&
          base.pathname.startsWith(candidate.pathname === "/" ? "/" : `${candidate.pathname}/`),
        depthDelta: candidate.segments.length - base.segments.length,
        sharedPrefixCount,
        baseDepth: base.segments.length,
        candidateDepth: candidate.segments.length,
        baseParentPath,
        candidateParentPath,
        baseTailStem,
        candidateTailStem,
        baseStemPath,
        candidateStemPath,
        fileToFolderTransition,
        candidateLooksDerivedFromBase
      };
    }

    const HCA_HOST_RE = /(^|\.)careers\.hcahealthcare\.com$/i;
    const HCA_STATE_PATH_RE = /^\/pages\/locations-us-[a-z0-9-]+$/i;
    const HCA_ROOT_PATH_RE = /^\/pages\/locations-us$/i;
    const HCA_FACILITY_PATH_RE = /^\/pages\/(?!locations-us(?:$|-))[a-z0-9-]+$/i;

    function getStateLinksUrlInfo(rawUrl, baseUrl) {
      const abs = normalizeUrl(rawUrl || "", baseUrl || window.location.href);
      if (!abs) return null;
      try {
        const u = new URL(abs, baseUrl || window.location.href);
        const path = (u.pathname || "/").replace(/\/+$/, "") || "/";
        const isHcaHost = HCA_HOST_RE.test(u.hostname || "");
        return {
          href: abs,
          host: u.hostname || "",
          path,
          isHcaHost,
          isHcaRoot: isHcaHost && HCA_ROOT_PATH_RE.test(path),
          isHcaState: isHcaHost && HCA_STATE_PATH_RE.test(path),
          isHcaFacility: isHcaHost && HCA_FACILITY_PATH_RE.test(path)
        };
      } catch (e) {
        return null;
      }
    }

    function isHcaLocationsRootUrl(rawUrl, baseUrl) {
      const info = getStateLinksUrlInfo(rawUrl, baseUrl);
      return !!(info && info.isHcaRoot);
    }

    function isHcaStateDirectoryUrl(rawUrl, baseUrl) {
      const info = getStateLinksUrlInfo(rawUrl, baseUrl);
      return !!(info && info.isHcaState);
    }

    function isHcaFacilityDetailUrl(rawUrl, baseUrl) {
      const info = getStateLinksUrlInfo(rawUrl, baseUrl);
      return !!(info && info.isHcaFacility);
    }

    function normalizeStateLinksConfig(cfg) {
      const base = Object.assign({}, cfg || {});
      base.states = normalizeStatesForScrape(base);
      base.sampleStateUrl =
        normalizeUrl(base.sampleStateUrl || "", window.location.href) ||
        (base.states[0] && base.states[0].url) ||
        "";
      base.sampleStateLabel =
        ((base.sampleStateLabel || "").trim()) ||
        ((base.states[0] && base.states[0].label) || base.sampleStateUrl || "");

      // State-links mode is now always recursive.
      base.hasInnerLinks = true;
      base.sampleInnerUrl = normalizeUrl(
        base.sampleInnerUrl || "",
        base.sampleStateUrl || window.location.href
      );
      base.sampleInnerLabel = ((base.sampleInnerLabel || "").trim()) || "";
      base.innerPatternsByDepth = Array.isArray(base.innerPatternsByDepth)
        ? base.innerPatternsByDepth.filter(Boolean)
        : [];
      if (!base.innerPatternsByDepth.length && base.innerPattern) {
        base.innerPatternsByDepth = [base.innerPattern];
      }
      const rawMaxDepth = base.maxDirectoryDepth;
      const parsedMaxDepth = Number(rawMaxDepth);
      const hasExplicitMaxDepth =
        rawMaxDepth !== null &&
        rawMaxDepth !== undefined &&
        rawMaxDepth !== "" &&
        Number.isFinite(parsedMaxDepth);
      const hasSampleInnerUrl = String(base.sampleInnerUrl || "").trim().length > 0;
      // Migration guard for older auto configs where null depth was serialized as 0.
      const looksAutoZeroDepthCompat =
        hasExplicitMaxDepth &&
        parsedMaxDepth === 0 &&
        !base.innerPattern &&
        (!base.innerPatternsByDepth || !base.innerPatternsByDepth.length) &&
        !hasSampleInnerUrl &&
        !base.cardPattern;
      if (hasExplicitMaxDepth && !looksAutoZeroDepthCompat) {
        base.maxDirectoryDepth = Math.max(0, Math.floor(parsedMaxDepth));
      } else if (base.innerPatternsByDepth.length) {
        base.maxDirectoryDepth = base.innerPatternsByDepth.length;
      } else {
        base.maxDirectoryDepth = null;
      }

      return base;
    }

    function ensureSampleInnerFirst(cfg, stateUrl, stateLabel, links) {
      const normalizedCfg = normalizeStateLinksConfig(cfg || {});
      const sampleStateUrl = normalizedCfg.sampleStateUrl || "";
      const sampleInnerUrl = normalizedCfg.sampleInnerUrl || "";
      const merged = [];
      const seen = new Set();

      function pushLink(link) {
        const abs = normalizeUrl(link?.url || "", stateUrl || window.location.href);
        if (!abs || seen.has(abs)) return;
        seen.add(abs);
        merged.push({
          label: ((link?.label || "").trim()) || abs,
          url: abs
        });
      }

      if (
        sampleInnerUrl &&
        sampleStateUrl &&
        isProbablySamePage(sampleStateUrl, stateUrl) &&
        !isProbablySamePage(sampleInnerUrl, stateUrl)
      ) {
        pushLink({
          label:
            normalizedCfg.sampleInnerLabel ||
            normalizedCfg.sampleStateLabel ||
            stateLabel ||
            sampleInnerUrl,
          url: sampleInnerUrl
        });
      }

      for (const link of Array.isArray(links) ? links : []) {
        pushLink(link);
      }

      return merged;
    }



    function collectStateLinksFromPage(clickedEl) {
      const seedUrlRaw = getElementUrl(clickedEl);
      const seedUrl = normalizeUrl(seedUrlRaw, window.location.href);
      const seedRoute = getStateLinksUrlInfo(seedUrl, window.location.href);
      const restrictToHcaStates = !!(seedRoute && (seedRoute.isHcaState || seedRoute.isHcaRoot));
      const seedText = ((getElementText(clickedEl, { allowHiddenTextFallback: true }) || clickedEl.getAttribute?.("aria-label") || "").trim());
      const seedLabel = stripTrailingDirectoryCount(seedText);
      const seedWordCount = seedLabel.split(/\s+/).filter(Boolean).length || 1;
      const seedHasCount = /\(\d+\)\s*$/.test(seedText);
      const linkRoot = clickedEl.closest ? clickedEl.closest(LINKLIKE_SELECTOR) || clickedEl : clickedEl;
      const preferredRoot = linkRoot.closest?.("main, [role='main']") || document.body;
      const hcaStateCardsScope = restrictToHcaStates
        ? document.querySelector(".stack-state-cards")
        : null;

      function isCandidateVisible(el) {
        if (!el) return false;
        if (el.ownerDocument !== document) return true;
        return isVisible(el);
      }

      function scoreCandidate(el) {
        const raw = getElementUrl(el);
        if (isBadHref(raw)) return 0;

        const abs = normalizeUrl(raw, window.location.href);
        if (!abs) return 0;
        if (!isCandidateVisible(el)) return 0;

        // Only exclude site-level chrome nav, not directory-specific <nav> elements
        const inSiteChrome = el.closest("header, footer") ||
          el.closest("nav[aria-label*='breadcrumb' i], nav[class*='breadcrumb' i]") ||
          el.closest("nav[aria-label*='menu' i], nav[class*='site-nav' i], nav[class*='main-nav' i]");
        if (inSiteChrome) return 0;

        if (elementLooksLikeDirectLocationLink(el)) return 0;

        if (restrictToHcaStates) {
          if (!isHcaStateDirectoryUrl(abs, window.location.href)) return 0;
          if (hcaStateCardsScope && !hcaStateCardsScope.contains(el)) return 0;
        }

        const text = ((getElementText(el, { allowHiddenTextFallback: true }) || el.getAttribute("aria-label") || el.getAttribute("title") || "").trim());
        if (!text) return 0;
        if (isBadNavText(text)) return 0;
        if (looksTooGenericStateLabel(text)) return 0;
        if (looksLikeGenericDirectoryActionText(text)) return 0;
        if (looksLikeLocaleSwitcherText(text)) return 0;

        const label = stripTrailingDirectoryCount(text);
        const wordCount = label.split(/\s+/).filter(Boolean).length || 1;
        if (wordCount > 7) return 0;

        let score = 0;
        if (textLooksGeoLike(label)) score += 5;
        if (/\(\d+\)\s*$/.test(text)) score += 3;
        if (seedHasCount && /\(\d+\)\s*$/.test(text)) score += 3;
        if (Math.abs(wordCount - seedWordCount) <= 2) score += 2;
        if (Math.abs(label.length - seedLabel.length) <= 26) score += 1;
        if ((el.tagName || "") === (linkRoot.tagName || "")) score += 2;
        if (restrictToHcaStates && hcaStateCardsScope && hcaStateCardsScope.contains(el)) {
          score += 8;
        }

        const sharedClasses = Array.from(linkRoot.classList || []).filter((cls) => el.classList?.contains(cls)).length;
        if (sharedClasses) score += Math.min(4, 1 + sharedClasses);

        if (seedUrl) {
          const rel = getUrlRelationship(seedUrl, abs);
          if (!rel.sameOrigin || rel.samePath || rel.isAncestorPath) return 0;
          if (rel.sameParent && rel.depthDelta === 0) score += 5;
          else if (rel.sharedPrefixCount >= Math.max(1, rel.baseDepth - 1)) score += 4;
          else if (rel.candidateLooksDerivedFromBase || rel.fileToFolderTransition) score += 3;
          else if (rel.sameOrigin) score += 1;
        }

        // Gap 9: URL-structure alone is sufficient for hierarchical sites
        // (e.g. /stores/region-10, /locations/district-4) where the label is a
        // numeric or coded region name that doesn't trigger textLooksGeoLike.
        // If the link is clearly a sibling of the seed and shares structural signals
        // (same tag, same parent, same depth) lower the bar to 4.
        const isClearSibling = seedUrl && (() => {
          try {
            const rel = getUrlRelationship(seedUrl, abs);
            return rel.sameParent && rel.depthDelta === 0;
          } catch (_) { return false; }
        })();
        const minScore = isClearSibling ? 4 : 6;

        return score >= minScore ? score : 0;
      }

      function collectScoped(scope) {
        const links = Array.from(scope.querySelectorAll(LINKLIKE_SELECTOR));
        const scored = links
          .map((el, idx) => ({ el, idx, score: scoreCandidate(el) }))
          .filter((item) => item.score > 0);

        const topScores = scored
          .map((item) => item.score)
          .sort((a, b) => b - a)
          .slice(0, 12)
          .reduce((sum, value) => sum + value, 0);

        const scopeScore = topScores + Math.min(24, scored.length * 3) - Math.max(0, links.length - 120) * 0.1;
        return { scored, scopeScore };
      }

      let best = { scored: [], scopeScore: -Infinity };
      if (restrictToHcaStates && hcaStateCardsScope) {
        const scoped = collectScoped(hcaStateCardsScope);
        if (scoped.scored.length) {
          best = scoped;
        }
      }
      let node = linkRoot;
      let depth = 0;
      while (node && node !== preferredRoot.parentElement && depth < 8) {
        const current = collectScoped(node);
        if (current.scored.length >= 2 && current.scopeScore > best.scopeScore) {
          best = current;
        }
        if (node === preferredRoot) break;
        node = node.parentElement;
        depth += 1;
      }

      if (best.scored.length < 2) {
        const preferred = collectScoped(preferredRoot);
        if (preferred.scored.length > best.scored.length || preferred.scopeScore > best.scopeScore) {
          best = preferred;
        }
      }

      // DOM-structural sibling lock. Keep the directory set tight enough to
      // exclude nav chrome, while allowing real state links whose URLs vary
      // in depth because they redirect directly to a single store page.
      if (seedUrl && best.scored.length > 0 && linkRoot) {
        const seedParent = linkRoot.parentElement || null;
        const seedGrandparent = seedParent ? seedParent.parentElement : null;

        const siblings = best.scored.filter(({ el }) => {
          if (!el || el === linkRoot) return true;
          const candParent = el.parentElement || null;
          const candGrandparent = candParent ? candParent.parentElement : null;

          if (seedParent && candParent === seedParent) return true;
          if (seedGrandparent && candGrandparent === seedGrandparent) return true;

          try {
            const abs = normalizeUrl(getElementUrl(el), window.location.href);
            if (!abs) return false;
            const rel = getUrlRelationship(seedUrl, abs);
            return rel.sameParent && rel.depthDelta === 0;
          } catch (_) {
            return false;
          }
        });
        if (siblings.length >= 2) {
          best = { scored: siblings, scopeScore: best.scopeScore };
        }
      }

      const seen = new Set();
      const states = [];

      function pushState(label, url) {
        const abs = normalizeUrl(url, window.location.href);
        if (!abs || seen.has(abs)) return;
        if (restrictToHcaStates && !isHcaStateDirectoryUrl(abs, window.location.href)) return;
        seen.add(abs);
        const expectedCount = extractExpectedCountFromText(label || "");
        const cleanLabel = cleanStateLabel(label || abs);
        states.push({
          name: cleanLabel || abs,
          label: cleanLabel || abs,
          href: abs,
          url: abs,
          expectedCount
        });
      }

      if (seedUrl) {
        pushState(seedText || seedUrl, seedUrl);
      }

      best.scored
        .sort((a, b) => a.idx - b.idx)
        .forEach(({ el }) => {
          const raw = getElementUrl(el);
          if (isBadHref(raw)) return;
          const label = ((getElementText(el, { allowHiddenTextFallback: true }) || el.getAttribute("aria-label") || el.getAttribute("title") || "").trim()) || raw;
          pushState(label, raw);
        });

      return states;
    }

    async function confirmCollectedStateLinks(states) {
      const total = (states || []).length;
      const sample = (states || [])
        .slice(0, 8)
        .map((s, i) => `${i + 1}. ${(s.label || "").slice(0, 48)}`)
        .join("\n");
      const more = total > 8 ? `\n+ ${total - 8} more…` : "";

      return await customConfirm(
        `${sample}${more}`,
        {
          eyebrow: "Links found",
          title: `${total} links identified`,
          okText: "Looks good — continue",
          cancelText: "Pick a different link"
        }
      );
    }

    async function fetchTextWithCredentials(url) {
      try {
        const res = await fetch(url, { credentials: "include" });
        if (!res.ok) {
          log(`state-links fetch HTTP ${res.status} for ${url}`);
          return null;
        }
        return await res.text();
      } catch (e) {
      safeConsoleError("[LocationScraper] fetch failed for", url, e);
        return null;
      }
    }

    function findInnerLinksInStateDoc(doc, pattern, stateUrl) {
      const results = [];
      const body = doc.body || doc.documentElement;
      if (!body) return results;
      const stateRoute = getStateLinksUrlInfo(stateUrl, stateUrl);
      if (stateRoute && stateRoute.isHcaFacility) {
        // HCA facility pages are terminal detail pages; do not recurse into nav links.
        return results;
      }

      const tagName = (pattern && pattern.tag) ? pattern.tag.toLowerCase() : null;
      const classes = new Set(pattern && pattern.classes ? pattern.classes : []);
      const scopedCandidates = [];
      const seenCandidateEls = new Set();

      function pushScopeCandidates(scopeEl, scopeType) {
        if (!scopeEl) return;
        const nodes = Array.from(scopeEl.querySelectorAll(LINKLIKE_SELECTOR));
        for (const node of nodes) {
          if (seenCandidateEls.has(node)) continue;
          seenCandidateEls.add(node);
          scopedCandidates.push({ el: node, scopeType });
        }
      }

      const hcaFacilityScope = body.querySelector(".stack-facility-cards");
      const hcaStateScope = body.querySelector(".stack-state-cards");

      if (stateRoute && stateRoute.isHcaState && hcaFacilityScope) {
        pushScopeCandidates(hcaFacilityScope, "hca_facility_scope");
      } else if (stateRoute && stateRoute.isHcaRoot && hcaStateScope) {
        pushScopeCandidates(hcaStateScope, "hca_state_scope");
      }

      if (!scopedCandidates.length) {
        pushScopeCandidates(body, "global");
      }

      for (const candidate of scopedCandidates) {
        const el = candidate.el;
        const scopeType = candidate.scopeType || "global";

        // Gap 7: Don't skip <nav> unconditionally — many directory sites use
        // <nav class="directory-nav"> for their state/region index.  Only skip
        // global chrome nav (site header, site footer, breadcrumb).
        const inSiteChrome = el.closest("header, footer") ||
          el.closest("nav[aria-label*='breadcrumb' i], nav[class*='breadcrumb' i]") ||
          el.closest("nav[aria-label*='menu' i], nav[class*='site-nav' i], nav[class*='main-nav' i]");
        if (inSiteChrome) continue;

        const raw = getElementUrl(el);
        if (isBadHref(raw)) continue;

        const absUrl = normalizeUrl(raw, stateUrl);
        if (!absUrl || isProbablySamePage(absUrl, stateUrl)) continue;
        const candidateRoute = getStateLinksUrlInfo(absUrl, stateUrl);
        if (stateRoute && stateRoute.isHcaState) {
          if (!(candidateRoute && candidateRoute.isHcaFacility)) continue;
        } else if (stateRoute && stateRoute.isHcaRoot) {
          if (!(candidateRoute && candidateRoute.isHcaState)) continue;
        }

        const text = ((getElementText(el, { allowHiddenTextFallback: true }) || el.getAttribute("aria-label") || el.getAttribute("title") || "").trim());
        if (!text) continue;
        if (isBadNavText(text)) continue;
        if (looksLikeGenericDirectoryActionText(text)) continue;
        if (looksLikeLocaleSwitcherText(text)) continue;

        // Gap 5: Only skip when the element is CLEARLY a full location record
        // (has address + phone, or is a long location-summary blob).
        // Don't skip links to state/region index pages that merely *mention* a city.
        const rel = getUrlRelationship(stateUrl, absUrl);
        const isNavigationDepthLink = rel.isChildPath || rel.fileToFolderTransition ||
          (rel.depthDelta > 0 && rel.sharedPrefixCount >= Math.max(1, rel.baseDepth - 1));
        if (!isNavigationDepthLink) {
          // Only apply the direct-location filter to same-level/sibling links where
          // a location card could genuinely be mistaken for a directory nav link.
          if (elementLooksLikeDirectLocationLink(el)) continue;
        }

        if (!rel.sameOrigin || rel.samePath || rel.isAncestorPath) continue;

        let score = 0;
        let patternScore = 0;
        if (scopeType === "hca_facility_scope") {
          score += 7;
          patternScore += 2;
        } else if (scopeType === "hca_state_scope") {
          score += 6;
          patternScore += 2;
        }

        if (tagName && el.tagName.toLowerCase() === tagName) {
          score += 3;
          patternScore += 3;
        }

        if (classes.size) {
          const cls = Array.from(el.classList || []);
          const shared = cls.filter((c) => classes.has(c)).length;
          if (shared) {
            const add = 3 + Math.min(3, shared);
            score += add;
            patternScore += add;
          }
        }

        if (pattern && pattern.fingerprint) {
          const fpScore = Math.max(0, scoreElementAgainstFingerprint(el, pattern.fingerprint));
          if (fpScore > 0) {
            const add = Math.min(8, fpScore);
            score += add;
            patternScore += add;
          }
        }

        const geoLike = textLooksGeoLike(text);
        if (geoLike) score += 3;
        if (/\(\d+\)\s*$/.test(text)) score += 2;
        if (hasCityStateSignal(text)) score += 2;

        if (stateRoute && stateRoute.isHcaState && candidateRoute && candidateRoute.isHcaFacility) {
          score += 8;
          if (rel.sameParent && rel.depthDelta === 0) score += 3;
        } else if (rel.isChildPath || rel.fileToFolderTransition) {
          score += 5;
        } else if (
          rel.depthDelta > 0 &&
          rel.sharedPrefixCount >= Math.max(1, rel.baseDepth - 1)
        ) {
          score += 4;
        } else if (rel.candidateLooksDerivedFromBase) {
          score += 3;
        } else if (rel.sameParent && rel.depthDelta === 0) {
          if (patternScore >= 4 && geoLike) score += 2;
          else if (geoLike) score += 1;
          else score -= 5;
        } else if (rel.sharedPrefixCount >= Math.max(1, rel.baseDepth - 2)) {
          score += 2;
        } else {
          score -= 3;
        }

        if (!geoLike && patternScore === 0 && !hasCityStateSignal(text)) score -= 2;

        // Gap 6: Lower threshold for child-path links — URL structure alone is
        // strong enough evidence on hierarchical directory sites (Nike, Starbucks,
        // McDonalds, etc.) where labels are plain city/state names that don't
        // trigger the geo-like scorer.
        let threshold = patternScore >= 4 ? 4 : 6;
        if (isNavigationDepthLink) threshold = Math.min(threshold, 5);
        if (stateRoute && stateRoute.isHcaState) threshold = Math.min(threshold, 3);
        if (stateRoute && stateRoute.isHcaRoot) threshold = Math.min(threshold, 4);

        if (score >= threshold) {
          results.push({
            label: stripTrailingDirectoryCount(text) || text,
            url: absUrl,
            _score: score,
            _patternScore: patternScore
          });
        }
      }

      // Recovery pass: if strict scoring yields no links, run a relaxed URL-structure pass.
      if (!results.length) {
        for (const candidate of scopedCandidates) {
          const el = candidate.el;
          // Same selective nav exclusion as above
          const inSiteChrome = el.closest("header, footer") ||
            el.closest("nav[aria-label*='breadcrumb' i], nav[class*='breadcrumb' i]") ||
            el.closest("nav[aria-label*='menu' i], nav[class*='site-nav' i], nav[class*='main-nav' i]");
          if (inSiteChrome) continue;

          const raw = getElementUrl(el);
          if (isBadHref(raw)) continue;
          const absUrl = normalizeUrl(raw, stateUrl);
          if (!absUrl || isProbablySamePage(absUrl, stateUrl)) continue;

          const rel = getUrlRelationship(stateUrl, absUrl);
          if (!rel.sameOrigin || rel.samePath || rel.isAncestorPath) continue;

          const candidateRoute = getStateLinksUrlInfo(absUrl, stateUrl);
          if (stateRoute && stateRoute.isHcaState) {
            if (!(candidateRoute && candidateRoute.isHcaFacility)) continue;
          } else if (stateRoute && stateRoute.isHcaRoot) {
            if (!(candidateRoute && candidateRoute.isHcaState)) continue;
          }

          const text = ((getElementText(el, { allowHiddenTextFallback: true }) || el.getAttribute("aria-label") || el.getAttribute("title") || "").trim());
          if (!text) continue;
          if (isBadNavText(text)) continue;
          if (looksLikeGenericDirectoryActionText(text)) continue;
          if (looksLikeLocaleSwitcherText(text)) continue;

          let relaxedScore = 0;
          if (rel.isChildPath || rel.fileToFolderTransition) relaxedScore += 3;
          if (rel.sameParent) relaxedScore += 2;
          if (rel.candidateLooksDerivedFromBase) relaxedScore += 2;
          if (textLooksGeoLike(text)) relaxedScore += 2;
          if (/\(\d+\)\s*$/.test(text)) relaxedScore += 1;
          if (hasCityStateSignal(text)) relaxedScore += 1;

          if (relaxedScore >= 3) {
            results.push({
              label: stripTrailingDirectoryCount(text) || text,
              url: absUrl,
              _score: relaxedScore,
              _patternScore: 0
            });
          }
        }
      }

      try {
        const getParentSig = (el) => {
          if (!el || !el.parentElement) return "";
          const p = el.parentElement;
          const gp = p.parentElement;
          const tag = (n) => n && n.tagName ? n.tagName.toLowerCase() : "";
          const clsHead = (n) => {
            if (!n || !n.className) return "";
            const c = (typeof n.className === "string" ? n.className : (n.className.baseVal || "")).trim();
            return c ? c.split(/\s+/)[0] : "";
          };
          return tag(p) + "." + clsHead(p) + "|" + tag(gp) + "." + clsHead(gp);
        };

        const urlToEl = new Map();
        for (const candidate of scopedCandidates) {
          const raw = getElementUrl(candidate.el);
          const abs = raw ? normalizeUrl(raw, stateUrl) : "";
          if (abs && !urlToEl.has(abs)) urlToEl.set(abs, candidate.el);
        }

        const sigCounts = new Map();
        for (const r of results) {
          if ((r._score || 0) < 6) continue;
          const el = urlToEl.get(r.url);
          const sig = getParentSig(el);
          if (!sig || sig === ".|.") continue;
          sigCounts.set(sig, (sigCounts.get(sig) || 0) + 1);
        }

        let dominantSig = null;
        let dominantCount = 0;
        for (const [sig, count] of sigCounts) {
          if (count > dominantCount && count >= 5) {
            dominantSig = sig;
            dominantCount = count;
          }
        }

        if (dominantSig) {
          const existingUrls = new Set(results.map((r) => r.url));
          for (const candidate of scopedCandidates) {
            const el = candidate.el;
            if (getParentSig(el) !== dominantSig) continue;

            const raw = getElementUrl(el);
            if (isBadHref(raw)) continue;
            const absUrl = normalizeUrl(raw, stateUrl);
            if (!absUrl || isProbablySamePage(absUrl, stateUrl)) continue;
            if (existingUrls.has(absUrl)) continue;

            const inSiteChrome = el.closest("header, footer") ||
              el.closest("nav[aria-label*='breadcrumb' i], nav[class*='breadcrumb' i]") ||
              el.closest("nav[aria-label*='menu' i], nav[class*='site-nav' i], nav[class*='main-nav' i]");
            if (inSiteChrome) continue;

            const rel = getUrlRelationship(stateUrl, absUrl);
            if (!rel.sameOrigin || rel.samePath || rel.isAncestorPath) continue;

            const candidateRoute = getStateLinksUrlInfo(absUrl, stateUrl);
            if (stateRoute && stateRoute.isHcaState) {
              if (!(candidateRoute && candidateRoute.isHcaFacility)) continue;
            } else if (stateRoute && stateRoute.isHcaRoot) {
              if (!(candidateRoute && candidateRoute.isHcaState)) continue;
            }

            const text = ((getElementText(el, { allowHiddenTextFallback: true })
              || el.getAttribute("aria-label")
              || el.getAttribute("title")
              || "").trim());
            if (!text) continue;
            if (isBadNavText(text)) continue;
            if (looksLikeGenericDirectoryActionText(text)) continue;
            if (looksLikeLocaleSwitcherText(text)) continue;

            results.push({
              label: stripTrailingDirectoryCount(text) || text,
              url: absUrl,
              _score: 6,
              _patternScore: 0,
              _promoted: true
            });
            existingUrls.add(absUrl);
          }
        }
      } catch (_) {}

      results.sort((a, b) => (b._score || 0) - (a._score || 0));

      const seen = new Set();
      return results.filter((x) => {
        if (!x.url || seen.has(x.url)) return false;
        seen.add(x.url);
        return true;
      }).map(({ _score, _patternScore, _promoted, ...rest }) => rest);
    }

    function textLooksGeoLike(text) {
      const t = stripTrailingDirectoryCount(text);
      if (!t) return false;

      if (looksTooGenericStateLabel(t)) return false;
      if (looksLikeGenericDirectoryActionText(t)) return false;

      // Preserve Unicode letters so non-Latin geo names work:
      // München, São Paulo, Île-de-France, 北京, العراق, etc.
      const cleaned = t
        .replace(/[^\p{L}\p{M}'.&\-\s]/gu, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (!cleaned) return false;

      // Only reject strings that are purely numeric (zip codes, IDs).
      // Mixed labels like "District 4" or "Route 66 region" are valid geo labels.
      const digitOnlyRun = /^\d+$/.test(cleaned.replace(/\s+/g, ""));
      if (digitOnlyRun) return false;

      // short geo-like labels are common for states/cities/regions
      const words = cleaned.split(/\s+/).filter(Boolean);
      if (words.length < 1 || words.length > 6) return false;
      if (words.some((word) => word.length > 24)) return false;

      // Need at least 2 Unicode letters total
      const letters = (cleaned.match(/\p{L}/gu) || []).length;
      if (letters < 2) return false;

      return true;
    }

    function scoreInnerLinksOnPage(doc, stateUrl, pattern) {
      const body = doc.body || doc.documentElement;
      if (!body) return { score: 0, links: [] };

      const links = findInnerLinksInStateDoc(doc, pattern || null, stateUrl);

      let score = 0;

      for (const link of links) {
        const label = (link.label || "").trim();
        const url = (link.url || "").trim();
        if (!label || !url) continue;

        if (textLooksGeoLike(label)) score += 2;

        try {
          const su = new URL(stateUrl, window.location.href);
          const lu = new URL(url, stateUrl);
          if (lu.origin === su.origin) score += 1;
          if (lu.pathname !== su.pathname) score += 1;
          if (lu.pathname.startsWith(su.pathname.replace(/\/+$/, ""))) score += 1;
        } catch (e) {}

        if (/\(\d+\)/.test(label)) score += 2;
      }

      // repeated links matter more than one stray link
      if (links.length >= 2) score += 4;
      if (links.length >= 4) score += 4;
      if (links.length >= 8) score += 4;

      return { score, links };
    }

    function scoreDirectLocationsOnPage(doc, filterLabel) {
      const seen = new Set();
      const recs = extractRecordsHeuristicFromDoc(doc, filterLabel, seen);

      let score = 0;

      for (const rec of recs) {
        if (rec.address) score += 2;
        if (rec.phone) score += 2;
        if (rec.name) score += 1;
      }

      if (recs.length >= 1) score += 3;
      if (recs.length >= 3) score += 4;
      if (recs.length >= 8) score += 4;

      return { score, records: recs };
    }

    function detectPageBranch(doc, pageUrl, stateLabel, innerPattern, options) {
      const opts = options || {};
      const allowInner = opts.allowInner !== false;
      const inner = allowInner
        ? scoreInnerLinksOnPage(doc, pageUrl, innerPattern)
        : { score: 0, links: [] };
      const direct = scoreDirectLocationsOnPage(doc, stateLabel);

      // Gap 6: lowered from 8 → 6 so pages with 2-3 clear directory links are
      // recognised as "inner" even when they lack geo-labelled count annotations.
      const hasInner = inner.score >= 6;
      const hasDirect = direct.score >= 8;

      let branch = "unknown";
      if (hasInner && hasDirect) branch = "both";
      else if (hasInner) branch = "inner";
      else if (hasDirect) branch = "direct";

      return {
        branch,
        innerLinks: inner.links,
        directRecords: direct.records,
        innerScore: inner.score,
        directScore: direct.score
      };
    }

    const STATE_LINKS_MAX_DEPTH = 8;
    const STATE_LINKS_MAX_TARGETS_PER_STATE = 1200;

    function normalizeStateLinksTarget(target, baseUrl) {
      const abs = normalizeUrl(target?.url || "", baseUrl || window.location.href);
      if (!abs) return null;

      return {
        label: ((target?.label || "").trim()) || abs,
        url: abs,
        depth: Math.max(0, Number(target?.depth) || 0),
        parentUrl: normalizeUrl(target?.parentUrl || "", baseUrl || window.location.href) || ""
      };
    }

    function dedupeStateLinksTargets(targets, baseUrl) {
      const seen = new Set();
      const finalTargets = [];

      for (const rawTarget of Array.isArray(targets) ? targets : []) {
        const target = normalizeStateLinksTarget(rawTarget, baseUrl);
        if (!target || seen.has(target.url)) continue;
        seen.add(target.url);
        finalTargets.push(target);
      }

      return finalTargets;
    }

    function pushStateLinksTarget(queue, knownUrls, target, baseUrl) {
      const normalizedTarget = normalizeStateLinksTarget(target, baseUrl);
      if (!normalizedTarget) return false;
      if (knownUrls.has(normalizedTarget.url)) return false;

      knownUrls.add(normalizedTarget.url);
      queue.push(normalizedTarget);
      return true;
    }

    function collectNestedStateLinkTargetsFromDoc(doc, pageUrl, stateLabel, currentTarget, cfg) {
      const target = normalizeStateLinksTarget(
        currentTarget || { url: pageUrl, label: stateLabel || pageUrl, depth: 0 },
        pageUrl
      ) || {
        label: stateLabel || pageUrl,
        url: normalizeUrl(pageUrl, window.location.href) || pageUrl,
        depth: 0,
        parentUrl: ""
      };

      const depthPatterns = Array.isArray(cfg?.innerPatternsByDepth)
        ? cfg.innerPatternsByDepth
        : [];
      const depthPattern =
        depthPatterns[target.depth] ||
        cfg?.innerPattern ||
        null;

      const inner = scoreInnerLinksOnPage(doc, pageUrl, depthPattern);
      const direct = scoreDirectLocationsOnPage(doc, stateLabel);
      const rawMaxDepth = cfg?.maxDirectoryDepth;
      const hasExplicitMaxDepth =
        rawMaxDepth !== null &&
        rawMaxDepth !== undefined &&
        rawMaxDepth !== "" &&
        Number.isFinite(Number(rawMaxDepth));
      const configuredMaxDepth = hasExplicitMaxDepth
        ? Math.max(0, Math.floor(Number(rawMaxDepth)))
        : STATE_LINKS_MAX_DEPTH;

      let allowFollow =
        Array.isArray(inner.links) &&
        inner.links.length > 0 &&
        target.depth < configuredMaxDepth;
      if (allowFollow) {
        const directCount = Array.isArray(direct.records) ? direct.records.length : 0;
        const innerCount = Array.isArray(inner.links) ? inner.links.length : 0;

        // Store-detail pages sometimes contain a few "nearby" links. Favor the direct record
        // unless the page clearly behaves like another directory layer.
        if (directCount === 1 && innerCount <= 3 && direct.score >= inner.score) {
          allowFollow = false;
        } else if (directCount > 0 && innerCount <= 2 && direct.score >= inner.score + 2) {
          allowFollow = false;
        }
      }

      const childTargets = allowFollow
        ? dedupeStateLinksTargets(
            (inner.links || []).map((link) => ({
              label: link.label || link.url,
              url: link.url,
              depth: target.depth + 1,
              parentUrl: pageUrl
            })),
            pageUrl
          ).filter((link) => !isProbablySamePage(link.url, pageUrl))
        : [];

      return {
        allowFollow,
        childTargets,
        innerScore: inner.score,
        directScore: direct.score,
        directRecords: Array.isArray(direct.records) ? direct.records : [],
        innerLinks: Array.isArray(inner.links) ? inner.links : []
      };
    }

    function ensureStateLinksRuntimeCollections(runtime) {
      if (!runtime) return;
      runtime.pendingTargets = dedupeStateLinksTargets(
        runtime.pendingTargets || [],
        runtime.currentStateUrl || window.location.href
      );
      runtime.visitedTargetUrls = Array.from(
        new Set(
          (runtime.visitedTargetUrls || [])
            .map((url) => normalizeUrl(url, runtime.currentStateUrl || window.location.href))
            .filter(Boolean)
        )
      );
      runtime.currentTargetDepth = Math.max(0, Number(runtime.currentTargetDepth) || 0);
    }

    function makeStateLinksConfigSnapshot(cfg) {
      const normalizedCfg = normalizeStateLinksConfig(cfg || {});
      return {
        states: Array.isArray(normalizedCfg.states) ? normalizedCfg.states : [],
        sampleStateUrl: normalizedCfg.sampleStateUrl || "",
        sampleStateLabel: normalizedCfg.sampleStateLabel || "",
        hasInnerLinks: !!normalizedCfg.hasInnerLinks,
        innerPattern: normalizedCfg.innerPattern || null,
        innerPatternsByDepth: Array.isArray(normalizedCfg.innerPatternsByDepth)
          ? normalizedCfg.innerPatternsByDepth
          : [],
        maxDirectoryDepth:
          normalizedCfg.maxDirectoryDepth !== null &&
          normalizedCfg.maxDirectoryDepth !== undefined &&
          normalizedCfg.maxDirectoryDepth !== "" &&
          Number.isFinite(Number(normalizedCfg.maxDirectoryDepth))
            ? Number(normalizedCfg.maxDirectoryDepth)
            : null,
        cardPattern: normalizedCfg.cardPattern || null,
        sampleInnerUrl: normalizedCfg.sampleInnerUrl || "",
        sampleInnerLabel: normalizedCfg.sampleInnerLabel || ""
      };
    }

    function normalizeStatesForScrape(cfg) {
      const rawStates = Array.isArray(cfg?.states) ? cfg.states : [];
      const seen = new Set();
      const finalStates = [];

      const sampleUrl = normalizeUrl(cfg?.sampleStateUrl || "", window.location.href);
      const sampleLabel = ((cfg?.sampleStateLabel || "").trim()) || sampleUrl;

      if (sampleUrl) {
        seen.add(sampleUrl);
        finalStates.push({
          name: sampleLabel || sampleUrl,
          label: sampleLabel || sampleUrl,
          href: sampleUrl,
          url: sampleUrl,
          expectedCount: extractExpectedCountFromText(sampleLabel || "")
        });
      }

      for (const st of rawStates) {
        const abs = normalizeUrl(st?.url || "", window.location.href);
        if (!abs || seen.has(abs)) continue;

        seen.add(abs);
        finalStates.push({
          name: cleanStateLabel(((st?.name || st?.label || "").trim()) || abs),
          label: cleanStateLabel(((st?.label || st?.name || "").trim()) || abs),
          href: abs,
          url: abs,
          expectedCount: Number.isFinite(st?.expectedCount)
            ? Number(st.expectedCount)
            : extractExpectedCountFromText(st?.label || st?.name || "")
        });
      }

      return finalStates;
    }

    // chrome.storage.local key for crash-safe runtime backup.
    // sessionStorage is wiped on tab crash, extension reload, or mobile eviction.
    // chrome.storage.local survives all of those.
    const STATE_LINKS_RUNTIME_BACKUP_KEY = "__ls_sl_runtime_backup";

    function saveStateLinksRuntime(runtime) {
      if (!runtime) return;
      try {
        runtime.updatedAt = Date.now();
        const serialized = JSON.stringify(runtime);
        sessionStorage.setItem(STATE_LINKS_RUNTIME_KEY, serialized);
        // Write a durable backup; failure is non-fatal.
        try {
          if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
            chrome.storage.local.set({ [STATE_LINKS_RUNTIME_BACKUP_KEY]: serialized }).catch(() => {});
          }
        } catch (_) { /* backup write failure is silently ignored */ }
      } catch (e) {
        log(`state-links runtime save skipped (${e?.message || "unknown"})`);
      }
    }

    function loadStateLinksRuntime() {
      try {
        const raw = sessionStorage.getItem(STATE_LINKS_RUNTIME_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.cfg && Array.isArray(parsed.cfg.states)) {
            ensureStateLinksRuntimeCollections(parsed);
            return parsed;
          }
        }
      } catch (e) { /* fall through to return null */ }
      return null;
    }

    // Async variant — checks chrome.storage.local backup when sessionStorage is empty.
    // Used only in resumeStateLinksWizardIfNeeded() where an await is safe.
    async function loadStateLinksRuntimeAsync() {
      const sync = loadStateLinksRuntime();
      if (sync) return sync;
      try {
        if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
          const result = await chrome.storage.local.get(STATE_LINKS_RUNTIME_BACKUP_KEY);
          const raw = result && result[STATE_LINKS_RUNTIME_BACKUP_KEY];
          if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && parsed.cfg && Array.isArray(parsed.cfg.states)) {
              ensureStateLinksRuntimeCollections(parsed);
              try { sessionStorage.setItem(STATE_LINKS_RUNTIME_KEY, raw); } catch (_) {}
              log("state-links: runtime restored from chrome.storage.local backup");
              return parsed;
            }
          }
        }
      } catch (_) { /* backup read failed */ }
      return null;
    }

    function clearStateLinksRuntime() {
      try { sessionStorage.removeItem(STATE_LINKS_RUNTIME_KEY); } catch (_) {}
      try {
        if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
          chrome.storage.local.remove(STATE_LINKS_RUNTIME_BACKUP_KEY).catch(() => {});
        }
      } catch (_) {}
    }

    function clearStateLinksArtifacts() {
      clearStateLinksRuntime();
      try {
        sessionStorage.removeItem(STATE_LINKS_CONFIG_KEY);
      } catch (e) { }
      clearStateLinksManualSetup();
    }

    function saveStateLinksManualSetup(setup) {
      if (!setup) return;
      try {
        setup.updatedAt = Date.now();
        sessionStorage.setItem(STATE_LINKS_MANUAL_SETUP_KEY, JSON.stringify(setup));
        if (String(setup.mode || "").toLowerCase() === "manual") {
          setSidebarModeHint("state_links");
        }
      } catch (e) {
        log(`state-links manual setup save skipped (${e?.message || "unknown"})`);
      }
    }

    function loadStateLinksManualSetup() {
      try {
        const raw = sessionStorage.getItem(STATE_LINKS_MANUAL_SETUP_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || parsed.mode !== "manual") return null;
        return parsed;
      } catch (e) {
        return null;
      }
    }

    function clearStateLinksManualSetup() {
      try {
        sessionStorage.removeItem(STATE_LINKS_MANUAL_SETUP_KEY);
      } catch (e) { }
    }

    function rebuildSeenKeysFromRecords(records) {
      const seen = new Set();
      for (const rec of records || []) {
        try {
          seen.add(recordKey(rec));
        } catch (e) { }
      }
      return seen;
    }

    function annotateRecordsForState(records, stateLabel, sourceUrl) {
      return (records || []).map((rec) => {
        const clone = Object.assign({}, rec || {});
        if (stateLabel && !clone.state) clone.state = stateLabel;
        if (sourceUrl) clone.source_url = sourceUrl;
        return clone;
      });
    }

    function getStateLinksRuntimePercent(runtime) {
      const states = Array.isArray(runtime?.cfg?.states) ? runtime.cfg.states : [];
      const totalStates = states.length || 1;
      const stateIndex = Math.max(0, Number(runtime?.stateIndex) || 0);
      let percent = (stateIndex / totalStates) * 100;

      const visitedTargets = Array.isArray(runtime?.visitedTargetUrls) ? runtime.visitedTargetUrls.length : 0;
      const pendingTargets = Array.isArray(runtime?.pendingTargets) ? runtime.pendingTargets.length : 0;

      if (visitedTargets || pendingTargets || runtime?.currentTargetUrl) {
        const totalTargetsForState = Math.max(1, visitedTargets + pendingTargets + 1);
        percent += (visitedTargets / totalTargetsForState) * (100 / totalStates);
      }

      if (Array.isArray(runtime?.innerLinks) && runtime.innerLinks.length) {
        percent +=
          ((Math.max(0, Number(runtime?.innerIndex) || 0)) / runtime.innerLinks.length) *
          (100 / totalStates);
      }

      return Math.max(0, Math.min(99, percent));
    }

    function getStateLinksCurrentTargetLabel(runtime) {
      if (!runtime) return "";
      if (runtime.currentTargetLabel) return runtime.currentTargetLabel;
      if (Array.isArray(runtime.pendingTargets) && runtime.pendingTargets[0]) {
        return runtime.pendingTargets[0].label || runtime.currentStateLabel || "";
      }
      if (Array.isArray(runtime.innerLinks) && runtime.innerLinks[runtime.innerIndex]) {
        return runtime.innerLinks[runtime.innerIndex].label || runtime.currentStateLabel || "";
      }
      return runtime.currentStateLabel || "";
    }

    function fetchedDocLikelyIncomplete(doc) {
      const body = doc && (doc.body || doc.documentElement);
      if (!body) return true;

      const text = normalize(getElementText(body, { forceTextContent: true, allowHiddenTextFallback: true }));
      const textLen = text.length;
      const scriptCount = doc.querySelectorAll ? doc.querySelectorAll("script").length : 0;

      // Use precise SPA app-shell selectors — avoid [id*='app']/[class*='app'] which
      // matches far too broadly (e.g. .apply-btn, .appointment, #app-banner on
      // server-rendered pages). Instead target known SPA root mount points.
      const appShell = docHasSpaMarkers(doc);

      let evidence = 0;
      if (PHONE_REGEX.test(text)) evidence += 2;
      if (ADDRESS_HINT_REGEX.test(text)) evidence += 2;
      if (hasCityStateSignal(text)) evidence += 2;
      if (doc.querySelector?.("a[href^='tel:'], address, .address, [class*='address']")) evidence += 3;
      if (doc.querySelector?.("main, [role='main'], article, section")) evidence += 1;
      // If there are ≥ 5 in-origin links, the page is probably server-rendered
      const linkCount = doc.querySelectorAll ? doc.querySelectorAll("a[href]").length : 0;
      if (linkCount >= 5) evidence += 3;

      if (textLen < 120 && (scriptCount >= 4 || appShell)) return true;
      if (textLen < 300 && evidence < 2 && (scriptCount >= 6 || appShell)) return true;
      return false;
    }

    // Returns true if the document contains a recognisable SPA root mount point.
    // Used as a stronger signal than fetchedDocLikelyIncomplete — it tolerates
    // pages that include large amounts of shared site navigation but whose actual
    // content area is a React/Vue/Angular container that renders client-side.
    function docHasSpaMarkers(doc) {
      if (!doc || typeof doc.querySelector !== "function") return false;
      return !!doc.querySelector(
        "#__next, #__nuxt, [data-reactroot], [ng-version], [data-v-app], " +
        "#app:empty, #root:empty, #react-root, #vue-app, " +
        // Nike-specific: the site uses a custom element with the "content-nav-bar"
        // pattern wrapping a mount-point.  These further-common SPA attribute
        // hints let us recognise client-rendered content regions without matching
        // every <div> with "app" in its class.
        "div[id^='Nike-']:empty, div[data-qa='store-list-container']:empty, " +
        "[data-testid='app-root'], [data-app-root], [data-react-app]"
      );
    }

    function scoreStateLinksCardCandidate(el, pattern) {
      if (!el) return -999;
      if (document === el.ownerDocument && !isVisible(el)) return -999;

      const txt = getElementText(el, { allowHiddenTextFallback: true }).trim();
      if (!txt || txt.length < 10) return -999;

      let score = Math.max(0, locationLikeScore(el)) * 5;
      if (parseManualRecordFromElement(el)) score += 18;
      else if (parseRecordFromElement(el)) score += 10;
      score += Math.min(8, txt.length / 120);

      if (pattern) {
        if (pattern.fingerprint) score += Math.max(0, scoreElementAgainstFingerprint(el, pattern.fingerprint));
        if (pattern.tag && (el.tagName || "").toLowerCase() === String(pattern.tag).toLowerCase()) score += 8;
        for (const cls of Array.from(pattern.classes || [])) {
          if (el.classList?.contains(cls)) score += 6;
        }
      }

      return score;
    }

    function deriveContainerFromRepeatedItems(items) {
      const rows = Array.isArray(items) ? items.filter(Boolean) : [];
      if (!rows.length) return null;
      const first = rows[0];
      const parent = first.parentElement;
      if (!parent) return null;
      const sameParent = rows.every((el) => el.parentElement === parent);
      if (!sameParent) return null;
      return {
        containerEl: parent,
        itemSelector: buildSharedItemSelector(first, parent) || first.tagName.toLowerCase()
      };
    }

    function inferStateLinksContainerFromDom(pattern) {
      const directRef = pattern && pattern.fingerprint
        ? resolveElementReference(pattern.fingerprint, document, {
            visibleOnly: true,
            selector: pattern.tag ? String(pattern.tag).toLowerCase() : "article, li, section, div, tr",
            minScore: 6,
            scoreFn: (el) => scoreStateLinksCardCandidate(el, pattern)
          })
        : null;

      if (directRef) {
        const best = findBestCardsContainerFromClick(directRef);
        if (best && best.containerEl) {
          const validation = validatePickedContainer(best.containerEl, best.itemSelector);
          if (validation.count >= 1) return best;
        }
      }

      let bestElement = null;
      let bestScore = -999;
      const selector = pattern && pattern.tag ? String(pattern.tag).toLowerCase() : "article, li, section, div, tr";
      let candidates = [];
      try {
        candidates = Array.from(document.querySelectorAll(selector));
      } catch (e) {
        candidates = Array.from(document.querySelectorAll("article, li, section, div, tr"));
      }

      for (const el of candidates.slice(0, 1200)) {
        const score = scoreStateLinksCardCandidate(el, pattern);
        if (score > bestScore) {
          bestScore = score;
          bestElement = el;
        }
      }

      if (bestElement) {
        const best = findBestCardsContainerFromClick(bestElement);
        if (best && best.containerEl) {
          const validation = validatePickedContainer(best.containerEl, best.itemSelector);
          if (validation.count >= 1) return best;
        }
      }

      const discovered = discoverRepeatingCards(document.body);
      if (discovered && discovered.length >= 2) {
        const derived = deriveContainerFromRepeatedItems(discovered);
        if (derived && derived.containerEl) {
          const validation = validatePickedContainer(derived.containerEl, derived.itemSelector);
          if (validation.count >= 1) return derived;
        }
      }

      return null;
    }

    async function waitForStateLinksLiveContainer(pattern, stateLabel) {
      const started = Date.now();
      let best = null;
      let tick = 0;
      while (Date.now() - started < 12000) {
        await checkPause();
        best = inferStateLinksContainerFromDom(pattern);
        if (best && best.containerEl) return best;

        const quickRecords = extractRecordsHeuristicFromDoc(document, stateLabel, new Set());
        if (quickRecords.length) return { heuristicOnly: true };

        const loading = findLikelyLoadingElement(document.body || document.documentElement);
        // Update the overlay so the user knows the scraper is still active —
        // without this the UI appears frozen for the full 12 seconds.
        tick += 1;
        const elapsed = Math.round((Date.now() - started) / 1000);
        updateStatusOverlay(
          null,
          `${stateLabel || "Page"} — waiting for content\u2026`,
          `${loading ? "Page loading" : "Detecting location cards"} (${elapsed}s)`
        );
        await sleep(loading ? 700 : 350);
      }
      return best;
    }

    function resetStateLinksTargetProgress(runtime) {
      runtime.domSteps = 0;
      runtime.domSeenPageSignatures = [];
      runtime.domSeenPageUrls = [];
      runtime.domContainerSelector = null;
      runtime.domItemSelector = null;
      runtime.domPagerSelector = null;
    }

    function makeStateLinksRuntime(cfg, allRecords, stateIndex, stage, extra) {
      const normalizedCfg = normalizeStateLinksConfig(cfg || {});
      const states = Array.isArray(normalizedCfg.states) ? normalizedCfg.states : [];
      const state = states[stateIndex] || {};
      const extras = extra || {};
      const currentStateUrl = extras.currentStateUrl || state.url || normalizedCfg.sampleStateUrl || "";
      return {
        cfg: makeStateLinksConfigSnapshot(normalizedCfg),
        records: Array.isArray(allRecords) ? allRecords : [],
        stateIndex: Math.max(0, Number(stateIndex) || 0),
        stage: stage || "statePage",
        currentStateUrl,
        currentStateLabel:
          extras.currentStateLabel || state.label || normalizedCfg.sampleStateLabel || "",
        innerLinks: Array.isArray(extras.innerLinks) ? extras.innerLinks : [],
        innerIndex: Math.max(0, Number(extras.innerIndex) || 0),
        currentTargetUrl:
          extras.currentTargetUrl || state.url || normalizedCfg.sampleStateUrl || "",
        currentTargetLabel:
          extras.currentTargetLabel || state.label || normalizedCfg.sampleStateLabel || "",
        currentTargetDepth: Math.max(0, Number(extras.currentTargetDepth) || 0),
        pendingTargets: dedupeStateLinksTargets(extras.pendingTargets || [], currentStateUrl || window.location.href),
        visitedTargetUrls: Array.from(
          new Set(
            (extras.visitedTargetUrls || [])
              .map((url) => normalizeUrl(url, currentStateUrl || window.location.href))
              .filter(Boolean)
          )
        ),
        fallbackReason: extras.fallbackReason || "",
        domSteps: Math.max(0, Number(extras.domSteps) || 0),
        domSeenPageSignatures: Array.isArray(extras.domSeenPageSignatures)
          ? extras.domSeenPageSignatures
          : [],
        domSeenPageUrls: Array.isArray(extras.domSeenPageUrls) ? extras.domSeenPageUrls : [],
        domContainerSelector: extras.domContainerSelector || null,
        domItemSelector: extras.domItemSelector || null,
        domPagerSelector: extras.domPagerSelector || null,
        updatedAt: Date.now()
      };
    }

    function saveStateLinksDomCheckpoint(runtime, payload) {
      if (!runtime || !payload) return;
      runtime.records = Array.isArray(payload.allRecords) ? payload.allRecords : runtime.records;
      runtime.domSteps = Math.max(0, Number(payload.steps) || 0);
      runtime.domSeenPageSignatures = Array.from(payload.seenPageSignatures || []);
      runtime.domSeenPageUrls = Array.from(payload.seenPageUrls || []);
      runtime.domContainerSelector = payload.containerSelector || runtime.domContainerSelector || null;
      runtime.domItemSelector = payload.itemSelector || runtime.domItemSelector || null;
      runtime.domPagerSelector = payload.pagerSelector || runtime.domPagerSelector || null;
      currentScrapeRecordsRef = runtime.records;
      saveStateLinksRuntime(runtime);
    }

    function pageHasUnparsedLocationSignals(doc, pageUrl) {
      const body = doc && (doc.body || doc.documentElement);
      if (!body) return false;

      let score = 0;
      const pageText = getElementText(body, { forceTextContent: true, allowHiddenTextFallback: true });
      if (ADDRESS_HINT_REGEX.test(pageText)) score += 2;
      if (hasCityStateSignal(pageText)) score += 3;

      try {
        const repeated = discoverRepeatingCards(body) || [];
        const parseableRepeated = repeated.slice(0, 8).filter((el) => {
          return !!parseManualRecordFromElement(el) || Math.max(0, locationLikeScore(el)) >= 3;
        }).length;
        if (parseableRepeated >= 2) score += 5;
      } catch (e) {}

      const linkCandidates = Array.from(body.querySelectorAll("a[href]")).slice(0, 250);
      let geoLinks = 0;
      for (const el of linkCandidates) {
        const href = normalizeUrl(el.getAttribute("href") || "", pageUrl);
        if (!href || isProbablySamePage(href, pageUrl)) continue;
        const rel = getUrlRelationship(pageUrl, href);
        if (!rel.sameOrigin || rel.isAncestorPath) continue;

        const text = stripTrailingDirectoryCount(getElementText(el, { allowHiddenTextFallback: true }));
        if (!text) continue;
        if (textLooksGeoLike(text) || hasCityStateSignal(text) || ADDRESS_HINT_REGEX.test(text)) {
          geoLinks += 1;
        }
      }
      if (geoLinks >= 2) score += 4;
      if (geoLinks >= 6) score += 2;

      return score >= 6;
    }

    function extractHcaFacilityDetailRecordsFromDoc(doc, pageUrl, stateLabel) {
      if (!isHcaFacilityDetailUrl(pageUrl, pageUrl)) return [];
      const body = doc && (doc.body || doc.documentElement);
      if (!body) return [];

      const nameCandidates = [];
      const addressCandidates = [];
      let scriptName = "";
      let scriptAddress = "";

      function pushName(value) {
        const cleaned = normalizeStoreName(cleanInlineWhitespace(value || ""));
        if (!cleaned || looksLikeJunkName(cleaned)) return;
        if (!nameCandidates.includes(cleaned)) nameCandidates.push(cleaned);
      }

      function pushAddress(value) {
        let cleaned = cleanInlineWhitespace(value || "");
        if (!cleaned) return;
        cleaned = cleaned
          .replace(/^location details[:\s]*/i, "")
          .replace(/^address[:\s]*/i, "")
          .replace(/\bphone:.*$/i, "")
          .replace(/\s*--\s*/g, ", ")
          .replace(/\s+,/g, ",")
          .trim();
        if (!cleaned) return;
        if (!hasAddressSignal(cleaned) && !hasCityStateSignal(cleaned)) return;
        if (!addressCandidates.includes(cleaned)) addressCandidates.push(cleaned);
      }

      [
        "h1 strong",
        "h1",
        ".banner__copy-location h1 strong",
        ".banner__copy-location h1",
        "input#search-form__facility"
      ].forEach((selector) => {
        try {
          const node = body.querySelector(selector);
          if (!node) return;
          const value = node.value || node.getAttribute?.("value") || getElementText(node, { allowHiddenTextFallback: true });
          pushName(value);
        } catch (e) {}
      });

      [
        ".save-jobs-inner .neu-text--caption",
        ".banner__copy-location .neu-text--caption",
        ".banner__copy-location-contact",
        ".location-details .neu-text--caption",
        "address",
        "[class*='address']"
      ].forEach((selector) => {
        try {
          const nodes = Array.from(body.querySelectorAll(selector));
          for (const node of nodes) {
            const text = getElementText(node, { allowHiddenTextFallback: true });
            if (!text) continue;
            const lines = text
              .split(/\n+/)
              .map((line) => cleanInlineWhitespace(line))
              .filter(Boolean);
            lines.forEach(pushAddress);
            pushAddress(text);
          }
        } catch (e) {}
      });

      try {
        const html = body.innerHTML || "";
        const match = html.match(/savefacility\('([^']+)'\s*,\s*'\/pages\/[^']*'/i);
        if (match && match[1]) {
          const parts = match[1].split(";");
          scriptName = cleanInlineWhitespace(parts[1] || "");
          scriptAddress = cleanInlineWhitespace((parts[2] || "").replace(/\s*--\s*/g, ", "));
        }
      } catch (e) {}

      if (scriptName) pushName(scriptName);
      if (scriptAddress) pushAddress(scriptAddress);

      const name = normalizeStoreName(nameCandidates[0] || scriptName || "");
      const address = cleanInlineWhitespace(addressCandidates[0] || scriptAddress || "");
      if (!name || !address || looksLikeJunkName(name)) return [];

      const split = splitNameAndAddress(name, address, `${name} ${address}`);
      const finalName = normalizeStoreName(split.name || name);
      const finalAddress = cleanInlineWhitespace(split.address || address);
      if (!finalName || !finalAddress) return [];
      if (!hasAddressSignal(finalAddress) && !hasCityStateSignal(finalAddress)) return [];

      return [{
        name: finalName,
        address: finalAddress,
        state: cleanInlineWhitespace(stateLabel || ""),
        source_url: cleanInlineWhitespace(pageUrl || ""),
        raw_text: cleanInlineWhitespace(`${finalName} ${finalAddress}`)
      }];
    }

    function extractStateLinksDetailRecordsFromDoc(doc, pageUrl, stateLabel) {
      // 1. HCA-specific extractor (hard-coded selectors for HCA sites).
      const hcaRecords = extractHcaFacilityDetailRecordsFromDoc(doc, pageUrl, stateLabel);
      if (hcaRecords.length) return hcaRecords;

      // 2. Generic fallback for non-HCA detail pages — mirrors what the DOM
      // scrape path does for single-location pages.
      const body = doc && (doc.body || doc.documentElement);
      if (!body) return [];

      // Try the full body as a single card (common on individual detail pages).
      const bodyRec = parseManualRecordFromElement(body);
      if (
        bodyRec &&
        (bodyRec.address || bodyRec.phone) &&
        (hasAddressSignal(bodyRec.address || "") || hasCityStateSignal(bodyRec.address || "") || bodyRec.phone)
      ) {
        const rec = Object.assign({}, bodyRec);
        if (stateLabel && !rec.state) rec.state = stateLabel;
        rec.source_url = pageUrl;
        return [rec];
      }

      // Try specific container selectors that commonly wrap a single location.
      const DETAIL_SELECTORS = [
        "main", "article", "[role='main']",
        ".location-detail", ".store-detail", ".office-detail",
        "[class*='location']", "[class*='store']", "[class*='office']"
      ];
      for (const sel of DETAIL_SELECTORS) {
        let nodes = [];
        try { nodes = Array.from(body.querySelectorAll(sel)); } catch (_) { continue; }
        for (const node of nodes) {
          const rec = parseManualRecordFromElement(node);
          if (
            rec && rec.name && (rec.address || rec.phone) &&
            (hasAddressSignal(rec.address || "") || hasCityStateSignal(rec.address || ""))
          ) {
            const out = Object.assign({}, rec);
            if (stateLabel && !out.state) out.state = stateLabel;
            out.source_url = pageUrl;
            return [out];
          }
        }
      }

      // Last resort: buildFallbackRecordFromElement on the body.
      const fallbackRec = buildFallbackRecordFromElement(body, pageUrl);
      if (
        fallbackRec && fallbackRec.address &&
        (hasAddressSignal(fallbackRec.address) || hasCityStateSignal(fallbackRec.address))
      ) {
        if (stateLabel && !fallbackRec.state) fallbackRec.state = stateLabel;
        return [fallbackRec];
      }

      return [];
    }

    function getStateLinksManualCurrentLevel(setup) {
      const levels = Array.isArray(setup?.levels) ? setup.levels : [];
      return Math.max(1, levels.length || 1);
    }

    function getStateLinksManualStageLabel(setup) {
      const step = String(setup?.step || "");
      const currentLevel = getStateLinksManualCurrentLevel(setup);
      const nextLevel = currentLevel + 1;
      if (step === "pickLevel1") {
        return "Level 1 link selection";
      }
      if (step === "pickDeeper") {
        return `Level ${nextLevel} link check`;
      }
      if (step === "pickLocationCard") {
        return `Level ${currentLevel} location card setup`;
      }
      if (step === "previewReady") {
        return `Level ${currentLevel} preview ready`;
      }
      if (step === "scraping") {
        return "Scraping started";
      }
      return "Setup in progress";
    }

    function stateLinksManualRelativeSelector(card, target) {
      if (!card || !target) return "";
      if (card === target) return ":scope";
      if (!card.contains(target)) return "";

      const parts = [];
      let current = target;
      let guard = 0;
      while (current && current !== card && guard < 6) {
        let part = (current.tagName || "").toLowerCase();
        if (!part) break;
        const classes = getClassTokens(current).slice(0, 2);
        if (classes.length) {
          part += "." + classes.join(".");
        } else if (current.parentElement) {
          const siblings = Array.from(current.parentElement.children || []).filter((node) => node.tagName === current.tagName);
          const index = siblings.indexOf(current);
          if (index >= 0) {
            part += `:nth-of-type(${index + 1})`;
          }
        }
        parts.unshift(part);
        current = current.parentElement;
        guard += 1;
      }
      return parts.join(" > ") || ":scope";
    }

    function stateLinksManualResolveFieldElement(card, field) {
      if (!card || !field || !field.selector) return null;
      if (field.selector === ":scope") return card;
      try {
        return card.querySelector(field.selector);
      } catch (e) {
        return null;
      }
    }

    function stateLinksManualExtractFieldValue(card, field) {
      const el = stateLinksManualResolveFieldElement(card, field);
      if (!el) return "";
      return cleanInlineWhitespace(getElementText(el, { allowHiddenTextFallback: true }) || "");
    }

    function stateLinksManualSuggestFieldName(target, index, existingFields) {
      const existing = new Set(
        (existingFields || [])
          .map((field) => cleanInlineWhitespace(field?.name || "").toLowerCase())
          .filter(Boolean)
      );
      const cls = getClassTokens(target);
      let base = "";
      if (cls.length) {
        base = cls[0].replace(/[^a-zA-Z0-9]+/g, "_").toLowerCase();
      }
      if (!base) {
        const tag = (target?.tagName || "field").toLowerCase();
        base = tag === "a" ? "link" : tag;
      }
      if (!base) {
        base = "field";
      }
      let candidate = base;
      let suffix = 2;
      while (existing.has(candidate.toLowerCase())) {
        candidate = `${base}_${suffix}`;
        suffix += 1;
      }
      return candidate || `field_${index}`;
    }

    function stateLinksManualCollectPreviewSource(setup, clickedElement) {
      let containerEl = null;
      let itemSelector = null;

      if (clickedElement) {
        const guessed = findBestCardsContainerFromClick(clickedElement);
        if (guessed && guessed.containerEl) {
          containerEl = guessed.containerEl;
          itemSelector = guessed.itemSelector || null;
        } else if (clickedElement.parentElement) {
          containerEl = clickedElement.parentElement;
        }
      }

      if (!containerEl && setup?.preview?.containerFingerprint) {
        containerEl = resolveElementReference(setup.preview.containerFingerprint, document, {
          visibleOnly: true,
          selector: "article, li, section, div, tr",
          minScore: 4
        });
        itemSelector = setup?.preview?.itemSelector || null;
      }

      if (!containerEl && setup?.cardPattern) {
        const inferred = inferStateLinksContainerFromDom(setup.cardPattern);
        if (inferred && inferred.containerEl) {
          containerEl = inferred.containerEl;
          itemSelector = inferred.itemSelector || itemSelector;
        }
      }

      let cards = [];
      if (containerEl) {
        const validation = validatePickedContainer(containerEl, itemSelector);
        cards = Array.isArray(validation?.items) ? validation.items.slice() : [];
      }
      if (!cards.length && clickedElement) {
        cards = [clickedElement];
      }

      return {
        containerEl,
        itemSelector,
        cards
      };
    }

    function stateLinksManualBuildPreviewRows(cards, extraFields) {
      const fields = Array.isArray(extraFields) ? extraFields : [];
      return (cards || []).slice(0, 100).map((card) => {
        const rec =
          parseManualRecordFromElement(card) ||
          buildFallbackRecordFromElement(card, window.location.href) ||
          {};
        const row = {
          name: cleanInlineWhitespace(rec.name || ""),
          address: cleanInlineWhitespace(rec.address || "")
        };
        fields.forEach((field) => {
          if (!field || !field.name) return;
          row[field.name] = stateLinksManualExtractFieldValue(card, field);
        });
        return row;
      });
    }

    function stateLinksManualBuildPreviewPayload(setup, options) {
      const opts = options || {};
      const source = stateLinksManualCollectPreviewSource(setup, opts.clickedElement || null);
      const existingExtraFields = Array.isArray(opts.extraFields)
        ? opts.extraFields
        : (Array.isArray(setup?.preview?.extraFields) ? setup.preview.extraFields : []);
      const sanitizedExtraFields = existingExtraFields
        .filter((field) => field && typeof field.selector === "string" && field.selector && typeof field.name === "string" && field.name)
        .map((field, index) => ({
          id: field.id || `field_${index + 1}`,
          name: cleanInlineWhitespace(field.name || `field_${index + 1}`) || `field_${index + 1}`,
          selector: String(field.selector || ""),
          type: field.type || "text",
          builtin: false
        }));
      const sampleRows = stateLinksManualBuildPreviewRows(source.cards, sanitizedExtraFields);
      const previewFields = [
        { id: "name", name: "name", selector: "", type: "text", builtin: true },
        { id: "address", name: "address", selector: "", type: "text", builtin: true }
      ].concat(sanitizedExtraFields);
      return {
        containerFingerprint: source.containerEl ? getElementFingerprint(source.containerEl) : null,
        containerSelector: source.containerEl ? buildCssSelector(source.containerEl) : "",
        itemSelector: source.itemSelector || null,
        cardsFound: Math.max(0, Number(source.cards.length) || 0),
        fields: previewFields,
        extraFields: sanitizedExtraFields,
        sampleRows: sampleRows
      };
    }

    function stateLinksManualPublishSetupUi(setup, options) {
      if (!shouldUseSidebarHostedSessionUi() || !setup || setup.mode !== "manual") {
        return Promise.resolve();
      }
      const opts = options || {};
      const preview = setup.preview && typeof setup.preview === "object" ? setup.preview : {};
      const linksIdentified = Array.isArray(setup.states) ? setup.states.length : 0;
      const cardsFound = Math.max(0, Number(preview.cardsFound) || 0);
      const levels = Array.isArray(setup.levels) ? setup.levels : [];
      const currentLevel = Math.max(1, levels.length || 1);
      const nextLevel = currentLevel + 1;
      const runStep = Math.max(3, levels.length + 2);
      let flowStep = 1;
      if (setup.step === "pickDeeper" || setup.step === "pickLocationCard") {
        flowStep = Math.max(2, levels.length + 1);
      } else if (setup.step === "previewReady" || setup.step === "scraping") {
        flowStep = runStep;
      }
      const stageLabel = getStateLinksManualStageLabel(setup);
      let mainLine = "Manual setup in progress.";
      if (setup.step === "pickLevel1") {
        mainLine = "Select one level 1 state/region link.";
      } else if (setup.step === "pickDeeper") {
        mainLine = "Choose whether another directory level exists.";
      } else if (setup.step === "pickLocationCard") {
        mainLine = "Select one sample location card.";
      } else if (setup.step === "previewReady") {
        mainLine = "Preview is ready. Add fields or click Done to continue.";
      } else if (setup.step === "scraping") {
        mainLine = "Manual setup complete. Starting scrape...";
      }

      const statusPatch = {
        badge: String(opts.badge || (setup.step === "scraping" ? "Starting" : "Setup")),
        progressPct: Number.isFinite(Number(opts.progressPct)) ? Number(opts.progressPct) : 0,
        mainLine: mainLine,
        subLine: stageLabel,
        liveDetail: "",
        isPaused: false,
        linksIdentified: linksIdentified,
        locationsCollected: Array.isArray(currentScrapeRecordsRef) ? currentScrapeRecordsRef.length : 0
      };

      return publishSidebarSessionPatch({
        status: statusPatch,
        controls: {
          canPause: false,
          canCancel: true,
          canDownload: false,
          hasRows: false
        },
        manualSetup: {
          phase: String(setup.step || ""),
          stageLabel: stageLabel,
          linksIdentified: linksIdentified,
          cardsFound: cardsFound,
          currentLevel: currentLevel,
          nextLevel: nextLevel,
          flowStep: flowStep,
          runStep: runStep,
          fields: Array.isArray(preview.fields) ? preview.fields : [],
          sampleRows: Array.isArray(preview.sampleRows) ? preview.sampleRows.slice(0, 100) : []
        }
      });
    }

    function stateLinksManualNavigateWithFallback(href, reason) {
      const normalizedHref = normalizeUrl(href, window.location.href);
      if (!normalizedHref) return;
      const currentUrl = normalizeUrl(window.location.href, window.location.href) || window.location.href;
      markExpectedNavigation({
        mode: "stateLinksManualSetup",
        url: normalizedHref,
        reason: reason || "state_links_manual_navigation"
      });
      // Fire the primary navigation immediately rather than only in a setTimeout.
      // The setTimeout was the sole caller before, which meant a 180ms race window
      // where a hash change or scroll could update window.location.href enough to
      // pass the urlLooselyMatches guard a second time, firing two assign() calls.
      let primaryFired = false;
      try {
        window.location.assign(normalizedHref);
        primaryFired = true;
      } catch (_) {
        // assign() can throw in sandboxed iframes; fall through to the timeout.
      }
      // Only set the timeout fallback when the primary failed outright.
      if (!primaryFired) {
        setTimeout(() => {
          const now = normalizeUrl(window.location.href, window.location.href) || window.location.href;
          if (!urlLooselyMatches(now, currentUrl)) return;
          if (urlLooselyMatches(normalizedHref, now)) return;
          try {
            window.location.assign(normalizedHref);
          } catch (_) {
            // ignore fallback navigation errors
          }
        }, 180);
      }
    }

    function buildStateLinksManualScrapeConfig(setup, cardPattern) {
      const levels = Array.isArray(setup?.levels) ? setup.levels : [];
      const levelOne = levels[0] || {};
      const states = Array.isArray(setup?.states) ? setup.states : [];
      const innerPatternsByDepth = levels
        .slice(1)
        .map((entry) => entry?.linkPattern || null)
        .filter(Boolean);
      const maxDirectoryDepth = Math.max(0, levels.length - 1);

      return normalizeStateLinksConfig({
        states,
        sampleStateUrl:
          levelOne.sampleUrl ||
          (states[0] && states[0].url) ||
          "",
        sampleStateLabel:
          levelOne.sampleLabel ||
          (states[0] && states[0].label) ||
          "",
        step: "scraping",
        hasInnerLinks: true,
        innerPattern: innerPatternsByDepth[0] || null,
        innerPatternsByDepth,
        sampleInnerUrl: (levels[1] && levels[1].sampleUrl) || "",
        sampleInnerLabel: (levels[1] && levels[1].sampleLabel) || "",
        cardPattern: cardPattern || setup?.cardPattern || null,
        maxDirectoryDepth
      });
    }

    function promptStateLinksManualPickLocationCard(setup) {
      const currentSetup = setup && setup.mode === "manual"
        ? setup
        : loadStateLinksManualSetup();
      if (!currentSetup || currentSetup.mode !== "manual") {
        return;
      }

      const nextSetup = {
        ...(currentSetup || {}),
        step: "pickLocationCard",
        currentUrl: normalizeUrl(window.location.href, window.location.href) || window.location.href
      };
      saveStateLinksManualSetup(nextSetup);
      stateLinksManualPublishSetupUi(nextSetup, { badge: "Setup" }).catch(() => {});

      startSinglePick(
        "Manual state-links setup:\nClick ONE sample location card on this page.",
        async ({ element }) => {
          const latestSetup = loadStateLinksManualSetup() || nextSetup;
          const cardPattern = buildCardPattern(element);
          const preview = stateLinksManualBuildPreviewPayload(latestSetup, {
            clickedElement: element,
            extraFields: []
          });

          if (!preview.cardsFound) {
            alertOnce("Could not detect location cards from that selection. Please try another card.", { tone: "warning" });
            return promptStateLinksManualPickLocationCard(latestSetup);
          }

          const previewReadySetup = {
            ...(latestSetup || {}),
            mode: "manual",
            cardPattern: cardPattern || latestSetup?.cardPattern || null,
            step: "previewReady",
            currentUrl: normalizeUrl(window.location.href, window.location.href) || window.location.href,
            preview: preview
          };
          saveStateLinksManualSetup(previewReadySetup);
          await stateLinksManualPublishSetupUi(previewReadySetup, { badge: "Ready" }).catch(() => {});
          alertOnce("Preview ready. Review rows in the sidebar, then click Done to continue.");
        },
        { allowPageClick: false }
      );
    }

    function promptStateLinksManualPickNextLevel(setup, nextLevel) {
      const latestSetup = setup && setup.mode === "manual" ? setup : loadStateLinksManualSetup();
      if (!latestSetup || latestSetup.mode !== "manual") {
        return;
      }
      const pendingSetup = {
        ...(latestSetup || {}),
        step: "pickDeeper",
        currentUrl: normalizeUrl(window.location.href, window.location.href) || window.location.href
      };
      saveStateLinksManualSetup(pendingSetup);
      stateLinksManualPublishSetupUi(pendingSetup, { badge: "Setup" }).catch(() => {});

      startSinglePick(
        `Manual state-links setup:\nClick ONE level ${nextLevel} directory link.`,
        async ({ element }) => {
          const raw = getElementUrl(element);
          const href = normalizeUrl(raw, window.location.href);

          if (!href) {
            alertOnce(
              `That element does not look like a level ${nextLevel} link. Please click a real directory link.`,
              { tone: "warning" }
            );
            return promptStateLinksManualPickNextLevel(pendingSetup, nextLevel);
          }

          const label =
            cleanInlineWhitespace(
              element.innerText ||
              element.textContent ||
              element.getAttribute?.("aria-label") ||
              element.getAttribute?.("title") ||
              ""
            ) || href;

          const linkPattern = buildLinkPattern(element);
          const levels = Array.isArray(pendingSetup.levels) ? pendingSetup.levels.slice() : [];
          levels.push({
            level: nextLevel,
            sampleUrl: href,
            sampleLabel: label,
            linkPattern
          });

          const nextSetup = {
            ...(pendingSetup || {}),
            mode: "manual",
            levels,
            step: "pickDeeper",
            currentUrl: href
          };
          saveStateLinksManualSetup(nextSetup);
          stateLinksManualPublishSetupUi(nextSetup, { badge: "Setup" }).catch(() => {});
          stateLinksManualNavigateWithFallback(href, `state_links_manual_level_${nextLevel}`);
        },
        { allowPageClick: true }
      );
    }

    async function continueStateLinksManualSetup(setup) {
      if (!setup || setup.mode !== "manual") return false;

      const levels = Array.isArray(setup.levels) ? setup.levels : [];
      const currentLevel = Math.max(1, levels.length || 1);
      const nextLevel = currentLevel + 1;

      if (setup.step === "pickLevel1") {
        startStateLinksManualSetupWizard();
        return true;
      }

      if (setup.step === "pickLocationCard") {
        promptStateLinksManualPickLocationCard(setup);
        return true;
      }

      if (setup.step === "previewReady") {
        stateLinksManualPublishSetupUi(setup, { badge: "Ready" }).catch(() => {});
        return true;
      }

      if (setup.step !== "pickDeeper") return false;

      stateLinksManualPublishSetupUi(setup, { badge: "Setup" }).catch(() => {});
      startSidebarSessionControlLoop();
      return true;
    }

    async function stateLinksManualAddFieldFromSidebar() {
      const setup = loadStateLinksManualSetup();
      if (!setup || setup.mode !== "manual" || setup.step !== "previewReady") {
        throw new Error("Preview is not ready. Select a location card first.");
      }

      startSinglePick(
        "Manual state-links setup:\nClick one detail field inside a sample location card.",
        async ({ element }) => {
          const latestSetup = loadStateLinksManualSetup() || setup;
          if (!latestSetup || latestSetup.mode !== "manual" || latestSetup.step !== "previewReady") {
            return;
          }
          const source = stateLinksManualCollectPreviewSource(latestSetup, null);
          const cards = Array.isArray(source.cards) ? source.cards : [];
          const hostCard = cards.find((card) => card && card.contains(element)) || cards[0] || null;
          if (!hostCard) {
            alertOnce("Could not map that field to a detected location card. Try again.", { tone: "warning" });
            return;
          }
          const selector = stateLinksManualRelativeSelector(hostCard, element);
          if (!selector) {
            alertOnce("Could not map that field. Please select a different field.", { tone: "warning" });
            return;
          }
          const currentExtraFields = Array.isArray(latestSetup?.preview?.extraFields)
            ? latestSetup.preview.extraFields.slice()
            : [];
          if (currentExtraFields.some((field) => field && field.selector === selector)) {
            alertOnce("That field is already added.", { tone: "warning" });
            return;
          }
          const nextIndex = currentExtraFields.length + 1;
          const nextField = {
            id: `field_${nextIndex}`,
            name: stateLinksManualSuggestFieldName(element, nextIndex, currentExtraFields),
            selector: selector,
            type: "text",
            builtin: false
          };
          const nextExtraFields = currentExtraFields.concat(nextField);
          const preview = stateLinksManualBuildPreviewPayload(latestSetup, { extraFields: nextExtraFields });
          const nextSetup = {
            ...(latestSetup || {}),
            step: "previewReady",
            preview: preview
          };
          saveStateLinksManualSetup(nextSetup);
          await stateLinksManualPublishSetupUi(nextSetup, { badge: "Ready" }).catch(() => {});
        },
        { allowPageClick: false }
      );
    }

    async function stateLinksManualResetPreviewFromSidebar() {
      const setup = loadStateLinksManualSetup();
      if (!setup || setup.mode !== "manual" || setup.step !== "previewReady") {
        throw new Error("Preview is not ready. Select a location card first.");
      }
      const nextSetup = {
        ...(setup || {}),
        step: "pickLocationCard",
        cardPattern: null,
        preview: null,
        currentUrl: normalizeUrl(window.location.href, window.location.href) || window.location.href
      };
      saveStateLinksManualSetup(nextSetup);
      promptStateLinksManualPickLocationCard(nextSetup);
    }

    async function stateLinksManualPickNextLevelFromSidebar() {
      const setup = loadStateLinksManualSetup();
      if (!setup || setup.mode !== "manual" || setup.step !== "pickDeeper") {
        throw new Error("Level decision is not ready. Select a level 1 link first.");
      }
      const nextLevel = getStateLinksManualCurrentLevel(setup) + 1;
      promptStateLinksManualPickNextLevel(setup, nextLevel);
    }

    async function stateLinksManualLocationVisibleFromSidebar() {
      const setup = loadStateLinksManualSetup();
      if (!setup || setup.mode !== "manual") {
        throw new Error("Manual setup is not active. Restart the state-links wizard.");
      }
      const acceptedSteps = new Set(["pickDeeper", "pickLevel1", "pickLocationCard"]);
      if (!acceptedSteps.has(setup.step)) {
        throw new Error("Pick a state/region link first, then confirm whether locations are visible.");
      }
      const nextSetup = {
        ...(setup || {}),
        step: "pickLocationCard",
        currentUrl: normalizeUrl(window.location.href, window.location.href) || window.location.href
      };
      saveStateLinksManualSetup(nextSetup);
      promptStateLinksManualPickLocationCard(nextSetup);
    }

    async function stateLinksManualDonePreviewFromSidebar() {
      const setup = loadStateLinksManualSetup();
      if (!setup || setup.mode !== "manual" || setup.step !== "previewReady") {
        throw new Error("Preview is not ready. Select a location card first.");
      }
      if (!setup.cardPattern) {
        throw new Error("Location card pattern is missing. Please reset and select a location card again.");
      }

      const scrapingSetup = {
        ...(setup || {}),
        step: "scraping"
      };
      saveStateLinksManualSetup(scrapingSetup);
      await stateLinksManualPublishSetupUi(scrapingSetup, { badge: "Starting" }).catch(() => {});
      const cfg = buildStateLinksManualScrapeConfig(scrapingSetup, scrapingSetup.cardPattern);
      saveStateLinksConfig(cfg);
      clearStateLinksManualSetup();
      beginStateLinksScrape(cfg);
    }

    function startStateLinksManualSetupWizard() {
      clearStateLinksManualSetup();

      const initialSetup = {
        mode: "manual",
        rootUrl: normalizeUrl(window.location.href, window.location.href) || window.location.href,
        states: [],
        levels: [],
        cardPattern: null,
        preview: null,
        step: "pickLevel1",
        createdAt: Date.now()
      };
      saveStateLinksManualSetup(initialSetup);
      stateLinksManualPublishSetupUi(initialSetup, { badge: "Setup" }).catch(() => {});

      startSinglePick(
        "Manual state-links setup:\nClick ONE level 1 state/region link.",
        async ({ element }) => {
          const raw = getElementUrl(element);
          const href = normalizeUrl(raw, window.location.href);

          if (!href) {
            alertOnce(
              "That element doesn't look like a level 1 navigational link. Please pick a real state/region link.",
              { tone: "warning" }
            );
            return startStateLinksManualSetupWizard();
          }

          const states = collectStateLinksFromPage(element);
          if (!states.length) {
            alertOnce(
              "I couldn't find sibling level 1 links from that example. Please pick another level 1 link.",
              { tone: "warning" }
            );
            return startStateLinksManualSetupWizard();
          }

          // Let the user verify the detected links before we navigate away.
          // Publish the pickDeeper setup state to the sidebar BEFORE showing the
          // confirm dialog — this way, when the user clicks Continue and the prompt
          // clears, the sidebar already has phase="pickDeeper" and never flashes
          // back to Step 1 (which happened when phase was still "pickLevel1").
          const preConfirmSetup = {
            mode: "manual",
            rootUrl: normalizeUrl(window.location.href, window.location.href) || window.location.href,
            states,
            levels: [
              {
                level: 1,
                sampleUrl: href,
                sampleLabel: cleanInlineWhitespace(
                  element.innerText ||
                  element.textContent ||
                  element.getAttribute?.("aria-label") ||
                  element.getAttribute?.("title") ||
                  ""
                ) || href,
                linkPattern: buildLinkPattern(element)
              }
            ],
            cardPattern: null,
            preview: null,
            step: "pickDeeper",
            currentUrl: href,
            createdAt: Date.now()
          };
          saveStateLinksManualSetup(preConfirmSetup);
          stateLinksManualPublishSetupUi(preConfirmSetup, { badge: "Setup" }).catch(() => {});

          const confirmed = await confirmCollectedStateLinks(states).catch(() => false);
          if (!confirmed) {
            // User wants to pick a different link — reset back to pickLevel1.
            alertOnce(
              "No problem — please click a different level 1 link and we will re-detect.",
              { tone: "info" }
            );
            return startStateLinksManualSetupWizard();
          }

          // Setup is already saved; navigate to the level-1 URL.
          stateLinksManualNavigateWithFallback(href, "state_links_manual_level_1");
        },
        { allowPageClick: true }
      );
    }

    function makeRunReport() {
      return {
        startedAt: new Date().toISOString(),
        statesVisited: 0,
        statesWithRecords: 0,
        statesWithInnerLinks: 0,
        innerPagesVisited: 0,
        fetchFallbacks: [],
        zeroRecordStates: [],
        totalRecords: 0
      };
    }

    async function processStateByFetch(st, cfg, seenKeys, allRecords, progress) {
      const normalizedCfg = normalizeStateLinksConfig(cfg || {});
      const stateRunContext = progress?.stateRunContext || {
        stateName: cleanStateLabel(st?.name || st?.label || st?.url || ""),
        expectedCount: Number.isFinite(st?.expectedCount) ? Number(st.expectedCount) : null,
        collected: []
      };
      const queue = [];
      const knownTargetUrls = new Set();
      const visitedTargetUrls = new Set();

      pushStateLinksTarget(
        queue,
        knownTargetUrls,
        { url: st.url, label: st.label || st.url, depth: 0, parentUrl: "" },
        st.url
      );

      let totalAdded = 0;
      let innerLinksCount = 0;
      let innerPagesVisited = 0;

      while (queue.length && visitedTargetUrls.size < STATE_LINKS_MAX_TARGETS_PER_STATE) {
        await checkPauseAndCancel();

        const target = queue.shift();
        if (!target || !target.url || visitedTargetUrls.has(target.url)) continue;

        const stateBasePercent =
          (progress.stateIndex / Math.max(progress.totalStates, 1)) * 100;
        const stateWorkTotal = Math.max(1, visitedTargetUrls.size + queue.length + 1);
        const stateWorkPercent =
          (visitedTargetUrls.size / stateWorkTotal) * (100 / Math.max(progress.totalStates, 1));

        updateStatusOverlay(
          Math.min(99, stateBasePercent + stateWorkPercent),
          `State ${progress.stateIndex + 1}/${progress.totalStates}: ${st.label}`,
          `${target.label || target.url} | Level ${target.depth + 1} | Pending ${queue.length} | Locations so far: ${getSyncedStatusCount(allRecords, seenKeys.size)}`
        );

        let startDoc = null;
        try {
          startDoc = await fetchHtmlDocument(target.url);
        } catch (e) {
          startDoc = null;
        }

        if (!startDoc || fetchedDocLikelyIncomplete(startDoc)) {
          // When the root state page (depth 0) returns a JS app-shell, flag it so
          // the caller can warn the user. Nested pages that are incomplete are
          // almost certainly dead or redirect links; we skip those silently.
          if (startDoc && fetchedDocLikelyIncomplete(startDoc) && target.depth === 0) {
            visitedTargetUrls.add(target.url);
            return {
              useDomFallback: true,
              reason: "js_rendered_page",
              added: totalAdded,
              innerLinksCount,
              innerPagesVisited
            };
          }
          visitedTargetUrls.add(target.url);
          continue;
        }

        let startDiscovery = collectNestedStateLinkTargetsFromDoc(
          startDoc,
          target.url,
          st.label,
          target,
          normalizedCfg
        );
        const startDetailFallbackRecords = annotateRecordsForState(
          extractStateLinksDetailRecordsFromDoc(startDoc, target.url, stateRunContext.stateName || st.label),
          stateRunContext.stateName || st.label,
          target.url
        );
        if (startDetailFallbackRecords.length) {
          startDiscovery = {
            ...startDiscovery,
            directRecords: (startDiscovery.directRecords || []).concat(startDetailFallbackRecords)
          };
        }

        // Output-based SPA detection.  Nike (and similar React/Next.js sites)
        // return large HTML containing only global site navigation — no actual
        // store directory.  The byte-count based fetchedDocLikelyIncomplete
        // check above cannot detect this because textLen >> 300 from the nav.
        // Instead, we check the FETCH OUTPUT: if we extracted zero child directory
        // links AND zero location records AND the page has SPA root markers,
        // the real content is client-rendered and we must switch to DOM mode.
        const fetchProducedNoOutput =
          (!startDiscovery.childTargets || startDiscovery.childTargets.length === 0) &&
          (!startDiscovery.directRecords || startDiscovery.directRecords.length === 0);
        if (fetchProducedNoOutput && target.depth === 0 && docHasSpaMarkers(startDoc)) {
          visitedTargetUrls.add(target.url);
          log(`state-links: no directory output from ${target.url} despite SPA markers — switching to DOM mode`);
          return {
            useDomFallback: true,
            reason: "js_rendered_no_output",
            added: totalAdded,
            innerLinksCount,
            innerPagesVisited
          };
        }

        if (
          !startDiscovery.childTargets.length &&
          !startDiscovery.directRecords.length &&
          pageHasUnparsedLocationSignals(startDoc, target.url) &&
          !isHcaFacilityDetailUrl(target.url, target.url)
        ) {
          visitedTargetUrls.add(target.url);
          continue;
        }

        const shouldFetchPagination =
          startDiscovery.childTargets.length > 0 || startDiscovery.directRecords.length >= 2;

        const pageDocs = shouldFetchPagination
          ? await collectPaginatedDocumentsByFetching({
              startDoc,
              startUrl: target.url,
              maxPages: target.depth === 0 ? 35 : 25
            })
          : [{ page: 1, url: target.url, doc: startDoc }];

        innerPagesVisited += pageDocs.length;

        for (const page of pageDocs) {
          await checkPauseAndCancel();

          const pageTarget = {
            url: page.url,
            label: target.label || page.url,
            depth: target.depth,
            parentUrl: target.parentUrl || ""
          };

          const discovery =
            page.url === target.url && pageDocs.length === 1
              ? startDiscovery
              : collectNestedStateLinkTargetsFromDoc(page.doc, page.url, stateRunContext.stateName || st.label, pageTarget, normalizedCfg);

          let recs = annotateRecordsForState(
            extractRecordsHeuristicFromDoc(page.doc, stateRunContext.stateName || st.label, seenKeys),
            stateRunContext.stateName || st.label,
            page.url
          );
          if (!recs.length && discovery.directRecords.length) {
            const directRecords = annotateRecordsForState(
              discovery.directRecords,
              stateRunContext.stateName || st.label,
              page.url
            );
            recs = [];
            for (const rec of directRecords) {
              const key = recordKey(rec);
              if (seenKeys.has(key)) continue;
              seenKeys.add(key);
              recs.push(rec);
            }
          }
          if (!recs.length) {
            const detailRecords = annotateRecordsForState(
              extractStateLinksDetailRecordsFromDoc(page.doc, page.url, stateRunContext.stateName || st.label),
              stateRunContext.stateName || st.label,
              page.url
            );
            if (detailRecords.length) {
              recs = [];
              for (const rec of detailRecords) {
                const key = recordKey(rec);
                if (seenKeys.has(key)) continue;
                seenKeys.add(key);
                recs.push(rec);
              }
            }
          }

          if (recs.length) {
            for (const rec of recs) {
              rec.state = rec.state || stateRunContext.stateName || "";
              rec.source_url = rec.source_url || page.url;
              stateRunContext.collected.push(rec);
            }
            allRecords.push(...recs);
            totalAdded += recs.length;
            currentScrapeRecordsRef = allRecords;
          }

          for (const childTarget of discovery.childTargets) {
            if (knownTargetUrls.size >= STATE_LINKS_MAX_TARGETS_PER_STATE) break;
            if (pushStateLinksTarget(queue, knownTargetUrls, childTarget, page.url)) {
              innerLinksCount += 1;
            }
          }

          const cleanedStateRecords = cleanAndDedupeRecords(stateRunContext.collected);
          if (
            stateRunContext.expectedCount &&
            cleanedStateRecords.length >= stateRunContext.expectedCount
          ) {
            return {
              doneForState: true,
              useDomFallback: false,
              records: cleanedStateRecords.slice(0, stateRunContext.expectedCount),
              added: totalAdded,
              innerLinksCount,
              innerPagesVisited
            };
          }

          const innerLinksFound = discovery.childTargets.length > 0;
          const cardsFound = discovery.directRecords.length > 0 || recs.length > 0;
          // Keep automatic state-links scrape fetch-only; do not switch to live-DOM fallback.
          void innerLinksFound;
          void cardsFound;
        }

        visitedTargetUrls.add(target.url);
      }

      return {
        useDomFallback: false,
        added: totalAdded,
        innerLinksCount,
        innerPagesVisited
      };
    }

    async function advanceStateLinksRuntimeRecursive(runtime) {
      const states = Array.isArray(runtime?.cfg?.states) ? runtime.cfg.states : [];
      currentScrapeRecordsRef = Array.isArray(runtime?.records) ? runtime.records : [];
      ensureStateLinksRuntimeCollections(runtime);

      const currentUrl = normalizeUrl(runtime.currentTargetUrl || "", runtime.currentStateUrl || window.location.href);
      if (currentUrl && !runtime.visitedTargetUrls.includes(currentUrl)) {
        runtime.visitedTargetUrls.push(currentUrl);
      }

      runtime.pendingTargets = dedupeStateLinksTargets(
        (runtime.pendingTargets || []).filter((target) => {
          const normalizedTarget = normalizeStateLinksTarget(target, runtime.currentStateUrl || window.location.href);
          return normalizedTarget && !runtime.visitedTargetUrls.includes(normalizedTarget.url);
        }),
        runtime.currentStateUrl || window.location.href
      );

      if (runtime.pendingTargets.length) {
        const nextTarget = runtime.pendingTargets.shift();
        runtime.stage = "recursivePage";
        runtime.currentTargetUrl = nextTarget.url;
        runtime.currentTargetLabel = nextTarget.label || runtime.currentStateLabel || "";
        runtime.currentTargetDepth = Math.max(0, Number(nextTarget.depth) || 0);
        resetStateLinksTargetProgress(runtime);
        saveStateLinksRuntime(runtime);

        updateStatusOverlay(
          Math.min(99, getStateLinksRuntimePercent(runtime)),
          `Opening ${runtime.currentStateLabel}`,
          `Next page: ${runtime.currentTargetLabel || runtime.currentTargetUrl} | Pending ${runtime.pendingTargets.length}`
        );

        await checkPause();
        await sleep(250);
        markExpectedNavigation({ mode: "stateLinks", url: runtime.currentTargetUrl, reason: "state_links_recursive_target" });
        window.location.assign(runtime.currentTargetUrl);
        return true;
      }

      const nextStateIndex = (Number(runtime.stateIndex) || 0) + 1;
      if (nextStateIndex < states.length) {
        const nextState = states[nextStateIndex] || {};
        runtime.stateIndex = nextStateIndex;
        runtime.stage = "recursivePage";
        runtime.currentStateUrl = nextState.url || "";
        runtime.currentStateLabel = nextState.label || "";
        runtime.currentTargetUrl = nextState.url || "";
        runtime.currentTargetLabel = nextState.label || "";
        runtime.currentTargetDepth = 0;
        runtime.pendingTargets = [];
        runtime.visitedTargetUrls = [];
        resetStateLinksTargetProgress(runtime);
        saveStateLinksRuntime(runtime);

        updateStatusOverlay(
          Math.min(99, getStateLinksRuntimePercent(runtime)),
          `Opening state ${nextStateIndex + 1} of ${states.length}`,
          `${runtime.currentStateLabel} | Locations so far: ${getSyncedStatusCount(runtime.records || [], (runtime.records || []).length)}`
        );

        await checkPause();
        await sleep(250);
        markExpectedNavigation({ mode: "stateLinks", url: runtime.currentStateUrl, reason: "state_links_next_state" });
        window.location.assign(runtime.currentStateUrl);
        return true;
      }

      clearStateLinksArtifacts();
      await finishExtraction(runtime.records || []);
      return false;
    }

    async function continueStateLinksRuntimeRecursive(runtime) {
      if (!runtime || !runtime.cfg) return;

      ensureStateLinksRuntimeCollections(runtime);
      stateLinksCardPattern = runtime.cfg.cardPattern || null;
      stateLinksInnerLinkPattern = runtime.cfg.innerPattern || null;
      stateLinksHasInnerLinks = true;
      currentScrapeRecordsRef = Array.isArray(runtime.records) ? runtime.records : [];

      const states = Array.isArray(runtime.cfg.states) ? runtime.cfg.states : [];
      const target = normalizeStateLinksTarget(
        {
          url: runtime.currentTargetUrl || runtime.currentStateUrl || window.location.href,
          label: runtime.currentTargetLabel || runtime.currentStateLabel || window.location.href,
          depth: runtime.currentTargetDepth || 0,
          parentUrl: runtime.currentStateUrl || ""
        },
        runtime.currentStateUrl || window.location.href
      ) || {
        url: runtime.currentTargetUrl || runtime.currentStateUrl || window.location.href,
        label: runtime.currentTargetLabel || runtime.currentStateLabel || window.location.href,
        depth: Math.max(0, Number(runtime.currentTargetDepth) || 0),
        parentUrl: runtime.currentStateUrl || ""
      };

      runtime.currentTargetUrl = target.url;
      runtime.currentTargetLabel = target.label;
      runtime.currentTargetDepth = target.depth;

      if (!isProbablySamePage(window.location.href, target.url)) {
        saveStateLinksRuntime(runtime);
        await checkPause();
        markExpectedNavigation({ mode: "stateLinks", url: target.url, reason: "state_links_runtime_target" });
        window.location.assign(target.url);
        return;
      }

      updateStatusOverlay(
        Math.min(99, getStateLinksRuntimePercent(runtime)),
        `DOM crawl | ${runtime.currentStateLabel}`,
        `${target.label || target.url} | Level ${target.depth + 1} | Pending ${(runtime.pendingTargets || []).length} | Locations so far: ${getSyncedStatusCount(runtime.records || [], (runtime.records || []).length)}`
      );

      await sleep(600);

      const seenKeys = rebuildSeenKeysFromRecords(runtime.records || []);
      const discovery = collectNestedStateLinkTargetsFromDoc(
        document,
        window.location.href,
        runtime.currentStateLabel || "",
        target,
        runtime.cfg
      );

      const knownUrls = new Set([
        ...(runtime.visitedTargetUrls || []),
        target.url,
        ...((runtime.pendingTargets || []).map((item) => normalizeStateLinksTarget(item, target.url)?.url).filter(Boolean))
      ]);

      let queuedChildren = 0;
      for (const childTarget of discovery.childTargets) {
        if (knownUrls.size >= STATE_LINKS_MAX_TARGETS_PER_STATE) break;
        if (pushStateLinksTarget(runtime.pendingTargets, knownUrls, childTarget, target.url)) {
          queuedChildren += 1;
        }
      }

      saveStateLinksRuntime(runtime);

      const directProbe = scoreDirectLocationsOnPage(document, runtime.currentStateLabel || "");
      let addedOnPage = 0;
      const shouldAttemptLiveContainer =
        directProbe.records.length > 1 ||
        (directProbe.records.length === 0 && discovery.childTargets.length === 0);

      let containerEl = runtime.domContainerSelector
        ? resolveElementReference(runtime.domContainerSelector, document, {
            visibleOnly: true,
            selector: "main, section, div, article, ul, ol, table, tbody",
            minScore: 8
          })
        : null;
      let itemSelector = runtime.domItemSelector || null;

      if (shouldAttemptLiveContainer && !containerEl) {
        const inferred = await waitForStateLinksLiveContainer(runtime.cfg.cardPattern || null, runtime.currentStateLabel || "");
        if (inferred && inferred.containerEl) {
          containerEl = inferred.containerEl;
          itemSelector = inferred.itemSelector || null;
          runtime.domContainerSelector = getElementFingerprint(containerEl);
          runtime.domItemSelector = itemSelector || null;
          runtime.domPagerSelector = null;
          if (!runtime.cfg.cardPattern) {
            const sampleCard = itemSelector ? containerEl.querySelector(itemSelector) : containerEl.firstElementChild;
            if (sampleCard) runtime.cfg.cardPattern = buildCardPattern(sampleCard);
          }
          saveStateLinksRuntime(runtime);
        }
      }

      if (containerEl) {
        runtime.domContainerSelector = getElementFingerprint(containerEl);
        runtime.domItemSelector = itemSelector || null;
        saveStateLinksRuntime(runtime);

        const result = await scrapePaginatedResultsDom({
          filterLabel: runtime.currentStateLabel || "",
          seenKeys,
          allRecords: Array.isArray(runtime.records) ? runtime.records : [],
          containerSelector: runtime.domContainerSelector,
          itemSelector: runtime.domItemSelector || null,
          pagerSelector: runtime.domPagerSelector || null,
          navigationMode: "stateLinks",
          maxPages: 150,
          allowManualFallback: true,
          startStep: Math.max(0, Number(runtime.domSteps) || 0),
          seenPageSignatures: new Set(runtime.domSeenPageSignatures || []),
          seenPageUrls: new Set(runtime.domSeenPageUrls || []),
          progressPrefix: `State ${runtime.stateIndex + 1}/${states.length || 1} | ${runtime.currentStateLabel}`,
          checkpoint: (payload) => saveStateLinksDomCheckpoint(runtime, payload)
        });

        const beforeCount = Array.isArray(runtime.records) ? runtime.records.length : 0;
        runtime.records = result.records || runtime.records || [];
        addedOnPage = Math.max(0, (runtime.records || []).length - beforeCount);
        currentScrapeRecordsRef = runtime.records;
      } else {
        const recs = annotateRecordsForState(
          extractRecordsHeuristicFromDoc(document, runtime.currentStateLabel || "", seenKeys),
          runtime.currentStateLabel || "",
          window.location.href
        );

        if (recs.length) {
          runtime.records = (runtime.records || []).concat(recs);
          addedOnPage = recs.length;
          currentScrapeRecordsRef = runtime.records;
        }
      }

      resetStateLinksTargetProgress(runtime);
      saveStateLinksRuntime(runtime);

      updateStatusOverlay(
        Math.min(99, getStateLinksRuntimePercent(runtime)),
        `DOM crawl | ${runtime.currentStateLabel}`,
        `${target.label || target.url} | +${addedOnPage} new | Queued ${queuedChildren} deeper links | Total ${(runtime.records || []).length}`
      );

      await advanceStateLinksRuntimeRecursive(runtime);
    }

    async function advanceStateLinksRuntime(runtime) {
      const states = Array.isArray(runtime?.cfg?.states) ? runtime.cfg.states : [];
      currentScrapeRecordsRef = Array.isArray(runtime?.records) ? runtime.records : [];

      if (Array.isArray(runtime.innerLinks) && runtime.innerIndex + 1 < runtime.innerLinks.length) {
        runtime.innerIndex += 1;
        runtime.stage = "locationPage";
        runtime.currentTargetUrl = runtime.innerLinks[runtime.innerIndex].url;
        runtime.currentTargetLabel = runtime.innerLinks[runtime.innerIndex].label || runtime.currentStateLabel || "";
        resetStateLinksTargetProgress(runtime);
        saveStateLinksRuntime(runtime);
        updateStatusOverlay(
          Math.min(99, getStateLinksRuntimePercent(runtime)),
          `Opening ${runtime.currentStateLabel}`,
          `Next live page: ${runtime.currentTargetLabel || runtime.currentTargetUrl}`
        );
        await checkPause();
        await sleep(250);
        markExpectedNavigation({ mode: "stateLinks", url: runtime.currentTargetUrl, reason: "state_links_recursive_target" });
        window.location.assign(runtime.currentTargetUrl);
        return true;
      }

      const nextStateIndex = (Number(runtime.stateIndex) || 0) + 1;
      if (nextStateIndex < states.length) {
        const nextState = states[nextStateIndex] || {};
        runtime.stateIndex = nextStateIndex;
        runtime.stage = "statePage";
        runtime.currentStateUrl = nextState.url || "";
        runtime.currentStateLabel = nextState.label || "";
        runtime.currentTargetUrl = nextState.url || "";
        runtime.currentTargetLabel = nextState.label || "";
        runtime.innerLinks = [];
        runtime.innerIndex = 0;
        resetStateLinksTargetProgress(runtime);
        saveStateLinksRuntime(runtime);
        updateStatusOverlay(
          Math.min(99, getStateLinksRuntimePercent(runtime)),
          `Opening state ${nextStateIndex + 1} of ${states.length}`,
          `${runtime.currentStateLabel} | Locations so far: ${getSyncedStatusCount(runtime.records || [], (runtime.records || []).length)}`
        );
        await checkPause();
        await sleep(250);
        markExpectedNavigation({ mode: "stateLinks", url: runtime.currentStateUrl, reason: "state_links_next_state" });
        window.location.assign(runtime.currentStateUrl);
        return true;
      }

      clearStateLinksArtifacts();
      await finishExtraction(runtime.records || []);
      return false;
    }

    async function continueStateLinksRuntimeOnStatePage(runtime) {
      if (!runtime || !runtime.cfg) return;
      stateLinksCardPattern = runtime.cfg.cardPattern || null;
      stateLinksInnerLinkPattern = runtime.cfg.innerPattern || null;
      stateLinksHasInnerLinks = !!runtime.cfg.hasInnerLinks;
      currentScrapeRecordsRef = Array.isArray(runtime.records) ? runtime.records : [];

      const states = Array.isArray(runtime.cfg.states) ? runtime.cfg.states : [];
      const currentState = states[runtime.stateIndex] || {
        label: runtime.currentStateLabel,
        url: runtime.currentStateUrl
      };

      runtime.currentStateLabel = currentState.label || runtime.currentStateLabel || "";
      runtime.currentStateUrl = currentState.url || runtime.currentStateUrl || window.location.href;

      updateStatusOverlay(
        Math.min(99, getStateLinksRuntimePercent(runtime)),
        `DOM fallback | state ${runtime.stateIndex + 1} of ${states.length || 1}`,
        `${runtime.currentStateLabel} | Preparing live page` +
          (runtime.fallbackReason ? ` | Reason: ${runtime.fallbackReason.replace(/_/g, " ")}` : "")
      );

      if (!isProbablySamePage(window.location.href, runtime.currentStateUrl)) {
        saveStateLinksRuntime(runtime);
        await checkPause();
        markExpectedNavigation({ mode: "stateLinks", url: runtime.currentStateUrl, reason: "state_links_next_state" });
        window.location.assign(runtime.currentStateUrl);
        return;
      }

      await sleep(600);

      let innerLinks = [];
      const branchInfo = detectPageBranch(
        document,
        window.location.href,
        runtime.currentStateLabel || "",
        runtime.cfg.innerPattern || null,
        { allowInner: !!runtime.cfg.hasInnerLinks }
      );
      if (branchInfo.branch === "inner" || branchInfo.branch === "both") {
        innerLinks = ensureSampleInnerFirst(
          runtime.cfg,
          runtime.currentStateUrl,
          runtime.currentStateLabel || "",
          Array.isArray(branchInfo.innerLinks) ? branchInfo.innerLinks : []
        );
      }

      if (innerLinks.length) {
        const directLocationsAlsoVisible = branchInfo.branch === "both";
        runtime.innerLinks = directLocationsAlsoVisible
          ? [{
              url: runtime.currentStateUrl,
              label: runtime.currentStateLabel || runtime.currentStateUrl
            }].concat(
              innerLinks.filter((link) => !isProbablySamePage(link.url, runtime.currentStateUrl))
            )
          : innerLinks;
        runtime.innerIndex = 0;
        runtime.stage = "locationPage";
        runtime.currentTargetUrl = directLocationsAlsoVisible
          ? runtime.currentStateUrl
          : innerLinks[0].url;
        runtime.currentTargetLabel = directLocationsAlsoVisible
          ? runtime.currentStateLabel || runtime.currentStateUrl
          : (innerLinks[0].label || runtime.currentStateLabel || "");
        resetStateLinksTargetProgress(runtime);
        saveStateLinksRuntime(runtime);

        updateStatusOverlay(
          Math.min(99, getStateLinksRuntimePercent(runtime)),
          `DOM fallback | ${runtime.currentStateLabel}`,
          directLocationsAlsoVisible
            ? `Direct locations are visible here too. Scraping this page first, then ${innerLinks.length} inner links.`
            : `Found ${innerLinks.length} inner links. Opening the first live results page.`
        );

        if (!isProbablySamePage(window.location.href, runtime.currentTargetUrl)) {
          await checkPause();
          await sleep(250);
          markExpectedNavigation({ mode: "stateLinks", url: runtime.currentTargetUrl, reason: "state_links_recursive_target" });
          window.location.assign(runtime.currentTargetUrl);
          return;
        }
      } else {
        runtime.innerLinks = [];
        runtime.innerIndex = 0;
        runtime.stage = "locationPage";
        runtime.currentTargetUrl = runtime.currentStateUrl;
        runtime.currentTargetLabel = runtime.currentStateLabel;
        resetStateLinksTargetProgress(runtime);
        saveStateLinksRuntime(runtime);
      }

      await continueStateLinksRuntimeOnLocationPage(runtime);
    }

    async function continueStateLinksRuntimeOnLocationPage(runtime) {
      if (!runtime || !runtime.cfg) return;
      stateLinksCardPattern = runtime.cfg.cardPattern || null;
      stateLinksInnerLinkPattern = runtime.cfg.innerPattern || null;
      stateLinksHasInnerLinks = !!runtime.cfg.hasInnerLinks;
      currentScrapeRecordsRef = Array.isArray(runtime.records) ? runtime.records : [];

      const targetUrl = runtime.currentTargetUrl || window.location.href;
      const targetLabel = getStateLinksCurrentTargetLabel(runtime);
      const states = Array.isArray(runtime.cfg.states) ? runtime.cfg.states : [];

      if (!isProbablySamePage(window.location.href, targetUrl)) {
        saveStateLinksRuntime(runtime);
        await checkPause();
        markExpectedNavigation({ mode: "stateLinks", url: targetUrl, reason: "state_links_location_target" });
        window.location.assign(targetUrl);
        return;
      }

      updateStatusOverlay(
        Math.min(99, getStateLinksRuntimePercent(runtime)),
        `DOM scraping | ${runtime.currentStateLabel}`,
        `${targetLabel || targetUrl} | Locations so far: ${getSyncedStatusCount(runtime.records || [], (runtime.records || []).length)}`
      );

      const seenKeys = rebuildSeenKeysFromRecords(runtime.records || []);
      let containerEl = runtime.domContainerSelector
        ? resolveElementReference(runtime.domContainerSelector, document, {
            visibleOnly: true,
            selector: "main, section, div, article, ul, ol, table, tbody",
            minScore: 8
          })
        : null;
      let itemSelector = runtime.domItemSelector || null;

      if (!containerEl) {
        const inferred = await waitForStateLinksLiveContainer(runtime.cfg.cardPattern || null, runtime.currentStateLabel || "");
        if (inferred && inferred.containerEl) {
          containerEl = inferred.containerEl;
          itemSelector = inferred.itemSelector || null;
          runtime.domContainerSelector = getElementFingerprint(containerEl);
          runtime.domItemSelector = itemSelector || null;
          runtime.domPagerSelector = null;
          saveStateLinksRuntime(runtime);
        }
      }

      if (!containerEl) {
        const recs = annotateRecordsForState(
          extractRecordsHeuristicFromDoc(document, runtime.currentStateLabel || "", seenKeys),
          runtime.currentStateLabel || "",
          window.location.href
        );
        if (recs.length) {
          runtime.records = (runtime.records || []).concat(recs);
          currentScrapeRecordsRef = runtime.records;
          saveStateLinksRuntime(runtime);
        }

        updateStatusOverlay(
          Math.min(99, getStateLinksRuntimePercent(runtime)),
          `DOM scraping | ${runtime.currentStateLabel}`,
          recs.length
            ? `Used page-level fallback on ${targetLabel || targetUrl} | +${recs.length} new | Total: ${runtime.records.length}`
            : `No live card container found on ${targetLabel || targetUrl}. Moving on.`
        );

        await advanceStateLinksRuntime(runtime);
        return;
      }

      runtime.domContainerSelector = getElementFingerprint(containerEl);
      runtime.domItemSelector = itemSelector || null;
      saveStateLinksRuntime(runtime);

      const result = await scrapePaginatedResultsDom({
        filterLabel: runtime.currentStateLabel || "",
        seenKeys,
        allRecords: Array.isArray(runtime.records) ? runtime.records : [],
        containerSelector: runtime.domContainerSelector,
        itemSelector: runtime.domItemSelector || null,
        pagerSelector: runtime.domPagerSelector || null,
        navigationMode: "stateLinks",
        maxPages: 150,
        allowManualFallback: true,
        startStep: Math.max(0, Number(runtime.domSteps) || 0),
        seenPageSignatures: new Set(runtime.domSeenPageSignatures || []),
        seenPageUrls: new Set(runtime.domSeenPageUrls || []),
        progressPrefix: `State ${runtime.stateIndex + 1}/${states.length || 1} | ${runtime.currentStateLabel}`,
        checkpoint: (payload) => saveStateLinksDomCheckpoint(runtime, payload)
      });

      runtime.records = result.records || runtime.records || [];
      currentScrapeRecordsRef = runtime.records;
      resetStateLinksTargetProgress(runtime);
      saveStateLinksRuntime(runtime);

      await advanceStateLinksRuntime(runtime);
    }

    async function beginStateLinksScrape(cfg) {
      // Activate popup blocker for all scraping modes
      if (typeof window.__lsActivatePopupBlocker === "function") {
        try { window.__lsActivatePopupBlocker(); } catch(e) {}
      }
      const normalizedCfg = normalizeStateLinksConfig(cfg || {});
      clearStateLinksRuntime();
      saveStateLinksConfig(normalizedCfg);
      if (shouldUseSidebarHostedSessionUi()) {
        publishSidebarSessionPatch({
          manualSetup: null,
          dropdownSetup: null
        }).catch(() => {});
      }

      const states = Array.isArray(normalizedCfg.states)
        ? normalizedCfg.states.filter((s) => s && s.url)
        : [];
      if (!states.length) {
        alertOnce("No state links found.");
        return;
      }

      scraping = true;
      scrapedData = [];
      currentScrapeRecordsRef = [];
      showStatusOverlay();
      // Establish a sidebar session so the Cancel / Pause buttons in the sidebar
      // panel can reach this scrape via requestModeSessionControl().  Without this
      // call, sidebarSessionId stays null and every cancel attempt fails with
      // "Control session is not ready yet."
      if (shouldUseSidebarHostedSessionUi()) {
        beginSidebarSession("State Links");
      }
      updateStatusOverlay(0, "Starting state-links scrape...", `States found: ${states.length}`);

      stateLinksCardPattern = normalizedCfg.cardPattern || null;
      stateLinksInnerLinkPattern = normalizedCfg.innerPattern || null;
      stateLinksHasInnerLinks = !!normalizedCfg.hasInnerLinks;

      const seenKeys = new Set();
      const allRecords = [];
      currentScrapeRecordsRef = allRecords;
      const runReport = makeRunReport();

      try {
        for (let i = 0; i < states.length; i++) {
          await checkPauseAndCancel();
          runReport.statesVisited += 1;

          const st = states[i];
          const basePercent = (i / Math.max(states.length, 1)) * 100;
          const recordsBeforeState = allRecords.length;

          // Patch 4: per-state run context with expected count from label
          const stateRunContext = {
            stateName: cleanStateLabel(st.name || st.label || st.url),
            expectedCount: Number.isFinite(st.expectedCount) ? Number(st.expectedCount) : null,
            collected: []
          };

          updateStatusOverlay(
            basePercent,
            `State ${i + 1}/${states.length}: ${stateRunContext.stateName}`,
            `Locations so far: ${getSyncedStatusCount(allRecords, seenKeys.size)}${
              stateRunContext.expectedCount ? ` (expect ~${stateRunContext.expectedCount})` : ""
            }`
          );

          let result = null;
          try {
            result = await processStateByFetch(
              st,
              normalizedCfg,
              seenKeys,
              allRecords,
              { stateIndex: i, totalStates: states.length, stateRunContext }
            );
          } catch (err) {
            log(`state-links fetch pass failed for ${st.url}: ${err?.message || "unknown"}`);
            result = { useDomFallback: false, reason: "fetch_processing_failed" };
          }

          currentScrapeRecordsRef = allRecords;

          if (result && result.doneForState && Array.isArray(result.records)) {
            const nonState = allRecords.filter((rec) => cleanInlineWhitespace(rec?.state || "") !== stateRunContext.stateName);
            // splice() is atomic: avoids the momentary empty-array window that
            // .length = 0 followed by .push() creates when currentScrapeRecordsRef
            // is read by concurrent async code between those two statements.
            allRecords.splice(0, allRecords.length, ...nonState, ...result.records);
            currentScrapeRecordsRef = allRecords;
          }

          // Patch 9: log per-state count message after each state
          const addedForState = allRecords.length - recordsBeforeState;
          const stateActualCount = addedForState;
          console.log(buildStateCountMessage(
            stateRunContext.stateName,
            stateRunContext.expectedCount,
            stateActualCount
          ));

          // Expected-count validation — the label "Argentina (2)" advertises 2
          // locations.  If we collected substantially fewer than advertised, flag
          // the state so the user can verify (and we can use the info to decide
          // whether to switch to DOM mode on subsequent states).
          const expected = Number(stateRunContext.expectedCount);
          if (Number.isFinite(expected) && expected > 0) {
            // "Substantially fewer" = less than half of advertised, minimum shortfall of 2.
            const threshold = Math.max(1, Math.floor(expected * 0.5));
            if (addedForState < threshold) {
              if (!Array.isArray(runReport.underScrapedStates)) runReport.underScrapedStates = [];
              runReport.underScrapedStates.push({
                state: st.label || st.url,
                url: st.url,
                expected: expected,
                actual: addedForState
              });
              log(`state-links: ${stateRunContext.stateName} expected ~${expected} but collected ${addedForState}`);
            }
          }

          if (addedForState > 0) {
            runReport.statesWithRecords += 1;
          } else {
            runReport.zeroRecordStates.push({
              state: st.label || st.url,
              url: st.url
            });
          }
          if ((result?.innerLinksCount || 0) > 0) runReport.statesWithInnerLinks += 1;
          runReport.innerPagesVisited += Number(result?.innerPagesVisited || 0);

          if (result && result.useDomFallback) {
            runReport.fetchFallbacks.push({
              state: st.label || st.url,
              url: st.url,
              reason: result.reason || "fallback_disabled"
            });

            // The page is JavaScript-rendered (SPA / React / Next.js etc.) —
            // fetch() only gets the app-shell with no actual directory links.
            // Hand off all remaining states to the DOM-navigation path, which
            // navigates to each page in the real browser tab and waits for JS
            // to render before extracting links and location records.
            const remainingStates = states.slice(i);
            if (remainingStates.length > 0) {
              const firstRemaining = remainingStates[0];
              // Build a runtime snapshot that the DOM path can resume from.
              // Include every record already collected by the fetch pass so
              // nothing is lost when we switch modes mid-loop.
              const domRuntime = makeStateLinksRuntime(
                Object.assign({}, normalizedCfg, { states: remainingStates }),
                allRecords.slice(),
                0,
                "recursivePage",
                {
                  currentStateUrl: firstRemaining.url,
                  currentStateLabel: firstRemaining.label || firstRemaining.url,
                  currentTargetUrl: firstRemaining.url,
                  currentTargetLabel: firstRemaining.label || firstRemaining.url,
                  currentTargetDepth: 0,
                  pendingTargets: [],
                  visitedTargetUrls: [],
                  fallbackReason: result.reason || "js_rendered_page"
                }
              );
              saveStateLinksRuntime(domRuntime);
              currentScrapeRecordsRef = allRecords;

              updateStatusOverlay(
                Math.min(99, basePercent),
                "Switching to live-DOM mode — page requires JavaScript",
                `${firstRemaining.label || firstRemaining.url} | Navigating now...`
              );

              scraping = false;
              markExpectedNavigation({
                mode: "stateLinks",
                url: firstRemaining.url,
                reason: "state_links_dom_fallback_switch"
              });
              await sleep(400);
              window.location.assign(firstRemaining.url);
              return; // DOM-navigation path takes over; fetch loop ends here
            }
          }
        }

        runReport.totalRecords = allRecords.length;
        console.log("[LocationScraper] state-links run report", runReport);
        currentScrapeRecordsRef = allRecords;
        clearStateLinksArtifacts();
        await finishExtraction(allRecords);
      } catch (err) {
        // A cancel error means the user deliberately stopped the run — don't
        // show an error overlay or re-throw; just clean up quietly.
        if (err && err.isCancelError) {
          currentScrapeRecordsRef = allRecords;
          clearStateLinksArtifacts();
          return;
        }
    safeConsoleError("State-links scrape failed:", err);
        runReport.totalRecords = allRecords.length;
        console.log("[LocationScraper] state-links run report", runReport);
        currentScrapeRecordsRef = allRecords;
        scrapedData = allRecords;
        scraping = false;
        clearStateLinksArtifacts();
        updateStatusOverlay(100, "State-links scrape failed", err?.message || "Unknown error");
        throw err;
      }
    }

    function saveStateLinksConfig(cfg) {
      try {
        sessionStorage.setItem(STATE_LINKS_CONFIG_KEY, JSON.stringify(cfg));
      } catch (e) {
        log(`state-links config save skipped (${e?.message || "unknown"})`);
      }
    }

    function loadStateLinksConfig() {
      try {
        const raw = sessionStorage.getItem(STATE_LINKS_CONFIG_KEY);
        if (!raw) return null;
        return JSON.parse(raw);
      } catch (e) {
        return null;
      }
    }

    async function runStateLinksPhaseOnStatePage(cfg) {
      if (!cfg) return;

      cfg = normalizeStateLinksConfig({
        ...cfg,
        hasInnerLinks: true,
        innerPattern: null,
        sampleInnerUrl: null,
        sampleInnerLabel: "",
        cardPattern: null,
        step: "scraping"
      });
      saveStateLinksConfig(cfg);

      alertOnce(
        "State links mode now crawls nested directory links automatically and extracts location cards without extra setup. Starting scrape now."
      );
      beginStateLinksScrape(cfg);
    }

    async function runStateLinksPhaseOnLocationPage(cfg) {
      if (!cfg) return;

      cfg = normalizeStateLinksConfig({
        ...cfg,
        hasInnerLinks: true,
        innerPattern: null,
        sampleInnerUrl: null,
        sampleInnerLabel: "",
        cardPattern: null,
        step: "scraping"
      });
      saveStateLinksConfig(cfg);

      alertOnce(
        "Automatically detecting nested directory pages and location cards. Starting scrape now."
      );
      beginStateLinksScrape(cfg);
    }

    async function resumeStateLinksManualSetupIfNeeded() {
      const setup = loadStateLinksManualSetup();
      if (!setup || setup.mode !== "manual") return false;
      setSidebarModeHint("state_links");

      const shouldResumeViaIntent = consumeExpectedNavigation(
        "stateLinksManualSetup",
        window.location.href
      );
      const setupUrl = normalizeUrl(setup.currentUrl || "", window.location.href);
      const matchesSetupUrl = setupUrl
        ? urlLooselyMatches(setupUrl, window.location.href)
        : false;

      if (!shouldResumeViaIntent && !matchesSetupUrl) return false;

      await continueStateLinksManualSetup(setup);
      return true;
    }

    async function resumeStateLinksWizardIfNeeded() {
      const resumedManualSetup = await resumeStateLinksManualSetupIfNeeded();
      if (resumedManualSetup) return;

      // Use the async loader so we can recover from chrome.storage.local when
      // sessionStorage was wiped by a tab crash, extension reload, or mobile eviction.
      const runtime = await loadStateLinksRuntimeAsync();
      const cfg = loadStateLinksConfig();
      if (!runtime && !cfg) return;

      const shouldResume = consumeExpectedNavigation("stateLinks", window.location.href);
      if (!shouldResume) {
        clearStateLinksArtifacts();
        return;
      }

      if (runtime && runtime.stage) {
        if (runtime.stage === "recursivePage") {
          await continueStateLinksRuntimeRecursive(runtime);
          return;
        }
        if (runtime.stage === "statePage") {
          await continueStateLinksRuntimeOnStatePage(runtime);
          return;
        }
        if (runtime.stage === "locationPage") {
          await continueStateLinksRuntimeOnLocationPage(runtime);
          return;
        }
      }

      if (!cfg || !cfg.step) return;

      if (cfg.step === "onStatePage") {
        runStateLinksPhaseOnStatePage(cfg);
      } else if (cfg.step === "onLocationPage") {
        runStateLinksPhaseOnLocationPage(cfg);
      } else if (cfg.step === "scraping") {
        beginStateLinksScrape(cfg);
      }
    }
    // When the script loads, check if we just navigated as part of the wizard
    resumeStateLinksWizardIfNeeded();


function createDropdownMode(deps) {
  const {
    sleep,
    log,
    alertOnce,
    customConfirm,
    updateStatusOverlay,
    setStatusOverlayLiveDetail,
    scrapeAllPagesForCurrentFilter,
    waitForContainerUpdate,
    buildCssSelector,
    startSinglePick,
    askForPaginationSelector,
    finishExtraction,
    hideStatusOverlay,
  } = deps;

  const customConfirmFn =
    typeof customConfirm === "function"
      ? customConfirm
      : async (msg) => !!window.confirm(msg);
  const SELECT_OPTION_TIMEOUT_MS = 5000;
  const MAX_OPTIONS_PER_DROPDOWN = 500;
  const FIRST_OPTION_MAX_WAIT_MS = 7000;
  const DEPENDENT_OPTIONS_WAIT_MS = 1800;
  const PREVIEW_RESULTS_WAIT_MS = 9000;

  // =========================================================================
  // V1 CORE ENGINE (Fast, Synchronous, Native)
  // =========================================================================
  function v1_getUsableOptions(selectEl) {
    const opts = Array.from(selectEl.options || []);
    return opts
      .map((o) => ({
        value: o.value,
        text: (o.text || "").trim()
      }))
      .filter((o) => o.value && o.text && !/select/i.test(o.text));
  }

  function v1_setSelectToOption(selectEl, value, text) {
    if (!selectEl) return null;

    const options = Array.from(selectEl.options || []);
    if (!options.length) return null;

    // normalizeSpaces is defined at module scope; no need to redeclare here.

    let target =
      (value && options.find((o) => o.value === value)) ||
      (text && options.find((o) => normalizeSpaces(o.text) === normalizeSpaces(text)));

    if (!target && (value || text)) {
      return null;
    }

    if (!target) {
      target = options.find((o) => o.value && normalizeSpaces(o.text));
    }
    if (!target) return null;

    const idx = options.indexOf(target);
    const alreadySelected =
      selectEl.selectedIndex === idx ||
      normalizeSpaces(selectEl.value) === normalizeSpaces(target.value);

    if (!alreadySelected) {
      selectEl.focus();
      selectEl.selectedIndex = idx;
      target.selected = true;
      selectEl.value = target.value;
    }
    emitInputAndChange(selectEl);

    return {
      value: target.value,
      text: (target.text || "").trim()
    };
  }


  // =========================================================================
  // SHARED UTILITIES
  // =========================================================================
  function isVisible(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect?.();
    if (!r) return false;
    const style = window.getComputedStyle(el);
    const opacity = Number(style.opacity || "1");
    return (
      r.width > 0 &&
      r.height > 0 &&
      style.visibility !== "hidden" &&
      style.display !== "none" &&
      opacity > 0.01
    );
  }

  function normalizeSpaces(s) {
    return (s || "").toString().replace(/\s+/g, " ").trim();
  }

  function emitInputAndChange(el) {
    if (!el) return;
    ["input", "change"].forEach((type) => {
      try {
        const ev = new Event(type, { bubbles: true, cancelable: true });
        el.dispatchEvent(ev);
      } catch (e) {}
    });
  }

  function setDropdownLiveDetail(line) {
    if (typeof setStatusOverlayLiveDetail !== "function") return;
    setStatusOverlayLiveDetail(String(line || "").trim());
  }

  const dropdownSetupRuntime = {
    phase: "pickDropdown",
    dropdownCount: 0,
    needsSubmitButton: null,
    hasPagination: null
  };

  function buildDropdownSetupSteps(setup) {
    const phase = String(setup && setup.phase ? setup.phase : "");
    const dropdownCount = Math.max(0, Number(setup && setup.dropdownCount) || 0);
    const needsSubmitButton = setup && setup.needsSubmitButton === true ? true : (setup && setup.needsSubmitButton === false ? false : null);
    const hasPagination = setup && setup.hasPagination === true ? true : (setup && setup.hasPagination === false ? false : null);
    const phaseOrder = [
      "pickDropdown",
      "confirmAddDropdown",
      "confirmSubmitNeed",
      "pickSubmitButton",
      "previewCheck",
      "pickLocationCard",
      "paginationCheck",
      "pickPagination",
      "scraping",
      "completed"
    ];
    const phaseIndex = phaseOrder.indexOf(phase);
    const reached = (targetPhase) => {
      const targetIndex = phaseOrder.indexOf(targetPhase);
      if (targetIndex < 0 || phaseIndex < 0) return false;
      return phaseIndex >= targetIndex;
    };
    const steps = [];
    const activePickIndex = Math.max(1, dropdownCount + (phase === "pickDropdown" ? 1 : 0));
    for (let index = 1; index <= activePickIndex; index += 1) {
      let stateValue = "locked";
      if (phase === "pickDropdown") {
        if (index < activePickIndex) {
          stateValue = "done";
        } else if (index === activePickIndex) {
          stateValue = "current";
        }
      } else if (index <= dropdownCount) {
        stateValue = "done";
      }
      steps.push({
        index: steps.length + 1,
        title: `Select Dropdown ${index}`,
        state: stateValue
      });
    }

    const isSetupDecisionPhase = phase === "confirmAddDropdown" || phase === "confirmSubmitNeed";
    steps.push({
      index: steps.length + 1,
      title: "Confirm Dropdown Setup",
      state: isSetupDecisionPhase ? "current" : (reached("pickSubmitButton") || reached("previewCheck") ? "done" : "locked")
    });

    const shouldShowPickSubmitStep = needsSubmitButton === true || phase === "pickSubmitButton" || reached("previewCheck");
    if (shouldShowPickSubmitStep) {
      steps.push({
        index: steps.length + 1,
        title: "Select GO/Search Button",
        state: phase === "pickSubmitButton" ? "current" : (reached("previewCheck") ? "done" : "locked")
      });
    }

    steps.push({
      index: steps.length + 1,
      title: "Preview Check",
      state: phase === "previewCheck" ? "current" : (reached("pickLocationCard") ? "done" : "locked")
    });
    steps.push({
      index: steps.length + 1,
      title: "Select Location Card",
      state: phase === "pickLocationCard" ? "current" : (reached("paginationCheck") ? "done" : "locked")
    });
    steps.push({
      index: steps.length + 1,
      title: "Confirm Pagination",
      state: phase === "paginationCheck" ? "current" : (reached("scraping") || reached("completed") ? "done" : "locked")
    });

    const shouldShowPickPaginationStep = hasPagination === true || phase === "pickPagination" || reached("scraping");
    if (shouldShowPickPaginationStep) {
      steps.push({
        index: steps.length + 1,
        title: "Select Pagination Controls",
        state: phase === "pickPagination" ? "current" : (reached("scraping") || reached("completed") ? "done" : "locked")
      });
    }

    steps.push({
      index: steps.length + 1,
      title: "Run & Scrape",
      state: phase === "completed" ? "done" : (phase === "scraping" ? "current" : "locked")
    });

    if (!steps.some((step) => step.state === "current")) {
      const firstLocked = steps.findIndex((step) => step.state === "locked");
      if (firstLocked >= 0) {
        steps[firstLocked].state = "current";
      } else if (steps.length) {
        steps[steps.length - 1].state = "current";
      }
    }
    return steps;
  }

  function getDropdownSetupMainLine(phase, dropdownCount) {
    if (phase === "pickDropdown") {
      return `Select dropdown ${Math.max(1, dropdownCount + 1)} on the page.`;
    }
    if (phase === "confirmAddDropdown") {
      return `Dropdown ${Math.max(1, dropdownCount)} selected. Decide whether to add another dropdown.`;
    }
    if (phase === "confirmSubmitNeed") {
      return "Confirm whether GO/Search button is required.";
    }
    if (phase === "pickSubmitButton") {
      return "Select GO/Search button.";
    }
    if (phase === "previewCheck") {
      return "Preview filters and confirm cards visibility.";
    }
    if (phase === "pickLocationCard") {
      return "Select one sample location card.";
    }
    if (phase === "paginationCheck") {
      return "Confirm whether pagination controls are present.";
    }
    if (phase === "pickPagination") {
      return "Select pagination controls.";
    }
    if (phase === "scraping") {
      return "Dropdown setup complete. Running scrape...";
    }
    if (phase === "completed") {
      return "Dropdown extraction completed.";
    }
    return "Dropdown setup in progress.";
  }

  function publishDropdownSetupState(phase, patch) {
    if (!shouldUseSidebarHostedSessionUi()) {
      return;
    }
    const updates = patch && typeof patch === "object" ? patch : {};
    if (typeof phase === "string" && phase) {
      dropdownSetupRuntime.phase = phase;
    }
    if (Object.prototype.hasOwnProperty.call(updates, "dropdownCount")) {
      dropdownSetupRuntime.dropdownCount = Math.max(0, Number(updates.dropdownCount) || 0);
    }
    if (Object.prototype.hasOwnProperty.call(updates, "needsSubmitButton")) {
      dropdownSetupRuntime.needsSubmitButton =
        updates.needsSubmitButton === true ? true : (updates.needsSubmitButton === false ? false : null);
    }
    if (Object.prototype.hasOwnProperty.call(updates, "hasPagination")) {
      dropdownSetupRuntime.hasPagination =
        updates.hasPagination === true ? true : (updates.hasPagination === false ? false : null);
    }
    const safePhase = String(dropdownSetupRuntime.phase || "pickDropdown");
    const safeCount = Math.max(0, Number(dropdownSetupRuntime.dropdownCount) || 0);
    const hasRowsNow = Array.isArray(currentScrapeRecordsRef) && currentScrapeRecordsRef.length > 0;
    // Use the live scrape state for canDownload and isPaused so the export
    // buttons appear when the user pauses, just like in state-links mode.
    const liveControls = getSidebarSessionControlsState();
    const statusPatch = Object.assign({
      badge: safePhase === "completed" ? "Completed" : (isScrapePaused ? "Paused" : (safePhase === "scraping" ? "Running" : "Setup")),
      progressPct: safePhase === "completed" ? 100 : (safePhase === "scraping" ? 5 : 0),
      mainLine: getDropdownSetupMainLine(safePhase, safeCount),
      subLine: `Dropdowns selected: ${safeCount}`,
      liveDetail: "",
      isPaused: isScrapePaused
    }, updates.status && typeof updates.status === "object" ? updates.status : {});
    const controlsPatch = Object.assign({
      canPause: safePhase === "scraping",
      canCancel: safePhase !== "completed",
      canDownload: liveControls.canDownload,
      hasRows: hasRowsNow
    }, updates.controls && typeof updates.controls === "object" ? updates.controls : {});

    publishSidebarSessionPatch({
      manualSetup: null,
      dropdownSetup: {
        phase: safePhase,
        dropdownCount: safeCount,
        needsSubmitButton: dropdownSetupRuntime.needsSubmitButton,
        hasPagination: dropdownSetupRuntime.hasPagination,
        steps: buildDropdownSetupSteps(dropdownSetupRuntime)
      },
      status: statusPatch,
      controls: controlsPatch
    }).catch(() => {});
  }

  function styleLooksClickable(el) {
    // Only `cursor: pointer` is a reliable positive signal for clickability.
    // `default` is the standard arrow used by most non-interactive elements
    // (would cause false positives everywhere), and `text` is the I-beam for
    // text selection — neither indicates the element responds to clicks.
    const style = window.getComputedStyle(el);
    return style.cursor === "pointer";
  }

  function clickElement(el) {
    if (!el) return;
    try { el.focus?.(); } catch (e) {}
    try { el.click?.(); } catch (e) {}
    try {
      el.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, view: window })
      );
    } catch (e) {}
  }

  function dismissActiveToasts() {
    const stack = document.getElementById("location-scraper-toast-stack");
    if (!stack) return;
    try {
      stack.remove();
    } catch (e) {
      try {
        stack.innerHTML = "";
      } catch (e2) {}
    }
  }

  function coerceSubmitControl(el) {
    if (!el) return null;
    const isControl = (node) => {
      if (!node || node.nodeType !== 1) return false;
      if (node.matches?.("button, a, [role='button']")) return true;
      if (node.matches?.("input[type='submit'], input[type='button'], input[type='image']")) return true;
      return false;
    };

    if (isControl(el)) return el;
    const up = el.closest?.("button, a, [role='button'], input[type='submit'], input[type='button'], input[type='image']");
    if (up) return up;
    const down = el.querySelector?.("button, a, [role='button'], input[type='submit'], input[type='button'], input[type='image']");
    if (down) return down;
    return null;
  }

  function resolveSubmitElement(submitRef) {
    if (!submitRef) return null;
    if (submitRef?.liveEl && submitRef.liveEl.isConnected) {
      const liveControl = coerceSubmitControl(submitRef.liveEl) || submitRef.liveEl;
      if (liveControl && isVisible(liveControl)) return liveControl;
    }

    const fingerprint =
      submitRef?.fingerprint && typeof submitRef.fingerprint === "object"
        ? submitRef.fingerprint
        : submitRef;

    if (typeof resolveElementReference === "function") {
      try {
        const resolved = resolveElementReference(fingerprint, document, {
          visibleOnly: true,
          selector: "button, input, a, [role='button'], [type='submit']",
          minScore: 8
        });
        if (resolved) {
          const submitControl = coerceSubmitControl(resolved) || resolved;
          if (submitControl) return submitControl;
        }
      } catch (e) {}
    }

    if (typeof submitRef === "object" && submitRef?.selector && typeof submitRef.selector === "string") {
      try {
        const byWrappedSelector = document.querySelector(submitRef.selector);
        if (byWrappedSelector) {
          const submitControl = coerceSubmitControl(byWrappedSelector) || byWrappedSelector;
          if (submitControl) return submitControl;
        }
      } catch (e) {}
    }

    if (typeof submitRef === "string") {
      try {
        const bySelector = document.querySelector(submitRef);
        return coerceSubmitControl(bySelector) || bySelector;
      } catch (e) { return null; }
    }
    return null;
  }

  function isDisabledControl(el) {
    if (!el) return true;
    if (el.disabled) return true;
    const ariaDisabled = normalizeSpaces(el.getAttribute?.("aria-disabled") || "").toLowerCase();
    if (ariaDisabled === "true") return true;
    const cls = normalizeSpaces(el.className || "").toLowerCase();
    if (/\bdisabled\b/.test(cls)) return true;
    return false;
  }

  async function waitForEnabledSubmitElement(submitRef, timeoutMs = 7000) {
    const deadline = Date.now() + Math.max(1200, Number(timeoutMs) || 7000);
    while (Date.now() < deadline) {
      const submitEl = resolveSubmitElement(submitRef);
      if (submitEl && isVisible(submitEl) && !isDisabledControl(submitEl)) {
        return submitEl;
      }
      await sleep(150);
    }
    return null;
  }

  function clickSubmitOnce(el) {
    if (!el) return;
    try { el.scrollIntoView?.({ block: "center", inline: "center" }); } catch (e) {}
    try { el.focus?.(); } catch (e) {}
    try { el.click?.(); } catch (e) {}
  }

  async function clickSubmitForPreview(submitEl) {
    if (!submitEl) return { clicked: false, preventedNavigation: false };

    try { submitEl.scrollIntoView?.({ block: "center", inline: "center" }); } catch (e) {}
    try { submitEl.focus?.(); } catch (e) {}

    const form = submitEl.form || submitEl.closest?.("form");
    const method = normalizeSpaces(form?.getAttribute?.("method") || form?.method || "get").toLowerCase();
    const canNavigateByForm = !!form && (!method || method === "get");

    if (canNavigateByForm) {
      let prevented = false;
      const onSubmitCapture = (event) => {
        prevented = true;
        try { event.preventDefault(); } catch (e) {}
        try { event.stopPropagation(); } catch (e) {}
      };

      try { form.addEventListener("submit", onSubmitCapture, true); } catch (e) {}
      try { submitEl.click?.(); } catch (e) {}
      await sleep(120);
      try { form.removeEventListener("submit", onSubmitCapture, true); } catch (e) {}
      return { clicked: true, preventedNavigation: prevented };
    }

    try { submitEl.click?.(); } catch (e) {}
    return { clicked: true, preventedNavigation: false };
  }

  function getVisiblePreviewResultCards() {
    const selectors = [
      "#sales-rep-locator-results .result",
      "#results-list .result",
      "#results-list > ul > li",
      "[id*='results'] .result",
      "[class*='results'] .result",
      "[class*='location-card']",
      "[class*='store-card']",
      "[data-location]",
      "[data-store]"
    ];

    const seen = new Set();
    const cards = [];
    for (const selector of selectors) {
      let nodes = [];
      try {
        nodes = Array.from(document.querySelectorAll(selector));
      } catch (e) {
        nodes = [];
      }
      for (const node of nodes) {
        if (!node || seen.has(node)) continue;
        seen.add(node);
        if (!isVisible(node)) continue;
        const text = normalizeSpaces(node.innerText || node.textContent || "");
        if (text.length < 20) continue;

        let parseable = false;
        if (typeof parseManualRecordFromElement === "function") {
          try {
            parseable = !!parseManualRecordFromElement(node);
          } catch (e) {}
        }

        if (!parseable) {
          const hasSignal =
            /\b(phone|fax|email|address|suite|street|road|avenue|ave|blvd|drive|dr|zip)\b/i.test(text) ||
            /\d{3}/.test(text);
          if (!hasSignal) continue;
        }

        cards.push(node);
      }
    }
    return cards;
  }

  function hasVisibleNoResultsState() {
    const selectors = [
      "#results-count",
      "#sales-rep-locator-results",
      "[id*='results']",
      "[class*='results']",
      "[class*='locator-results']"
    ];
    const noResultsRe =
      /\bno results?\b|\b0 results?\b|\bnothing found\b|\bno locations?\b|\bno records?\b|\bno reps?\b/i;

    for (const selector of selectors) {
      let nodes = [];
      try {
        nodes = Array.from(document.querySelectorAll(selector));
      } catch (e) {
        nodes = [];
      }
      for (const node of nodes) {
        if (!node || !isVisible(node)) continue;
        const text = normalizeSpaces(node.innerText || node.textContent || "");
        if (!text) continue;
        if (noResultsRe.test(text)) return true;
      }
    }
    return false;
  }

  async function waitForPreviewResultState(timeoutMs = PREVIEW_RESULTS_WAIT_MS) {
    const deadline = Date.now() + Math.max(2500, Number(timeoutMs) || PREVIEW_RESULTS_WAIT_MS);
    while (Date.now() < deadline) {
      const cards = getVisiblePreviewResultCards();
      if (cards.length) {
        return { state: "cards", cardCount: cards.length };
      }
      if (hasVisibleNoResultsState()) {
        return { state: "empty", cardCount: 0 };
      }
      await sleep(250);
    }
    return { state: "timeout", cardCount: 0 };
  }

  async function selectOptionWithTimeout(adapter, value, text, timeoutMs, contextLabel) {
    if (!adapter || typeof adapter.selectOption !== "function") {
      return { applied: null, timedOut: false, failed: true };
    }

    const waitMs = Math.max(1000, Number(timeoutMs) || SELECT_OPTION_TIMEOUT_MS);
    let timer = null;
    const timeoutToken = { __timeout: true };
    const label = contextLabel || "Dropdown";

    const guardedSelection = Promise.resolve()
      .then(() => adapter.selectOption(value, text))
      .then((applied) => ({ ok: true, applied }))
      .catch((err) => ({ ok: false, err }));

    try {
      const winner = await Promise.race([
        guardedSelection,
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(timeoutToken), waitMs);
        })
      ]);

      if (winner === timeoutToken) {
        log(`${label}: option selection exceeded ${waitMs}ms. Treating as no option and continuing.`);
        return { applied: null, timedOut: true, failed: true };
      }

      if (!winner.ok) {
        log(`${label}: option selection failed.`);
        return { applied: null, timedOut: false, failed: true, error: winner.err };
      }

      return { applied: winner.applied || null, timedOut: false, failed: !winner.applied };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }


  // =========================================================================
  // ADAPTER 1: NATIVE (Uses strict V1 Logic)
  // =========================================================================
  function makeNativeSelectAdapter(selectEl, selector) {
    function getUsableOptions() {
      return v1_getUsableOptions(selectEl);
    }

    function selectOption(value, text) {
      return v1_setSelectToOption(selectEl, value, text);
    }

    function selectOptionSilently(value, text) {
      if (!selectEl) return null;
      const options = Array.from(selectEl.options || []);
      if (!options.length) return null;

      let target =
        (value && options.find((o) => o.value === value)) ||
        (text && options.find((o) => normalizeSpaces(o.text) === normalizeSpaces(text)));
      if (!target) {
        target = options.find((o) => o.value && normalizeSpaces(o.text));
      }
      if (!target) return null;

      const idx = options.indexOf(target);
      try { selectEl.focus?.(); } catch (e) {}
      selectEl.selectedIndex = idx;
      target.selected = true;
      selectEl.value = target.value;

      return {
        value: target.value,
        text: (target.text || "").trim()
      };
    }

    function summarize(index) {
      const texts = getUsableOptions().map((o) => o.text);
      const sample = texts.slice(0, 8);
      let msg =
        `Dropdown #${index} selected.\n` +
        `Type: native dropdown\n` +
        `I found ${texts.length} usable options.\n\n` +
        `Example values:\n` +
        (sample.length ? sample.join(", ") : "(no visible options)");
      if (texts.length > sample.length) msg += `\n… and ${texts.length - sample.length} more.`;
      alertOnce(msg);
      return true;
    }

    return {
      kind: "native",
      selector,
      rootEl: selectEl,
      summarize,
      getUsableOptions,
      selectOption,
      selectOptionSilently
    };
  }


  // =========================================================================
  // ADAPTER 2: CUSTOM WIDGETS (Uses heavy V1.6 logic)
  // =========================================================================
  function isProbablyCustomDropdown(el) {
    if (!el) return false;
    if (el.tagName === "SELECT") return false;

    const role = (el.getAttribute?.("role") || "").toLowerCase();
    const ariaHaspopup = (el.getAttribute?.("aria-haspopup") || "").toLowerCase();
    const ariaExpanded = el.getAttribute?.("aria-expanded");
    const cls = (el.className || "").toString().toLowerCase();

    if (role === "combobox" || role === "listbox") return true;
    if (ariaHaspopup === "listbox" || ariaHaspopup === "menu") return true;
    if (ariaExpanded === "true" || ariaExpanded === "false") return true;

    if (
      cls.includes("react-select") ||
      cls.includes("select2") ||
      cls.includes("dropdown") ||
      cls.includes("multiselect") ||
      cls.includes("chosen")
    ) {
      return true;
    }

    const tag = el.tagName;
    if (tag === "BUTTON") return true;
    if ((tag === "DIV" || tag === "SPAN") && styleLooksClickable(el)) return true;
    if (tag === "INPUT") return true;

    return false;
  }

  function isAntSelectElement(el) {
    if (!el) return false;
    if (el.closest?.(".ant-select")) return true;
    const cls = (el.className || "").toString().toLowerCase();
    if (cls.includes("ant-select")) return true;
    const controls = (el.getAttribute?.("aria-controls") || "").toLowerCase();
    const owns = (el.getAttribute?.("aria-owns") || "").toLowerCase();
    if (/rc_select_/.test(controls) || /rc_select_/.test(owns)) return true;
    return false;
  }

  function resolveCustomDropdownTrigger(el) {
    if (!el) return null;

    // Ant Design select: the input is often readonly + opacity 0; click the visible selector.
    const antRoot = el.closest?.(".ant-select");
    if (antRoot) {
      return antRoot.querySelector?.(".ant-select-selector") || antRoot;
    }

    const role = (el.getAttribute?.("role") || "").toLowerCase();
    if (role === "combobox") {
      const host = el.closest?.("[class*='select'], [class*='dropdown'], [role='combobox']");
      if (host) return host;
    }

    return el;
  }

  function getDropdownControlIds(triggerEl, actionEl) {
    const ids = new Set();
    const roots = [triggerEl, actionEl].filter(Boolean);
    for (const root of roots) {
      const candidates = [root].concat(Array.from(root.querySelectorAll?.("[role='combobox'], input[aria-controls], input[aria-owns]") || []));
      for (const node of candidates) {
        const controls = (node.getAttribute?.("aria-controls") || "").trim();
        const owns = (node.getAttribute?.("aria-owns") || "").trim();
        if (controls) ids.add(controls);
        if (owns) ids.add(owns);
      }
    }
    return Array.from(ids);
  }

  function findOpenOptionsContainer(triggerEl, actionEl) {
    const controlIds = getDropdownControlIds(triggerEl, actionEl);
    for (const id of controlIds) {
      const c = document.getElementById(id);
      if (c && isVisible(c)) return c;
    }

    const listboxes = Array.from(document.querySelectorAll('[role="listbox"]'));
    const visibleListbox = listboxes.find(isVisible);
    if (visibleListbox) return visibleListbox;

    const libraryCandidates = [
      ".select2-container--open .select2-results__options",
      ".select2-dropdown",
      ".react-select__menu",
      ".react-select__menu-list",
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden)",
      ".ant-select-dropdown",
      ".ant-select-item-group",
      ".dropdown-menu.show",
      ".dropdown-menu[style*='display: block']",
      ".chosen-container .chosen-drop",
      ".chosen-container-active .chosen-drop",
    ];
    for (const sel of libraryCandidates) {
      const el = document.querySelector(sel);
      if (el && isVisible(el)) return el;
    }

    const panels = Array.from(document.querySelectorAll("ul, div, section"))
      .filter(isVisible)
      .filter((n) => {
        const role = (n.getAttribute?.("role") || "").toLowerCase();
        if (role === "listbox" || role === "menu") return true;
        const cls = (n.className || "").toString().toLowerCase();
        return cls.includes("menu") || cls.includes("dropdown") || cls.includes("options");
      });

    if (!panels.length) return null;

    const tr = (actionEl || triggerEl).getBoundingClientRect?.();
    if (!tr) return panels[0];

    panels.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      const da = Math.abs(ra.top - tr.bottom) + Math.abs(ra.left - tr.left);
      const db = Math.abs(rb.top - tr.bottom) + Math.abs(rb.left - tr.left);
      return da - db;
    });

    return panels[0] || null;
  }

  function isDropdownAlreadyOpen(triggerEl, actionEl) {
    return !!findOpenOptionsContainer(triggerEl, actionEl);
  }

  function getVisibleAntDropdownRoots() {
    const roots = Array.from(document.querySelectorAll(".ant-select-dropdown"));
    return roots.filter((el) => {
      if (!el) return false;
      if (el.classList?.contains("ant-select-dropdown-hidden")) return false;
      if (isVisible(el)) return true;
      const text = normalizeSpaces(el.innerText || el.textContent || "");
      return !!text;
    });
  }

  function extractOptionsFromContainer(container) {
    if (!container) return [];

    const isAntContainer =
      container.closest?.(".ant-select-dropdown") ||
      (container.className || "").toString().toLowerCase().includes("ant-select") ||
      /^rc_select_/i.test(container.id || "");

    let optionEls = [];
    if (isAntContainer) {
      optionEls = Array.from(
        container.querySelectorAll(
          ".ant-select-item-option, .ant-select-item-option-content"
        )
      );

      // Ant portals can attach visible options outside the ARIA listbox node.
      if (!optionEls.length) {
        for (const root of getVisibleAntDropdownRoots()) {
          optionEls.push(
            ...Array.from(
              root.querySelectorAll(".ant-select-item-option, .ant-select-item-option-content")
            )
          );
        }
      }
    }

    if (!optionEls.length) {
      optionEls = Array.from(container.querySelectorAll('[role="option"]'));
    }

    if (!optionEls.length) {
      optionEls = Array.from(
        container.querySelectorAll(
          "li, [data-value], [data-testid*='option']"
        )
      );
    }

    const opts = optionEls
      .map((el) => {
        const host = el.closest?.("[role='option'], .ant-select-item-option") || el;
        const text = normalizeSpaces(host.innerText || host.textContent || el.innerText || el.textContent || "");
        const value =
          host.getAttribute?.("data-value") ||
          host.getAttribute?.("data-id") ||
          host.getAttribute?.("value") ||
          text;
        const disabled =
          host.getAttribute?.("aria-disabled") === "true" ||
          (host.className || "").toString().toLowerCase().includes("disabled");
        const inVisibleAntDropdown =
          !!host.closest?.(".ant-select-dropdown:not(.ant-select-dropdown-hidden)") ||
          !!el.closest?.(".ant-select-dropdown:not(.ant-select-dropdown-hidden)");
        const visible = isVisible(host) || isVisible(el) || inVisibleAntDropdown;
        return { el: host, text, value, disabled, visible };
      })
      .filter((o) => o.text && !/select/i.test(o.text) && o.visible && !o.disabled);

    const seen = new Set();
    const deduped = [];
    for (const o of opts) {
      const key = `${o.value}::${o.text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(o);
    }
    return deduped;
  }

  function makeCustomWidgetAdapter(triggerEl, selector) {
    const actionEl = resolveCustomDropdownTrigger(triggerEl) || triggerEl;
    const isAntSelect = isAntSelectElement(triggerEl) || isAntSelectElement(actionEl);
    let lastNoOptionsState = false;
    let lastBlankState = false;

    function dispatchPointerSequence(el) {
      if (!el) return;
      const r = el.getBoundingClientRect?.();
      const x = r ? r.left + r.width / 2 : 10;
      const y = r ? r.top + r.height / 2 : 10;
      const opts = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y };

      try { el.dispatchEvent(new PointerEvent("pointerdown", opts)); } catch (e) {}
      try { el.dispatchEvent(new MouseEvent("mousedown", opts)); } catch (e) {}
      try { el.dispatchEvent(new PointerEvent("pointerup", opts)); } catch (e) {}
      try { el.dispatchEvent(new MouseEvent("mouseup", opts)); } catch (e) {}
      try { el.dispatchEvent(new MouseEvent("click", opts)); } catch (e) {}
    }

    function dispatchKeyboardOpen(el) {
      if (!el) return;
      try {
        el.dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", bubbles: true })
        );
      } catch (e) {}
    }

    function inspectNoOptionsState(container) {
      const raw = normalizeSpaces(container?.innerText || container?.textContent || "");
      const text = raw.toLowerCase();
      const explicitNoOptions =
        /\bno options?\b|\bno results?\b|\bnothing found\b|\bnot found\b|\bno data\b|\bempty\b/.test(text) ||
        !!container?.querySelector?.(
          ".ant-select-item-empty, .select2-results__message, .no-options, .no-results, [class*='no-option'], [class*='no-result'], [class*='empty']"
        );
      const blankState = raw.length === 0;
      return {
        explicitNoOptions: !!explicitNoOptions,
        blankState
      };
    }

    async function getOptionsContainer(maxWaitMs = 1400) {
      const deadline = Date.now() + Math.max(240, Number(maxWaitMs) || 1400);
      while (Date.now() < deadline) {
        const c = findOpenOptionsContainer(triggerEl, actionEl);
        if (c) {
          const opts = extractOptionsFromContainer(c);
          if (opts.length) return c;
          const noOptionsState = inspectNoOptionsState(c);
          if (noOptionsState.explicitNoOptions || noOptionsState.blankState) return c;

          // Ant fallback: container can be ARIA-only while options are in portal.
          for (const antRoot of getVisibleAntDropdownRoots()) {
            const antOpts = extractOptionsFromContainer(antRoot);
            if (antOpts.length) return antRoot;
            const antNoOptions = inspectNoOptionsState(antRoot);
            if (antNoOptions.explicitNoOptions || antNoOptions.blankState) return antRoot;
          }
        }
        await sleep(120);
      }
      return null;
    }

    async function openUntilOptionsVisible(timeoutMs = SELECT_OPTION_TIMEOUT_MS) {
      const deadline = Date.now() + Math.max(1000, Number(timeoutMs) || SELECT_OPTION_TIMEOUT_MS);

      if (isDropdownAlreadyOpen(triggerEl, actionEl)) {
        const existing = await getOptionsContainer(Math.min(1200, Math.max(240, deadline - Date.now())));
        if (existing) return existing;
      }

      for (let attempt = 0; attempt < 8 && Date.now() < deadline; attempt++) {
        try { actionEl.scrollIntoView?.({ block: "center", inline: "center" }); } catch (e) {}
        try { actionEl.focus?.(); } catch (e) {}

        if (isAntSelect) {
          // Avoid open/close flicker on Ant widgets: one click + keyboard nudge.
          clickElement(actionEl);
          await sleep(180);
          dispatchKeyboardOpen(actionEl);
          await sleep(180);
        } else {
          clickElement(actionEl);
          await sleep(150);
          dispatchPointerSequence(actionEl);
          await sleep(150);
          dispatchKeyboardOpen(actionEl);
          await sleep(200);
        }

        const container = await getOptionsContainer(Math.min(1400, Math.max(240, deadline - Date.now())));
        if (container) {
          const opts = extractOptionsFromContainer(container);
          if (opts && opts.length) return container;
          const noOptionsState = inspectNoOptionsState(container);
          if (noOptionsState.explicitNoOptions || noOptionsState.blankState) return container;
        }

        await sleep(250);
      }
      return null;
    }

    async function getUsableOptionsAsync(timeoutMs = SELECT_OPTION_TIMEOUT_MS) {
      lastNoOptionsState = false;
      lastBlankState = false;

      const container = await openUntilOptionsVisible(timeoutMs);
      if (!container) return [];
      const opts = extractOptionsFromContainer(container);
      if (!opts.length) {
        const state = inspectNoOptionsState(container);
        lastNoOptionsState = !!state.explicitNoOptions;
        lastBlankState = !!state.blankState;
      }
      return opts.map((o) => ({ value: o.value, text: o.text }));
    }

    async function selectOption(value, text) {
      const container = await openUntilOptionsVisible();
      if (!container) return null;

      const opts = extractOptionsFromContainer(container);
      if (!opts.length) return null;

      let target =
        (value && opts.find((o) => o.value === value)) ||
        (text && opts.find((o) => normalizeSpaces(o.text) === normalizeSpaces(text)));

      if (!target && (value || text)) return null;
      if (!target) target = opts[0];
      if (!target) return null;

      try { target.el.scrollIntoView?.({ block: "nearest" }); } catch (e) {}
      dispatchPointerSequence(target.el);
      await sleep(120);

      try { triggerEl.dispatchEvent(new Event("change", { bubbles: true })); } catch (e) {}
      try { actionEl.dispatchEvent(new Event("change", { bubbles: true })); } catch (e) {}

      return { value: target.value, text: target.text };
    }

    async function summarize(index) {
      const opts = await getUsableOptionsAsync();
      const texts = opts.map((o) => o.text);
      const sample = texts.slice(0, 8);
      let msg =
        `Dropdown #${index} selected.\n` +
        `Type: ${isAntSelect ? "Ant Design Select" : "custom widget"}\n` +
        `I found ${texts.length} usable options.\n\n` +
        `Example values:\n` +
        (sample.length ? sample.join(", ") : "(no visible options)");
      if (texts.length > sample.length) msg += `\n… and ${texts.length - sample.length} more.`;
      alertOnce(msg);
      return true;
    }

    return {
      kind: isAntSelect ? "ant-select" : "custom",
      selector,
      rootEl: actionEl,
      summarize,
      getUsableOptionsAsync,
      hasNoOptionsState: () => lastNoOptionsState,
      hasBlankOptionsState: () => lastBlankState,
      selectOption,
    };
  }

  // =========================================================================
  // MAIN WIZARD & SCRAPING LOGIC
  // =========================================================================
  async function buildDropdownAdapterFromPick({ element, selector }, indexForUX) {
    if (!element) return null;

    // --- THIS IS THE SWITCH ---
    if (element.tagName === "SELECT") {
      const adapter = makeNativeSelectAdapter(element, selector);
      adapter.summarize(indexForUX);
      return adapter;
    }

    if (isProbablyCustomDropdown(element)) {
      const adapter = makeCustomWidgetAdapter(element, selector);
      await adapter.summarize(indexForUX);
      return adapter;
    }

    alertOnce("That element doesn't look like a supported dropdown.");
    return null;
  }

  async function runGuidedDropdownExtractionMulti(
    dropdownAdapters,
    recordsContainerSelector,
    recordsItemSelector,
    submitSelector,
    paginationSelector
  ) {
    if (!dropdownAdapters.length) {
      alertOnce("No dropdowns were selected.");
      return [];
    }

    const optionCapWarningShown = new Set();

    function getSyncedStatusCount(records, fallbackCount) {
      try {
        if (Array.isArray(records)) {
          if (typeof cleanAndDedupeRecords === "function") {
            return cleanAndDedupeRecords(records).length;
          }
          return records.length;
        }
      } catch (e) {}
      return Number(fallbackCount) || 0;
    }

    function normalizeOptionSet(options, max = MAX_OPTIONS_PER_DROPDOWN) {
      const list = Array.isArray(options) ? options : [];
      const seen = new Set();
      const out = [];
      for (const opt of list) {
        if (!opt) continue;
        const value = normalizeSpaces(opt.value);
        const text = normalizeSpaces(opt.text);
        if (!value && !text) continue;
        const key = `${value}::${text}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ value: opt.value, text: opt.text });
      }
      return {
        options: out.slice(0, max),
        totalUnique: out.length,
        truncated: out.length > max
      };
    }

    async function getOptionsForAdapter(adapter, level, timeoutMs) {
      if (!adapter) return [];
      const raw =
        adapter.kind === "native"
          ? adapter.getUsableOptions()
          : await adapter.getUsableOptionsAsync(timeoutMs);
      const normalized = normalizeOptionSet(raw, MAX_OPTIONS_PER_DROPDOWN);

      if (normalized.truncated) {
        const levelNum = Number.isFinite(Number(level)) ? Number(level) + 1 : 1;
        const warnKey = `${adapter.selector || adapter.kind || "dropdown"}::${levelNum}`;
        if (!optionCapWarningShown.has(warnKey)) {
          optionCapWarningShown.add(warnKey);
          alertOnce(
            `Dropdown level ${levelNum} has ${normalized.totalUnique} options. ` +
            `Using first ${MAX_OPTIONS_PER_DROPDOWN}.`
          );
        }
      }

      return normalized.options;
    }

    async function getOptionsForAdapterWithRetry(adapter, level) {
      const waitBudgetMs = level > 0 ? DEPENDENT_OPTIONS_WAIT_MS : SELECT_OPTION_TIMEOUT_MS;
      const deadline = Date.now() + waitBudgetMs;

      let options = await getOptionsForAdapter(adapter, level, waitBudgetMs);
      if (options.length) return options;
      if (adapter?.hasNoOptionsState?.() || adapter?.hasBlankOptionsState?.()) {
        log(`Dropdown level ${level + 1}: no options state detected; skipping wait.`);
        return [];
      }

      while (Date.now() < deadline) {
        await sleep(220);
        const remaining = Math.max(220, deadline - Date.now());
        options = await getOptionsForAdapter(adapter, level, Math.min(900, remaining));
        if (options.length) return options;
        if (adapter?.hasNoOptionsState?.() || adapter?.hasBlankOptionsState?.()) {
          log(`Dropdown level ${level + 1}: no options state detected; skipping retry.`);
          return [];
        }
      }

      log(`Dropdown level ${level + 1}: options remained empty after waiting.`);
      return options;
    }

    function areAllDropdownAdaptersNative(dropdowns) {
      const list = Array.isArray(dropdowns) ? dropdowns : [];
      return list.length > 0 && list.every((d) => d?.adapter?.kind === "native");
    }

    function buildGetFormSubmitUrl(submitSelector) {
      if (!submitSelector) return "";
      const submitEl = resolveSubmitElement(submitSelector);
      if (!submitEl) return "";

      const form = submitEl.form || submitEl.closest?.("form");
      if (!form) return "";

      const method = normalizeSpaces(form.getAttribute?.("method") || form.method || "get").toLowerCase();
      if (method && method !== "get") return "";

      let targetUrl = null;
      try {
        targetUrl = new URL(form.getAttribute?.("action") || form.action || window.location.href, window.location.href);
      } catch (e) {
        return "";
      }
      if (!targetUrl) return "";

      targetUrl.search = "";

      let formData = null;
      try {
        formData = new FormData(form);
      } catch (e) {
        return "";
      }

      for (const pair of formData.entries()) {
        const key = normalizeSpaces(pair?.[0]);
        if (!key) continue;
        const value = normalizeSpaces(pair?.[1]);
        if (!value) continue;
        targetUrl.searchParams.set(key, value);
      }

      return targetUrl.href;
    }

    async function clickSubmitWithoutNavigation(submitSelector) {
      if (!submitSelector) return false;
      const submitEl = resolveSubmitElement(submitSelector);
      if (!submitEl) return false;

      const form = submitEl.form || submitEl.closest?.("form");
      let submitBlocked = false;
      const onSubmitCapture = (event) => {
        submitBlocked = true;
        try { event.preventDefault(); } catch (e) {}
        try { event.stopPropagation(); } catch (e) {}
      };

      if (form) {
        try { form.addEventListener("submit", onSubmitCapture, true); } catch (e) {}
      }

      try {
        clickElement(submitEl);
        await sleep(180);
      } finally {
        if (form) {
          try { form.removeEventListener("submit", onSubmitCapture, true); } catch (e) {}
        }
      }

      return submitBlocked || !!form;
    }

    const dropdowns = [];
    for (let i = 0; i < dropdownAdapters.length; i++) {
      const ad = dropdownAdapters[i];
      const options = await getOptionsForAdapter(ad, i);
      dropdowns.push({ adapter: ad, initialOptions: options });
    }

    if (!dropdowns.length || !dropdowns[0].initialOptions.length) {
      alertOnce("No usable dropdown options were found.");
      return [];
    }

    const maxCombinations = 3000;
    let totalCombosRaw = 1;
    dropdowns.forEach((d) => (totalCombosRaw *= Math.max(1, d.initialOptions.length || 0)));
    const totalCombos = Math.max(1, Math.min(totalCombosRaw, maxCombinations));
    let combosVisited = 0;
    const seenKeys = new Set();
    const allRecords = [];
    const processedCombinationKeys = new Set();
    let emptyFilterCount = 0;   // Gap 3: track filters that produced no results
    let skippedFilterCount = 0; // Gap 2: track skipped combos due to no options

    // GAP 1: Warn the user when the raw combination count exceeds the cap so
    // they know the scrape will be truncated rather than failing silently.
    if (totalCombosRaw > maxCombinations) {
      alertOnce(
        `This search has ${totalCombosRaw.toLocaleString()} filter combinations. ` +
        `The scraper will cover the first ${maxCombinations.toLocaleString()} automatically. ` +
        `To scrape more, narrow the dropdowns or run multiple sessions.`,
        { tone: "warning", durationMs: 7000 }
      );
    }

    // GAP 2: Count how many dropdowns were already marked skip from setup.
    const preSkippedAdapters = dropdownAdapters.filter((ad) => !!ad?.skipForNow);
    if (preSkippedAdapters.length) {
      setDropdownLiveDetail(
        `Note: ${preSkippedAdapters.length} dropdown(s) skipped from setup (no options found). Will attempt retry after main scrape.`
      );
    }

    updateStatusOverlay(
      0,
      "Starting dropdown scrape...",
      `Dropdowns: ${dropdowns.length} | Planned filters: ${totalCombos} | Locations so far: ${getSyncedStatusCount(allRecords, seenKeys.size)}`
    );
    setDropdownLiveDetail(
      `Preparing filter combinations | Dropdowns: ${dropdowns.length} | Planned filters: ${totalCombos}`
    );

    // GAP 4 + 5: Helper to sync allRecords into currentScrapeRecordsRef
    // incrementally so that (a) pausing shows actual progress and (b) cancelling
    // surfaces the records collected up to the point of cancellation.
    function syncPartialRecords() {
      try {
        const cleaned = typeof cleanAndDedupeRecords === "function"
          ? cleanAndDedupeRecords(allRecords)
          : allRecords.slice();
        currentScrapeRecordsRef = Array.isArray(cleaned) ? cleaned : allRecords.slice();
      } catch (e) {
        currentScrapeRecordsRef = allRecords.slice();
      }
    }

    async function traverse(level, labels) {
      if (level >= dropdowns.length) {
        if (combosVisited >= maxCombinations) return;

        const label = labels.join(" / ") || "filter";
        const comboKey = normalizeSpaces(label).toLowerCase();
        if (comboKey && processedCombinationKeys.has(comboKey)) {
          return;
        }
        if (comboKey) processedCombinationKeys.add(comboKey);

        combosVisited++;
        const percent = (combosVisited / totalCombos) * 100;

        const currentTotal = getSyncedStatusCount(allRecords, seenKeys.size);
        const pendingFilters = Math.max(0, totalCombos - combosVisited);
        updateStatusOverlay(
          percent,
          `Scraping filter ${combosVisited} of ${totalCombos}`,
          `Current filter: ${label} | Locations so far: ${currentTotal}`
        );
        setDropdownLiveDetail(
          `Checked filter ${combosVisited} of ${totalCombos} | Pending ${pendingFilters} | Locations so far: ${currentTotal}`
        );

        let fetchStartUrl = "";
        const canUseGetFormFetch =
          !!submitSelector &&
          areAllDropdownAdaptersNative(dropdowns) &&
          typeof scrapeAllPagesByFetching === "function";

        if (submitSelector) {
          setDropdownLiveDetail(
            `Applying filter ${combosVisited} of ${totalCombos} via GO/Search...`
          );
          if (canUseGetFormFetch) {
            await clickSubmitWithoutNavigation(submitSelector);
            fetchStartUrl = buildGetFormSubmitUrl(submitSelector);
            if (fetchStartUrl) {
              log(`Dropdown combo via GET fetch submit: ${fetchStartUrl}`);
            }
          }

          if (!fetchStartUrl) {
            const btn = resolveSubmitElement(submitSelector);
            if (btn) {
              clickElement(btn);
              setDropdownLiveDetail(
                `Submitted filter ${combosVisited} of ${totalCombos}; waiting for results refresh...`
              );
              if (typeof waitForContainerUpdate === "function") {
                await waitForContainerUpdate(recordsContainerSelector, 5000);
              }
              await sleep(500);
            } else {
              setDropdownLiveDetail(
                `GO/Search button unavailable for filter ${combosVisited} of ${totalCombos}; waiting fallback.`
              );
              await sleep(2000);
            }
          }
        } else {
          setDropdownLiveDetail(
            `Filter ${combosVisited} of ${totalCombos} selected; waiting for results refresh...`
          );
          if (typeof waitForContainerUpdate === "function") {
            await waitForContainerUpdate(recordsContainerSelector, 4000);
          } else {
            await sleep(1600);
          }
        }

        if (fetchStartUrl) {
          try {
            const recs = await scrapeAllPagesByFetching({
              filterLabel: label,
              seenKeys,
              containerSelector: recordsContainerSelector,
              itemSelector: recordsItemSelector,
              maxPages: 200,
              pagerSelector: paginationSelector,
              startUrl: fetchStartUrl
            });
            allRecords.push(...recs);
            return;
          } catch (e) {
            const msg = e?.message || String(e || "unknown fetch error");
            log(`Dropdown filter "${label}": fetch pagination failed (${msg}). Falling back to DOM scrape.`);
            setDropdownLiveDetail(
              `Fetch scrape failed for "${label}" | Falling back to live DOM scraping.`
            );
          }
        }

        try {
          const recs = await scrapeAllPagesForCurrentFilter(
            label,
            seenKeys,
            recordsContainerSelector,
            recordsItemSelector,
            paginationSelector,
            200,
            { allowManualFallback: true }
          );
          allRecords.push(...recs);
          // GAP 3: Track filters that produced no results so we can warn at end.
          if (!recs || recs.length === 0) {
            emptyFilterCount++;
          }
        } catch (e) {
          const msg = e?.message || String(e || "unknown scrape error");
          log(`Dropdown filter "${label}": scrape failed (${msg}). Continuing with next filter.`);
          setDropdownLiveDetail(
            `Scrape failed for "${label}" | Continuing with next filter.`
          );
          emptyFilterCount++;
        }
        // GAP 4+5: Sync partial results so pause preview and cancel export work.
        syncPartialRecords();
        return;
      }

      const d = dropdowns[level];
      const levelOptions =
        level === 0
          ? d.initialOptions
          : await getOptionsForAdapterWithRetry(d.adapter, level);

      if (!levelOptions.length) {
        log(`Dropdown level ${level + 1}: no usable options after parent selection.`);
        setDropdownLiveDetail(
          `Dropdown level ${level + 1}: no options for ${labels.join(" / ") || "current path"}; skipping child level.`
        );
        if (level > 0 && labels.length) {
          // Keep scraping parent-level combinations when a child dropdown has no values.
          await traverse(dropdowns.length, labels);
        }
        return;
      }

      for (const opt of levelOptions) {
        if (combosVisited >= maxCombinations) return;

        const currentPath = labels.concat(opt.text).join(" / ");
        const pendingFilters = Math.max(0, totalCombos - combosVisited);
        updateStatusOverlay(
          Math.min(99, (combosVisited / totalCombos) * 100),
          "Selecting filters...",
          `Current filter: ${currentPath} | Locations so far: ${getSyncedStatusCount(allRecords, seenKeys.size)}`
        );
        setDropdownLiveDetail(
          `Filter ${combosVisited + 1} of ${totalCombos} | Level ${level + 1} of ${dropdowns.length} | Pending ${pendingFilters}`
        );

        log(`Dropdown level ${level + 1}: choosing "${opt.text}"`);
        const selection = await selectOptionWithTimeout(
          d.adapter,
          opt.value,
          opt.text,
          SELECT_OPTION_TIMEOUT_MS,
          `Dropdown level ${level + 1} (${opt.text})`
        );
        if (selection.timedOut) {
          await traverse(dropdowns.length, labels.concat(opt.text));
          continue;
        }
        const applied = selection.applied;
        if (!applied) continue;

        if (typeof waitForContainerUpdate === "function" && recordsContainerSelector) {
          await waitForContainerUpdate(recordsContainerSelector, 3000);
        } else {
          await sleep(1400);
        }

        await traverse(level + 1, labels.concat(applied.text || opt.text));
      }
    }

    await traverse(0, []);

    // GAP 2: Retry any dropdowns that were skipped during setup because their
    // options didn't appear within the timeout.  Re-try them once now that the
    // page has been fully interacted with (options may now be available).
    const skippedAdapters = dropdownAdapters.filter((ad) => !!ad?.skipForNow);
    if (skippedAdapters.length) {
      setDropdownLiveDetail(
        `Retrying ${skippedAdapters.length} previously-skipped dropdown(s)...`
      );
      for (let si = 0; si < skippedAdapters.length; si++) {
        const ad = skippedAdapters[si];
        let retryOpts = [];
        try {
          retryOpts = ad.kind === "native"
            ? (ad.getUsableOptions ? ad.getUsableOptions() : [])
            : await (ad.getUsableOptionsAsync ? ad.getUsableOptionsAsync(FIRST_OPTION_MAX_WAIT_MS) : []);
        } catch (e) {}
        if (retryOpts && retryOpts.length) {
          ad.skipForNow = false;
          ad.skipReason = "";
          setDropdownLiveDetail(`Retry succeeded for skipped dropdown ${si + 1}: ${retryOpts.length} options found. Re-scraping...`);
          // Re-run traverse with just this adapter
          const retryDropdowns = [{ adapter: ad, initialOptions: retryOpts }];
          const savedDropdowns = dropdowns.splice(0, dropdowns.length, ...retryDropdowns);
          try {
            await traverse(0, [`retry-${si + 1}`]);
          } catch (e) {}
          dropdowns.splice(0, dropdowns.length, ...savedDropdowns);
          syncPartialRecords();
        } else {
          setDropdownLiveDetail(`Retry failed for skipped dropdown ${si + 1}: still no options.`);
          skippedFilterCount++;
        }
      }
    }

    // GAP 3: If a significant portion of filters returned no results,
    // warn the user so they know the submit/filter setup may need review.
    if (emptyFilterCount > 0 && combosVisited > 0) {
      const pct = Math.round((emptyFilterCount / combosVisited) * 100);
      if (pct >= 30) {
        alertOnce(
          `${emptyFilterCount} of ${combosVisited} filter combinations returned no results (${pct}%). ` +
          `If this is unexpected, check your GO/Search button or results container setup.`,
          { tone: "warning", durationMs: 7000 }
        );
      }
    }

    const finalCount =
      typeof cleanAndDedupeRecords === "function"
        ? cleanAndDedupeRecords(allRecords).length
        : allRecords.length;
    updateStatusOverlay(
      100,
      "Dropdown scrape finished.",
      `Checked ${Math.min(combosVisited, totalCombos)} of ${totalCombos} filters | Total locations: ${finalCount}`
    );
    setDropdownLiveDetail(
      `Completed dropdown scrape | Filters checked: ${Math.min(combosVisited, totalCombos)} of ${totalCombos} | Total locations: ${finalCount}`
    );
    return allRecords;
  }

  function startDropdownWizard() {
    const dropdownAdapters = [];
    let recordsContainerSelector = null;
    let recordsItemSelector = null;
    let dropdownSubmitSelector = null;
    let paginationSelector = null;
    dropdownSetupRuntime.phase = "pickDropdown";
    dropdownSetupRuntime.dropdownCount = 0;
    dropdownSetupRuntime.needsSubmitButton = null;
    dropdownSetupRuntime.hasPagination = null;
    publishDropdownSetupState("pickDropdown", {
      dropdownCount: 0,
      needsSubmitButton: null,
      hasPagination: null
    });

    function markDropdownTemporarilySkipped(adapter, index, reason) {
      if (!adapter) return;
      adapter.skipForNow = true;
      adapter.skipReason = reason || `No options detected within ${Math.round(FIRST_OPTION_MAX_WAIT_MS / 1000)}s`;
      updateStatusOverlay?.(
        Math.min(92, 8 + index * 5),
        `Dropdown #${index} configured`,
        `Skipped for now: ${adapter.skipReason}`
      );
      setDropdownLiveDetail(`Dropdown #${index} skipped for now | ${adapter.skipReason}`);
    }

    function hasUsableNativeSelection(adapter) {
      const selectEl = adapter?.rootEl;
      if (!selectEl || adapter?.kind !== "native") return false;
      const selectedOption = selectEl.options?.[selectEl.selectedIndex] || null;
      const value = normalizeSpaces(selectEl.value || selectedOption?.value || "");
      const text = normalizeSpaces(selectedOption?.text || "");
      if (!value) return false;
      if (!text) return false;
      if (/\bselect\b|\bchoose\b|\bplease select\b/i.test(text)) return false;
      return true;
    }

    async function ensureNativeSelectionCommitted(adapter, index) {
      if (!adapter || adapter.kind !== "native") return true;
      if (hasUsableNativeSelection(adapter)) {
        emitInputAndChange(adapter.rootEl);
        return true;
      }

      const usable = adapter.getUsableOptions ? adapter.getUsableOptions() : [];
      const firstOpt = usable && usable.length ? usable[0] : null;
      if (!firstOpt) {
        markDropdownTemporarilySkipped(adapter, index, "No usable options available right now");
        return false;
      }

      const selection = await selectOptionWithTimeout(
        adapter,
        firstOpt.value,
        firstOpt.text,
        SELECT_OPTION_TIMEOUT_MS,
        `Dropdown #${index} re-apply`
      );
      const applied = selection?.applied || null;
      if (applied) {
        emitInputAndChange(adapter.rootEl);
        return true;
      }

      if (typeof adapter.selectOptionSilently === "function") {
        const fallback = adapter.selectOptionSilently(firstOpt.value, firstOpt.text);
        if (fallback) {
          emitInputAndChange(adapter.rootEl);
          return true;
        }
      }

      return false;
    }

    async function autoSelectFirstOptionImmediately(adapter, index) {
      if (!adapter) return null;
      let firstOpt = null;

      try {
        if (adapter.kind === "native") {
          const usable = adapter.getUsableOptions ? adapter.getUsableOptions() : [];
          firstOpt = usable && usable.length ? usable[0] : null;
        } else {
          const opts = adapter.getUsableOptionsAsync
            ? await adapter.getUsableOptionsAsync(FIRST_OPTION_MAX_WAIT_MS)
            : [];
          firstOpt = opts && opts.length ? opts[0] : null;
        }
      } catch (e) {
        firstOpt = null;
      }

      if (!firstOpt) {
        const explicitNoOptions = !!adapter.hasNoOptionsState?.();
        const blankOptions = !!adapter.hasBlankOptionsState?.();
        const reason = explicitNoOptions
          ? "No options available right now"
          : (blankOptions
            ? "Options are blank right now"
            : `No options found within ${Math.round(FIRST_OPTION_MAX_WAIT_MS / 1000)}s`);
        markDropdownTemporarilySkipped(adapter, index, reason);
        log(`Dropdown #${index}: ${reason}.`);
        return null;
      }

      try {
        // Make the action visually close to real user behavior:
        // open/show options first, then click first option.
        if (adapter.kind !== "native" && adapter.getUsableOptionsAsync) {
          await adapter.getUsableOptionsAsync();
          await sleep(450);
        } else if (adapter.kind === "native" && adapter.rootEl) {
          try { adapter.rootEl.focus?.(); } catch (e) {}
          try { adapter.rootEl.click?.(); } catch (e) {}
          await sleep(120);
        }

        let timedOut = false;
        let applied = null;
        const selection = await selectOptionWithTimeout(
          adapter,
          firstOpt.value,
          firstOpt.text,
          SELECT_OPTION_TIMEOUT_MS,
          `Dropdown #${index}`
        );
        timedOut = !!selection.timedOut;
        applied = selection.applied || (timedOut ? { value: firstOpt.value, text: firstOpt.text } : null);
        if (!applied && adapter.kind === "native" && typeof adapter.selectOptionSilently === "function") {
          applied = adapter.selectOptionSilently(firstOpt.value, firstOpt.text);
        }
        if (applied && adapter.kind === "native") {
          emitInputAndChange(adapter.rootEl);
        }
        if (applied) {
          updateStatusOverlay?.(
            Math.min(90, 8 + index * 5),
            `Dropdown #${index} configured`,
            timedOut
              ? `No options after 5s; continuing with ${applied.text || firstOpt.text}`
              : `Auto-selected first option: ${applied.text || firstOpt.text}`
          );
          setDropdownLiveDetail(
            `Dropdown #${index} configured | Selected: ${applied.text || firstOpt.text}`
          );
          await sleep(500);
          return applied;
        }
      } catch (e) {}

      return null;
    }

    function startExtraction() {
      const activeDropdowns = dropdownAdapters.filter((ad) => !ad?.skipForNow);
      publishDropdownSetupState("scraping", {
        dropdownCount: dropdownAdapters.length,
        controls: {
          canPause: true,
          canCancel: true,
          canDownload: false,
          hasRows: false
        }
      });
      setDropdownLiveDetail(
        `Starting dropdown extraction | Active dropdowns: ${activeDropdowns.length} of ${dropdownAdapters.length}`
      );
      runGuidedDropdownExtractionMulti(activeDropdowns, recordsContainerSelector, recordsItemSelector, dropdownSubmitSelector, paginationSelector)
        .then(async (records) => {
          await finishExtraction(records);
          const hasRows = Array.isArray(currentScrapeRecordsRef) && currentScrapeRecordsRef.length > 0;
          publishDropdownSetupState("completed", {
            dropdownCount: dropdownAdapters.length,
            status: {
              badge: "Completed",
              progressPct: 100,
              mainLine: "Dropdown extraction completed."
            },
            controls: {
              canPause: false,
              canCancel: false,
              canDownload: hasRows,
              hasRows: hasRows
            }
          });
        })
        .catch((err) => {
          safeConsoleError(err);
          const msg = err?.message || String(err || "Unknown dropdown extraction error");
          alertOnce("Error: " + msg);
          setDropdownLiveDetail("Dropdown extraction failed.");
          const hasRows = Array.isArray(currentScrapeRecordsRef) && currentScrapeRecordsRef.length > 0;
          publishDropdownSetupState("scraping", {
            dropdownCount: dropdownAdapters.length,
            status: {
              badge: "Needs attention",
              mainLine: "Dropdown extraction failed.",
              subLine: msg
            },
            controls: {
              canPause: false,
              canCancel: false,
              canDownload: hasRows,
              hasRows: hasRows
            }
          });
          hideStatusOverlay?.();
        });
    }

    async function previewFirstOptionsThenContinue() {
      if (!dropdownAdapters.length) return;
      publishDropdownSetupState("previewCheck", {
        dropdownCount: dropdownAdapters.length
      });
      updateStatusOverlay?.(0, "Preparing preview…", "Selecting the first option in each dropdown…");
      setDropdownLiveDetail(
        `Preparing preview | Selecting first options for ${dropdownAdapters.length} dropdowns`
      );

      const chosen = [];
      for (let i = 0; i < dropdownAdapters.length; i++) {
        const ad = dropdownAdapters[i];
        setDropdownLiveDetail(
          `Preview setup | Dropdown ${i + 1} of ${dropdownAdapters.length}`
        );
        if (ad?.skipForNow) {
          chosen.push(`(skipped: ${ad.skipReason || "no options"})`);
          continue;
        }
        let firstOpt = null;
        if (ad.kind === "native") {
          const usable = ad.getUsableOptions();
          firstOpt = usable && usable.length ? usable[0] : null;
        } else {
          const opts = await ad.getUsableOptionsAsync(FIRST_OPTION_MAX_WAIT_MS);
          firstOpt = opts && opts.length ? opts[0] : null;
        }

        if (firstOpt) {
          const previewSelection = await selectOptionWithTimeout(
            ad,
            firstOpt.value,
            firstOpt.text,
            SELECT_OPTION_TIMEOUT_MS,
            `Preview dropdown #${i + 1}`
          );
          if (previewSelection.timedOut) {
            chosen.push(`${firstOpt.text} (no options after 5s)`);
          } else if (previewSelection.applied) {
            if (ad.kind === "native") emitInputAndChange(ad.rootEl);
            chosen.push(previewSelection.applied.text || firstOpt.text);
          } else if (ad.kind === "native" && typeof ad.selectOptionSilently === "function") {
            const fallbackPreview = ad.selectOptionSilently(firstOpt.value, firstOpt.text);
            if (fallbackPreview) {
              emitInputAndChange(ad.rootEl);
              chosen.push(fallbackPreview.text || firstOpt.text);
            } else {
              chosen.push("(skipped)");
            }
          } else {
            chosen.push("(skipped)");
          }
          await sleep(1000);
        } else {
          const explicitNoOptions = !!ad.hasNoOptionsState?.();
          const blankOptions = !!ad.hasBlankOptionsState?.();
          const reason = explicitNoOptions
            ? "No options available right now"
            : (blankOptions
              ? "Options are blank right now"
              : `No options found within ${Math.round(FIRST_OPTION_MAX_WAIT_MS / 1000)}s`);
          markDropdownTemporarilySkipped(ad, i + 1, reason);
          chosen.push(`(skipped: ${reason})`);
        }
      }

      setDropdownLiveDetail("Preview setup | Verifying native dropdown selections before submit...");
      for (let i = 0; i < dropdownAdapters.length; i++) {
        const ad = dropdownAdapters[i];
        if (!ad || ad.skipForNow || ad.kind !== "native") continue;
        await ensureNativeSelectionCommitted(ad, i + 1);
      }
      await sleep(200);

      const getPreviewAdapterOptions = async (adapter) => {
        if (!adapter) return [];
        if (adapter.kind === "native") {
          return adapter.getUsableOptions ? adapter.getUsableOptions() : [];
        }
        return adapter.getUsableOptionsAsync
          ? await adapter.getUsableOptionsAsync(FIRST_OPTION_MAX_WAIT_MS)
          : [];
      };

      const applyPreviewOptionToAdapter = async (adapter, option, contextLabel) => {
        if (!adapter || !option) return null;
        const selection = await selectOptionWithTimeout(
          adapter,
          option.value,
          option.text,
          SELECT_OPTION_TIMEOUT_MS,
          contextLabel
        );
        let applied = selection?.applied || null;
        if (!applied && adapter.kind === "native" && typeof adapter.selectOptionSilently === "function") {
          applied = adapter.selectOptionSilently(option.value, option.text);
        }
        if (applied && adapter.kind === "native") {
          emitInputAndChange(adapter.rootEl);
        }
        return applied;
      };

      const getLastActiveDropdownInfo = async () => {
        for (let i = dropdownAdapters.length - 1; i >= 0; i--) {
          const ad = dropdownAdapters[i];
          if (!ad || ad.skipForNow) continue;
          const options = await getPreviewAdapterOptions(ad);
          if (!options.length) continue;
          return {
            dropdownIndex: i,
            adapter: ad,
            options,
            currentOptionIndex: 0
          };
        }
        return null;
      };

      const runPreviewAttempt = async (reasonLabel) => {
        let state = { state: "unknown", cardCount: 0 };
        if (dropdownSubmitSelector) {
          updateStatusOverlay?.(
            96,
            "Preview ready.",
            "Auto-clicking GO/Search for preview, then checking results visibility."
          );
          setDropdownLiveDetail(
            `Preview attempt (${reasonLabel}) | Clicking GO/Search and waiting for results...`
          );
          const previewSubmit = await waitForEnabledSubmitElement(dropdownSubmitSelector, 7000);
          if (previewSubmit) {
            const submitAction = await clickSubmitForPreview(previewSubmit);
            if (submitAction.preventedNavigation) {
              setDropdownLiveDetail(
                `Preview attempt (${reasonLabel}) | GO/Search clicked in safe mode (navigation prevented).`
              );
            }
            state = await waitForPreviewResultState(PREVIEW_RESULTS_WAIT_MS);
          } else {
            setDropdownLiveDetail("GO/Search unavailable in preview; waiting for manual click.");
          }
        } else {
          setDropdownLiveDetail(`Preview attempt (${reasonLabel}) | Waiting for results visibility...`);
          state = await waitForPreviewResultState(PREVIEW_RESULTS_WAIT_MS);
        }

        if (state.state === "cards") {
          setDropdownLiveDetail(`Preview results visible | Cards visible: ${state.cardCount}`);
        } else if (state.state === "empty") {
          setDropdownLiveDetail("Preview returned no results for current combination.");
        } else {
          setDropdownLiveDetail("Preview results did not appear in time.");
        }
        return state;
      };

      let previewResultState = await runPreviewAttempt("initial");
      const lastDropdownInfo = await getLastActiveDropdownInfo();

      while (true) {
        const stateHint =
          previewResultState.state === "cards"
            ? `Detected cards: ${previewResultState.cardCount}`
            : (previewResultState.state === "empty"
              ? "Detected: no results"
              : "Detected: loading/timeout");

        const visibleNow = await customConfirmFn(
          `Are location cards visible now?\n\n${stateHint}\nCurrent preview: ${chosen.join(" / ")}\n\n` +
          `OK = cards are visible\nCancel = try next option in the last dropdown`,
          {
            title: "Preview Check",
            eyebrow: "Dropdown mode",
            okText: "Yes, cards visible",
            cancelText: "No, try next option"
          }
        );
        if (visibleNow) break;

        if (!lastDropdownInfo || !lastDropdownInfo.adapter) {
          alertOnce(
            "No configurable last dropdown is available for auto-retry.\nPlease adjust filters manually, then click one sample location card."
          );
          break;
        }

        const nextOptionIndex = Number(lastDropdownInfo.currentOptionIndex || 0) + 1;
        if (nextOptionIndex >= lastDropdownInfo.options.length) {
          setDropdownLiveDetail("Preview retry exhausted | No more options in last dropdown.");
          const manualContinue = await customConfirmFn(
            "No more options remain in the last dropdown.\n\n" +
            "Please manually change filters until cards are visible.\n\n" +
            "Click OK to re-check visibility, or Cancel to continue to manual card pick.",
            {
              title: "Preview Check",
              eyebrow: "Dropdown mode",
              okText: "Re-check now",
              cancelText: "Continue anyway"
            }
          );
          if (!manualContinue) break;
          previewResultState = await runPreviewAttempt("manual-recheck");
          continue;
        }

        const nextOption = lastDropdownInfo.options[nextOptionIndex];
        updateStatusOverlay?.(
          98,
          "Preview retry...",
          `Trying last dropdown option ${nextOptionIndex + 1} of ${lastDropdownInfo.options.length}: ${nextOption.text || "(blank)"}`
        );
        setDropdownLiveDetail(
          `Preview retry | Last dropdown option ${nextOptionIndex + 1}/${lastDropdownInfo.options.length}: ${nextOption.text || "(blank)"}`
        );

        const appliedNext = await applyPreviewOptionToAdapter(
          lastDropdownInfo.adapter,
          nextOption,
          `Preview retry dropdown #${lastDropdownInfo.dropdownIndex + 1}`
        );
        if (!appliedNext) {
          setDropdownLiveDetail(
            `Preview retry failed for option ${nextOptionIndex + 1}; trying the next option...`
          );
          lastDropdownInfo.currentOptionIndex = nextOptionIndex;
          continue;
        }

        lastDropdownInfo.currentOptionIndex = nextOptionIndex;
        chosen[lastDropdownInfo.dropdownIndex] = appliedNext.text || nextOption.text || chosen[lastDropdownInfo.dropdownIndex];

        for (let i = 0; i < dropdownAdapters.length; i++) {
          const ad = dropdownAdapters[i];
          if (!ad || ad.skipForNow || ad.kind !== "native") continue;
          await ensureNativeSelectionCommitted(ad, i + 1);
        }
        await sleep(220);
        previewResultState = await runPreviewAttempt(`retry-${nextOptionIndex + 1}`);
      }

      publishDropdownSetupState("pickLocationCard", {
        dropdownCount: dropdownAdapters.length
      });
      const previewSuffix =
        previewResultState.state === "cards"
          ? ` | Preview cards visible: ${previewResultState.cardCount}`
          : (previewResultState.state === "empty" ? " | Preview returned no results" : "");
      updateStatusOverlay?.(100, "Preview ready.", `Preview: ${chosen.join(" / ")}${previewSuffix}`);
      setDropdownLiveDetail("Preview setup complete | Waiting for one sample location card click.");

      startSinglePick(
        "Click one location card in the results.",
        ({ element }) => {
          let containerEl = element?.parentElement || element;
          let inferredItemSelector = null;

          if (typeof findBestCardsContainerFromClick === "function") {
            try {
              const best = findBestCardsContainerFromClick(element);
              if (best && best.containerEl) {
                containerEl = best.containerEl;
                inferredItemSelector = best.itemSelector || null;
              }
            } catch (e) {}
          }

          recordsContainerSelector =
            typeof getElementFingerprint === "function"
              ? getElementFingerprint(containerEl)
              : buildCssSelector(containerEl);
          recordsItemSelector = inferredItemSelector;

          if (typeof askForPaginationSelector === "function") {
            publishDropdownSetupState("paginationCheck", {
              dropdownCount: dropdownAdapters.length
            });
            askForPaginationSelector((sel) => {
              paginationSelector = sel;
              publishDropdownSetupState("scraping", {
                dropdownCount: dropdownAdapters.length,
                hasPagination: !!sel
              });
              startExtraction();
            }, {
              onDecision: (needsPaginationPick) => {
                if (!needsPaginationPick) return;
                publishDropdownSetupState("pickPagination", {
                  dropdownCount: dropdownAdapters.length,
                  hasPagination: true
                });
              }
            });
          } else {
            publishDropdownSetupState("scraping", {
              dropdownCount: dropdownAdapters.length,
              hasPagination: false
            });
            startExtraction();
          }
        },
        { allowPageClick: false }
      );
    }

    async function askForSubmitButtonThenContinue() {
      publishDropdownSetupState("confirmSubmitNeed", {
        dropdownCount: dropdownAdapters.length
      });
      setDropdownLiveDetail("Setup step | Confirm whether GO/Search button is required.");
      const wants = await customConfirmFn(
        "Do you need to click a GO / Search button after changing dropdowns?\n\nClick OK to pick it now, or Cancel if results update automatically."
      );
      if (!wants) {
        publishDropdownSetupState("previewCheck", {
          dropdownCount: dropdownAdapters.length,
          needsSubmitButton: false
        });
        previewFirstOptionsThenContinue();
        return;
      }

      publishDropdownSetupState("pickSubmitButton", {
        dropdownCount: dropdownAdapters.length,
        needsSubmitButton: true
      });

      startSinglePick(
        "Hover over the GO / Search button and click it.",
        ({ element, selector }) => {
          const pickedControl = coerceSubmitControl(element) || element;
          dropdownSubmitSelector =
            pickedControl && typeof getElementFingerprint === "function"
              ? {
                  liveEl: pickedControl,
                  fingerprint: getElementFingerprint(pickedControl),
                  selector: buildCssSelector(pickedControl)
                }
              : selector;
          setDropdownLiveDetail("Submit button captured for preview/extraction.");
          publishDropdownSetupState("previewCheck", {
            dropdownCount: dropdownAdapters.length,
            needsSubmitButton: true
          });
          previewFirstOptionsThenContinue();
        },
        { allowPageClick: false }
      );
    }

    function pickNextDropdown(message) {
      dismissActiveToasts();
      publishDropdownSetupState("pickDropdown", {
        dropdownCount: dropdownAdapters.length
      });
      setDropdownLiveDetail(`Dropdown setup | ${normalizeSpaces(message)}`);
      startSinglePick(
        message,
        ({ element, selector }) => {
          (async () => {
            const adapter = await buildDropdownAdapterFromPick({ element, selector }, dropdownAdapters.length + 1);
            if (!adapter) {
              pickNextDropdown("Hover over a dropdown control and click it.");
              return;
            }
            dropdownAdapters.push(adapter);
            publishDropdownSetupState("confirmAddDropdown", {
              dropdownCount: dropdownAdapters.length
            });
            await autoSelectFirstOptionImmediately(adapter, dropdownAdapters.length);
            if (await customConfirmFn("Add another dropdown?")) {
              pickNextDropdown("Hover over the NEXT dropdown and click it.");
            } else {
              askForSubmitButtonThenContinue();
            }
          })();
        },
        { allowPageClick: false }
      );
    }

    pickNextDropdown("Hover over the FIRST dropdown control (native or custom widget) and click it.");
  }

  // --- Exposed methods (matching V1/V1.6 API expectations) ---
  return {
    getUsableOptions: (el) => v1_getUsableOptions(el),
    setSelectToOption: (el, v, t) => v1_setSelectToOption(el, v, t),
    runGuidedDropdownExtractionMulti,
    startDropdownWizard,
  };
}

// ---------- Manual picker pagination (v2 rebuild) ----------

function normalizePagerText(text) {
  return String(text || "").replace(/\s+/g, " ").trim().toLowerCase();
}

function extractPageInfoFromText(text) {
  const raw = String(text || "").replace(/\s+/g, " ").trim();

  let m = raw.match(/\bpage\s+(\d+)\s+of\s+(\d+)\b/i);
  if (m) return { current: Number(m[1]), total: Number(m[2]) };

  m = raw.match(/\bpage\s+(\d+)\s*\/\s*(\d+)\b/i);
  if (m) return { current: Number(m[1]), total: Number(m[2]) };

  m = raw.match(/\b(\d+)\s*\/\s*(\d+)\b/);
  if (m) return { current: Number(m[1]), total: Number(m[2]) };

  m = raw.match(/\bpage\s+(\d+)\s+out\s+of\s+(\d+)\b/i);
  if (m) return { current: Number(m[1]), total: Number(m[2]) };

  return null;
}

function getPaginationTextContextCandidates(scope) {
  const root = scope || document;
  const out = [];
  const seen = new Set();

  const push = (el) => {
    if (!el || typeof el !== "object") return;
    if (seen.has(el)) return;
    seen.add(el);
    out.push(el);
  };

  push(root);

  try {
    const parent = root?.parentElement || null;
    push(parent);
    push(parent?.querySelector?.(".pagination-page-count") || null);
    push(parent?.querySelector?.("[aria-label*='page' i]") || null);
  } catch (e) {}

  try {
    const wrapper =
      root?.closest?.(".pagination, .pager, nav, [role='navigation'], [aria-label*='pagination' i]") || null;
    push(wrapper);
    push(wrapper?.querySelector?.(".pagination-page-count") || null);
  } catch (e) {}

  return out;
}

const STRONG_PAGE_PARAM_KEYS = [
  "page",
  "Page",
  "pageNumber",
  "page_number",
  "pageNum",
  "page_num",
  "pagenum",
  "pageno",
  "page_no",
  "pg",
  "paged",
  "sf_paged",
  "listPage",
  "_pagination",
  "pagination",
  "index",
  "Index",
  "pageIndex",
  "page_index"
];

const MEDIUM_PAGE_PARAM_KEYS = [
  "p",
  "idx",
  "currentPage",
  "resultPage",
  "resultsPage",
  "searchPage",
  "listingPage",
  "viewPage"
];

const OFFSET_PARAM_KEYS = [
  "offset",
  "start",
  "from",
  "skip",
  "row",
  "rows",
  "first",
  "begin",
  "cursor",
  "after",
  "before",
  "startIndex"
];

const LIMIT_PARAM_KEYS = [
  "limit",
  "per_page",
  "perPage",
  "pageSize",
  "page_size",
  "pagesize",
  "size",
  "count",
  "take",
  "top",
  "max"
];

const RESULT_WINDOW_PAGE_PARAM_KEYS = [
  "resultPage",
  "resultsPage",
  "result_page",
  "results_page",
  "searchPage",
  "search_page",
  "listingPage",
  "listing_page",
  "viewPage",
  "view_page"
];

const FRAMEWORK_PAGE_PARAM_KEYS = [
  "sf_paged",
  "paged",
  "wpv_paged",
  "product-page",
  "product_page",
  "facet-page",
  "facet_page",
  "_page",
  "_pagination",
  "startIndex",
  "pageIndex",
  "page_index"
];

function toUniqueLowerKeySet(keys) {
  const set = new Set();
  for (const key of keys || []) {
    const normalized = String(key || "").trim().toLowerCase();
    if (!normalized) continue;
    set.add(normalized);
  }
  return set;
}

function toUniqueList(keys) {
  const out = [];
  const seen = new Set();
  for (const key of keys || []) {
    const normalized = String(key || "").trim();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

const STRONG_PAGE_PARAM_KEY_SET = toUniqueLowerKeySet(STRONG_PAGE_PARAM_KEYS);
const MEDIUM_PAGE_PARAM_KEY_SET = toUniqueLowerKeySet(MEDIUM_PAGE_PARAM_KEYS);
const OFFSET_PARAM_KEY_SET = toUniqueLowerKeySet(OFFSET_PARAM_KEYS);
const LIMIT_PARAM_KEY_SET = toUniqueLowerKeySet(LIMIT_PARAM_KEYS);
const RESULT_WINDOW_PAGE_PARAM_KEY_SET = toUniqueLowerKeySet(RESULT_WINDOW_PAGE_PARAM_KEYS);
const FRAMEWORK_PAGE_PARAM_KEY_SET = toUniqueLowerKeySet(FRAMEWORK_PAGE_PARAM_KEYS);

const PAGE_NUMBER_PARAM_CANDIDATES = toUniqueList([
  ...STRONG_PAGE_PARAM_KEYS,
  ...MEDIUM_PAGE_PARAM_KEYS,
  ...RESULT_WINDOW_PAGE_PARAM_KEYS,
  ...FRAMEWORK_PAGE_PARAM_KEYS
]);

function normalizeQueryParamKey(key) {
  return String(key || "").trim();
}

function isStrongPageKey(key) {
  const k = normalizeQueryParamKey(key);
  if (!k) return false;
  const lower = k.toLowerCase();
  return (
    STRONG_PAGE_PARAM_KEY_SET.has(lower) ||
    FRAMEWORK_PAGE_PARAM_KEY_SET.has(lower) ||
    /^page($|[_-]?num|[_-]?number|[_-]?index|[_-]?no)/i.test(k) ||
    /^paged$/i.test(k) ||
    /^sf_paged$/i.test(k) ||
    /^index$/i.test(k) ||
    /^pagination$/i.test(k) ||
    /^_pagination$/i.test(k)
  );
}

function isMediumPageKey(key) {
  const k = normalizeQueryParamKey(key);
  if (!k) return false;
  const lower = k.toLowerCase();
  return (
    MEDIUM_PAGE_PARAM_KEY_SET.has(lower) ||
    RESULT_WINDOW_PAGE_PARAM_KEY_SET.has(lower) ||
    /^result(s)?[_-]?page$/i.test(k) ||
    /^search[_-]?page$/i.test(k) ||
    /^listing[_-]?page$/i.test(k) ||
    /^view[_-]?page$/i.test(k)
  );
}

function isOffsetKey(key) {
  const k = normalizeQueryParamKey(key);
  if (!k) return false;
  const lower = k.toLowerCase();
  return (
    OFFSET_PARAM_KEY_SET.has(lower) ||
    /^offset$/i.test(k) ||
    /^start(index)?$/i.test(k) ||
    /^skip$/i.test(k) ||
    /^cursor$/i.test(k)
  );
}

function isLimitKey(key) {
  const k = normalizeQueryParamKey(key);
  if (!k) return false;
  const lower = k.toLowerCase();
  return (
    LIMIT_PARAM_KEY_SET.has(lower) ||
    /^per[_-]?page$/i.test(k) ||
    /^page[_-]?size$/i.test(k)
  );
}

function getPaginationParamScore(key) {
  if (isStrongPageKey(key)) return 100;
  if (isMediumPageKey(key)) return 80;
  if (isOffsetKey(key)) return 60;
  if (isLimitKey(key)) return 20;
  return 0;
}

function resolveBestExistingPageParamKey(urlObj, options = {}) {
  const u = urlObj;
  if (!u) return null;
  const includeOffset = !!options.includeOffset;

  for (const key of PAGE_NUMBER_PARAM_CANDIDATES) {
    if (!u.searchParams.has(key)) continue;
    if (!includeOffset && isOffsetKey(key)) continue;
    if (isLimitKey(key)) continue;
    return key;
  }

  const minScore = includeOffset ? 60 : 80;
  let bestKey = null;
  let bestScore = 0;
  for (const key of Array.from(u.searchParams.keys())) {
    if (!includeOffset && isOffsetKey(key)) continue;
    if (isLimitKey(key)) continue;
    const score = getPaginationParamScore(key);
    if (score < minScore) continue;
    if (score > bestScore) {
      bestScore = score;
      bestKey = key;
    }
  }
  return bestKey;
}

function inferPageParamName(currentUrl, nextUrl) {
  try {
    const cur = new URL(currentUrl || window.location.href, window.location.href);
    const nxt = new URL(nextUrl || window.location.href, window.location.href);
    const keys = new Set([
      ...Array.from(cur.searchParams.keys()),
      ...Array.from(nxt.searchParams.keys())
    ]);

    let best = null;
    for (const key of keys) {
      const a = cur.searchParams.get(key);
      const b = nxt.searchParams.get(key);
      const na = Number(a);
      const nb = Number(b);
      if (!Number.isFinite(na) || !Number.isFinite(nb) || na === nb) continue;

      const keyScore = getPaginationParamScore(key);
      if (keyScore < 60) continue;

      const delta = Math.abs(nb - na);
      const deltaBonus =
        keyScore >= 100
          ? (delta === 1 ? 15 : 0)
          : (delta > 1 ? 12 : 0);
      const score = keyScore + deltaBonus;

      if (!best || score > best.score) {
        best = { key, score };
      }
    }
    if (best?.key) return best.key;
  } catch (e) {}
  return null;
}

function parseNumericPageFromElement(el) {
  if (!el) return null;
  const txt = String(el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
  if (!/^\d{1,5}$/.test(txt)) return null;
  const n = Number(txt);
  return Number.isFinite(n) ? n : null;
}

function isPagerControlDisabled(el) {
  if (!el) return true;
  if (el.disabled) return true;
  if (el.getAttribute?.("disabled") != null) return true;
  if ((el.getAttribute?.("aria-disabled") || "").toLowerCase() === "true") return true;
  const cls = (el.className || "").toString().toLowerCase();
  if (/\bdisabled\b|\bis-disabled\b/.test(cls)) return true;
  return false;
}

function safeAbsolutizeUrl(href, baseUrl) {
  if (!href) return "";
  try {
    return new URL(href, baseUrl || window.location.href).toString();
  } catch (e) {
    return "";
  }
}

function removePopupHashFromUrl(urlLike) {
  try {
    const u = new URL(urlLike || window.location.href, window.location.href);
    const hash = String(u.hash || "").replace(/^#/, "");
    if (/(popup|mfp|modal)/i.test(hash)) {
      u.hash = "";
    }
    return u.toString();
  } catch (e) {
    return String(urlLike || "");
  }
}

function sanitizePopupHrefAttribute(rawHref) {
  const raw = String(rawHref || "").trim();
  if (!raw) return raw;
  if (/^#(?:popup|mfp|modal)/i.test(raw)) {
    return "#";
  }
  return removePopupHashFromUrl(raw);
}

function sanitizePopupHashForLocation(rootDoc = document) {
  const doc = rootDoc || document;
  const win = doc.defaultView || window;
  try {
    const href = String(win?.location?.href || "");
    const cleaned = removePopupHashFromUrl(href);
    if (cleaned && href && cleaned !== href && win?.history?.replaceState) {
      win.history.replaceState(null, "", cleaned);
      return true;
    }
  } catch (e) {}
  return false;
}

function sanitizePopupPaginationAnchors(rootDoc = document) {
  const doc = rootDoc || document;
  if (!doc?.querySelectorAll) return 0;

  let changed = 0;
  let anchors = [];
  try {
    anchors = Array.from(doc.querySelectorAll("a[href]"));
  } catch (e) {
    anchors = [];
  }

  for (const a of anchors) {
    try {
      const raw = String(a.getAttribute("href") || "").trim();
      if (!raw || /^javascript:/i.test(raw)) continue;
      if (!/#(?:popup|mfp|modal)/i.test(raw)) continue;
      const cleaned = sanitizePopupHrefAttribute(raw);
      if (!cleaned || cleaned === raw) continue;
      a.setAttribute("href", cleaned);
      changed += 1;
    } catch (e) {}
  }

  return changed;
}

function clickPopupCloseCandidate(el) {
  if (!el) return false;
  try { el.scrollIntoView?.({ block: "center", inline: "center" }); } catch (e) {}
  try { el.focus?.(); } catch (e) {}
  try { el.click?.(); } catch (e) {}
  try {
    el.dispatchEvent?.(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
  } catch (e) {}
  return true;
}

function closeBlockingPopupsOnce(rootDoc = document) {
  const doc = rootDoc || document;
  const selectors = [
    ".mfp-close",
    ".modal-close",
    ".popup-close",
    "[aria-label='Close']",
    "[aria-label='close']",
    "[data-dismiss='modal']",
    ".close"
  ];

  for (const sel of selectors) {
    try {
      const el = doc.querySelector(sel);
      if (el && isVisible(el)) {
        return clickPopupCloseCandidate(el);
      }
    } catch (e) {}
  }

  let candidates = [];
  try {
    candidates = Array.from(
      doc.querySelectorAll("button, a, [role='button'], span, div, .mfp-close, .modal-close, .popup-close")
    ).filter((el) => isVisible(el));
  } catch (e) {
    candidates = [];
  }

  const closeBtn = candidates.find((el) => {
    const txt = normalizePagerText(el.innerText || el.textContent || "");
    const aria = normalizePagerText(el.getAttribute?.("aria-label") || "");
    const cls = (el.className || "").toString().toLowerCase();
    return (
      txt === "?" ||
      txt === "x" ||
      /\bclose\b|\bdismiss\b/.test(txt) ||
      /\bclose\b|\bdismiss\b/.test(aria) ||
      /\bmfp-close\b|\bmodal-close\b|\bpopup-close\b/.test(cls)
    );
  });

  if (closeBtn) {
    return clickPopupCloseCandidate(closeBtn);
  }

  return false;
}

function ensurePopupHashGuard(rootDoc = document) {
  const doc = rootDoc || document;
  const win = doc.defaultView || window;
  if (!win) return;

  try { sanitizePopupHashForLocation(doc); } catch (e) {}
  try { sanitizePopupPaginationAnchors(doc); } catch (e) {}

  if (win.__lsPopupHashGuardInstalled) return;
  win.__lsPopupHashGuardInstalled = true;

  const sanitizeNow = () => {
    try { sanitizePopupHashForLocation(doc); } catch (e) {}
    try { sanitizePopupPaginationAnchors(doc); } catch (e) {}
    try { closeBlockingPopupsOnce(doc); } catch (e) {}
  };

  try {
    const historyObj = win.history;
    if (historyObj && typeof historyObj.pushState === "function") {
      const originalPushState = historyObj.pushState.bind(historyObj);
      historyObj.pushState = function patchedPushState(state, title, url) {
        let nextUrl = url;
        try {
          if (typeof nextUrl === "string") {
            nextUrl = removePopupHashFromUrl(nextUrl);
          }
        } catch (e) {}
        const out = originalPushState(state, title, nextUrl);
        sanitizeNow();
        return out;
      };
    }
  } catch (e) {}

  try {
    const historyObj = win.history;
    if (historyObj && typeof historyObj.replaceState === "function") {
      const originalReplaceState = historyObj.replaceState.bind(historyObj);
      historyObj.replaceState = function patchedReplaceState(state, title, url) {
        let nextUrl = url;
        try {
          if (typeof nextUrl === "string") {
            nextUrl = removePopupHashFromUrl(nextUrl);
          }
        } catch (e) {}
        const out = originalReplaceState(state, title, nextUrl);
        sanitizeNow();
        return out;
      };
    }
  } catch (e) {}

  try {
    win.addEventListener("hashchange", sanitizeNow, true);
    win.addEventListener("popstate", sanitizeNow, true);
  } catch (e) {}

  try {
    win.addEventListener("click", (event) => {
      try {
        const target = event?.target;
        const anchor = target && typeof target.closest === "function"
          ? target.closest("a[href]")
          : null;
        if (!anchor) return;
        const raw = String(anchor.getAttribute("href") || "").trim();
        if (!raw || /^javascript:/i.test(raw)) return;
        if (!/#(?:popup|mfp|modal)/i.test(raw)) return;
        const cleaned = sanitizePopupHrefAttribute(raw);
        if (cleaned && cleaned !== raw) {
          anchor.setAttribute("href", cleaned);
        }
      } catch (e) {}
    }, true);
  } catch (e) {}

  try {
    if (typeof win.setInterval === "function") {
      win.__lsPopupHashGuardInterval = win.setInterval(sanitizeNow, 250);
    }
  } catch (e) {}

  try {
    if (typeof MutationObserver !== "undefined" && doc?.documentElement) {
      let scheduled = false;
      const scheduleSanitize = () => {
        if (scheduled) return;
        scheduled = true;
        setTimeout(() => {
          scheduled = false;
          sanitizeNow();
        }, 60);
      };
      const observer = new MutationObserver(scheduleSanitize);
      observer.observe(doc.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["class", "style", "href", "aria-hidden"]
      });
      win.__lsPopupHashGuardObserver = observer;
    }
  } catch (e) {}
}

function normalizeUrlForSet(url) {
  try {
    const cleaned = removePopupHashFromUrl(url);
    const u = new URL(cleaned, window.location.href);
    u.hash = "";
    return u.toString();
  } catch (e) {
    return String(url || "");
  }
}

function buildManualPaginationRecordKey(rec, pageUrl) {
  const source = normalizeUrlForSet(pageUrl || rec?.source_url || window.location.href);
  const name = normalize(rec?.name || "");
  const address = normalize(rec?.address || "");
  const phone = normalize(rec?.phone || "");
  const raw = normalize(rec?.raw_text || "");

  // Keep strong location identity when available.
  if (name && (address || phone)) {
    return [name, address, phone].join("|");
  }

  // For weaker parses, include page URL + raw text so page-2+ rows are not
  // incorrectly collapsed into page-1 keys.
  if (raw) {
    return [source, raw].join("|");
  }

  return [source, recordKey(rec)].join("|");
}

function getRunningScrapeCount(records) {
  if (!Array.isArray(records) || !records.length) return 0;
  try {
    if (typeof cleanAndDedupeRecords === "function") {
      return cleanAndDedupeRecords(records).length;
    }
  } catch (e) {}
  return records.length;
}

let selectModeFrameAccessNoticeShown = false;

function getDocumentLocationHref(rootDoc) {
  try {
    const href = rootDoc?.defaultView?.location?.href;
    if (href) return String(href);
  } catch (e) {}
  return window.location.href;
}

function collectSameOriginDocuments(rootDoc = document) {
  const queue = [rootDoc || document];
  const out = [];
  const seen = new Set();

  while (queue.length) {
    const doc = queue.shift();
    if (!doc || seen.has(doc)) continue;
    seen.add(doc);
    out.push(doc);

    let frames = [];
    try {
      frames = Array.from(doc.querySelectorAll("iframe, frame"));
    } catch (e) {
      frames = [];
    }

    for (const frame of frames) {
      let childDoc = null;
      try {
        childDoc = frame.contentDocument || frame.contentWindow?.document || null;
      } catch (e) {
        childDoc = null;
      }
      if (!childDoc || seen.has(childDoc)) continue;
      queue.push(childDoc);
    }
  }

  return out;
}

function getLiveElementOwnerDocument(ref) {
  const candidates = [
    ref?.liveEl || null,
    ref?.fingerprint?.liveEl || null
  ];
  for (const el of candidates) {
    if (!el || !el.ownerDocument) continue;
    if (el.isConnected === false) continue;
    return el.ownerDocument;
  }
  return null;
}

function scoreSelectModeDocumentEvidence(doc) {
  if (!doc?.body) return -999;

  let score = 0;
  let text = "";
  try {
    text = String(doc.body.innerText || doc.body.textContent || "");
  } catch (e) {
    text = "";
  }

  const normalizedText = normalizePagerText(text);
  const textLength = normalizedText.length;
  if (textLength < 80) score -= 30;
  else if (textLength < 250) score -= 8;
  else if (textLength > 1000) score += 4;

  let locationLikeNodes = 0;
  try {
    locationLikeNodes = doc.querySelectorAll(
      "article, [class*='location'], [class*='facility'], [class*='hospital'], [class*='card'], [data-location], [data-facility], li"
    ).length;
  } catch (e) {
    locationLikeNodes = 0;
  }
  score += Math.min(30, locationLikeNodes);

  let paginationLikeNodes = 0;
  try {
    paginationLikeNodes = doc.querySelectorAll(
      "nav[aria-label*='pagination' i], .pagination, .pager, [aria-current='page'], a[href*='page='], a[href*='paged='], a[href*='_pagination='], a[aria-label*='next' i], button[aria-label*='next' i]"
    ).length;
  } catch (e) {
    paginationLikeNodes = 0;
  }
  score += Math.min(16, paginationLikeNodes * 2);

  if (/\bno locations?\s+found\b/i.test(text)) score -= 22;

  if (doc === document) {
    let iframeCount = 0;
    try {
      iframeCount = doc.querySelectorAll("iframe, frame").length;
    } catch (e) {
      iframeCount = 0;
    }
    if (iframeCount > 0 && /\bno locations?\s+found\b/i.test(text)) score -= 28;
    if (/\biframe\b/i.test(text)) score -= 8;
  } else {
    // Same-origin child docs should win when evidence is similar.
    score += 6;
  }

  return score;
}

function resolveSelectModeRootDocument(recordsContainerSelector, pagerContainerSelector) {
  const liveDoc =
    getLiveElementOwnerDocument(recordsContainerSelector) ||
    getLiveElementOwnerDocument(pagerContainerSelector);
  if (liveDoc?.body) return liveDoc;

  const docs = collectSameOriginDocuments(document);
  if (docs.length <= 1) {
    if (!selectModeFrameAccessNoticeShown) {
      let iframeCount = 0;
      try {
        iframeCount = document.querySelectorAll("iframe, frame").length;
      } catch (e) {
        iframeCount = 0;
      }
      if (iframeCount > 0) {
        log(
          `Detected ${iframeCount} embedded frame(s); scraping will stay on the outer page unless same-origin frame access is available.`
        );
      }
      selectModeFrameAccessNoticeShown = true;
    }
    return document;
  }

  const recordsFingerprint =
    recordsContainerSelector?.fingerprint &&
    typeof recordsContainerSelector.fingerprint === "object"
      ? recordsContainerSelector.fingerprint
      : recordsContainerSelector;
  const recordsSelector =
    recordsContainerSelector?.selector &&
    typeof recordsContainerSelector.selector === "string"
      ? recordsContainerSelector.selector
      : "";

  let bestDoc = document;
  let bestScore = -1;

  for (const doc of docs) {
    let score = scoreSelectModeDocumentEvidence(doc);

    try {
      const recCandidate = resolveElementReference(recordsFingerprint, doc, {
        visibleOnly: true,
        selector: "main, section, div, article, ul, ol, table, tbody",
        minScore: 8
      });
      if (recCandidate) score += 12;
    } catch (e) {}

    if (recordsSelector) {
      try {
        const recBySelector = doc.querySelector(recordsSelector);
        if (recBySelector && isVisible(recBySelector)) score += 9;
      } catch (e) {}
    }

    try {
      const pagerCandidate = resolveElementReference(pagerContainerSelector, doc, {
        visibleOnly: true,
        selector: "nav, [role='navigation'], .pagination, .pager, ul, ol, div, section",
        minScore: 6
      });
      if (pagerCandidate) score += 8;
    } catch (e) {}

    if (score > bestScore) {
      bestScore = score;
      bestDoc = doc;
    }
  }

  return bestDoc || document;
}

function resolveRecordsContainerForSelectMode(recordsContainerSelector, rootDoc) {
  const doc = rootDoc || resolveSelectModeRootDocument(recordsContainerSelector, null);
  const fingerprint =
    recordsContainerSelector?.fingerprint &&
    typeof recordsContainerSelector.fingerprint === "object"
      ? recordsContainerSelector.fingerprint
      : recordsContainerSelector;

  let resolved = resolveElementReference(fingerprint, doc, {
    visibleOnly: true,
    selector: "main, section, div, article, ul, ol, table, tbody",
    minScore: 8
  });
  if (resolved) return resolved;

  const fallbackSelector =
    recordsContainerSelector?.selector &&
    typeof recordsContainerSelector.selector === "string"
      ? recordsContainerSelector.selector
      : "";
  if (fallbackSelector) {
    try {
      resolved = doc.querySelector(fallbackSelector);
      if (resolved && isVisible(resolved)) return resolved;
    } catch (e) {}
  }

  if (recordsContainerSelector?.liveEl && recordsContainerSelector.liveEl.isConnected) {
    return recordsContainerSelector.liveEl;
  }

  return null;
}

function resolvePagerScopeForSelectMode(pagerContainerSelector, recordsContainerSelector, rootDoc) {
  const doc = rootDoc || resolveSelectModeRootDocument(recordsContainerSelector, pagerContainerSelector);
  const explicit = resolveElementReference(pagerContainerSelector, doc, {
    visibleOnly: true,
    selector: "nav, [role='navigation'], .pagination, .pager, ul, ol, div, section",
    minScore: 6
  });
  if (explicit) return explicit;

  const containerEl = resolveRecordsContainerForSelectMode(recordsContainerSelector, doc);
  if (typeof getPaginationScope === "function") {
    try {
      const inferred = getPaginationScope({
        container: containerEl,
        resultsContainer: containerEl,
        pagerContainerSelector: null,
        rootDoc: doc
      });
      if (inferred) return inferred;
    } catch (e) {}
  }

  const fallback =
    doc.querySelector("nav[aria-label*='pagination' i]") ||
    doc.querySelector("[role='navigation'][aria-label*='pagination' i]") ||
    doc.querySelector(".pagination, .pager, .paginationjs");
  return fallback || null;
}

function getCurrentPageNumberFromScope(scope) {
  const root = scope || document;

  const active =
    root.querySelector?.("[aria-current='page']") ||
    root.querySelector?.(".active, .current, .is-active, .selected");
  const activeNum = parseNumericPageFromElement(active);
  if (activeNum != null) return activeNum;

  const candidates = Array.from(root.querySelectorAll("a, button, span, li"));
  for (const el of candidates) {
    const n = parseNumericPageFromElement(el);
    if (n == null) continue;
    const cls = (el.className || "").toString().toLowerCase();
    const parentCls = (el.parentElement?.className || "").toString().toLowerCase();
    if (
      (el.getAttribute?.("aria-current") || "").toLowerCase() === "page" ||
      /\bactive\b|\bcurrent\b|\bis-active\b|\bselected\b/.test(cls + " " + parentCls)
    ) {
      return n;
    }
  }

  for (const candidate of getPaginationTextContextCandidates(root)) {
    const pageInfo = extractPageInfoFromText(candidate?.innerText || candidate?.textContent || "");
    if (pageInfo?.current != null) return pageInfo.current;
  }

  return null;
}

function getCurrentPageLabelFromScope(scope) {
  const num = getCurrentPageNumberFromScope(scope);
  if (num != null) return String(num);
  const rootDoc = scope?.ownerDocument || document;
  const active =
    (scope || rootDoc).querySelector?.("[aria-current='page'], .active, .current, .is-active, .selected");
  if (active) return normalizePagerText(active.innerText || active.textContent || "");
  return "";
}

function getPageNumberFromUrl(urlLike) {
  try {
    const u = new URL(urlLike || window.location.href, window.location.href);
    for (const key of PAGE_NUMBER_PARAM_CANDIDATES) {
      const raw = u.searchParams.get(key);
      const n = Number(raw);
      if (Number.isFinite(n) && n > 0 && !isOffsetKey(key) && !isLimitKey(key)) return n;
    }

    let best = null;
    for (const key of Array.from(u.searchParams.keys())) {
      const score = getPaginationParamScore(key);
      if (score < 80) continue;
      const raw = u.searchParams.get(key);
      const n = Number(raw);
      if (!Number.isFinite(n) || n <= 0) continue;
      if (!best || score > best.score) {
        best = { n, score };
      }
    }
    if (best) return best.n;
  } catch (e) {}
  return null;
}

function setPageNumberInUrl(urlLike, pageNum, forcedKey) {
  try {
    const u = new URL(urlLike || window.location.href, window.location.href);
    let matchedKey = normalizeQueryParamKey(forcedKey);
    if (!matchedKey) matchedKey = resolveBestExistingPageParamKey(u);
    if (!matchedKey) matchedKey = forcedKey || "page";

    u.searchParams.set(matchedKey, String(pageNum));
    u.hash = "";
    return u.toString();
  } catch (e) {
    return "";
  }
}

function getZeroIndexedPageNumberFromUrl(urlLike) {
  try {
    const u = new URL(urlLike || window.location.href, window.location.href);
    const candidates = ["page", "Page", "index", "Index", "idx", "pageIndex", "page_index"];
    for (const key of candidates) {
      const raw = u.searchParams.get(key);
      const n = Number(raw);
      if (Number.isFinite(n) && n >= 0) return n;
    }
  } catch (e) {}
  return null;
}

function getUiPageNumberFromUrl(urlLike) {
  const zeroIndexed = getZeroIndexedPageNumberFromUrl(urlLike);
  if (zeroIndexed != null) return zeroIndexed + 1;
  return getPageNumberFromUrl(urlLike);
}

function setUiPageNumberInUrl(urlLike, uiPageNum, forcedKey) {
  try {
    const u = new URL(urlLike || window.location.href, window.location.href);
    let matchedKey = normalizeQueryParamKey(forcedKey);
    if (!matchedKey) matchedKey = resolveBestExistingPageParamKey(u);
    if (!matchedKey) matchedKey = forcedKey || "page";

    const currentRaw = u.searchParams.get(matchedKey);
    const currentNum = Number(currentRaw);
    const shouldUseZeroIndex =
      Number.isFinite(currentNum) &&
      currentNum === 0 &&
      /^(page|Page|index|Index|idx|pageIndex|page_index)$/.test(matchedKey);

    const nextNum = shouldUseZeroIndex
      ? Math.max(0, Number(uiPageNum) - 1)
      : Number(uiPageNum);

    u.searchParams.set(matchedKey, String(nextNum));
    u.hash = "";
    return u.toString();
  } catch (e) {
    return setPageNumberInUrl(urlLike, uiPageNum, forcedKey);
  }
}

function getNumericQueryParam(urlLike, key) {
  try {
    const u = new URL(urlLike || window.location.href, window.location.href);
    const raw = u.searchParams.get(key);
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch (e) {
    return null;
  }
}

function setNumericQueryParamInUrl(urlLike, key, numericValue) {
  try {
    const u = new URL(urlLike || window.location.href, window.location.href);
    u.searchParams.set(key, String(numericValue));
    u.hash = "";
    return u.toString();
  } catch (e) {
    return "";
  }
}

function getMaxPageNumberFromPagerHrefs(scope) {
  const root = scope || document;
  const baseUrl = getDocumentLocationHref(root?.ownerDocument || document);
  const links = Array.from(root.querySelectorAll("a[href], button[data-href], [role='button'][data-href]"));
  let maxPage = null;

  for (const el of links) {
    const href =
      el.getAttribute?.("href") ||
      el.getAttribute?.("data-href") ||
      "";
    if (!href) continue;

    let absUrl = "";
    try {
      absUrl = new URL(href, baseUrl).toString();
    } catch (e) {
      absUrl = "";
    }
    if (!absUrl) continue;

    const uiPage = getUiPageNumberFromUrl(absUrl);
    if (uiPage == null) continue;
    maxPage = maxPage == null ? uiPage : Math.max(maxPage, uiPage);
  }

  return maxPage;
}

function getMaxPageNumberFromScope(scope) {
  const root = scope || document;

  const nums = Array.from(root.querySelectorAll?.("a, button, span, li") || [])
    .map((el) => parseNumericPageFromElement(el))
    .filter((n) => n != null);

  let maxNum = nums.length ? Math.max(...nums) : null;

  for (const candidate of getPaginationTextContextCandidates(root)) {
    const pageInfo = extractPageInfoFromText(candidate?.innerText || candidate?.textContent || "");
    if (pageInfo?.total != null) {
      maxNum = maxNum == null ? pageInfo.total : Math.max(maxNum, pageInfo.total);
    }
  }

  const hrefMax = getMaxPageNumberFromPagerHrefs(root);
  if (hrefMax != null) {
    maxNum = maxNum == null ? hrefMax : Math.max(maxNum, hrefMax);
  }

  return maxNum;
}

function buildPagesFromPagerLinks(scope, currentUrl) {
  const numericTargets = collectNumericPageUrlsFromScope(scope);
  if (!numericTargets.length) return [];

  const normalizedCurrent = normalizeUrlForSet(removePopupHashFromUrl(currentUrl || window.location.href));
  const seen = new Set();
  const pages = [];

  pages.push({
    n: getCurrentPageNumberFromScope(scope) || getUiPageNumberFromUrl(normalizedCurrent) || 1,
    url: normalizedCurrent,
    isCurrent: true
  });
  seen.add(normalizedCurrent);

  for (const target of numericTargets) {
    const normalized = normalizeUrlForSet(removePopupHashFromUrl(target.url));
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    pages.push({
      n: target.n,
      url: normalized,
      isCurrent: normalized === normalizedCurrent
    });
  }

  return pages.sort((a, b) => (a.n || 0) - (b.n || 0));
}

function buildFinitePageTargetsFromScope(scope, currentUrl) {
  const normalizedCurrent = normalizeUrlForSet(removePopupHashFromUrl(currentUrl || window.location.href));
  const currentPage =
    getCurrentPageNumberFromScope(scope) ||
    getUiPageNumberFromUrl(normalizedCurrent) ||
    1;
  const maxPage =
    getMaxPageNumberFromScope(scope) ||
    currentPage;

  const nextControl = findNextPageControlInScope(scope);
  const nextHref = removePopupHashFromUrl(getPaginationHref(nextControl));
  const inferredPageKey = nextHref ? inferPageParamName(normalizedCurrent, nextHref) : null;
  const hasPageInUrl = getUiPageNumberFromUrl(normalizedCurrent) != null || !!inferredPageKey;
  const canSynthesizeByUrl = hasPageInUrl && (getUiPageNumberFromUrl(normalizedCurrent) != null || !!inferredPageKey);
  const pagerRoot = scope || document;
  const hasPageCountText = (() => {
    try {
      for (const candidate of getPaginationTextContextCandidates(scope)) {
        const text = (candidate?.innerText || candidate?.textContent || "").trim();
        if (/\bpage\s+\d+\s+(of|\/)\s+\d+\b/i.test(text)) return true;
      }
    } catch (e) {}
    return false;
  })();
  const hasExplicitLastLikeControl = (() => {
    try {
      const controls = Array.from(scope?.querySelectorAll?.("a, button, [role='button'], li, span") || []);
      return controls.some((el) => {
        const txt = normalizePagerText(el.innerText || el.textContent || "");
        const href = getPaginationHref(el);
        const hrefPage = href ? getUiPageNumberFromUrl(href) : null;
        return (
          /\blast\b|\bfinal\b|\bend\b/.test(txt) ||
          /\?\?|>>/.test(txt) ||
          (Number.isFinite(hrefPage) && hrefPage >= 15)
        );
      });
    } catch (e) {}
    return false;
  })();
  const likelyCondensedPager =
    !!nextControl &&
    Number.isFinite(Number(maxPage)) &&
    Number(maxPage) >= Number(currentPage || 1) &&
    Number(maxPage) <= 12 &&
    !hasPageCountText &&
    hasExplicitLastLikeControl;
  // Many sites render only a small visible page window (e.g. 1..9) with next/last arrows.
  // In those cases, treat visible max as a lower bound and probe forward until stop signals.
  const planMaxPage = canSynthesizeByUrl && likelyCondensedPager
    ? 120
    : Number(maxPage || currentPage || 1);

  // Some sites use offset-like params (e.g. Index=0,20,40...) instead of
  // simple page numbers. Derive the step from current->next when available.
  const currentParamValue = inferredPageKey
    ? getNumericQueryParam(normalizedCurrent, inferredPageKey)
    : null;
  const nextParamValue = inferredPageKey
    ? getNumericQueryParam(nextHref, inferredPageKey)
    : null;
  let inferredParamStep = 1;
  if (
    Number.isFinite(currentParamValue) &&
    Number.isFinite(nextParamValue) &&
    Number(nextParamValue) !== Number(currentParamValue)
  ) {
    const delta = Number(nextParamValue) - Number(currentParamValue);
    if (delta > 0) inferredParamStep = delta;
  }

  if (hasPageInUrl && planMaxPage >= 2) {
    const pages = [];
    for (let n = 1; n <= Math.min(120, planMaxPage); n++) {
      let rawUrl = "";

      if (
        inferredPageKey &&
        Number.isFinite(currentParamValue) &&
        Number.isFinite(currentPage) &&
        Number.isFinite(inferredParamStep) &&
        inferredParamStep > 0
      ) {
        const targetParamValue =
          Number(currentParamValue) + (Number(n) - Number(currentPage)) * Number(inferredParamStep);
        if (targetParamValue < 0) continue;
        rawUrl = setNumericQueryParamInUrl(normalizedCurrent, inferredPageKey, targetParamValue);
      } else {
        rawUrl = setUiPageNumberInUrl(normalizedCurrent, n, inferredPageKey || undefined);
      }

      const url = normalizeUrlForSet(rawUrl);
      if (!url) continue;
      pages.push({
        n,
        url,
        isCurrent: n === currentPage
      });
    }
    return pages;
  }

  return buildPagesFromPagerLinks(scope, normalizedCurrent);
}

function getPageContentSignatureForSelectMode(recordsContainerSelector, itemSelector, rootDoc) {
  const container = resolveRecordsContainerForSelectMode(recordsContainerSelector, rootDoc);
  if (!container) return "";

  let items = [];
  if (typeof getPaginationItems === "function") {
    try {
      items = getPaginationItems(container, itemSelector);
    } catch (e) {
      items = [];
    }
  }
  if (!items.length) {
    items = Array.from(container.children || []).filter((el) => (el.innerText || "").trim().length > 0);
  }
  if (!items.length) return "";

  return normalize(
    items
      .slice(0, 3)
      .map((el) => (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 250))
      .join(" || ")
  );
}

function getFirstItemSignatureForSelectMode(recordsContainerSelector, itemSelector, rootDoc) {
  return getPageContentSignatureForSelectMode(recordsContainerSelector, itemSelector, rootDoc);
}

function collectRecordsFromResolvedContainer(containerEl, itemSelector, seenKeys, pageUrl) {
  if (!containerEl) return [];
  const pageSeen = new Set();
  let items = [];

  if (typeof getPaginationItems === "function") {
    try {
      items = getPaginationItems(containerEl, itemSelector);
    } catch (e) {
      items = [];
    }
  }
  if (!items.length) {
    items = Array.from(containerEl.children || []).filter((el) => (el.innerText || "").trim().length > 0);
  }

  const out = [];
  for (const item of items) {
    let rec = parseManualRecordFromElement(item) || parseRecordFromElement(item);
    if (!rec) {
      rec = parseOneLineLocationText(item.innerText || item.textContent || "", pageUrl || window.location.href);
    }
    if (!rec && typeof buildFallbackRecordFromElement === "function") {
      rec = buildFallbackRecordFromElement(item, pageUrl || window.location.href);
    }
    if (!rec) continue;
    rec.source_url = rec.source_url || pageUrl || window.location.href;
    const localKey = buildManualPaginationRecordKey(rec, pageUrl || rec.source_url || window.location.href);
    if (pageSeen.has(localKey)) continue;
    pageSeen.add(localKey);
    if (seenKeys && seenKeys.has(localKey)) continue;
    if (seenKeys) seenKeys.add(localKey);
    out.push(rec);
  }
  return out;
}

function getContainerReferenceForCollection(recordsContainerSelector) {
  if (recordsContainerSelector?.fingerprint && typeof recordsContainerSelector.fingerprint === "object") {
    return recordsContainerSelector.fingerprint;
  }
  return recordsContainerSelector;
}

function collectNumericPageUrlsFromScope(scope) {
  if (!scope) return [];
  const links = Array.from(scope.querySelectorAll("a[href]"));
  const map = new Map();
  const baseUrl = getDocumentLocationHref(scope?.ownerDocument || document);
  for (const a of links) {
    const n = parseNumericPageFromElement(a);
    if (n == null) continue;
    const href = a.getAttribute("href");
    if (isBadPaginationHref(href)) continue;
    const abs = safeAbsolutizeUrl(href, baseUrl);
    if (!abs) continue;
    if (!map.has(n)) map.set(n, abs);
  }
  return Array.from(map.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([n, url]) => ({ n, url }));
}

function findLoadMoreControl(root = document) {
  const scope = root || document;
  const controls = Array.from(scope.querySelectorAll("button, a, [role='button']"))
    .filter((el) => isVisible(el))
    .filter((el) => !isPagerControlDisabled(el));

  return controls.find((el) => {
    const txt = normalizePagerText(el.innerText || el.textContent || "");
    return /\bload more\b|\bshow more\b|\bmore results\b|\bsee more\b/.test(txt);
  }) || null;
}

function getVisibleResultItemsForLoadMore(recordsContainerSelector, itemSelector, rootDoc) {
  const container = resolveRecordsContainerForSelectMode(recordsContainerSelector, rootDoc);
  if (!container) return [];

  if (typeof getPaginationItems === "function") {
    try {
      const items = getPaginationItems(container, itemSelector);
      if (items && items.length) return items.filter((el) => isVisible(el));
    } catch (e) {}
  }

  let items = [];
  if (itemSelector) {
    try {
      items = Array.from(container.querySelectorAll(itemSelector));
    } catch (e) {
      items = [];
    }
  }

  if (!items.length) {
    items = Array.from(container.children || []);
  }

  return items.filter((el) => isVisible(el) && (el.innerText || "").trim().length > 0);
}

function getLoadMoreContentSignature(recordsContainerSelector, itemSelector, rootDoc) {
  const items = getVisibleResultItemsForLoadMore(recordsContainerSelector, itemSelector, rootDoc);
  if (!items.length) return "";

  return normalize(
    items
      .slice(0, Math.min(5, items.length))
      .map((el) => (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 250))
      .join(" || ")
  );
}

function hasLoadingPlaceholder(root = document) {
  const scope = root || document;
  const txt = normalizePagerText(scope.innerText || scope.textContent || "");
  return /\bloading\b/.test(txt);
}

async function waitForLoadMoreResults(
  oldCount,
  oldSignature,
  recordsContainerSelector,
  itemSelector,
  rootDoc,
  timeoutMs = 15000
) {
  const timeout = Math.max(3000, Number(timeoutMs) || 15000);
  const started = Date.now();

  while (Date.now() - started < timeout) {
    await checkPause();
    const effectiveDoc =
      resolveSelectModeRootDocument(recordsContainerSelector, null) ||
      rootDoc ||
      document;
    closeBlockingPopups(effectiveDoc);
    const newItems = getVisibleResultItemsForLoadMore(recordsContainerSelector, itemSelector, effectiveDoc);
    const newCount = newItems.length;
    const newSignature = getLoadMoreContentSignature(recordsContainerSelector, itemSelector, effectiveDoc);
    const btn = findLoadMoreControl(effectiveDoc);

    const countIncreased = newCount > oldCount;
    const contentChanged = !!(newSignature && oldSignature && newSignature !== oldSignature);
    const loadingGone = !hasLoadingPlaceholder(effectiveDoc);

    if ((countIncreased || contentChanged) && loadingGone) {
      return true;
    }

    if (!btn && loadingGone) {
      return countIncreased || contentChanged;
    }

    await sleep(350);
  }

  return false;
}

function isLoadMorePagerScope(scope) {
  const btn = findLoadMoreControl(scope || document);
  return !!btn;
}

function closeBlockingPopups(rootDoc = document) {
  const doc = rootDoc || document;
  ensurePopupHashGuard(doc);
  let didClose = false;

  try {
    if (sanitizePopupHashForLocation(doc)) didClose = true;
  } catch (e) {}

  // Run multiple quick passes so hash-triggered popup + late-mounted close button
  // both get handled in a single call site.
  for (let i = 0; i < 3; i++) {
    try {
      if (closeBlockingPopupsOnce(doc)) {
        didClose = true;
      }
    } catch (e) {}
  }

  return didClose;
}

function dispatchPaginationClick(el) {
  if (!el) return;
  ensurePopupHashGuard(el?.ownerDocument || document);
  try { el.scrollIntoView?.({ block: "center", inline: "center" }); } catch (e) {}
  try { el.focus?.(); } catch (e) {}

  const anchor =
    el.tagName === "A"
      ? el
      : (typeof el.closest === "function" ? el.closest("a[href]") : null);
  if (anchor) {
    try {
      const anchorHref = String(anchor.getAttribute("href") || "").trim();
      if (anchorHref && !/^javascript:/i.test(anchorHref)) {
        const cleanedHref = sanitizePopupHrefAttribute(anchorHref);
        if (cleanedHref && cleanedHref !== anchorHref) {
          anchor.setAttribute("href", cleanedHref);
        }
      }
    } catch (e) {}
  }
  const rawHref = (anchor?.getAttribute?.("href") || "").trim();
  const javascriptHref = !!rawHref && /^javascript:/i.test(rawHref);

  // Some sites wire pagination via javascript: URLs. Trigger click handlers but
  // block the JS-URL default navigation to avoid CSP violations/noise.
  if (javascriptHref && anchor) {
    const preventJsHrefNav = (event) => {
      try { event.preventDefault(); } catch (e) {}
      try { event.stopPropagation(); } catch (e) {}
    };

    try { anchor.addEventListener("click", preventJsHrefNav, true); } catch (e) {}
    try {
      anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
      if (el !== anchor) {
        el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
      }
    } catch (e) {
      try { anchor.click?.(); } catch (e2) {}
    } finally {
      try { anchor.removeEventListener("click", preventJsHrefNav, true); } catch (e) {}
    }
    return;
  }

  try { el.click?.(); } catch (e) {}
}

function getPaginationHref(control) {
  if (!control) return "";
  const anchor =
    control.tagName === "A"
      ? control
      : (typeof control.closest === "function" ? control.closest("a[href]") : null);
  if (!anchor) return "";

  const href = anchor.getAttribute?.("href") || anchor.href || "";
  if (!href || isBadPaginationHref(href)) return "";
  return removePopupHashFromUrl(
    safeAbsolutizeUrl(href, getDocumentLocationHref(anchor.ownerDocument || document))
  );
}

function isNavigationPagerControl(el) {
  const nextHref = getPaginationHref(el);
  if (!nextHref) return false;

  try {
    const nextUrl = new URL(nextHref, window.location.href);
    const currentUrl = new URL(window.location.href);
    nextUrl.hash = "";
    currentUrl.hash = "";
    if (nextUrl.toString() === currentUrl.toString()) return false;

    const sameOrigin = nextUrl.origin === currentUrl.origin;
    const samePath = nextUrl.pathname === currentUrl.pathname;
    const onlySearchChanged = nextUrl.search !== currentUrl.search;

    // For normal same-page query-param pagination, keep live click mode.
    if (sameOrigin && samePath && onlySearchChanged) {
      return false;
    }

    // Use fetch fallback only for real page navigations.
    if (!sameOrigin) return true;
    if (!samePath) return true;

    return false;
  } catch (e) {
    return false;
  }
}

function findNextPageControlInScope(scope) {
  const root = scope || document;

  if (typeof detectPaginationModel === "function") {
    try {
      const model = detectPaginationModel({
        pagerScope: root,
        container: null,
        itemSelector: null
      });
      const control = model?.nextPageEl || model?.nextEl || model?.loadMoreEl || null;
      if (control && !isPagerControlDisabled(control) && isVisible(control)) return control;
    } catch (e) {}
  }

  const controls = Array.from(root.querySelectorAll("a, button, [role='button'], li, span"))
    .filter((el) => isVisible(el))
    .filter((el) => !isPagerControlDisabled(el));

  const currentNum = getCurrentPageNumberFromScope(root);
  if (currentNum != null) {
    const numeric = controls
      .map((el) => ({ el, n: parseNumericPageFromElement(el) }))
      .filter((x) => x.n != null)
      .sort((a, b) => a.n - b.n);
    const nextNumeric = numeric.find((x) => x.n === currentNum + 1);
    if (nextNumeric) return nextNumeric.el;
  }

  const textNext = controls.find((el) => {
    const txt = normalizePagerText(el.innerText || el.textContent || "");
    return /\bnext\b|\bnext page\b/.test(txt);
  });
  if (textNext) return textNext;

  const arrowNext = controls.find((el) => {
    const raw = String(el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
    const txt = normalizePagerText(raw);
    return txt === ">>" || txt === ">" || /[\u00bb\u203a\u2192]/.test(raw);
  });
  if (arrowNext) return arrowNext;

  return null;
}

async function waitForManualPageAdvance(oldPageLabel, oldContentSignature, recordsContainerSelector, itemSelector, timeoutMs) {
  const timeout = Math.max(3000, Number(timeoutMs) || 15000);
  const started = Date.now();

  while (Date.now() - started < timeout) {
    await checkPause();
    const rootDoc = resolveSelectModeRootDocument(recordsContainerSelector, null);
    closeBlockingPopups(rootDoc);
    const scope = resolvePagerScopeForSelectMode(null, recordsContainerSelector, rootDoc);
    const currentPageNum = getCurrentPageNumberFromScope(scope);
    const currentLabel = getCurrentPageLabelFromScope(scope);
    const urlPageNum = getUiPageNumberFromUrl(getDocumentLocationHref(rootDoc));
    const newPageLabel = currentPageNum != null
      ? String(currentPageNum)
      : (currentLabel || (urlPageNum != null ? String(urlPageNum) : ""));

    const newContentSignature = getPageContentSignatureForSelectMode(
      recordsContainerSelector,
      itemSelector,
      rootDoc
    );
    const pageChanged = !!(newPageLabel && oldPageLabel && newPageLabel !== oldPageLabel);
    const contentChanged = !!(newContentSignature && oldContentSignature && newContentSignature !== oldContentSignature);

    if (pageChanged && contentChanged) {
      return true;
    }

    await sleep(350);
  }

  return false;
}

function getResolvedCurrentPage(recordsContainerSelector) {
  const rootDoc = resolveSelectModeRootDocument(recordsContainerSelector, null);
  const scope = resolvePagerScopeForSelectMode(null, recordsContainerSelector, rootDoc);
  const currentPageNum = getCurrentPageNumberFromScope(scope);
  if (currentPageNum != null) return currentPageNum;

  const label = getCurrentPageLabelFromScope(scope);
  const labelNum = Number(label);
  if (Number.isFinite(labelNum)) return labelNum;

  const urlNum = getUiPageNumberFromUrl(getDocumentLocationHref(rootDoc));
  if (urlNum != null) return urlNum;

  return null;
}

async function fetchHtmlDocumentWithRetry(url, attempts = 3, delayMs = 800) {
  let lastErr = null;

  for (let i = 1; i <= attempts; i++) {
    try {
      return await fetchHtmlDocument(url);
    } catch (e) {
      lastErr = e;
      if (i < attempts) await sleep(delayMs * i);
    }
  }

  throw lastErr;
}

async function scrapeSelectModeByLoadMore(recordsContainerSelector, itemSelector, pagerContainerSelector) {
  const seenKeys = new Set();
  const allRecords = [];
  const seenStates = new Set();
  const maxClicks = 200;
  let steps = 0;

  while (steps < maxClicks) {
    await checkPause();
    const rootDoc = resolveSelectModeRootDocument(recordsContainerSelector, pagerContainerSelector);
    closeBlockingPopups(rootDoc);
    const rootHref = removePopupHashFromUrl(getDocumentLocationHref(rootDoc));

    const liveContainer = resolveRecordsContainerForSelectMode(recordsContainerSelector, rootDoc);

    let recs = collectRecordsFromResolvedContainer(
      liveContainer,
      itemSelector,
      null,
      rootHref
    );

    if (!recs.length) {
      const containerRef = getContainerReferenceForCollection(recordsContainerSelector);
      recs = collectRecordsForPage("", new Set(), containerRef, itemSelector, rootDoc, {
        allowManualFallback: true
      });
    }

    const accepted = [];
    for (const rec of recs) {
      rec.source_url = rec.source_url || rootHref;
      const key = buildManualPaginationRecordKey(rec, rec.source_url || rootHref);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      accepted.push(rec);
    }

    allRecords.push(...accepted);
    currentScrapeRecordsRef = allRecords;

    const itemsNow = getVisibleResultItemsForLoadMore(recordsContainerSelector, itemSelector, rootDoc);
    const countNow = itemsNow.length;
    const sigNow = getLoadMoreContentSignature(recordsContainerSelector, itemSelector, rootDoc);
    const stateKey = `${countNow}|${sigNow}`;

    if (seenStates.has(stateKey)) {
      log("Load-more state repeated; stopping to avoid loop.");
      break;
    }
    seenStates.add(stateKey);

    const progress = Math.min(99, ((steps + 1) / maxClicks) * 100);
    const runningCount = getRunningScrapeCount(allRecords);
    updateStatusOverlay(
      progress,
      "Scraping loaded results",
      `Visible cards: ${countNow} | Locations so far: ${runningCount}`
    );
    if (typeof setStatusOverlayLiveDetail === "function") {
      setStatusOverlayLiveDetail(
        `Load more step ${steps + 1} | Visible cards: ${countNow} | Locations so far: ${runningCount}`
      );
    }

    const pagerScope = resolvePagerScopeForSelectMode(pagerContainerSelector, recordsContainerSelector, rootDoc);
    const loadMoreBtn = findLoadMoreControl(pagerScope || rootDoc);
    if (!loadMoreBtn || isPagerControlDisabled(loadMoreBtn)) {
      log("No load-more control found; stopping.");
      return {
        records: allRecords,
        navigated: steps > 0,
        mode: "load_more_complete"
      };
    }

    dispatchPaginationClick(loadMoreBtn);

    const advanced = await waitForLoadMoreResults(
      countNow,
      sigNow,
      recordsContainerSelector,
      itemSelector,
      rootDoc,
      15000
    );
    closeBlockingPopups(rootDoc);

    if (!advanced) {
      log("Load-more did not add visible results; stopping.");
      break;
    }

    steps += 1;
  }

  return {
    records: allRecords,
    navigated: steps > 0,
    mode: "load_more_partial"
  };
}

async function scrapeSelectModeByFiniteFetchPages(
  recordsContainerSelector,
  itemSelector,
  pagerContainerSelector,
  options = {}
) {
  const silent = !!options.silent;
  const rootDoc = resolveSelectModeRootDocument(recordsContainerSelector, pagerContainerSelector);
  const scope = resolvePagerScopeForSelectMode(pagerContainerSelector, recordsContainerSelector, rootDoc);
  if (typeof fetchHtmlDocument !== "function") return null;

  const currentUrl = normalizeUrlForSet(removePopupHashFromUrl(getDocumentLocationHref(rootDoc)));
  let pages = buildFinitePageTargetsFromScope(scope, currentUrl);

  if (!pages || pages.length < 2) return null;

  const seenKeys = new Set();
  const allRecords = [];
  const totalPages = Math.min(120, pages.length);
  let pagesWithRecords = 0;
  let nonFirstPagesWithRecords = 0;
  let attemptedPages = 0;
  let completedPages = 0;
  const failedPages = [];
  let consecutiveNoProgressPages = 0;
  const maxKnownPageNumber = pages.reduce((max, page) => {
    const n = Number(page?.n);
    return Number.isFinite(n) ? Math.max(max, n) : max;
  }, 0);
  if (typeof setStatusOverlayLiveDetail === "function") {
    setStatusOverlayLiveDetail(`Preparing pagination fetch plan (${totalPages} pages)...`);
  }

  for (let i = 0; i < totalPages; i++) {
    await checkPause();
    attemptedPages += 1;
    const p = pages[i];
    const percent = Math.min(99, ((i + 1) / Math.max(1, totalPages)) * 100);
    const urlPageNum = getUiPageNumberFromUrl(p?.url || "");
    const pageDisplay = Number.isFinite(Number(p?.n))
      ? Number(p.n)
      : (urlPageNum != null ? urlPageNum : (i + 1));
    const totalDisplay = maxKnownPageNumber > 0 ? maxKnownPageNumber : totalPages;
    const liveTotalBefore = getRunningScrapeCount(allRecords);
    if (typeof setStatusOverlayLiveDetail === "function") {
      setStatusOverlayLiveDetail(
        `Checking page ${pageDisplay} of ${totalDisplay} | Locations so far: ${liveTotalBefore}`
      );
    }
    if (!silent) {
      updateStatusOverlay(
        percent,
        `Scraping page ${pageDisplay}`,
        `Current page: ${pageDisplay} of ${totalDisplay} | Locations so far: ${liveTotalBefore}`
      );
    }

    let doc = null;
    if (p.isCurrent) {
      closeBlockingPopups(rootDoc);
      doc = rootDoc;
    } else {
      try {
        const cleanPageUrl = removePopupHashFromUrl(p.url);
        doc = await fetchHtmlDocumentWithRetry(cleanPageUrl, 3, 800);
      } catch (e) {
        log(`Fetch page ${pageDisplay} failed after retries: ${e}`);
        failedPages.push(pageDisplay);
        consecutiveNoProgressPages += 1;
        if (typeof setStatusOverlayLiveDetail === "function") {
          setStatusOverlayLiveDetail(
            `Skipping page ${pageDisplay} after retries | Locations so far: ${getRunningScrapeCount(allRecords)}`
          );
        }
        if (!silent) {
          updateStatusOverlay(
            percent,
            `Skipping page ${pageDisplay}`,
            `Current page: ${pageDisplay} of ${totalDisplay} | Locations so far: ${getRunningScrapeCount(allRecords)}`
          );
        }
        if (consecutiveNoProgressPages >= 3) {
          log("Stopping finite-fetch after repeated empty/failed pages.");
          break;
        }
        continue;
      }
    }

    const containerRef = getContainerReferenceForCollection(recordsContainerSelector);
    const recs = collectRecordsForPage("", new Set(), containerRef, itemSelector, doc, {
      allowManualFallback: true
    });
    const accepted = [];
    for (const rec of recs) {
      const cleanSourceUrl = removePopupHashFromUrl(p.url);
      rec.source_url = cleanSourceUrl;
      const key = buildManualPaginationRecordKey(rec, cleanSourceUrl);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      accepted.push(rec);
    }
    if (accepted.length > 0) {
      pagesWithRecords += 1;
      if (i > 0) nonFirstPagesWithRecords += 1;
      consecutiveNoProgressPages = 0;
    } else {
      consecutiveNoProgressPages += 1;
    }
    allRecords.push(...accepted);
    completedPages += 1;
    currentScrapeRecordsRef = allRecords;
    const liveTotalAfter = getRunningScrapeCount(allRecords);
    if (typeof setStatusOverlayLiveDetail === "function") {
      setStatusOverlayLiveDetail(
        `Checked page ${pageDisplay} of ${totalDisplay} | Locations so far: ${liveTotalAfter}`
      );
    }
    if (!silent) {
      updateStatusOverlay(
        percent,
        `Scraping page ${pageDisplay}`,
        `Current page: ${pageDisplay} of ${totalDisplay} | Locations so far: ${liveTotalAfter}`
      );
    }
    if (consecutiveNoProgressPages >= 3) {
      log("Stopping finite-fetch after consecutive pages with no extracted records.");
      break;
    }
    await sleep(250);
  }

  return {
    records: allRecords,
    navigated: totalPages > 1,
    mode: "finite_fetch",
    totalPages,
    attemptedPages,
    completedPages,
    failedPages,
    pagesWithRecords,
    nonFirstPagesWithRecords
  };
}

async function scrapeSelectModeByClickingPager(recordsContainerSelector, itemSelector, pagerContainerSelector) {
  const seenKeys = new Set();
  const allRecords = [];
  const seenPageStates = new Set();
  const maxPages = 120;
  let pagesVisited = 0;
  let shouldFallbackToFetch = false;

  for (let page = 1; page <= maxPages; page++) {
    await checkPause();
    const rootDoc = resolveSelectModeRootDocument(recordsContainerSelector, pagerContainerSelector);
    closeBlockingPopups(rootDoc);
    await sleep(300);
    const rootHref = removePopupHashFromUrl(getDocumentLocationHref(rootDoc));

    const scope = resolvePagerScopeForSelectMode(pagerContainerSelector, recordsContainerSelector, rootDoc);
    const currentPageNum = getCurrentPageNumberFromScope(scope);
    const maxScopePageNum = getMaxPageNumberFromScope(scope);
    const pageLabel = getCurrentPageLabelFromScope(scope);
    const urlPageNum = getUiPageNumberFromUrl(rootHref);
    const actualPage = currentPageNum != null
      ? String(currentPageNum)
      : (pageLabel || (urlPageNum != null ? String(urlPageNum) : String(page)));
    const contentSig = getPageContentSignatureForSelectMode(recordsContainerSelector, itemSelector, rootDoc);
    const pageStateKey = `${actualPage}|${contentSig}`;
    if (seenPageStates.has(pageStateKey)) {
      log("Pagination state repeated; stopping to avoid loop.");
      break;
    }
    seenPageStates.add(pageStateKey);

    const liveContainer = resolveRecordsContainerForSelectMode(recordsContainerSelector, rootDoc);
    let recs = collectRecordsFromResolvedContainer(
      liveContainer,
      itemSelector,
      null,
      rootHref
    );

    if (!recs.length) {
      const containerRef = getContainerReferenceForCollection(recordsContainerSelector);
      recs = collectRecordsForPage("", new Set(), containerRef, itemSelector, rootDoc, {
        allowManualFallback: true
      });
    }

    if (!recs.length && itemSelector) {
      const containerRef = getContainerReferenceForCollection(recordsContainerSelector);
      recs = collectRecordsForPage("", new Set(), containerRef, null, rootDoc, {
        allowManualFallback: true
      });
    }

    if (!recs.length) {
      recs = collectRecordsForPage("", new Set(), null, null, rootDoc, {
        allowManualFallback: true
      });
    }

    const accepted = [];
    for (const rec of recs) {
      rec.source_url = rec.source_url || rootHref;
      const key = buildManualPaginationRecordKey(rec, rec.source_url || rootHref);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      accepted.push(rec);
    }
    allRecords.push(...accepted);

    if (page > 1 && accepted.length === 0) {
      log(`No records extracted on page ${actualPage}; waiting once more before continuing.`);

      await sleep(2000);

      const retryContainer = resolveRecordsContainerForSelectMode(recordsContainerSelector, rootDoc);
      let retryRecs = collectRecordsFromResolvedContainer(
        retryContainer,
        itemSelector,
        null,
        rootHref
      );

      if (!retryRecs.length) {
        const containerRef = getContainerReferenceForCollection(recordsContainerSelector);
        retryRecs = collectRecordsForPage("", new Set(), containerRef, itemSelector, rootDoc, {
          allowManualFallback: true
        });
      }

      const retryAccepted = [];
      for (const rec of retryRecs) {
        rec.source_url = rec.source_url || rootHref;
        const key = buildManualPaginationRecordKey(rec, rec.source_url || rootHref);
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        retryAccepted.push(rec);
      }

      if (retryAccepted.length) {
        allRecords.push(...retryAccepted);
        currentScrapeRecordsRef = allRecords;
      } else {
        log(`Still no records on page ${actualPage}; stopping to avoid blind pagination.`);
        break;
      }
    }

    pagesVisited += 1;
    currentScrapeRecordsRef = allRecords;

    const currentTotal = getRunningScrapeCount(allRecords);
    const percent = Math.min(99, (pagesVisited / maxPages) * 100);
    const pageDisplay = actualPage;
    const pageTitle = maxScopePageNum != null
      ? `Scraping page ${pageDisplay}/${maxScopePageNum}`
      : `Scraping page ${pageDisplay}`;
    updateStatusOverlay(
      percent,
      pageTitle,
      `Current page: ${pageDisplay} | Locations so far: ${currentTotal}`
    );
    if (typeof setStatusOverlayLiveDetail === "function") {
      const totalHint = maxScopePageNum != null ? ` of ${maxScopePageNum}` : "";
      setStatusOverlayLiveDetail(
        `Live pagination: page ${pageDisplay}${totalHint} | Locations so far: ${currentTotal}`
      );
    }

    if (!scope) {
      if (typeof setStatusOverlayLiveDetail === "function") {
        setStatusOverlayLiveDetail(`Pagination scope is unavailable after page ${pageDisplay}.`);
      }
      return {
        records: allRecords,
        navigated: pagesVisited > 1,
        mode: "click_partial"
      };
    }

    const nextControl = findNextPageControlInScope(scope);
    if (!nextControl || isPagerControlDisabled(nextControl)) {
      log("No next pagination control found; stopping.");
      if (typeof setStatusOverlayLiveDetail === "function") {
        setStatusOverlayLiveDetail(`Reached the last visible page at ${pageDisplay}.`);
      }
      return {
        records: allRecords,
        navigated: pagesVisited > 1,
        mode: "click_complete"
      };
    }

    if (isNavigationPagerControl(nextControl)) {
      const nextHref = getPaginationHref(nextControl);
      log(
        "Detected URL-based pagination; leaving click mode for fetch mode" +
        (nextHref ? ` (${nextHref})` : ".")
      );
      if (typeof setStatusOverlayLiveDetail === "function") {
        setStatusOverlayLiveDetail(`Switching to URL fetch pagination after page ${pageDisplay}.`);
      }
      shouldFallbackToFetch = true;
      break;
    }

    dispatchPaginationClick(nextControl);
    await sleep(400);
    try {
      const win = rootDoc?.defaultView || window;
      const href = String(win?.location?.href || "");
      if (/^#?popup/i.test(win?.location?.hash || "")) {
        win?.history?.replaceState?.(null, "", removePopupHashFromUrl(href));
      }
    } catch (e) {}
    closeBlockingPopups(rootDoc);
    if (typeof setStatusOverlayLiveDetail === "function") {
      setStatusOverlayLiveDetail(`Clicked next from page ${pageDisplay}; waiting for next page...`);
    }
    if (typeof waitForContainerUpdate === "function" && recordsContainerSelector && rootDoc === document) {
      await waitForContainerUpdate(recordsContainerSelector, 6000);
    }
    const advanced = await waitForManualPageAdvance(
      actualPage,
      contentSig,
      recordsContainerSelector,
      itemSelector,
      15000
    );
    closeBlockingPopups(rootDoc);
    await sleep(300);
    const newPageNum = getResolvedCurrentPage(recordsContainerSelector);
    const oldPageNum = Number(actualPage);

    if (
      Number.isFinite(oldPageNum) &&
      Number.isFinite(newPageNum) &&
      newPageNum > oldPageNum + 1
    ) {
      log(`Detected skipped page jump from ${oldPageNum} to ${newPageNum}; stopping to avoid missing data.`);
      break;
    }

    if (!advanced) {
      log("Page did not advance after click; stopping.");
      if (typeof setStatusOverlayLiveDetail === "function") {
        setStatusOverlayLiveDetail(`Page did not advance after ${pageDisplay}; stopping.`);
      }
      break;
    }
  }

  return {
    records: allRecords,
    navigated: pagesVisited > 1,
    mode: shouldFallbackToFetch ? "needs_fetch_fallback" : "click_partial"
  };
}

function countRecords(result) {
  return Array.isArray(result?.records) ? result.records.length : 0;
}

function pickBetterResult(a, b) {
  return countRecords(b) > countRecords(a) ? b : a;
}

async function scrapeUntilDone_SelectMode(recordsContainerSelector, itemSelector, pagerContainerSelector) {
  let bestResult = { records: [], navigated: false, mode: "none" };
  if (typeof setStatusOverlayLiveDetail === "function") {
    setStatusOverlayLiveDetail("Preparing pagination strategy...");
  }

  const pagerScope = resolvePagerScopeForSelectMode(pagerContainerSelector, recordsContainerSelector);
  if (isLoadMorePagerScope(pagerScope)) {
    const loadMoreResult = await scrapeSelectModeByLoadMore(
      recordsContainerSelector,
      itemSelector,
      pagerContainerSelector
    );
    if (countRecords(loadMoreResult) > 0) {
      if (typeof setStatusOverlayLiveDetail === "function") {
        setStatusOverlayLiveDetail("");
      }
      return loadMoreResult;
    }
  }

  const clickResult = await scrapeSelectModeByClickingPager(
    recordsContainerSelector,
    itemSelector,
    pagerContainerSelector
  );
  if (countRecords(clickResult) > countRecords(bestResult)) {
    bestResult = clickResult;
  }

  const shouldTryFetch =
    !clickResult ||
    countRecords(clickResult) === 0 ||
    clickResult.mode === "needs_fetch_fallback" ||
    clickResult.mode === "click_partial";

  if (shouldTryFetch) {
    if (clickResult?.mode === "needs_fetch_fallback") {
      log("Click mode requested fetch fallback; trying finite-fetch pagination.");
    } else if (!clickResult || countRecords(clickResult) === 0) {
      log("Click mode returned no records; trying finite-fetch pagination.");
    } else {
      log("Click mode was partial; trying finite-fetch pagination for additional coverage.");
    }

    const fetchResult = await scrapeSelectModeByFiniteFetchPages(
      recordsContainerSelector,
      itemSelector,
      pagerContainerSelector,
      { silent: true }
    );
    if (countRecords(fetchResult) > countRecords(bestResult)) {
      bestResult = fetchResult;
    }
  }

  if (typeof setStatusOverlayLiveDetail === "function") {
    setStatusOverlayLiveDetail("");
  }
  return bestResult;
}
    // ---------- Public entry point from popup ----------

    window.locationScraperStart = function (config) {
      config = config || {};
      const mode = config.mode || "dropdown";

      hideStatusOverlay();
      if (mode === "dropdown") {
        beginSidebarSession("Dropdown");
      } else if (mode === "stateLinks") {
        beginSidebarSession("State Links");
      } else {
        clearSidebarSessionUi().catch(() => {});
      }

      log("Starting guided mode: " + mode);



      if (mode === "dropdown") {
        const dropdownMode = createDropdownMode({
          sleep,
          log,
          alertOnce,
          customConfirm,
          updateStatusOverlay,
          setStatusOverlayLiveDetail,
          waitForContainerUpdate,
          scrapeAllPagesForCurrentFilter,
          buildCssSelector,
          startSinglePick,
          askForPaginationSelector,
          finishExtraction,
          hideStatusOverlay,
        });

        dropdownMode.startDropdownWizard();
      }



      else if (mode === "select") {
        function locationScraperStart_SelectOnly() {
          let recordsContainerSelector = null;
          let itemSelector = null;

          function scoreValidationForManualPick(v) {
            if (!v) return -9999;
            const count = Number(v.count) || 0;
            const parsed = Number(v.parsed) || 0;
            const parseRate = Number(v.parseRate) || 0;
            const unmatched = Math.max(0, count - parsed);

            let score = 0;
            score += Math.min(70, count);
            score += parsed * 24;
            score += parseRate * 45;
            score -= unmatched * 22;
            if (v.valid) score += 25;
            if (parsed === 0) score -= 90;
            else if (parsed === 1) score -= 28;
            if (v.reason === "no_parseable_items") score -= 40;
            if (count > 140 && parseRate < 0.2) score -= 35;
            return score;
          }

          function inferBestManualPickCandidate(clickedElement) {
            const seeds = [];
            const pushSeed = (el) => {
              if (!el) return;
              if (seeds.includes(el)) return;
              seeds.push(el);
            };

            pushSeed(clickedElement);
            pushSeed(clickedElement?.parentElement || null);
            pushSeed(
              clickedElement?.closest?.(
                "article, li, section, .card, .location, .store, .office, [class*='hospital'], [class*='location'], [class*='facility']"
              ) || null
            );
            pushSeed(clickedElement?.closest?.("main, [role='main']") || null);

            let best = null;

            for (const seed of seeds) {
              const guessed = findBestCardsContainerFromClick(seed);
              const container = guessed?.containerEl || seed?.parentElement || seed;
              const sel = guessed?.itemSelector || null;
              const validation = validatePickedContainer(container, sel);
              const score = scoreValidationForManualPick(validation);

              if (!best || score > best.score) {
                best = { containerEl: container, itemSelector: sel, validation, score };
              }

              // Recovery path: when parseability is weak, try discovered repeating siblings.
              if ((validation?.parsed || 0) <= 1 && typeof discoverRepeatingCards === "function") {
                const discovered = discoverRepeatingCards(container);
                if (discovered && discovered.length >= 2) {
                  const first = discovered[0];
                  const altContainer = first?.parentElement || container;
                  const altSelector = (first?.tagName || "").toLowerCase() || sel;
                  const altValidation = validatePickedContainer(altContainer, altSelector);
                  const altScore = scoreValidationForManualPick(altValidation) + 3;
                  if (!best || altScore > best.score) {
                    best = {
                      containerEl: altContainer,
                      itemSelector: altSelector,
                      validation: altValidation,
                      score: altScore
                    };
                  }
                }
              }
            }

            return best;
          }

          (async () => {
            startSinglePick(
            "Hover over ONE example location card / row and click it.",
            async ({ element }) => {
              let bestCandidate = inferBestManualPickCandidate(element);
              let containerEl = bestCandidate?.containerEl || element.parentElement;
              itemSelector = bestCandidate?.itemSelector || null;

              // Validate and preview the inferred list
              const validation = bestCandidate?.validation || validatePickedContainer(containerEl, itemSelector);

              // Highlight matched items briefly
              const highlightEls = (validation.items || []).slice(0, 30);
              const prevOutlines = highlightEls.map((el) => el.style.outline);
              highlightEls.forEach((el) => { el.style.outline = "2px solid #22c55e"; });

              let previewMsg = `I found ${validation.count} matching cards.`;
              if (validation.parsed < validation.count) {
                previewMsg +=
                  `\nParser recognized ${validation.parsed} directly; ` +
                  `${validation.count - validation.parsed} will be scraped with fallback extraction.`;
              }
              if (validation.previewNames.length) {
                const first3 = validation.previewNames.slice(0, 3).map((n) => "  ? " + n).join("\n");
                previewMsg += "\n\nPreview:\n" + first3;
                if (validation.previewNames.length > 3) {
                  const last = validation.previewNames.slice(-Math.min(3, validation.previewNames.length - 3)).map((n) => "  ? " + n).join("\n");
                  previewMsg += "\n  ...\n" + last;
                }
              }
              previewMsg += "\n\nUse this list?";

              if (!validation.valid) {
                previewMsg = `? Low confidence: ${validation.reason || "few parseable cards"}.\n\n` + previewMsg;
              }

              const confirmed = await customConfirm(previewMsg);
              highlightEls.forEach((el, i) => { el.style.outline = prevOutlines[i] || ""; });

              if (!confirmed) {
                alertOnce("Pick cancelled. Please click a different location card.");
                return locationScraperStart_SelectOnly();
              }

              recordsContainerSelector = {
                liveEl: containerEl,
                fingerprint: getElementFingerprint(containerEl),
                selector: buildCssSelector(containerEl)
              };

              askForPaginationSelector(async (pagerContainerSelector) => {
                try {
                  updateStatusOverlay(
                    10,
                    "Starting manual picker extraction...",
                    pagerContainerSelector
                      ? "Pagination selected. Scraping all pages."
                      : "No pagination selected. Scraping the current page."
                  );

                  const result = await scrapeUntilDone_SelectMode(
                    recordsContainerSelector,
                    itemSelector,
                    pagerContainerSelector
                  );
                  const records = result?.records || [];
                  if (records && records.length) {
                    updateStatusOverlay(
                      95,
                      "Preparing export...",
                      `Locations so far: ${records.length}`
                    );
                    await finishExtraction(records);
                  } else {
                    updateStatusOverlay(100, "Scraping finished.", "Locations so far: 0 | No locations found.");
                    alertOnce("Finished, but no locations found.");
                  }
                } catch (err) {
                  safeConsoleError(err);
                  alertOnce("Error during scraping: " + err);
                  hideStatusOverlay();
                }
              });
            },
            { allowPageClick: false }
          );
          })();
        }

        locationScraperStart_SelectOnly();
      } else if (mode === "stateLinks") {
        clearStateLinksArtifacts();
        const explicitSetupMode = String(config.stateLinksSetupMode || "").toLowerCase();

        (async () => {
          const preferredSetupMode =
            explicitSetupMode === "manual" || explicitSetupMode === "automatic"
              ? explicitSetupMode
              : await getPreferredStateLinksSetupMode();
          let useAutomatic = true;
          if (preferredSetupMode === "manual") {
            useAutomatic = false;
          } else if (preferredSetupMode === "automatic") {
            useAutomatic = true;
          } else {
            useAutomatic = await customConfirm(
              "Choose how to run State Links Navigator.\n\n" +
              "Automatic scrape (Recommended): click one level 1 link, then scraper auto-detects deeper levels and location cards.\n\n" +
              "Manual scrape: click level 1, then manually confirm/pick level 2/3/... links, then pick one sample location card.",
              {
                title: "State Links Navigator",
                eyebrow: "Setup mode",
                okText: "Automatic (Recommended)",
                cancelText: "Manual scrape"
              }
            );
          }

          if (!useAutomatic) {
            startStateLinksManualSetupWizard();
            return;
          }

          // Automatic setup: pick one level-1 link and let recursive crawler continue.
          startSinglePick(
            "Hover over one state / region link (for example 'Arizona (13)' or 'California (230)') and click it.",
            async ({ element }) => {
              const raw = getElementUrl(element);
              const href = normalizeUrl(raw, window.location.href);

              if (!href) {
                alertOnce(
                  "That element doesn't look like a navigational link/button. Please pick a state card/tile or a text link that opens the state page."
                );
                return;
              }

              const states = collectStateLinksFromPage(element);
              if (!states.length) {
                alertOnce(
                  "I couldn't find other similar state/location links on this page. Try picking another example link."
                );
                return;
              }

              const sampleStateLabel =
                ((element.innerText || element.getAttribute?.("aria-label") || element.getAttribute?.("title") || "").trim()) ||
                href;

              const cfg = {
                states,
                sampleStateUrl: href,
                sampleStateLabel,
                step: "scraping",
                hasInnerLinks: true,
                innerPattern: null,
                sampleInnerUrl: null,
                sampleInnerLabel: "",
                cardPattern: null
              };
              saveStateLinksConfig(cfg);

              alertOnce(
                `Found ${states.length} top-level links. Starting automatic recursive crawl now.`
              );

              beginStateLinksScrape(cfg);
            },
            { allowPageClick: false }
          );
        })().catch((err) => {
          safeConsoleError(err);
          alertOnce("Unable to start State Links setup: " + (err?.message || err), { tone: "danger" });
        });
      } else {
        alertOnce(
          "Unknown mode from popup. Please reload the extension and try again."
        );
      }
    };

    window.locationScraperCancel = function () {
      cancelCurrentScrape();
      clearSidebarSessionUi().catch(() => {});
    };

    log("LocationScraper content script loaded.");
  })();
}

// runtime integration guard layer: enforce one active runtime mode per tab.
(function() {
  if (window.__locationModesGuardInstalled) {
    return;
  }
  window.__locationModesGuardInstalled = true;

  const originalStart = typeof window.locationScraperStart === "function"
    ? window.locationScraperStart
    : null;
  const originalCancel = typeof window.locationScraperCancel === "function"
    ? window.locationScraperCancel
    : null;

  function mapRequestedMode(mode) {
    if (mode === "stateLinks") {
      return "state_links";
    }
    if (mode === "dropdown") {
      return "drop_links";
    }
    if (mode === "select") {
      return "manual";
    }
    return null;
  }

  function clearImportedUiArtifacts() {
    const selectors = [
      "#location-scraper-confirm-bg",
      "#location-scraper-status-overlay",
      "#location-scraper-pick-banner",
      ".ls-ui-toast-stack",
      ".ls-status-overlay",
      ".ls-pick-hud"
    ];
    selectors.forEach(function(selector) {
      try {
        document.querySelectorAll(selector).forEach(function(node) {
          if (node && node.parentNode) {
            node.parentNode.removeChild(node);
          }
        });
      } catch (e) {
        // ignore cleanup errors
      }
    });
  }

  if (originalStart) {
    window.locationScraperStart = function(config) {
      const cfg = config || {};
      const mappedMode = mapRequestedMode(cfg.mode);
      if (!mappedMode) {
        throw new Error("Unsupported mode.");
      }
      const activeMode = window.__SCRAPER_ACTIVE_MODE__ || null;
      if (activeMode && activeMode !== mappedMode) {
        throw new Error("Another mode is active. Please cancel it first.");
      }
      window.__SCRAPER_ACTIVE_MODE__ = mappedMode;
      return originalStart(cfg);
    };
  }

  window.locationScraperCancel = function() {
    try {
      if (originalCancel) {
        originalCancel();
      }
    } finally {
      clearImportedUiArtifacts();
      if (window.__SCRAPER_ACTIVE_MODE__ && window.__SCRAPER_ACTIVE_MODE__ !== "manual") {
        window.__SCRAPER_ACTIVE_MODE__ = null;
      }
    }
  };
})();
