// The style rules of packages/lowland that oxlint has no rule for.

const camel_case = /^[a-z][a-z0-9]*[A-Z]/;

/** The identifiers a pattern names itself. `{ timeoutMs }` only repeats a property's name. */
function* bindings(pattern) {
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
  create(context) {
    const check = (node, name = node.name) => {
      if (camel_case.test(name)) {
        context.report({ node, message: `Use snake_case for "${name}", which is not public.` });
      }
    };
    const check_params = (node) => {
      for (const param of node.params) for (const id of bindings(param)) check(id);
    };
    const check_function = (node) => {
      if (node.id && node.parent.type !== "ExportNamedDeclaration") check(node.id);
      check_params(node);
    };
    return {
      ArrowFunctionExpression: check_params,
      FunctionDeclaration: check_function,
      FunctionExpression: check_function,
      PrivateIdentifier: (node) => check(node),
      VariableDeclaration(node) {
        if (node.parent.type === "ExportNamedDeclaration") return;
        for (const { id } of node.declarations) for (const binding of bindings(id)) check(binding);
      },
    };
  },
};

const no_private_keyword = {
  create(context) {
    const check = (node) => {
      if (node.accessibility === "private" || node.accessibility === "public") {
        context.report({ node, message: "Use a #private name, or no keyword at all." });
      }
    };
    return { MethodDefinition: check, PropertyDefinition: check };
  },
};

const no_internal_tag = {
  create(context) {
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
