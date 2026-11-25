export interface ColourSwatch {
  name: string;
  token: `--${string}`;
}

export const brandColours = [
  {
    name: "Brand",
    token: "--background--brand",
  },
  {
    name: "Brand hover",
    token: "--background--brand--hover",
  },
  {
    name: "Brand active",
    token: "--background--brand--active",
  },
  {
    name: "Brand focus",
    token: "--background--brand--focus",
  },
  {
    name: "Brand disabled",
    token: "--background--brand--disabled",
  },
] satisfies ColourSwatch[];

export const uiColours = [
  {
    name: "Background",
    token: "--background--surface",
  },
  {
    name: "Background subtle",
    token: "--background--subtle",
  },
  {
    name: "Background hover",
    token: "--background--hover",
  },
  {
    name: "Background active",
    token: "--background--active",
  },
  {
    name: "Background focus",
    token: "--background--focus",
  },
  {
    name: "Background disabled",
    token: "--background--disabled",
  },
  {
    name: "Background inverse",
    token: "--background--inverse",
  },
  {
    name: "Border",
    token: "--border-color",
  },
  {
    name: "Border subtle",
    token: "--border-color--subtle",
  },
  {
    name: "Border strong",
    token: "--border-color--strong",
  },
  {
    name: "Border stronger",
    token: "--border-color--stronger",
  },
  {
    name: "Border inverse",
    token: "--border-color--inverse",
  },
] satisfies ColourSwatch[];

export const textColours = [
  {
    name: "Text",
    token: "--text-color",
  },
  {
    name: "Text subtle",
    token: "--text-color--subtle",
  },
  {
    name: "Text subtler",
    token: "--text-color--subtler",
  },
  {
    name: "Text disabled",
    token: "--text-color--disabled",
  },
  {
    name: "Text inverse",
    token: "--text-color--inverse",
  },
] satisfies ColourSwatch[];

export const iconColours = [
  {
    name: "Icon",
    token: "--icon-color",
  },
  {
    name: "Icon subtle",
    token: "--icon-color--subtle",
  },
  {
    name: "Icon strong",
    token: "--icon-color--strong",
  },
  {
    name: "Icon inverse",
    token: "--icon-color--inverse",
  },
] satisfies ColourSwatch[];

export const statusColours = [
  {
    name: "Success",
    token: "--background--success",
  },
  {
    name: "Success border",
    token: "--border-color--success",
  },
  {
    name: "Success text",
    token: "--text-color--success",
  },
  {
    name: "Success icon",
    token: "--icon-color--success",
  },
  {
    name: "Warning",
    token: "--background--warning",
  },
  {
    name: "Warning border",
    token: "--border-color--warning",
  },
  {
    name: "Warning text",
    token: "--text-color--warning",
  },
  {
    name: "Warning icon",
    token: "--icon-color--warning",
  },
  {
    name: "Danger",
    token: "--background--danger",
  },
  {
    name: "Danger border",
    token: "--border-color--danger",
  },
  {
    name: "Danger text",
    token: "--text-color--danger",
  },
  {
    name: "Danger icon",
    token: "--icon-color--danger",
  },
  {
    name: "Info",
    token: "--background--info",
  },
  {
    name: "Info border",
    token: "--border-color--info",
  },
  {
    name: "Info text",
    token: "--text-color--info",
  },
  {
    name: "Info icon",
    token: "--icon-color--info",
  },
] satisfies ColourSwatch[];

export const nodesColours = [
  {
    name: "Node background",
    token: "--node--color--background",
  },
  {
    name: "Node background executing",
    token: "--node--color--background--executing",
  },
  {
    name: "Node background executing 1",
    token: "--node--color--background--executing-1",
  },
  {
    name: "Node border pinned",
    token: "--node--border-color--pinned",
  },
  {
    name: "Node border running",
    token: "--node--border-color--running",
  },
  {
    name: "Node type main color",
    token: "--node--type-main--color",
  },
  {
    name: "Node icon neutral",
    token: "--node--icon--color--neutral",
  },
  {
    name: "Node icon gray",
    token: "--node--icon--color--gray",
  },
  {
    name: "Node icon black",
    token: "--node--icon--color--black",
  },
  {
    name: "Node icon blue",
    token: "--node--icon--color--blue",
  },
  {
    name: "Node icon light blue",
    token: "--node--icon--color--light-blue",
  },
  {
    name: "Node icon dark blue",
    token: "--node--icon--color--dark-blue",
  },
  {
    name: "Node icon sky blue",
    token: "--node--icon--color--sky-blue",
  },
  {
    name: "Node icon orange",
    token: "--node--icon--color--orange",
  },
  {
    name: "Node icon orange red",
    token: "--node--icon--color--orange-red",
  },
  {
    name: "Node icon amber",
    token: "--node--icon--color--amber",
  },
  {
    name: "Node icon rust",
    token: "--node--icon--color--rust",
  },
  {
    name: "Node icon pink red",
    token: "--node--icon--color--pink-red",
  },
  {
    name: "Node icon magenta",
    token: "--node--icon--color--magenta",
  },
  {
    name: "Node icon red",
    token: "--node--icon--color--red",
  },
  {
    name: "Node icon light green",
    token: "--node--icon--color--light-green",
  },
  {
    name: "Node icon green",
    token: "--node--icon--color--green",
  },
  {
    name: "Node icon dark green",
    token: "--node--icon--color--dark-green",
  },
  {
    name: "Node icon emerald",
    token: "--node--icon--color--emerald",
  },
  {
    name: "Node icon forest green",
    token: "--node--icon--color--forest-green",
  },
  {
    name: "Node icon lime",
    token: "--node--icon--color--lime",
  },
  {
    name: "Node icon azure",
    token: "--node--icon--color--azure",
  },
  {
    name: "Node icon teal",
    token: "--node--icon--color--teal",
  },
  {
    name: "Node icon purple",
    token: "--node--icon--color--purple",
  },
  {
    name: "Node icon violet",
    token: "--node--icon--color--violet",
  },
  {
    name: "Node icon lavender",
    token: "--node--icon--color--lavender",
  },
  {
    name: "Node icon crimson",
    token: "--node--icon--color--crimson",
  },
  {
    name: "Node error output text",
    token: "--node--error-output--color--text",
  },
  {
    name: "Node type supplemental label color",
    token: "--node-type--supplemental--label--color",
  },
  {
    name: "Node type supplemental icon color",
    token: "--node-type--supplemental--icon--color",
  },
  {
    name: "Node type supplemental color",
    token: "--node-type--supplemental--color",
  },
  {
    name: "Node type supplemental background",
    token: "--node-type--supplemental--color--background",
  },
  {
    name: "Node type supplemental connector color",
    token: "--node-type--supplemental--connector--color",
  },
  {
    name: "Node type ai chain color",
    token: "--node-type--ai-chain--color",
  },
  {
    name: "Node type chain background",
    token: "--node-type--chain--color--background",
  },
  {
    name: "Node type ai document color",
    token: "--node-type--ai-document--color",
  },
  {
    name: "Node type ai document background",
    token: "--node-type--ai-document--color--background",
  },
  {
    name: "Node type ai embedding color",
    token: "--node-type--ai-embedding--color",
  },
  {
    name: "Node type ai embedding background",
    token: "--node-type--ai-embedding--color--background",
  },
  {
    name: "Node type ai language model color",
    token: "--node-type--ai-language-model--color",
  },
  {
    name: "Node type ai language model background",
    token: "--node-type--ai-language-model--color--background",
  },
  {
    name: "Node type ai memory color",
    token: "--node-type--ai-memory--color",
  },
  {
    name: "Node type ai memory background",
    token: "--node-type--ai-memory--color--background",
  },
  {
    name: "Node type ai output parser color",
    token: "--node-type--ai-output-parser--color",
  },
  {
    name: "Node type ai output parser background",
    token: "--node-type--ai-output-parser--color--background",
  },
  {
    name: "Node type ai tool color",
    token: "--node-type--ai-tool--color",
  },
  {
    name: "Node type ai tool background",
    token: "--node-type--ai-tool--color--background",
  },
  {
    name: "Node type ai retriever color",
    token: "--node-type--ai-retriever--color",
  },
  {
    name: "Node type ai retriever background",
    token: "--node-type--ai-retriever--color--background",
  },
  {
    name: "Node type ai text splitter color",
    token: "--node-type--ai-text-splitter--color",
  },
  {
    name: "Node type ai text splitter background",
    token: "--node-type--ai-text-splitter--color--background",
  },
  {
    name: "Node type ai vector retriever color",
    token: "--node-type--ai-vector-retriever--color",
  },
  {
    name: "Node type ai vector retriever background",
    token: "--node-type--ai-vector-retriever--color--background",
  },
  {
    name: "Node type ai vector store color",
    token: "--node-type--ai-vector-store--color",
  },
  {
    name: "Node type ai vector store background",
    token: "--node-type--ai-vector-store--color--background",
  },
  {
    name: "Node configurable name color",
    token: "--node--configurable-name--color",
  },
] satisfies ColourSwatch[];
