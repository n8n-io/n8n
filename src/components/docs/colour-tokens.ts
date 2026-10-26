export interface ColourSwatch {
  name: string;
  token: `--${string}`;
}

export const brandColours = [
  {
    "name": "Background brand",
    "token": "--background--brand"
  },
  {
    "name": "Background brand hover",
    "token": "--background--brand--hover"
  },
  {
    "name": "Background brand active",
    "token": "--background--brand--active"
  },
  {
    "name": "Background brand focus",
    "token": "--background--brand--focus"
  },
  {
    "name": "Background brand disabled",
    "token": "--background--brand--disabled"
  }
] satisfies ColourSwatch[];

export const uiColours = [
  {
    "name": "Background surface",
    "token": "--background--surface"
  },
  {
    "name": "Background subtle",
    "token": "--background--subtle"
  },
  {
    "name": "Background hover",
    "token": "--background--hover"
  },
  {
    "name": "Background active",
    "token": "--background--active"
  },
  {
    "name": "Background focus",
    "token": "--background--focus"
  },
  {
    "name": "Background disabled",
    "token": "--background--disabled"
  },
  {
    "name": "Border color",
    "token": "--border-color"
  },
  {
    "name": "Border color subtle",
    "token": "--border-color--subtle"
  },
  {
    "name": "Border color strong",
    "token": "--border-color--strong"
  },
  {
    "name": "Border color stronger",
    "token": "--border-color--stronger"
  },
  {
    "name": "Background inverse",
    "token": "--background--inverse"
  },
  {
    "name": "Border color inverse",
    "token": "--border-color--inverse"
  }
] satisfies ColourSwatch[];

export const textColours = [
  {
    "name": "Text color",
    "token": "--text-color"
  },
  {
    "name": "Text color subtle",
    "token": "--text-color--subtle"
  },
  {
    "name": "Text color subtler",
    "token": "--text-color--subtler"
  },
  {
    "name": "Text color disabled",
    "token": "--text-color--disabled"
  },
  {
    "name": "Text color inverse",
    "token": "--text-color--inverse"
  }
] satisfies ColourSwatch[];

export const iconColours = [
  {
    "name": "Icon color",
    "token": "--icon-color"
  },
  {
    "name": "Icon color subtle",
    "token": "--icon-color--subtle"
  },
  {
    "name": "Icon color strong",
    "token": "--icon-color--strong"
  },
  {
    "name": "Icon color inverse",
    "token": "--icon-color--inverse"
  }
] satisfies ColourSwatch[];

export const statusColours = [
  {
    "name": "Background success",
    "token": "--background--success"
  },
  {
    "name": "Border color success",
    "token": "--border-color--success"
  },
  {
    "name": "Text color success",
    "token": "--text-color--success"
  },
  {
    "name": "Icon color success",
    "token": "--icon-color--success"
  },
  {
    "name": "Background warning",
    "token": "--background--warning"
  },
  {
    "name": "Border color warning",
    "token": "--border-color--warning"
  },
  {
    "name": "Text color warning",
    "token": "--text-color--warning"
  },
  {
    "name": "Icon color warning",
    "token": "--icon-color--warning"
  },
  {
    "name": "Background danger",
    "token": "--background--danger"
  },
  {
    "name": "Border color danger",
    "token": "--border-color--danger"
  },
  {
    "name": "Text color danger",
    "token": "--text-color--danger"
  },
  {
    "name": "Icon color danger",
    "token": "--icon-color--danger"
  },
  {
    "name": "Background info",
    "token": "--background--info"
  },
  {
    "name": "Border color info",
    "token": "--border-color--info"
  },
  {
    "name": "Text color info",
    "token": "--text-color--info"
  },
  {
    "name": "Icon color info",
    "token": "--icon-color--info"
  }
] satisfies ColourSwatch[];

export const nodesColours = [
  {
    "name": "Node color background",
    "token": "--node--color--background"
  },
  {
    "name": "Node color background executing",
    "token": "--node--color--background--executing"
  },
  {
    "name": "Node color background executing 1",
    "token": "--node--color--background--executing-1"
  },
  {
    "name": "Node border color pinned",
    "token": "--node--border-color--pinned"
  },
  {
    "name": "Node border color running",
    "token": "--node--border-color--running"
  },
  {
    "name": "Node type main color",
    "token": "--node--type-main--color"
  },
  {
    "name": "Node icon color neutral",
    "token": "--node--icon--color--neutral"
  },
  {
    "name": "Node icon color gray",
    "token": "--node--icon--color--gray"
  },
  {
    "name": "Node icon color black",
    "token": "--node--icon--color--black"
  },
  {
    "name": "Node icon color blue",
    "token": "--node--icon--color--blue"
  },
  {
    "name": "Node icon color light blue",
    "token": "--node--icon--color--light-blue"
  },
  {
    "name": "Node icon color dark blue",
    "token": "--node--icon--color--dark-blue"
  },
  {
    "name": "Node icon color sky blue",
    "token": "--node--icon--color--sky-blue"
  },
  {
    "name": "Node icon color orange",
    "token": "--node--icon--color--orange"
  },
  {
    "name": "Node icon color orange red",
    "token": "--node--icon--color--orange-red"
  },
  {
    "name": "Node icon color amber",
    "token": "--node--icon--color--amber"
  },
  {
    "name": "Node icon color rust",
    "token": "--node--icon--color--rust"
  },
  {
    "name": "Node icon color pink red",
    "token": "--node--icon--color--pink-red"
  },
  {
    "name": "Node icon color magenta",
    "token": "--node--icon--color--magenta"
  },
  {
    "name": "Node icon color red",
    "token": "--node--icon--color--red"
  },
  {
    "name": "Node icon color light green",
    "token": "--node--icon--color--light-green"
  },
  {
    "name": "Node icon color green",
    "token": "--node--icon--color--green"
  },
  {
    "name": "Node icon color dark green",
    "token": "--node--icon--color--dark-green"
  },
  {
    "name": "Node icon color emerald",
    "token": "--node--icon--color--emerald"
  },
  {
    "name": "Node icon color forest green",
    "token": "--node--icon--color--forest-green"
  },
  {
    "name": "Node icon color lime",
    "token": "--node--icon--color--lime"
  },
  {
    "name": "Node icon color azure",
    "token": "--node--icon--color--azure"
  },
  {
    "name": "Node icon color teal",
    "token": "--node--icon--color--teal"
  },
  {
    "name": "Node icon color purple",
    "token": "--node--icon--color--purple"
  },
  {
    "name": "Node icon color violet",
    "token": "--node--icon--color--violet"
  },
  {
    "name": "Node icon color lavender",
    "token": "--node--icon--color--lavender"
  },
  {
    "name": "Node icon color crimson",
    "token": "--node--icon--color--crimson"
  },
  {
    "name": "Node error output color text",
    "token": "--node--error-output--color--text"
  },
  {
    "name": "Node type supplemental label color",
    "token": "--node-type--supplemental--label--color"
  },
  {
    "name": "Node type supplemental icon color",
    "token": "--node-type--supplemental--icon--color"
  },
  {
    "name": "Node type supplemental color",
    "token": "--node-type--supplemental--color"
  },
  {
    "name": "Node type supplemental color background",
    "token": "--node-type--supplemental--color--background"
  },
  {
    "name": "Node type supplemental connector color",
    "token": "--node-type--supplemental--connector--color"
  },
  {
    "name": "Node type ai chain color",
    "token": "--node-type--ai-chain--color"
  },
  {
    "name": "Node type chain color background",
    "token": "--node-type--chain--color--background"
  },
  {
    "name": "Node type ai document color",
    "token": "--node-type--ai-document--color"
  },
  {
    "name": "Node type ai document color background",
    "token": "--node-type--ai-document--color--background"
  },
  {
    "name": "Node type ai embedding color",
    "token": "--node-type--ai-embedding--color"
  },
  {
    "name": "Node type ai embedding color background",
    "token": "--node-type--ai-embedding--color--background"
  },
  {
    "name": "Node type ai language model color",
    "token": "--node-type--ai-language-model--color"
  },
  {
    "name": "Node type ai language model color background",
    "token": "--node-type--ai-language-model--color--background"
  },
  {
    "name": "Node type ai memory color",
    "token": "--node-type--ai-memory--color"
  },
  {
    "name": "Node type ai memory color background",
    "token": "--node-type--ai-memory--color--background"
  },
  {
    "name": "Node type ai output parser color",
    "token": "--node-type--ai-output-parser--color"
  },
  {
    "name": "Node type ai output parser color background",
    "token": "--node-type--ai-output-parser--color--background"
  },
  {
    "name": "Node type ai tool color",
    "token": "--node-type--ai-tool--color"
  },
  {
    "name": "Node type ai tool color background",
    "token": "--node-type--ai-tool--color--background"
  },
  {
    "name": "Node type ai retriever color",
    "token": "--node-type--ai-retriever--color"
  },
  {
    "name": "Node type ai retriever color background",
    "token": "--node-type--ai-retriever--color--background"
  },
  {
    "name": "Node type ai text splitter color",
    "token": "--node-type--ai-text-splitter--color"
  },
  {
    "name": "Node type ai text splitter color background",
    "token": "--node-type--ai-text-splitter--color--background"
  },
  {
    "name": "Node type ai vector retriever color",
    "token": "--node-type--ai-vector-retriever--color"
  },
  {
    "name": "Node type ai vector retriever color background",
    "token": "--node-type--ai-vector-retriever--color--background"
  },
  {
    "name": "Node type ai vector store color",
    "token": "--node-type--ai-vector-store--color"
  },
  {
    "name": "Node type ai vector store color background",
    "token": "--node-type--ai-vector-store--color--background"
  },
  {
    "name": "Node configurable name color",
    "token": "--node--configurable-name--color"
  }
] satisfies ColourSwatch[];
