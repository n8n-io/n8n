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
	// n8n loads the export that the file is named after, for example `Foo` from `Foo.node.js`
	const [className = ''] = path.basename(file).split('.');
	try {
		const exports: unknown = packageRequire(`./${file}`);
		const nodeClass = isObject(exports) ? exports[className] : undefined;
		if (typeof nodeClass !== 'function') {
			return { file, error: `The file does not export a class named "${className}"` };
		}
		const description = readDescription(Reflect.construct(nodeClass, []));
		if (!isObject(description)) {
			return { file, error: `The class "${className}" has no description` };
		}
		// Fails here, not in `process.send`, for a description that JSON cannot hold
		return { file, className, description: JSON.parse(JSON.stringify(description)) };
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
