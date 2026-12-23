// SPDX-License-Identifier: MIT

// Recipe environment and executor identity must agree on the CPU count.
// Importing a recipe alone should never pull in the machine executor.
export const BUILD_CPUS = 4;
