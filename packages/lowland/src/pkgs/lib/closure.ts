// SPDX-License-Identifier: MIT

/** These packages and everything they need at run time. */
export function runtime_closure<T extends { readonly runtimeDeps: readonly T[] }>(
  packages: readonly T[],
): Set<T> {
  const closure = new Set<T>();
  const visit = (pkg: T) => {
    if (closure.has(pkg)) return;
    closure.add(pkg);
    for (const dep of pkg.runtimeDeps) visit(dep);
  };
  for (const pkg of packages) visit(pkg);
  return closure;
}
