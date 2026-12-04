import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, vi } from "vitest";

/**
 * Create a temporary package root with the given files and point `process.cwd()` to it.
 * `docs-files.ts` resolves all paths from `process.cwd()`, so tests do not read the real pages.
 * Returns a function that writes more files into the current root.
 */
export function useDocsFixture(files: Record<string, string> = {}) {
  let root = "";

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ds-docs-"));
    mkdirSync(join(root, "src/pages/components"), { recursive: true });
    mkdirSync(join(root, "src/pages/patterns"), { recursive: true });
    mkdirSync(join(root, "src/components/demos"), { recursive: true });
    writeFiles(files);
    vi.spyOn(process, "cwd").mockReturnValue(root);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  /** Write files relative to the fixture root. */
  function writeFiles(entries: Record<string, string>) {
    for (const [path, content] of Object.entries(entries)) {
      const target = join(root, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
  }

  return writeFiles;
}
