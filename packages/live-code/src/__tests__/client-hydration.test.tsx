// @vitest-environment happy-dom
/**
 * A preview must leave server-rendered markup alone until the host app has
 * hydrated it (#93). This drives the real client, the real `renderToString` and
 * the real `hydrate`; only the execution of the snippet is stubbed.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { component, defineApp } from 'sigx';
import { renderToString } from '@sigx/server-renderer/server';
import { ssrClientPlugin } from '@sigx/server-renderer/client';

const { runCodeSpy } = vi.hoisted(() => ({ runCodeSpy: vi.fn() }));

vi.mock('../execution', async (importOriginal) => ({
    ...await importOriginal<typeof import('../execution')>(),
    runCode: (...args: unknown[]) => runCodeSpy(...args),
}));
vi.mock('../components/LiveCodeModal', () => ({ LiveCodeModal: () => null }));
vi.mock('../runtime', () => ({
    initAllRuntimes: vi.fn().mockResolvedValue(undefined),
    isRuntimeInitialized: () => true,
}));

let blockSeq = 0;

/** The SSG's markup for a live block, whitespace text nodes included. */
function makePage(containerId: string) {
    return component(() => () => (
        <main>
            <div class="live-preview-island" data-live-preview data-live-code={btoa('CODE')}>
                <button type="button" class="code-window-tab code-window-tab-active" data-tab="preview">Preview</button>
                <button type="button" class="code-window-tab" data-tab="console">Console</button>
                <div class="code-window-preview-pane" data-pane="preview">
                    {'\n  '}
                    <div class="code-window-preview-container" id={containerId}></div>
                    {'\n  '}
                </div>
                <div class="code-window-console-pane" data-pane="console" style="display:none;">
                    {'\n  '}
                    <div class="code-window-console-empty">No console output</div>
                    {'\n  '}
                </div>
            </div>
        </main>
    ));
}

const quiet = () => new Promise((resolve) => setTimeout(resolve, 120));

let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
    // No IntersectionObserver: every block counts as in view, the worst case.
    (globalThis as any).IntersectionObserver = undefined;
    (globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => { cb(0); return 0; };
    await import('../client');
});

beforeEach(() => {
    document.body.innerHTML = '';
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    error = vi.spyOn(console, 'error').mockImplementation(() => {});
    runCodeSpy.mockReset();
    // What a real run does to the page: render into the container, log a line.
    runCodeSpy.mockImplementation(async (_code: string, id: string) => {
        document.getElementById(id)!.innerHTML = '<div id="sandbox">rendered</div>';
        const store = window.__LIVE_CODE_CONSOLE__!;
        store.logs[id] = [{ type: 'log', args: ['hello'] }];
        store.subscribers![id]?.forEach((cb) => cb(store.logs[id]));
        return { success: true };
    });
});

afterEach(() => {
    warn.mockRestore();
    error.mockRestore();
    vi.useRealTimers();
});

/** Put the server's HTML on the page, as the browser has it before hydration. */
async function serve() {
    const Page = makePage(`sigx-preview-hydration-${blockSeq++}`);
    const root = document.createElement('div');
    root.innerHTML = await renderToString(<Page />);
    document.body.appendChild(root);
    const app = defineApp(<Page />).use(ssrClientPlugin);
    return { root, hydrate: () => app.hydrate!(root) };
}

describe('hydration of server-rendered blocks (#93)', () => {
    it('leaves the block untouched until the app has hydrated it', async () => {
        const { root } = await serve();
        const served = root.innerHTML;
        await quiet();
        expect(root.innerHTML).toBe(served);
        expect(runCodeSpy).not.toHaveBeenCalled();
    });

    it('hydrates without a mismatch, then shows the preview and its output', async () => {
        const { root, hydrate } = await serve();
        await quiet();
        hydrate();

        await vi.waitFor(() => expect(root.querySelector('.code-window-console-text')?.textContent).toBe('hello'));
        expect(warn).not.toHaveBeenCalled();
        expect(error).not.toHaveBeenCalled();
        expect(root.querySelector('#sandbox')?.textContent).toBe('rendered');
        expect(root.querySelector('.code-window-tab-badge')?.textContent).toBe('1');
        expect(runCodeSpy).toHaveBeenCalledTimes(1);
    });

    it('keeps a tab picked before hydration', async () => {
        const { root, hydrate } = await serve();
        await quiet();
        root.querySelector<HTMLElement>('[data-tab="console"]')!.click();
        hydrate();

        await vi.waitFor(() => expect(runCodeSpy).toHaveBeenCalled());
        const pane = (name: string) => root.querySelector<HTMLElement>(`[data-pane="${name}"]`)!;
        expect(pane('console').style.display).toBe('');
        expect(pane('preview').style.display).toBe('none');
        expect(root.querySelector('.code-window-tab-active')?.getAttribute('data-tab')).toBe('console');
    });

    it('still runs on a server-rendered page that never hydrates', async () => {
        vi.useFakeTimers();
        await serve();
        await vi.advanceTimersByTimeAsync(500);
        expect(runCodeSpy).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(6000);
        expect(runCodeSpy).toHaveBeenCalledTimes(1);
    });
});
