/**
 * Imports are rewritten to destructure the runtime globals, next to the names
 * the runtime injection already declares (#95).
 */
import { describe, it, expect } from 'vitest';
import { prepareCode } from '../execution/transpiler';

/** The prepared code has no imports left, so parsing it as a function body finds
 *  the syntax errors a block would fail with. */
const parse = (source: string) => () => new Function(prepareCode(source, 'c'));

describe('imports of names the runtime injection declares', () => {
    for (const name of ['jsx', 'jsxs', 'jsxDEV', 'Fragment', 'render', 'defineApp']) {
        it(`accepts ${name}`, () => {
            expect(parse(`import { component, ${name} } from 'sigx';`)).not.toThrow();
        });

        it(`accepts ${name} under an alias`, () => {
            const source = `import { ${name} as mine } from 'sigx';\nmine;`;
            expect(parse(source)).not.toThrow();
            expect(prepareCode(source, 'c')).toContain(`const mine = ${name};`);
        });
    }
});

describe('aliased imports of other names', () => {
    it('renames in the destructuring', () => {
        const source = `import { signal as s, type Define } from 'sigx';`;
        expect(parse(source)).not.toThrow();
        expect(prepareCode(source, 'c')).toContain('const { signal: s } = window.__SIGX__;');
    });

    it('keeps a name that only starts like a provided one', () => {
        const source = `import { signal as renderCount } from 'sigx';`;
        expect(prepareCode(source, 'c')).toContain('const { signal: renderCount } = window.__SIGX__;');
    });
});
