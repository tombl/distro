// SPDX-License-Identifier: MIT
/** @internal */
export const web = {
    async load_asset(url) {
        const response = await fetch(url);
        if (!response.ok)
            throw new Error(`failed to load asset: ${response.status}`);
        return {
            bytes: new Uint8Array(await response.arrayBuffer()),
            content_type: response.headers.get("content-type"),
        };
    },
};
function node(getBuiltinModule) {
    const { readFile } = getBuiltinModule("node:fs/promises");
    return {
        async load_asset(url) {
            return { bytes: await readFile(url), content_type: null };
        },
    };
}
const getBuiltinModule = globalThis.process?.getBuiltinModule;
/** @internal */
export const platform = getBuiltinModule ? node(getBuiltinModule) : web;
