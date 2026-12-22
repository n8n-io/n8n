// Runs in a child process with the Node.js permission model, so it imports only Node.js built-ins
import { createRequire } from 'node:module';
import path from 'node:path';

export type LoadedNode =
	| { readonly file: string; readonly className: string; readonly description: unknown }
	| { readonly file: string; readonly error: string };

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null;

/** Returns the description of a node, or of the default version of a versioned node. */
const readDescription = (instance: unknown): unknown => {
	if (!isObject(instance)) return undefined;
	const { description, nodeVersions } = instance;
	if (!isObject(nodeVersions) || !isObject(description)) return description;

	const version = description.defaultVersion ?? instance.currentVersion;
	const versionedNode = nodeVersions[String(version)];
	return isObject(versionedNode) ? versionedNode.description : undefined;
};

const loadNode = (packageRequire: NodeJS.Require, file: string): LoadedNode => {
	try {
		const exports: unknown = packageRequire(`./${file}`);
		for (const value of Object.values(isObject(exports) ? exports : {})) {
			if (typeof value !== 'function') continue;
			let instance: unknown;
			try {
				instance = Reflect.construct(value, []);
			} catch {
				continue;
			}
			const description = readDescription(instance);
			if (isObject(description)) {
				// Fails here, not in `process.send`, for a description that JSON cannot hold
				return {
					file,
					className: value.name,
					description: JSON.parse(JSON.stringify(description)),
				};
			}
		}
		return { file, error: 'No exported node class with a description found' };
	} catch (error: unknown) {
		return { file, error: error instanceof Error ? error.message : String(error) };
	}
};

const [packageDir, ...files] = process.argv.slice(2);
if (packageDir && process.send) {
	const packageRequire = createRequire(path.join(packageDir, 'package.json'));
	process.send(
		files.map((file) => loadNode(packageRequire, file)),
		() => process.exit(0),
	);
}
