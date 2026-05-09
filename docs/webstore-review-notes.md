# Chrome Web Store Reviewer Notes

## Sandbox Evaluator (`unsafe-eval`) Rationale

This extension includes a sandbox page at `sandbox/datafilter-evaluator.html` with:

- `sandbox allow-scripts; script-src 'self' 'unsafe-eval'`

Purpose:

- It allows users to run local data-filter expressions on their own scraped text/records.
- This feature is equivalent to a local formatter/transform step and is not used to load or execute remote code.

Safety controls in place:

- The evaluator accepts only message type `ls_datafilter_eval`.
- Expressions are validated for max length and forbidden tokens/characters.
- Access to browser/DOM/network globals is explicitly blocked in the evaluator scope (`chrome`, `window`, `document`, `fetch`, `XMLHttpRequest`, etc.).
- Inputs and outputs are JSON-serialized clones, preventing function/object capability transfer.
- The sandbox script is bundled locally and loaded only from extension package files.

Non-goals:

- The sandbox does not fetch external scripts.
- The sandbox does not grant access to privileged extension APIs.
