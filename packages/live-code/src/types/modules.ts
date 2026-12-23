/** The modules a live sample can import, and the global each one is read from. */

export const ALLOWED_MODULES = ['sigx', '@sigx/router', '@sigx/store', '@sigx/daisyui'] as const;

export type AllowedModule = typeof ALLOWED_MODULES[number];

export const MODULE_GLOBALS: Record<AllowedModule, string> = {
    'sigx': '__SIGX__',
    '@sigx/router': '__SIGX_ROUTER__',
    '@sigx/store': '__SIGX_STORE__',
    '@sigx/daisyui': '__SIGX_DAISYUI__'
};
