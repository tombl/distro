// The Markdown theme of the API reference. TypeDoc's own repeats what the
// signature says, and splits members into constructors, methods and properties.
import { readFileSync } from "node:fs";
import * as pkgs from "lowland/pkgs";
import { Comment, Converter, ReflectionKind } from "typedoc";
import { MarkdownTheme, MarkdownThemeContext } from "typedoc-plugin-markdown";

const lowland = new URL("../../packages/lowland/package.json", import.meta.url);
const { exports } = JSON.parse(readFileSync(lowland, "utf8"));
/** Where TypeDoc says a module is, such as `browser/fs`, to its import, such as `browser`. */
const imports = new Map(
  Object.entries(exports).map(([name, { types }]) => [
    types.replace(/^\.\/dist\/|(\/index)?\.d\.ts$/g, ""),
    name.slice(2),
  ]),
);
const container = ReflectionKind.SomeModule | ReflectionKind.Project;

class Context extends MarkdownThemeContext {
  constructor(...args) {
    super(...args);
    const { groups } = this.partials;
    const nothing = () => "";
    Object.assign(this.partials, {
      signatureReturns: nothing,
      inheritance: nothing,
      hierarchy: nothing,
      groups: (model, options) => {
        if (model.kindOf(container)) return groups(model, options);
        const members = [];
        for (const { children } of model.groups ?? []) {
          for (const child of children) {
            // The interface has the documentation of the methods that implement it.
            if (child.kindOf(ReflectionKind.Method) && child.implementationOf) continue;
            members.push(this.partials.memberContainer(child, options));
          }
        }
        return members.join("\n\n");
      },
    });
  }
}

class Theme extends MarkdownTheme {
  getRenderContext(page) {
    return new Context(this, page, this.application.options);
  }
}

/** @param {import("typedoc").Application} app */
export function load(app) {
  app.renderer.defineTheme("lowland", Theme);
  app.converter.on(Converter.EVENT_RESOLVE_BEGIN, ({ project }) => {
    for (const module of project.children) {
      module.name = imports.get(module.name) ?? module.name;
      if (module.name !== "pkgs") continue;
      for (const child of module.children) {
        if (child.kindOf(ReflectionKind.Variable)) {
          const { description, version } = pkgs[child.name]();
          child.comment = new Comment([
            { kind: "text", text: `${description}. Version ${version}.` },
          ]);
        }
      }
    }
  });
}
