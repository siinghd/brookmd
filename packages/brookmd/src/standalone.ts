/**
 * brookmd in one file, for a page with no build step:
 *
 * ```html
 * <script type="module" src="https://cdn.jsdelivr.net/npm/brookmd/dist/standalone.js"></script>
 * <brook-markdown># Hello **world**</brook-markdown>
 * ```
 *
 * Loading it registers `<brook-markdown>`. The worker and the WASM are inside, so
 * it runs from any origin. In a bundled app import brookmd/element or
 * brookmd/client instead: they load the worker and the WASM as separate files.
 */
import { defineBrookMarkdown } from "./element";

export { BrookClient, BrookPool, chatDefaults, createUrlPolicy, getDefaultPool } from "./client";
export { mountBrookMarkdown } from "./dom";
export { defineBrookMarkdown };

defineBrookMarkdown();
