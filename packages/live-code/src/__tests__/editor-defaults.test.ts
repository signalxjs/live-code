/** live-code's defaults for its editors, and that a caller can change them. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const base = vi.hoisted(() => ({ createEditor: vi.fn(async () => ({})) }));
vi.mock('@sigx/monaco-editor', () => ({
    createEditor: base.createEditor,
    loadMonaco: async () => ({}),
    configureMonaco: vi.fn(),
    typescriptLanguagePack: vi.fn(),
}));
vi.mock('@sigx/monaco-editor/shiki', () => ({ applyShikiThemes: vi.fn() }));

import { createEditor } from '../editor';

describe('createEditor', () => {
    const required = { container: {} as HTMLElement, value: 'code' };
    beforeEach(() => { base.createEditor.mockClear(); });

    it('is dark and checks syntax only (#36)', async () => {
        await createEditor(required);
        expect(base.createEditor).toHaveBeenCalledWith({ ...required, theme: 'github-dark', semanticValidation: false });
    });

    it('takes what the caller asks for', async () => {
        const options = { ...required, theme: 'github-light', semanticValidation: true };
        await createEditor(options);
        expect(base.createEditor).toHaveBeenCalledWith(options);
    });
});
