// Writes the API reference to docs/reference from the .d.ts files that npm
// gets, so build the library first. TypeDoc needs TypeScript 6, which is why
// the docs are a package of their own.
import { readFileSync } from "node:fs";

const lowland = new URL("../packages/lowland/", import.meta.url);
const { exports } = JSON.parse(readFileSync(new URL("package.json", lowland), "utf8"));

/** @type {Partial<import("typedoc").TypeDocOptions & import("typedoc-plugin-markdown").PluginOptions>} */
export default {
  plugin: ["typedoc-plugin-markdown", "./typedoc/theme.js"],
  theme: "lowland",
  entryPoints: Object.values(exports).map(({ types }) => new URL(types, lowland).pathname),
  tsconfig: "tsconfig.json",
  out: "reference",
  readme: "none",
  router: "module",
  disableSources: true,
  excludeExternals: true,
  excludeReferences: true,

  // The signature says what the parameters and the result are.
  useCodeBlocks: true,
  expandObjects: true,
  expandParameters: true,
  parametersFormat: "none",
  hideBreadcrumbs: true,
  hideGroupHeadings: true,
  // Anchors are numbered in the first order and pages are written in the second.
  sort: ["kind", "source-order"],
  kindSortOrder: [
    "Function",
    "Class",
    "Constructor",
    "Property",
    "Accessor",
    "Method",
    "Interface",
    "TypeAlias",
    "Variable",
  ],
  groupOrder: [
    "Functions",
    "Classes",
    "Constructors",
    "Properties",
    "Accessors",
    "Methods",
    "Interfaces",
    "Type Aliases",
    "Variables",
  ],
  hidePageHeader: true,
  pageTitleTemplates: { module: ({ name }) => `lowland/${name}` },

  // An export without documentation and a link to nothing are errors. Properties
  // aren't checked: `The name.` on a `name` helps nobody.
  requiredToBeDocumented: ["Class", "Function", "Interface", "Method", "TypeAlias", "Variable"],
  // The plugins and the first network API are about to go.
  intentionallyNotDocumented: [
    "machine/plugin.MachinePluginProvider.[machinePlugin]",
    "guest.GuestAgent.[machinePlugin]",
    "network.NetworkAttachment.[machinePlugin]",
    "network.UdpConnectOptions",
  ],
  treatWarningsAsErrors: true,
  validation: { invalidLink: true, notDocumented: true, notExported: false },
};
