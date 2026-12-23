/**
 * Collects the `.d.ts` files the editor needs to know the SignalX packages:
 * the ones their entries reach, as they were published, laid out as Monaco's
 * TypeScript finds them.
 *
 * Nothing is rewritten, so the editor sees the types an app sees. Only two
 * things are added or removed: every entry gets a small file at the path its
 * import name stands for (Monaco reads no `package.json`), and source map
 * comments go, because the maps are not there.
 */

import { existsSync, readFileSync, realpathSync } from 'fs';
import { dirname, join, posix, relative, sep } from 'path';

/** What a sample can import, and what its JSX compiles to. */
export const ENTRIES = ['sigx', 'sigx/jsx-runtime', '@sigx/router', '@sigx/store', '@sigx/daisyui'];

export interface PackageTypes {
    /** Package name → version, for the header. */
    versions: Record<string, string>;
    /** Path below `node_modules/` → content, sorted by path. */
    files: Record<string, string>;
}

interface Package {
    name: string;
    dir: string;
    json: { version: string; types?: string; exports?: Record<string, unknown> };
}

const isOurs = (name: string) => name === 'sigx' || name.startsWith('@sigx/');

/** `@sigx/store/persist` → `['@sigx/store', './persist']`. */
function splitSpecifier(specifier: string): [name: string, subpath: string] {
    const parts = specifier.split('/');
    const name = parts.splice(0, specifier.startsWith('@') ? 2 : 1).join('/');
    return [name, ['.', ...parts].join('/')];
}

/** The package as `fromDir` sees it, the way Node looks it up. */
function findPackage(name: string, fromDir: string): Package {
    for (let dir = fromDir; ; dir = dirname(dir)) {
        const candidate = join(dir, 'node_modules', name);
        if (existsSync(join(candidate, 'package.json'))) {
            const real = realpathSync(candidate);
            return { name, dir: real, json: JSON.parse(readFileSync(join(real, 'package.json'), 'utf-8')) };
        }
        if (dirname(dir) === dir) throw new Error(`${name} is not installed (looked from ${fromDir})`);
    }
}

/** The `.d.ts` behind one `exports` entry: its `types`, however deep the conditions go. */
function typesOf(entry: unknown): string | undefined {
    if (typeof entry === 'string') return entry.endsWith('.d.ts') ? entry : undefined;
    if (!entry || typeof entry !== 'object') return undefined;
    const conditions = entry as Record<string, unknown>;
    return typesOf(conditions.types) ?? typesOf(conditions.import) ?? typesOf(conditions.default);
}

/** Every module a declaration file names. Comments are left out: they hold example code. */
export function importsOf(dts: string): string[] {
    const code = dts.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/(?!\/).*$/gm, '');
    const found = code.matchAll(/\bfrom\s*(['"])(.+?)\1|\bimport\s*\(?\s*(['"])(.+?)\3|<reference\s+path=(['"])(.+?)\5/g);
    return [...new Set([...found].map((m) => m[2] ?? m[4] ?? m[6]))];
}

export function collectPackageTypes(root: string, entries: readonly string[] = ENTRIES): PackageTypes {
    const packages = new Map<string, Package>();
    const files = new Map<string, string>();

    function addFile(pkg: Package, path: string): void {
        const key = posix.join(pkg.name, relative(pkg.dir, path).split(sep).join('/'));
        if (files.has(key)) return;
        const content = readFileSync(path, 'utf-8').replace(/^\/\/# sourceMappingURL=.*$/gm, '').trimEnd() + '\n';
        files.set(key, content);

        for (const specifier of importsOf(content)) {
            if (!specifier.startsWith('.')) {
                addEntry(specifier, pkg.dir);
                continue;
            }
            const base = join(dirname(path), specifier.replace(/(\.d)?\.[jt]sx?$/, ''));
            const target = [`${base}.d.ts`, join(base, 'index.d.ts')].find(existsSync);
            if (!target) throw new Error(`${key} imports ${specifier}, which has no .d.ts`);
            addFile(pkg, target);
        }
    }

    function addEntry(specifier: string, fromDir: string): void {
        const [name, subpath] = splitSpecifier(specifier);
        if (!isOurs(name)) {
            // Its types would be `any` in the editor, silently.
            throw new Error(`${specifier}, imported from ${fromDir}, is not a SignalX package`);
        }
        const pkg = findPackage(name, fromDir);
        const known = packages.get(name);
        if (known && known.dir !== pkg.dir) {
            throw new Error(`two copies of ${name}: ${known.dir} and ${pkg.dir}`);
        }
        packages.set(name, pkg);

        const types = typesOf(pkg.json.exports?.[subpath]) ?? (subpath === '.' ? pkg.json.types : undefined);
        if (!types) throw new Error(`${specifier} has no types in the exports of ${name}`);
        const target = join(pkg.dir, types);
        addFile(pkg, target);

        // `sigx/jsx-runtime` → `sigx/jsx-runtime.d.ts`, `sigx` → `sigx/index.d.ts`.
        const at = subpath === '.' ? 'index' : subpath.slice(2);
        const key = posix.join(name, `${at}.d.ts`);
        if (files.has(key)) return;
        const path = posix.relative(posix.dirname(at), types.replace(/^\.\//, '').replace(/\.d\.ts$/, ''));
        const hasDefault = /\bexport\s+default\b|\bas\s+default\b/.test(files.get(posix.join(name, types))!);
        files.set(
            key,
            `export * from './${path}';\n` + (hasDefault ? `export { default } from './${path}';\n` : '')
        );
    }

    for (const entry of entries) addEntry(entry, root);

    const sorted = <T>(map: Iterable<[string, T]>) =>
        Object.fromEntries([...map].sort(([a], [b]) => (a < b ? -1 : 1)));
    return {
        versions: sorted([...packages.values()].map((p) => [p.name, p.json.version] as [string, string])),
        files: sorted(files)
    };
}

/** The content of `src/types/package-types.ts`. The same packages give the same bytes. */
export function renderPackageTypes({ versions, files }: PackageTypes): string {
    return `/**
 * AUTO-GENERATED by scripts/generate-types.ts. Do not edit.
 *
 * The type declarations of the SignalX packages, for the editor. Import this
 * file dynamically only: it is large, and only an open editor needs it.
 *
${Object.entries(versions).map(([name, version]) => ` * ${name} ${version}`).join('\n')}
 */

/** Path below \`node_modules/\` → content. */
export const packageTypes: Record<string, string> = ${JSON.stringify(files, null, 4)};
`;
}
