// Workspace package.json fields read by the release and packing commands.
// Private packages may have no version. Check it before using it in a range.
export interface Manifest {
  name: string;
  version?: unknown;
  private?: boolean;
  repository?: { directory?: string };
  engines?: { node?: string };
  bundledDependencies?: string[];
  bundleDependencies?: string[];
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  [field: string]: unknown;
}

export interface WorkspacePackage {
  directory: string;
  manifest: Manifest;
}

export interface PublishedPackage {
  name: string;
  directory: string;
  tarball: string;
}
