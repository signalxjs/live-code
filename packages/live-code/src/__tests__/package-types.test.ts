/**
 * The types the editor gets (#36): complete, untouched, and right enough that
 * TypeScript accepts correct samples and rejects wrong ones.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, posix, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { collectPackageTypes, importsOf, renderPackageTypes } from '../../scripts/package-types';
import { packageTypes } from '../types/package-types';

const root = resolve(__dirname, '../..');
const require = createRequire(import.meta.url);

describe('package types', () => {
    it('are those of the installed packages', () => {
        const committed = readFileSync(join(root, 'src/types/package-types.ts'), 'utf-8').replace(/\r\n/g, '\n');
        // Not `toBe`: a diff of half a megabyte helps nobody.
        expect(committed === renderPackageTypes(collectPackageTypes(root)), 'run `pnpm generate:types`').toBe(true);
    });

    it('hold declarations of SignalX packages only, without source maps', () => {
        for (const [path, content] of Object.entries(packageTypes)) {
            expect(path).toMatch(/^(sigx|@sigx\/[\w-]+)\/.+\.d\.ts$/);
            expect(content, path).not.toContain('sourceMappingURL');
        }
    });

    it('lack nothing they import', () => {
        const has = (path: string) => `${path}.d.ts` in packageTypes || `${path}/index.d.ts` in packageTypes;
        for (const [path, content] of Object.entries(packageTypes)) {
            for (const name of importsOf(content)) {
                const target = name.startsWith('.')
                    ? posix.join(posix.dirname(path), name.replace(/(\.d)?\.[jt]sx?$/, ''))
                    : name;
                expect(has(target), `${path} imports ${name}`).toBe(true);
            }
        }
    });

    it('refuse a package that is not there, or not ours', () => {
        expect(() => collectPackageTypes(root, ['@sigx/nope'])).toThrow('@sigx/nope is not installed');
        expect(() => collectPackageTypes(root, ['sigx/nope'])).toThrow('sigx/nope has no types');
        expect(() => collectPackageTypes(root, ['vite'])).toThrow('is not a SignalX package');
    });
});

describe('importsOf', () => {
    it('finds every way to name a module, and none in comments', () => {
        expect(importsOf(`
            /** import { example } from 'in-a-comment'; */
            // export * from 'in-a-line-comment';
            /// <reference path="./globals.d.ts" />
            import './side-effect.js';
            import type { A } from "./a.js";
            export { B } from './b';
            export type C = import('sigx').C;
        `)).toEqual(['./globals.d.ts', './side-effect.js', './a.js', './b', 'sigx']);
    });
});

describe('a sample, checked with these types', () => {
    let dir: string;
    beforeAll(() => {
        dir = mkdtempSync(join(tmpdir(), 'live-code-types-'));
        for (const [path, content] of Object.entries(packageTypes)) {
            const file = join(dir, 'node_modules', path);
            mkdirSync(dirname(file), { recursive: true });
            writeFileSync(file, content);
        }
        writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({
            compilerOptions: {
                // As in the editor: `typescriptLanguagePack` of @sigx/monaco-editor.
                target: 'esnext', module: 'esnext', moduleResolution: 'bundler', moduleDetection: 'force',
                jsx: 'react-jsx', jsxImportSource: 'sigx', strict: false, noEmit: true, types: []
            },
            files: ['sample.tsx']
        }));
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    /** `line TScode` of every error. */
    function check(sample: string): string[] {
        writeFileSync(join(dir, 'sample.tsx'), sample);
        const tsc = join(dirname(require.resolve('typescript/package.json')), 'bin/tsc');
        try {
            execFileSync(process.execPath, [tsc, '-p', dir, '--pretty', 'false'], { cwd: dir, encoding: 'utf-8' });
            return [];
        } catch (error) {
            const output = (error as { stdout: string }).stdout;
            return output.trim().split('\n').filter((l) => /^\S/.test(l))
                .map((l) => l.replace(/^(.*?)\((\d+),\d+\): error (TS\d+).*$/, '$2 $3'));
        }
    }

    it('has no errors when it is right', () => {
        expect(check(`import { component, signal, render, type Define } from 'sigx';
import { createRouter, RouterView } from '@sigx/router';
import { defineStore } from '@sigx/store';
import { Button, Card } from '@sigx/daisyui';

const useCart = defineStore('cart', () => {
    const items = signal<string[]>([]);
    return { items, add: (name: string) => { items.push(name); } };
});
type Props = Define.Prop<'title', string, true> & Define.Event<'pick', number>;
const Row = component<Props>(({ props, emit }) => () => <li onClick={() => emit('pick', 1)}>{props.title}</li>);
const App = component(() => {
    const cart = useCart();
    const open = signal(false);
    return () => (
        <Card>
            <details open><summary>Cart</summary>{cart.items.length}</details>
            <button type="button" onClick={() => cart.add('x')}>Add</button>
            <Button variant="primary" onClick={() => { open.value = !open.value; }}>Toggle</Button>
            <><Row title="a" onPick={(n) => n.toFixed()} /></>
        </Card>
    );
});
console.log(createRouter, RouterView);
render(<App />, '#sandbox');
`)).toEqual([]);
    }, 60_000);

    it('has errors where it is wrong', () => {
        expect(check(`import { component, signal } from 'sigx';
import { Button, ModalHeader } from '@sigx/daisyui';
const n = signal(0);
n.value = 'text';
export const a = <Button variant="nope">x</Button>;
export const b = <button typo-free typo={1}>x</button>;
`)).toEqual(['2 TS2305', '4 TS2322', '5 TS2322', '6 TS2322']);
    }, 60_000);
});
