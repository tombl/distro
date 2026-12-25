// The style rules of packages/lowland that oxlint has no rule for.

/** A name, in the parts of the syntax tree that these rules read. */
interface Name {
  type: "Identifier" | "PrivateIdentifier";
  name: string;
}

type Pattern =
  | Name
  | { type: "AssignmentPattern"; left: Pattern }
  | Rest
  | { type: "ArrayPattern"; elements: (Pattern | null)[] }
  | { type: "ObjectPattern"; properties: (Property | Rest)[] };

interface Rest {
  type: "RestElement";
  argument: Pattern;
}

interface Property {
  type: "Property";
  shorthand: boolean;
  value: Pattern;
}

interface FunctionNode {
  id: Name | null;
  params: Pattern[];
  parent: { type: string };
}

interface VariableDeclaration {
  declarations: { id: Pattern }[];
  parent: { type: string };
}

interface Member {
  accessibility?: "private" | "protected" | "public" | null;
}

interface Context {
  report(
    problem: { node: Name | Member; message: string } | { loc: object; message: string },
  ): void;
  sourceCode: { getAllComments(): { value: string; loc: object }[] };
}

const camel_case = /^[a-z][a-z0-9]*[A-Z]/;

/** The identifiers a pattern names itself. `{ timeoutMs }` only repeats a property's name. */
function* bindings(pattern: Pattern | null): Generator<Name> {
  switch (pattern?.type) {
    case "Identifier":
      yield pattern;
      break;
    case "AssignmentPattern":
      yield* bindings(pattern.left);
      break;
    case "RestElement":
      yield* bindings(pattern.argument);
      break;
    case "ArrayPattern":
      for (const element of pattern.elements) yield* bindings(element);
      break;
    case "ObjectPattern":
      for (const property of pattern.properties) {
        if (property.type === "RestElement") yield* bindings(property);
        else if (!property.shorthand) yield* bindings(property.value);
      }
  }
}

const snake_case = {
  create(context: Context) {
    const check = (node: Name) => {
      if (camel_case.test(node.name)) {
        const message = `Use snake_case for "${node.name}", which is not public.`;
        context.report({ node, message });
      }
    };
    const check_params = (node: FunctionNode) => {
      for (const param of node.params) for (const id of bindings(param)) check(id);
    };
    const check_function = (node: FunctionNode) => {
      if (node.id && node.parent.type !== "ExportNamedDeclaration") check(node.id);
      check_params(node);
    };
    return {
      ArrowFunctionExpression: check_params,
      FunctionDeclaration: check_function,
      FunctionExpression: check_function,
      PrivateIdentifier: check,
      VariableDeclaration(node: VariableDeclaration) {
        if (node.parent.type === "ExportNamedDeclaration") return;
        for (const { id } of node.declarations) for (const binding of bindings(id)) check(binding);
      },
    };
  },
};

const no_private_keyword = {
  create(context: Context) {
    const check = (node: Member) => {
      if (node.accessibility === "private" || node.accessibility === "public") {
        context.report({ node, message: "Use a #private name, or no keyword at all." });
      }
    };
    return { MethodDefinition: check, PropertyDefinition: check };
  },
};

const no_internal_tag = {
  create(context: Context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (comment.value.includes("@internal")) {
            context.report({ loc: comment.loc, message: "Do not export it instead." });
          }
        }
      },
    };
  },
};

export default {
  meta: { name: "lowland" },
  rules: {
    "no-internal-tag": no_internal_tag,
    "no-private-keyword": no_private_keyword,
    "snake-case": snake_case,
  },
};
