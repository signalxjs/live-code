// @vitest-environment happy-dom
/**
 * The built-in playground opened from `LiveCodeWindow` (#101): one editor per
 * open playground, and nothing left of it after closing, also when it closes
 * while Monaco is still loading.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'sigx';

const { editors, createEditor, offConsole } = vi.hoisted(() => {
    const editors: Array<{ dispose: ReturnType<typeof vi.fn>; ready: () => void }> = [];
    return {
        editors,
        offConsole: vi.fn(),
        // Monaco "loads" until the test calls `ready()`.
        createEditor: vi.fn(() => new Promise((resolve) => {
            const editor = { dispose: vi.fn(), getValue: () => 'code', setValue: vi.fn() };
            editors.push({ dispose: editor.dispose, ready: () => resolve(editor) });
        })),
    };
});

vi.mock('../editor', () => ({ createEditor, SIGX_DARK_THEME: 'github-dark' }));
vi.mock('../runtime', () => ({ initAllRuntimes: vi.fn(), isRuntimeInitialized: () => true }));
vi.mock('../execution', () => ({
    runCode: vi.fn().mockResolvedValue({ success: true, hasRenderOutput: true }),
    clearPreview: vi.fn(),
    getConsoleLogs: () => [],
    // Calls back right away, as the real one does; that renders the modal again.
    onConsole: (_id: string, listener: (logs: unknown[]) => void) => {
        listener([]);
        return offConsole;
    },
}));

import { LiveCodeWindow } from '../components/LiveCodeWindow';

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
const modal = () => document.querySelector('.lc-modal-backdrop');

describe('the playground opened from LiveCodeWindow', () => {
    let host: HTMLElement;

    async function open(): Promise<void> {
        host.querySelector<HTMLElement>('.live-code-try-btn')!.click();
        await settle();
        expect(modal()).not.toBeNull();
    }
    async function close(): Promise<void> {
        document.querySelector<HTMLElement>('.lc-modal-close')!.click();
        await settle();
        expect(modal()).toBeNull();
    }

    beforeEach(() => {
        editors.length = 0;
        vi.clearAllMocks();
        host = document.createElement('div');
        document.body.appendChild(host);
        render(<LiveCodeWindow code="code" />, host);
    });
    afterEach(() => {
        render(null as any, host);
        document.head.innerHTML = '';
        document.body.innerHTML = '';
    });

    it('creates one editor, however often it renders while Monaco loads', async () => {
        await open();
        expect(createEditor).toHaveBeenCalledTimes(1);
        editors[0]!.ready();
        await settle();
        expect(createEditor).toHaveBeenCalledTimes(1);
    });

    it('disposes the editor and its subscriptions on close', async () => {
        const removed = vi.spyOn(document, 'removeEventListener');
        await open();
        editors[0]!.ready();
        await settle();
        await close();

        for (const editor of editors) expect(editor.dispose).toHaveBeenCalledTimes(1);
        expect(offConsole).toHaveBeenCalledTimes(1);
        expect(removed).toHaveBeenCalledWith('keydown', expect.any(Function));
    });

    it('disposes an editor that arrives after the playground was closed', async () => {
        await open();
        await close();
        for (const editor of editors) editor.ready();
        await settle();
        for (const editor of editors) expect(editor.dispose).toHaveBeenCalledTimes(1);
    });

    it('opens again with a new editor', async () => {
        for (let i = 1; i <= 2; i++) {
            await open();
            editors.at(-1)!.ready();
            await settle();
            expect(createEditor).toHaveBeenCalledTimes(i);
            await close();
        }
    });

    it('has its styles', async () => {
        await open();
        expect(document.getElementById('live-code-modal-styles')).not.toBeNull();
    });
});
