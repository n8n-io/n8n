import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Returns true when the module is the script that the command line started.
 * Pass `import.meta.url` of the module. Node resolves symbolic links in `import.meta.url` but not
 * in `process.argv[1]`, so the check resolves the links in `process.argv[1]` too.
 */
export function isMainModule(moduleUrl) {
	return Boolean(process.argv[1]) && fileURLToPath(moduleUrl) === realpathSync(process.argv[1]);
}
