// SPDX-License-Identifier: MIT

// Recipe environment and executor identity must agree on the CPU count.
// Importing a recipe alone should never pull in the machine executor.
export const BUILD_CPUS = 4;

/**
 * When every file in a build was last changed, in seconds since 1970: 2
 * January 1980. Zip archives can't hold a time before 1980, in any time zone.
 */
export const BUILD_DATE = 315619200;
