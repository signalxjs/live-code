/**
 * Live-code's editor entry point.
 *
 * Delegates the heavy lifting to `@sigx/monaco-editor` (loader, JSX/TSX
 * handling, Vite plugin, prebundled assets) and only adds live-code-specific
 * setup: the SignalX packages' types, the sigx JSX import source, and the
 * Shiki themes used by the docs site.
 */

import {
    loadMonaco as baseLoadMonaco,
    configureMonaco,
    configureMonacoLoader,
    isMonacoLoaded,
    getMonaco,
    createEditor as baseCreateEditor,
    typescriptLanguagePack,
    type MonacoLoaderConfig,
    type MonacoNamespace,
    type MonacoEditorInstance,
    type CreateEditorOptions
} from '@sigx/monaco-editor';
import { applyShikiThemes } from '@sigx/monaco-editor/shiki';

import { getRegisteredModuleTypes } from '../runtime';
import { ALLOWED_MODULES } from '../types/modules';

export const SIGX_DARK_THEME = 'github-dark';
export const SIGX_LIGHT_THEME = 'github-light';

export type MonacoEditor = MonacoEditorInstance;
export type { MonacoLoaderConfig, MonacoNamespace, CreateEditorOptions };

let setupPromise: Promise<MonacoNamespace> | null = null;

/** `ts.ModuleDetectionKind.Force`; Monaco doesn't export the enum. */
const MODULE_DETECTION_FORCE = 3;

/** Where Monaco's TypeScript looks for packages: next to the editors' `file:///` models. */
const NODE_MODULES = 'file:///node_modules/';

async function buildExtraLibs() {
    // Large, so it comes with the editor and not with the page.
    const { packageTypes } = await import('../types/package-types');
    const libs = Object.entries(packageTypes).map(([path, content]) => ({
        content,
        filePath: NODE_MODULES + path
    }));

    for (const [name, content] of Object.entries(getRegisteredModuleTypes())) {
        if ((ALLOWED_MODULES as readonly string[]).includes(name)) continue;
        libs.push({ content, filePath: `${NODE_MODULES}${name}/index.d.ts` });
    }

    return libs;
}

/** Load Monaco with sigx-specific languages, ambient types, and Shiki themes. Idempotent. */
export async function loadMonaco(): Promise<MonacoNamespace> {
    if (setupPromise) return setupPromise;

    setupPromise = (async () => {
        configureMonaco({
            languages: [typescriptLanguagePack({
                jsxImportSource: 'sigx',
                // Samples run on their own, so the same name in two is no clash.
                compilerOptions: { moduleDetection: MODULE_DETECTION_FORCE }
            })]
        });

        const [monaco, extraLibs] = await Promise.all([baseLoadMonaco(), buildExtraLibs()]);
        configureMonaco({ extraLibs });

        await applyShikiThemes(monaco, {
            themes: [
                import('@shikijs/themes/one-dark-pro'),
                import('@shikijs/themes/github-dark'),
                import('@shikijs/themes/github-light'),
                import('@shikijs/themes/vitesse-dark'),
                import('@shikijs/themes/nord')
            ],
            langs: [
                import('@shikijs/langs/typescript'),
                import('@shikijs/langs/tsx'),
                import('@shikijs/langs/javascript'),
                import('@shikijs/langs/jsx'),
                import('@shikijs/langs/html'),
                import('@shikijs/langs/css'),
                import('@shikijs/langs/json')
            ]
        });

        return monaco;
    })();

    return setupPromise;
}

/** Create a Monaco editor with the sigx defaults. Triggers `loadMonaco()` if needed. */
export async function createEditor(options: CreateEditorOptions): Promise<MonacoEditor> {
    await loadMonaco();
    return baseCreateEditor({ theme: SIGX_DARK_THEME, ...options });
}

export { configureMonacoLoader, isMonacoLoaded, getMonaco };
