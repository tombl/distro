// The style rules of packages/lowland that oxlint has no rule for, except the
// one for names, which needs types: packages/lowland/names.ts.

interface Member {
  accessibility?: "private" | "protected" | "public" | null;
}

interface Context {
  report(problem: { node: Member; message: string } | { loc: object; message: string }): void;
  sourceCode: { getAllComments(): { value: string; loc: object }[] };
}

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
  },
};
