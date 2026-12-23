// @vitest-environment happy-dom
import { it, expect, vi, afterEach } from 'vitest';
import { getRuntimeInjection } from '../execution/transpiler';
import { getConsoleLogs } from '../execution';

const original = { ...window.console };
afterEach(() => { Object.assign(window.console, original); });

it("keeps sigx's hydration messages out of a block's console (#93)", () => {
    Object.assign(window.console, { log: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });
    const passedThrough = window.console.warn;
    (window as any).__SIGX__ = {};
    new Function(getRuntimeInjection('capture-test'))();

    window.console.warn('[Hydrate] Expected a text node');
    window.console.log('%c[Hydrate] Strategy fired', 'color: red');
    window.console.warn('from the snippet');

    expect(getConsoleLogs('capture-test')).toEqual([{ type: 'warn', args: ['"from the snippet"'] }]);
    // Still in the browser's own console.
    expect(passedThrough).toHaveBeenCalledWith('[Hydrate] Expected a text node');
});
