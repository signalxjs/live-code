/** What live-code tells Monaco, and what it leaves to the caller. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const base = vi.hoisted(() => ({
    createEditor: vi.fn(async () => ({})),
    configureMonaco: vi.fn()
}));
vi.mock('@sigx/monaco-editor', () => ({
    ...base,
    loadMonaco: async () => ({}),
    typescriptLanguagePack: (options: unknown) => options
}));
vi.mock('@sigx/monaco-editor/shiki', () => ({ applyShikiThemes: vi.fn() }));

import { configureLiveCode } from '../runtime';
import { createEditor, loadMonaco } from '../editor';
import { ALLOWED_MODULES } from '../types/modules';

const load = async () => ({});

describe('the editor', () => {
    const required = { container: {} as HTMLElement, value: 'code' };
    beforeEach(() => { base.createEditor.mockClear(); });

    it('gets the types of the SignalX packages and of registered ones', async () => {
        configureLiveCode({
            modules: {
                '@acme/ui': { loader: load, types: 'export const Box: unique symbol;' },
                // An app registers these too; their types are already there.
                '@sigx/store': { loader: load, types: 'export const wrong: true;' }
            }
        });
        await loadMonaco();
        const libs = new Map<string, string>(base.configureMonaco.mock.calls
            .flatMap(([setup]) => setup.extraLibs ?? [])
            .map((lib: { filePath: string; content: string }) => [lib.filePath, lib.content]));

        // Next to the editors' `file:///playground-1.tsx`.
        for (const name of ALLOWED_MODULES) expect(libs.has(`file:///node_modules/${name}/index.d.ts`), name).toBe(true);
        expect(libs.has('file:///node_modules/sigx/jsx-runtime.d.ts')).toBe(true);
        expect(libs.get('file:///node_modules/@acme/ui/index.d.ts')).toContain('Box');
        expect(libs.get('file:///node_modules/@sigx/store/index.d.ts')).not.toContain('wrong');
    });

    it('is dark, and checks types', async () => {
        await createEditor(required);
        expect(base.createEditor).toHaveBeenCalledWith({ ...required, theme: 'github-dark' });
    });

    it('takes what the caller asks for', async () => {
        const options = { ...required, theme: 'github-light', semanticValidation: false };
        await createEditor(options);
        expect(base.createEditor).toHaveBeenCalledWith(options);
    });
});
