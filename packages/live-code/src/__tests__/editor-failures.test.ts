/** The editor when one of its downloads fails: a dropped connection, or a site deployed anew. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const base = {
    createEditor: vi.fn(async (_options: unknown) => ({})),
    configureMonaco: vi.fn(),
    loadMonaco: vi.fn(async () => ({})),
    typescriptLanguagePack: vi.fn(() => ({ id: 'typescript' }))
};
const applyShikiThemes = vi.fn(async () => {});
const required = { container: {} as HTMLElement, value: 'code' };

/** A page that has just loaded; `typesFail` breaks the download of the package types. */
async function freshPage({ typesFail = false } = {}) {
    vi.resetModules();
    vi.doMock('@sigx/monaco-editor', () => base);
    vi.doMock('@sigx/monaco-editor/shiki', () => ({ applyShikiThemes }));
    vi.doMock('../types/package-types', () => {
        if (typesFail) throw new Error('Failed to fetch dynamically imported module');
        return { packageTypes: { 'sigx/index.d.ts': 'export {};' } };
    });
    return import('../editor');
}

const extraLibs = () => base.configureMonaco.mock.calls.flatMap(([setup]) => setup.extraLibs ?? []);
const languagePacks = () => base.configureMonaco.mock.calls.flatMap(([setup]) => setup.languages ?? []);

describe('the editor', () => {
    let warn: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
        vi.clearAllMocks();
        warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    });
    afterEach(() => {
        vi.doUnmock('../types/package-types');
        warn.mockRestore();
    });

    it('opens without the package types, and then without type errors', async () => {
        const { createEditor } = await freshPage({ typesFail: true });
        await createEditor(required);

        expect(base.createEditor).toHaveBeenCalledWith(expect.objectContaining({ semanticValidation: false }));
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0]![0]).toContain('package types');
        expect(extraLibs()).toEqual([]);

        // A caller who asks for them still gets them.
        await createEditor({ ...required, semanticValidation: true });
        expect(base.createEditor).toHaveBeenLastCalledWith(expect.objectContaining({ semanticValidation: true }));
        expect(warn).toHaveBeenCalledTimes(1);
    });

    it('shows type errors again when a second try got the types', async () => {
        const { createEditor } = await freshPage({ typesFail: true });
        applyShikiThemes.mockRejectedValueOnce(new Error('offline'));
        await expect(createEditor(required)).rejects.toThrow('offline');

        vi.doMock('../types/package-types', () => ({ packageTypes: { 'sigx/index.d.ts': 'export {};' } }));
        await createEditor(required);
        expect(extraLibs()).toHaveLength(1);
        expect(base.createEditor).toHaveBeenCalledWith(expect.not.objectContaining({ semanticValidation: false }));
    });

    it('still gets the types an app registered', async () => {
        const { createEditor } = await freshPage({ typesFail: true });
        const { configureLiveCode } = await import('../runtime');
        configureLiveCode({ modules: { '@acme/ui': { loader: async () => ({}), types: 'export {};' } } });
        await createEditor(required);
        expect(extraLibs()).toEqual([{ filePath: 'file:///node_modules/@acme/ui/index.d.ts', content: 'export {};' }]);
    });

    it.each([
        ['Monaco', base.loadMonaco],
        ['the themes', applyShikiThemes]
    ])('is set up again on the next opening when %s failed', async (_what, step) => {
        const { createEditor } = await freshPage();
        step.mockRejectedValueOnce(new Error('offline'));
        await expect(createEditor(required)).rejects.toThrow('offline');
        expect(base.createEditor).not.toHaveBeenCalled();

        await createEditor(required);
        await createEditor(required);
        expect(base.createEditor).toHaveBeenCalledTimes(2);
        // Twice would mean every completion twice.
        expect(languagePacks()).toHaveLength(1);
        // Set up once more, and not for every editor.
        expect(step).toHaveBeenCalledTimes(2);
    });
});
