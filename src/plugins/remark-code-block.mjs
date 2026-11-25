/** Render fenced MDX code with the shared code block component. */
export default function remarkCodeBlock() {
  return function transform(tree) {
    let hasCode = false;

    function visit(node) {
      if (!node.children) return;
      node.children = node.children.map((child) => {
        if (child.type !== "code") {
          visit(child);
          return child;
        }
        hasCode = true;
        return {
          type: "mdxJsxFlowElement",
          name: "DocsCodeBlock",
          attributes: [
            { type: "mdxJsxAttribute", name: "code", value: child.value },
            { type: "mdxJsxAttribute", name: "lang", value: child.lang || "text" },
          ],
          children: [],
        };
      });
    }

    visit(tree);
    if (!hasCode) return;
    const source = "/src/components/docs/CodeBlockWrapper.astro";
    tree.children.unshift({
      type: "mdxjsEsm",
      value: `import DocsCodeBlock from "${source}";`,
      data: {
        estree: {
          type: "Program",
          sourceType: "module",
          body: [{
            type: "ImportDeclaration",
            specifiers: [{
              type: "ImportDefaultSpecifier",
              local: { type: "Identifier", name: "DocsCodeBlock" },
            }],
            source: { type: "Literal", value: source },
          }],
        },
      },
    });
  };
}
