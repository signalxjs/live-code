// @vitest-environment happy-dom
/**
 * A code-only block is never executed (#95). The page holds one before the
 * client is imported, so this also sees what loading the client does.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';

const { runCodeSpy, onConsoleSpy, initSpy, openPlaygroundSpy, observeSpy } = vi.hoisted(() => ({
    runCodeSpy: vi.fn().mockResolvedValue({ success: true }),
    onConsoleSpy: vi.fn(() => () => {}),
    initSpy: vi.fn().mockResolvedValue(undefined),
    openPlaygroundSpy: vi.fn(),
    observeSpy: vi.fn(),
}));

vi.mock('../components/LiveCodeModal', () => ({ LiveCodeModal: () => null }));
vi.mock('../execution', () => ({
    runCode: runCodeSpy,
    clearPreview: vi.fn(),
    clearConsole: vi.fn(),
    getConsoleLogs: () => [],
    onConsole: onConsoleSpy,
}));
vi.mock('../runtime', () => ({ initAllRuntimes: initSpy, isRuntimeInitialized: () => false }));
vi.mock('../utils/modal-styles', () => ({ injectStyles: vi.fn() }));
vi.mock('../playground-config', () => ({
    configurePlayground: vi.fn(),
    getPlaygroundConfig: () => ({ openPlayground: openPlaygroundSpy }),
    DEFAULT_TRIGGER_LABEL: 'Try Live',
}));

const settle = () => new Promise((resolve) => setTimeout(resolve, 120));

function addBlock(id: string, tabs: string): HTMLElement {
    const block = document.createElement('div');
    block.setAttribute('data-live-preview', '');
    block.setAttribute('data-live-code', btoa(id));
    block.setAttribute('data-tabs', tabs);
    block.innerHTML = `<button class="code-window-try-live" data-live-code="${btoa(id)}">Run</button>
        <div class="code-window-preview-container" id="${id}"></div>`;
    document.body.appendChild(block);
    return block;
}

let codeOnly: HTMLElement;

beforeAll(async () => {
    (globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => { cb(0); return 0; };
    (globalThis as any).IntersectionObserver = class {
        constructor(private cb: IntersectionObserverCallback) {}
        observe(el: Element) {
            observeSpy(el);
            this.cb([{ target: el, isIntersecting: true } as IntersectionObserverEntry], this as any);
        }
        unobserve() {}
        disconnect() {}
    };
    codeOnly = addBlock('code-only', 'code');
    await import('../client');
    await settle();
});

describe('code-only blocks', () => {
    it('are not observed, run or subscribed, and load no runtime', () => {
        expect(observeSpy).not.toHaveBeenCalled();
        expect(runCodeSpy).not.toHaveBeenCalled();
        expect(onConsoleSpy).not.toHaveBeenCalled();
        expect(initSpy).not.toHaveBeenCalled();
    });

    it('still open in the playground', () => {
        codeOnly.querySelector<HTMLElement>('.code-window-try-live')!.click();
        expect(openPlaygroundSpy).toHaveBeenCalledWith(expect.objectContaining({ code: 'code-only' }));
    });

    it('leave blocks with a preview or console tab running', async () => {
        addBlock('with-console', 'code,console');
        addBlock('with-preview', 'preview,code');
        await settle();
        expect(runCodeSpy.mock.calls.map((call) => call[1])).toEqual(['with-console', 'with-preview']);
        expect(initSpy).toHaveBeenCalledTimes(1);
    });
});
