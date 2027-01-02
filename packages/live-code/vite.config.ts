import { defineLibConfig } from '@sigx/vite/lib';

// Multi-entry build mirroring the package's exports map. `client` is its own
// entry so consumers (e.g. SSG `clientImports`) can pull it in without
// dragging the rest of the library through tree-shaking.
export default defineLibConfig({
    entry: {
        index: 'src/index.ts',
        client: 'src/client.tsx',
        // Headless execution + console primitives, exposed via the `./execution` subpath
        'execution/index': 'src/execution/index.ts'
    },
    // Optional peers, loaded at run time by src/runtime.ts. Bundled, samples would
    // get a second copy of them beside the app's own.
    external: [
        '@sigx/router',
        '@sigx/store',
        '@sigx/daisyui',
        '@sigx/monaco-editor',
        /^@sigx\/monaco-editor\//,
        /^@shikijs\//,
        'shiki',
        /^shiki\//,
        'sucrase'
    ],
    jsx: true,
    root: import.meta.url
});
