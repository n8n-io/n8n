/** Use the shared heading component without changing Astro's heading IDs. */
export default function remarkHeadings() {
  return function transform(tree) {
    const source = "/src/components/docs/Heading.astro";
    tree.children.unshift({
      type: "mdxjsEsm",
      value: `import DocsHeading from "${source}";`,
      data: {
        estree: {
          type: "Program",
          sourceType: "module",
          body: [{
            type: "ImportDeclaration",
            specifiers: [{ type: "ImportDefaultSpecifier", local: { type: "Identifier", name: "DocsHeading" } }],
            source: { type: "Literal", value: source },
          }],
        },
      },
    });
    tree.children.push({
      type: "mdxjsEsm",
      value: "",
      data: {
        estree: {
          type: "Program",
          sourceType: "module",
          body: [{
            type: "ExportNamedDeclaration",
            specifiers: [],
            source: null,
            declaration: {
              type: "VariableDeclaration",
              kind: "const",
              declarations: [{
                type: "VariableDeclarator",
                id: { type: "Identifier", name: "components" },
                init: {
                  type: "ObjectExpression",
                  properties: [1, 2, 3, 4, 5, 6].map((level) => ({
                    type: "Property",
                    kind: "init",
                    method: false,
                    shorthand: false,
                    computed: false,
                    key: { type: "Identifier", name: `h${level}` },
                    value: {
                      type: "ArrowFunctionExpression",
                      expression: true,
                      async: false,
                      params: [{ type: "Identifier", name: "props" }],
                      body: {
                        type: "JSXElement",
                        openingElement: {
                          type: "JSXOpeningElement",
                          name: { type: "JSXIdentifier", name: "DocsHeading" },
                          selfClosing: true,
                          attributes: [
                            { type: "JSXSpreadAttribute", argument: { type: "Identifier", name: "props" } },
                            {
                              type: "JSXAttribute",
                              name: { type: "JSXIdentifier", name: "level" },
                              value: { type: "JSXExpressionContainer", expression: { type: "Literal", value: level } },
                            },
                          ],
                        },
                        closingElement: null,
                        children: [],
                      },
                    },
                  })),
                },
              }],
            },
          }],
        },
      },
    });
  };
}
