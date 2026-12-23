/**
 * Client-side initialization for live code blocks.
 *
 * The SSG Shiki transformer renders each interactive block as fully-formed,
 * SEO-visible SSR markup (a `code-window` with the highlighted code in the DOM).
 * This module **progressively enhances** that markup in place — it never
 * `render()`s over or wipes the server DOM, so the code sample stays in the HTML
 * and there is no structural divergence from the host framework's page
 * hydration (the cause of the duplicated-widget bug, signalxjs/live-code#34).
 *
 * Enhancement is delegated / event-based:
 *  - clicking a `.code-window-try-live` button opens the Monaco playground modal;
 *  - clicking a `.code-window-tab` switches the visible pane;
 *  - a `[data-live-preview]` block runs its code into its preview container when
 *    it scrolls into view, streaming console output into the console pane.
 *
 * On a page a sigx app hydrates, a preview only starts once that is done: its
 * output is DOM the server didn't send, and hydration would remove it, warn, or
 * throw on it (signalxjs/live-code#93).
 */

import { render } from 'sigx';
import { LiveCodeModal } from './components/LiveCodeModal';
import { runCode, clearPreview, clearConsole, getConsoleLogs, onConsole, type ConsoleEntry } from './execution';
import { initAllRuntimes } from './runtime';
import { injectStyles } from './utils/modal-styles';
import { configurePlayground, getPlaygroundConfig, type PlaygroundConfig } from './playground-config';

export { injectStyles } from './utils/modal-styles';
export { configurePlayground, getPlaygroundConfig, type PlaygroundConfig, type OpenPlaygroundContext } from './playground-config';

let clickHandlerInitialized = false;
let modalCounter = 0;

/** Live-preview blocks we've attached a run-on-view observer to. */
const observedBlocks = new WeakSet<Element>();

/** A running preview: the container it ran into, the code it reflects, and the
 *  console subscription to tear down when the block is reused or detached. */
interface ActivePreview {
    containerId: string;
    /** `data-live-code` at run time — lets us detect a block reused for new code. */
    sig: string;
    /** Generation of this run; a later run for the same block supersedes it. */
    runId: number;
    offConsole: (() => void) | null;
}
const activePreviews = new Map<HTMLElement, ActivePreview>();

/**
 * Runtime init, shared and awaited by every preview run. `isRuntimeInitialized()`
 * flips true the instant `window.__SIGX__` is set — at the *start* of
 * `initAllRuntimes()`, before the optional runtimes (router / store / daisyui /
 * registered modules) finish — so gating a run on it can execute a preview
 * against half-loaded globals. Memoize the in-flight promise and await it.
 */
let runtimeReady: Promise<void> | null = null;
function ensureRuntimes(): Promise<void> {
    if (!runtimeReady) runtimeReady = initAllRuntimes();
    return runtimeReady;
}

function decodeBase64(str: string): string {
    try {
        return decodeURIComponent(escape(atob(str)));
    } catch {
        return atob(str);
    }
}

function escapeHtml(str: string): string {
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function openPlaygroundModal(code: string, language: string, filename: string) {
    injectStyles();

    const modalRoot = document.createElement('div');
    modalRoot.id = `playground-modal-root-${++modalCounter}`;
    document.body.appendChild(modalRoot);

    const handleClose = () => {
        // Unmount first to fire onUnmounted hooks before removing the host element.
        render(null as any, modalRoot);
        modalRoot.remove();
    };

    render(
        <LiveCodeModal
            code={code}
            language={language}
            filename={filename}
            onClose={handleClose}
        />,
        modalRoot
    );
}

// --- Waiting for hydration ------------------------------------------------

/** How often to look again while blocks wait for the app to hydrate them. */
const HYDRATION_POLL_MS = 30;

/**
 * How long after the page has loaded to keep waiting. Server-rendered markup
 * that no client app ever hydrates looks the same as markup about to be.
 */
const HYDRATION_TIMEOUT_MS = 5000;

let hydrationDeadline: number | null = null;
let hydrationTimer: ReturnType<typeof setTimeout> | null = null;

/** Tabs picked before the block was hydrated, which resets the panes. */
const earlyTabs = new WeakMap<HTMLElement, string>();

/**
 * Whether sigx server-rendered this block and hasn't hydrated it yet. The server
 * closes each component with a `<!--$c:N-->` comment, so inside SSR output one
 * follows the block or an ancestor; `hydrate()` (like `render()`) sets `_vnode`
 * on its container when its walk, which is synchronous, has finished.
 */
function isUnhydrated(block: HTMLElement): boolean {
    let serverRendered = false;
    for (let el: Element | null = block; el; el = el.parentElement) {
        if ((el as Element & { _vnode?: unknown })._vnode) return false;
        for (let node = el.nextSibling; node && !serverRendered; node = node.nextSibling) {
            serverRendered = node.nodeType === Node.COMMENT_NODE && (node as Comment).data.startsWith('$c:');
        }
    }
    return serverRendered;
}

/** Whether to leave this block's DOM alone for now, and look again shortly. */
function mustWaitForHydration(block: HTMLElement): boolean {
    if (!isUnhydrated(block)) return false;
    if (hydrationDeadline === null && document.readyState === 'complete') {
        hydrationDeadline = Date.now() + HYDRATION_TIMEOUT_MS;
    }
    if (hydrationDeadline !== null && Date.now() >= hydrationDeadline) return false;
    hydrationTimer ??= setTimeout(() => {
        hydrationTimer = null;
        enhancePreviewBlocks();
    }, HYDRATION_POLL_MS);
    return true;
}

// --- Tab switching --------------------------------------------------------

/** Show the `tab` pane within a live-preview block and mark its button active. */
function switchTab(block: HTMLElement, tab: string) {
    for (const btn of block.querySelectorAll<HTMLElement>('.code-window-tab[data-tab]')) {
        btn.classList.toggle('code-window-tab-active', btn.getAttribute('data-tab') === tab);
    }
    for (const pane of block.querySelectorAll<HTMLElement>('[data-pane]')) {
        // '' restores the CSS default display; 'none' hides — mirrors the SSR
        // markup, which inlines `display:none` on every pane but the first.
        pane.style.display = pane.getAttribute('data-pane') === tab ? '' : 'none';
    }
}

// --- Console rendering ----------------------------------------------------

const CONSOLE_TYPES = new Set(['log', 'info', 'warn', 'error']);

/**
 * Clamp a console entry's `type` to the known set before it reaches HTML. The
 * field is typed as a union, but preview code runs untrusted and can push an
 * arbitrary `type` into `window.__LIVE_CODE_CONSOLE__`; interpolating it raw
 * into the line's class attribute would be an HTML-injection/XSS vector.
 */
function consoleType(type: string): string {
    return CONSOLE_TYPES.has(type) ? type : 'log';
}

function consoleIcon(type: string): string {
    switch (type) {
        case 'error': return '✕';
        case 'warn': return '⚠';
        case 'info': return 'ℹ';
        default: return '›';
    }
}

/** Paint console output into the block's console pane and update the tab badge. */
function renderConsole(block: HTMLElement, logs: ConsoleEntry[]) {
    const pane = block.querySelector('.code-window-console-pane');
    // Nothing to show and nothing shown: the placeholder is already there.
    if (pane && (logs.length > 0 || pane.querySelector('.code-window-console-line'))) {
        pane.innerHTML = logs.length === 0
            ? '<div class="code-window-console-empty">No console output</div>'
            : logs.map((log) => {
                const type = consoleType(log.type);
                return `<div class="code-window-console-line code-window-console-${type}">` +
                    `<span class="code-window-console-icon">${consoleIcon(type)}</span>` +
                    `<span class="code-window-console-text">${escapeHtml(log.args.join(' '))}</span>` +
                '</div>';
            }).join('');
    }

    const consoleTab = block.querySelector('.code-window-tab[data-tab="console"]');
    if (consoleTab) {
        let badge = consoleTab.querySelector('.code-window-tab-badge');
        if (logs.length > 0) {
            if (!badge) {
                badge = document.createElement('span');
                badge.className = 'code-window-tab-badge';
                consoleTab.appendChild(badge);
            }
            badge.textContent = String(logs.length);
        } else if (badge) {
            badge.remove();
        }
    }
}

// --- Preview execution ----------------------------------------------------

let runSeq = 0;

/**
 * The block's source code (base64). The SSG puts `data-live-code` on the
 * `[data-live-preview]` wrapper — that's authoritative and is what we read. As a
 * fallback only when the wrapper carries no attribute, we read it from a
 * descendant (e.g. the Try-Live button), so a block that somehow has it only on a
 * child still resolves a value.
 */
function blockCode(block: HTMLElement): string | null {
    return block.getAttribute('data-live-code')
        ?? block.querySelector('[data-live-code]')?.getAttribute('data-live-code')
        ?? null;
}

/**
 * Whether a block has somewhere to show a run. A code-only block
 * (`data-tabs="code"`) is for reading: its snippet is often a fragment, so it is
 * never executed (#95). Markup without `data-tabs` counts as runnable.
 */
function isRunnable(block: HTMLElement): boolean {
    const tabs = block.getAttribute('data-tabs');
    return tabs === null || tabs.split(',').some((tab) => tab === 'preview' || tab === 'console');
}

/** Tear down a block's running preview (console subscription + sandbox DOM). */
function teardownPreview(block: HTMLElement) {
    const active = activePreviews.get(block);
    if (!active) return;
    active.offConsole?.();
    clearPreview(document.getElementById(active.containerId));
    // Free the container's console buffer too, or its log array lingers in
    // `window.__LIVE_CODE_CONSOLE__` for every preview id seen across SPA nav.
    clearConsole(active.containerId);
    activePreviews.delete(block);
}

/**
 * Run a `[data-live-preview]` block's code into its preview container. Returns
 * whether a run was actually started — `false` when the markup isn't ready or the
 * payload won't decode, so the caller can leave the block un-marked and retry it
 * on a later scan instead of stranding it "observed but never run".
 */
function runPreview(block: HTMLElement): boolean {
    const container = block.querySelector<HTMLElement>('.code-window-preview-container');
    const codeBase64 = blockCode(block);
    if (!isRunnable(block) || !container || !container.id || !codeBase64) return false;
    const containerId = container.id;

    // Decode up front — it can throw on a malformed payload — so we bail before
    // subscribing / tracking and never leak a console subscription on a bad block.
    let code: string;
    try {
        code = decodeBase64(codeBase64);
    } catch {
        return false;
    }

    // A reused block (SPA nav) may already have a running preview — replace it.
    teardownPreview(block);

    // Tag this run; an async continuation must bail if a newer run for the same
    // block (e.g. a resync mid-flight) has superseded it, or a stale `runCode()`
    // could overwrite the newer preview's UI/console when it finally resolves.
    const runId = ++runSeq;
    const superseded = () => activePreviews.get(block)?.runId !== runId;

    const pane = block.querySelector('.code-window-preview-pane');
    const loadingEl = pane?.querySelector<HTMLElement>('.code-window-preview-loading') ?? null;
    const errorEl = pane?.querySelector<HTMLElement>('.code-window-error') ?? null;
    const setLoading = (on: boolean) => { if (loadingEl) loadingEl.style.display = on ? 'flex' : 'none'; };
    const setError = (msg: string | null) => {
        if (!errorEl) return;
        errorEl.style.display = msg ? 'flex' : 'none';
        const text = errorEl.querySelector('.code-window-error-text');
        if (text) text.textContent = msg ?? '';
    };

    // Subscribe to the live console stream (fires immediately, then per log).
    const offConsole = onConsole(containerId, (logs) => renderConsole(block, logs));
    activePreviews.set(block, { containerId, sig: codeBase64, runId, offConsole });

    void (async () => {
        try {
            await ensureRuntimes();
            if (superseded()) return;
            setLoading(true);
            setError(null);
            // Let the runtime injection settle before executing.
            await new Promise((resolve) => requestAnimationFrame(resolve));
            if (superseded()) return;
            const result = await runCode(code, containerId);
            if (superseded()) return;
            if (!result.success && result.error) setError(result.error);
            renderConsole(block, getConsoleLogs(containerId));
        } catch (err) {
            if (superseded()) return;
            setError(err instanceof Error ? err.message : String(err));
            console.error('[live-code] Failed to run preview:', err);
        } finally {
            if (!superseded()) setLoading(false);
        }
    })();

    return true;
}

// --- Enhancement scan -----------------------------------------------------

// A single module-level observer. A fresh observer kept only in a local would be
// eligible for GC before a not-yet-visible block intersects — dropping its run —
// since IntersectionObserver holds only weak references to its targets. Created
// lazily so the module stays import-safe where IntersectionObserver is absent.
let previewObserver: IntersectionObserver | null = null;
function getPreviewObserver(): IntersectionObserver {
    if (!previewObserver) {
        previewObserver = new IntersectionObserver((entries) => {
            for (const entry of entries) {
                if (entry.isIntersecting) {
                    const block = entry.target as HTMLElement;
                    previewObserver!.unobserve(block);
                    // Not ready yet → un-mark so a later scan re-observes and retries.
                    if (!runPreview(block)) observedBlocks.delete(block);
                }
            }
        }, { rootMargin: '50px', threshold: 0.01 });
    }
    return previewObserver;
}

/** Attach the run-on-view observer to any not-yet-observed, hydrated blocks. */
function enhancePreviewBlocks() {
    const blocks = [...document.querySelectorAll<HTMLElement>('[data-live-preview]')]
        .filter((block) => !observedBlocks.has(block) && isRunnable(block) && !mustWaitForHydration(block));

    for (const block of blocks) {
        const tab = earlyTabs.get(block);
        if (tab === undefined) continue;
        earlyTabs.delete(block);
        switchTab(block, tab);
    }

    // Where IntersectionObserver is unavailable (older engines, some test/SSR
    // shims), don't crash all of live-code — just run every preview eagerly.
    if (typeof IntersectionObserver === 'undefined') {
        for (const block of blocks) {
            observedBlocks.add(block);
            // Not ready yet → un-mark so a later scan retries it.
            if (!runPreview(block)) observedBlocks.delete(block);
        }
        return;
    }

    const observer = getPreviewObserver();
    for (const block of blocks) {
        observedBlocks.add(block);
        observer.observe(block);
    }
}

/**
 * Re-sync previews after SPA navigation. The host framework reuses code-window
 * DOM across routes (keyless reconciliation patches the same element in place),
 * so a block we already ran can resurface carrying *different* code. For each
 * tracked preview whose block detached or whose `data-live-code` changed, tear
 * the stale run down — and immediately re-run a reused block, since it's already
 * on screen and won't re-trigger the (one-shot) IntersectionObserver. New blocks
 * are picked up by `enhancePreviewBlocks()`.
 */
function resyncPreviews() {
    for (const [block, active] of activePreviews) {
        const sig = blockCode(block);
        // "Reused in place" also requires the same preview container: the
        // reconciler can swap `.code-window-preview-container` (new id / node)
        // while leaving `data-live-code` untouched — code unchanged but the
        // tracked `containerId`/console subscription now point at stale DOM.
        const containerId = block.querySelector<HTMLElement>('.code-window-preview-container')?.id;
        const reusedInPlace = block.isConnected && block.matches('[data-live-preview]')
            && sig === active.sig && containerId === active.containerId;
        if (reusedInPlace) continue;

        teardownPreview(block);
        if (block.isConnected && block.matches('[data-live-preview]') && sig) {
            // Same element, new code — re-run directly (it's on screen already and
            // the observer fired for it once). If it isn't ready, un-mark so the
            // trailing enhance pass re-observes and retries it.
            if (!runPreview(block)) observedBlocks.delete(block);
        } else {
            // Detached, repurposed, or temporarily without `data-live-code` during
            // reconciliation. Drop it from the observed set (and the observer, if
            // one exists) so a later scan re-observes and retries it once it's
            // ready / re-attached. Don't force the observer into being — it may
            // never have been created (or be unavailable).
            observedBlocks.delete(block);
            previewObserver?.unobserve(block);
        }
    }
    enhancePreviewBlocks();
}

const NAVIGATE_EVENT = 'sigx:live-code-navigate';

/**
 * Re-sync previews on SPA navigation. The host framework reuses code-window DOM
 * across routes and can't re-run our previews, so we listen for a navigation
 * signal to re-sync — deferred past the framework's own re-render of the new
 * route, and repeated once to absorb async/batched renders.
 *
 * The history patch that emits the signal is installed once per page (guarded by
 * a marker on `window`), so HMR, multiple bundles, or several `@sigx/live-code`
 * instances don't re-wrap `history` or stack `popstate` listeners.
 */
function installNavigationHooks() {
    if (typeof window === 'undefined' || typeof history === 'undefined') return;

    const resync = () => resyncPreviews();
    window.addEventListener(NAVIGATE_EVENT, () => {
        setTimeout(resync, 0);
        setTimeout(resync, 80);
    });

    const marker = '__sigxLiveCodeHistoryPatched__';
    if ((window as unknown as Record<string, unknown>)[marker]) return;
    (window as unknown as Record<string, unknown>)[marker] = true;

    const emit = () => window.dispatchEvent(new Event(NAVIGATE_EVENT));
    for (const method of ['pushState', 'replaceState'] as const) {
        const original = history[method];
        history[method] = function patched(this: History, ...args: unknown[]) {
            const result = (original as (...a: unknown[]) => unknown).apply(this, args);
            emit();
            return result;
        } as History[typeof method];
    }
    window.addEventListener('popstate', emit);
}

/**
 * Initialize live code block handlers. Safe to call multiple times (HMR-friendly).
 *
 * @param options - Optional playground overrides (trigger label, custom open handler),
 *                   forwarded to {@link configurePlayground}.
 */
export function initLiveCodeBlocks(options?: PlaygroundConfig) {
    if (options) configurePlayground(options);

    if (!clickHandlerInitialized) {
        clickHandlerInitialized = true;

        document.addEventListener('click', (e) => {
            const target = e.target as Element;

            // Tab switch within a live-preview block (pure show/hide, no modal).
            const tabBtn = target.closest('.code-window-tab[data-tab]');
            if (tabBtn) {
                const block = tabBtn.closest<HTMLElement>('[data-live-preview]');
                if (block) {
                    // Purely client-side show/hide — never let a tab button (even
                    // a stray `type="submit"`) submit a surrounding form.
                    e.preventDefault();
                    e.stopPropagation();
                    const tab = tabBtn.getAttribute('data-tab') ?? 'preview';
                    switchTab(block, tab);
                    if (!observedBlocks.has(block)) earlyTabs.set(block, tab);
                    return;
                }
            }

            // "Try Live" — preview blocks and standalone live blocks share the
            // same delegated handler now that both carry `data-live-code`.
            const button = target.closest('.code-window-try-live');
            if (!button) return;

            e.preventDefault();
            e.stopPropagation();

            const codeBase64 = button.getAttribute('data-live-code');
            const lang = button.getAttribute('data-lang') || 'tsx';
            const filename = button.getAttribute('data-filename') || '';

            if (!codeBase64) {
                console.error('[live-code] No code data found on Try Live button');
                return;
            }

            const code = decodeBase64(codeBase64);

            // Let consumers own the playground UI if they've configured a handler.
            const { openPlayground } = getPlaygroundConfig();
            if (openPlayground) {
                openPlayground({ code, language: lang, filename });
            } else {
                openPlaygroundModal(code, lang, filename);
            }
        });
    }

    // A page whose blocks are all code-only runs nothing, so there's no runtime
    // to load up front. A runnable block added later loads it when it runs.
    const blocks = [...document.querySelectorAll<HTMLElement>('[data-live-preview]')];
    if (blocks.length > 0 && !blocks.some(isRunnable)) return;

    ensureRuntimes().then(enhancePreviewBlocks).catch((err) => {
        console.warn('[live-code] Some runtimes failed to initialize:', err);
        enhancePreviewBlocks();
    });
}

if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => initLiveCodeBlocks());
    } else {
        initLiveCodeBlocks();
    }

    // Re-run previews the host framework strands or repurposes on SPA navigation.
    installNavigationHooks();

    // MutationObserver picks up preview blocks added/removed by SPA navigation /
    // async content, and — under core 0.6's keyless reconciler — blocks whose
    // `data-live-code` the framework rewrites *in place* on an element reused
    // across routes (childList alone misses that). We re-sync on a newly-added
    // or removed block (the latter so detached previews get torn down promptly,
    // not leaked) and on any `data-live-code` change within a block subtree —
    // the attribute can land on a descendant (e.g. the Try-Live button), so we
    // match the nearest `[data-live-preview]` ancestor, not just the target.
    // `pendingCodeChange` is sticky across debounced deliveries so an attribute
    // change in one batch survives a later childList-only batch that reschedules
    // the timer.
    const isOrContainsBlock = (node: Node): boolean =>
        node instanceof HTMLElement &&
        (node.hasAttribute?.('data-live-preview') || !!node.querySelector?.('[data-live-preview]'));

    let pendingCodeChange = false;
    const domObserver = new MutationObserver((mutations) => {
        let structuralChange = false;
        for (const mutation of mutations) {
            if (mutation.type === 'attributes') {
                const target = mutation.target;
                if (target instanceof HTMLElement &&
                    (target.hasAttribute('data-live-preview') || target.closest('[data-live-preview]'))) {
                    pendingCodeChange = true;
                }
                continue;
            }
            if (mutation.type !== 'childList') continue;
            for (const node of mutation.addedNodes) {
                if (isOrContainsBlock(node)) { structuralChange = true; break; }
            }
            if (structuralChange) continue;
            for (const node of mutation.removedNodes) {
                if (isOrContainsBlock(node)) { structuralChange = true; break; }
            }
        }

        if (structuralChange || pendingCodeChange) {
            clearTimeout((domObserver as any)._timeout);
            (domObserver as any)._timeout = setTimeout(() => {
                pendingCodeChange = false;
                resyncPreviews();
            }, 10);
        }
    });

    const startObserving = () => {
        domObserver.observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['data-live-code'],
        });
    };

    if (document.body) {
        startObserving();
    } else {
        document.addEventListener('DOMContentLoaded', startObserving);
    }

    window.addEventListener('sigx:mdx-hmr', () => {
        setTimeout(enhancePreviewBlocks, 50);
    });

    const hot = (import.meta as any).hot;
    if (hot) {
        hot.on('vite:afterUpdate', () => {
            setTimeout(enhancePreviewBlocks, 100);
        });
    }
}
