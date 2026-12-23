#!/usr/bin/env npx tsx

/**
 * Writes `src/types/package-types.ts` from the installed SignalX packages.
 *
 *   tsx scripts/generate-types.ts           write it
 *   tsx scripts/generate-types.ts --check   fail when the committed file is out of date
 */

import { existsSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { collectPackageTypes, renderPackageTypes } from './package-types';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = join(root, 'src/types/package-types.ts');

const types = collectPackageTypes(root);
const content = renderPackageTypes(types);
const packages = Object.entries(types.versions).map(([name, version]) => `${name} ${version}`).join(', ');

if (process.argv.includes('--check')) {
    const committed = existsSync(output) ? readFileSync(output, 'utf-8').replace(/\r\n/g, '\n') : '';
    if (committed !== content) {
        console.error(
            `src/types/package-types.ts is out of date for ${packages}.\n` +
                'Run `pnpm generate:types` and commit the result.'
        );
        process.exit(1);
    }
    console.log(`package types are up to date: ${packages}`);
} else {
    writeFileSync(output, content);
    console.log(`${Object.keys(types.files).length} files, ${Math.round(content.length / 1024)} kB: ${packages}`);
}
