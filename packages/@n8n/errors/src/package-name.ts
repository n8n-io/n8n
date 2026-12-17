const NODE_MODULES = '/node_modules/';

// The name of an n8n package: the cli (`n8n`), `n8n-*`, or `@n8n/*`.
const N8N_PACKAGE_NAME = /^(?:n8n(?:-[^/]+)?|@n8n\/[^/]+)$/;

// Repository checkout: `.../packages/core/...` or `.../packages/@n8n/db/...`.
const CHECKOUT_PACKAGE = /.*\/packages\/(@[^/]+\/[^/]+|[^/@]+)\//;

/** Package directories in the repository whose name is not the package name. */
const CHECKOUT_DIR_TO_PACKAGE: Record<string, string> = {
	cli: 'n8n',
	core: 'n8n-core',
	workflow: 'n8n-workflow',
	'nodes-base': 'n8n-nodes-base',
};

/**
 * Returns the name of the n8n package that contains the file, e.g. `n8n-core`
 * or `@n8n/db`. It works for installed packages, also in the pnpm store
 * (`node_modules/.pnpm/<id>/node_modules/<name>/`), and for a repository
 * checkout. Returns `undefined` for files outside n8n packages.
 */
export function getPackageName(filePath: string): string | undefined {
	const path = filePath.replaceAll('\\', '/');

	const nodeModulesIndex = path.lastIndexOf(NODE_MODULES);
	if (nodeModulesIndex !== -1) {
		// The innermost `node_modules/` holds the package that contains the file.
		const [first, second] = path.slice(nodeModulesIndex + NODE_MODULES.length).split('/', 2);
		const name = first.startsWith('@') && second !== undefined ? `${first}/${second}` : first;
		return N8N_PACKAGE_NAME.test(name) ? name : undefined;
	}

	const dir = CHECKOUT_PACKAGE.exec(path)?.[1];
	if (!dir) return undefined;
	return CHECKOUT_DIR_TO_PACKAGE[dir] ?? dir;
}
