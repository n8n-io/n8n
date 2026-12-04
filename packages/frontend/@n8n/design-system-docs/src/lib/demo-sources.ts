import { readDemoSources } from "./docs-files.ts";

/**
 * Return the complete Vue source used by HTML and Markdown examples.
 * Read from disk on each call, so the dev server shows edits without a restart.
 */
export function getDemoSource(name: string): string {
  const source = readDemoSources().get(name);

  if (source === undefined) {
    throw new Error(`Could not find demo "${name}"`);
  }

  return source;
}
