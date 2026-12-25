// SPDX-License-Identifier: MIT
/** Returns the machine plugin represented by a higher-level object. */
export const machinePlugin = Symbol("machinePlugin");
/** Routes early kernel output to a writable stream before the machine boots. */
export function bootConsole(output) {
    return {
        configure(setup) {
            void setup.bootConsole.pipeTo(output, { preventClose: true }).catch(() => { });
        },
    };
}
