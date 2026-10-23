const sources = import.meta.glob<string>("../components/demos/**/*.vue", {
  eager: true,
  query: "?raw",
  import: "default",
});

const demos = new Map<string, string>();

for (const [path, source] of Object.entries(sources)) {
  const name = path.split("/").pop()?.replace(/\.vue$/, "");

  if (!name) {
    throw new Error(`Invalid demo path: ${path}`);
  }

  if (demos.has(name)) {
    throw new Error(`Duplicate demo name: ${name}`);
  }

  demos.set(name, source);
}

/** Return the complete Vue source used by HTML and Markdown examples. */
export function getDemoSource(name: string): string {
  const source = demos.get(name);

  if (source === undefined) {
    throw new Error(`Could not find demo "${name}"`);
  }

  return source;
}
