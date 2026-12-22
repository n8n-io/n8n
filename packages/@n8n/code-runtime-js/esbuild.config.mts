// `node --build-snapshot` takes one file that can require only Node.js built-ins,
// so put the snapshot entry and all its dependencies into one file
// eslint-disable-next-line import-x-alias/no-extraneous-dependencies -- runs at build time only
import * as esbuild from 'esbuild';
import type { Plugin } from 'esbuild';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

// A snapshot cannot hold the bindings of `http` and `https`, so they load on first use
const lazyHttpPlugin: Plugin = {
	name: 'lazy-http',
	setup(build) {
		build.onResolve({ filter: /^https?$/ }, (args) => ({
			path: args.path,
			namespace: 'lazy-http',
		}));
		build.onLoad({ filter: /.*/, namespace: 'lazy-http' }, (args) => ({
			contents: `module.exports = new Proxy({}, { get: (_target, key) => require('node:${args.path}')[key] });`,
		}));
	},
};

const NODE_MODULES = 'node_modules/';
const LICENSE_FILE = /^(licen[cs]e|copying|notice)/i;
const NOTICE_SEPARATOR = `\n${'-'.repeat(80)}\n\n`;

/** Returns the directory of the npm package that holds the file, or undefined for a file of the workspace. */
function packageDirectory(file: string): string | undefined {
	const start = file.lastIndexOf(NODE_MODULES);
	if (start >= 0) {
		const [scope, name] = file.slice(start + NODE_MODULES.length).split('/');
		const packageName = scope.startsWith('@') ? `${scope}/${name}` : scope;
		return path.resolve(
			import.meta.dirname,
			file.slice(0, start + NODE_MODULES.length),
			packageName,
		);
	}
	return undefined;
}

/** Returns the value of a field of a package manifest, or undefined for an absent field. */
function manifestValue(manifest: unknown, field: string): unknown {
	return typeof manifest === 'object' && manifest !== null
		? Reflect.get(manifest, field)
		: undefined;
}

/** Returns the value of a text field of a package manifest. An absent field gives `UNKNOWN`. */
function manifestField(manifest: unknown, field: string): string {
	const value = manifestValue(manifest, field);
	return typeof value === 'string' ? value : 'UNKNOWN';
}

/** Returns a manifest field that is a text, or the text property of a manifest field that is an object. */
function manifestFieldOrProperty(manifest: unknown, field: string, property: string): string {
	const value = manifestValue(manifest, field);
	return typeof value === 'string' ? value : manifestField(value, property);
}

/** Returns the statement that replaces the license text of a package without a license file. */
function missingLicenseStatement(manifest: unknown): string {
	return [
		'The package has no license file.',
		`Author: ${manifestFieldOrProperty(manifest, 'author', 'name')}`,
		`Source: ${manifestFieldOrProperty(manifest, 'repository', 'url')}`,
	].join('\n');
}

/** Returns the license texts of one npm package. A package without a license file gives one statement of that fact. */
async function licenseTexts(directory: string, manifest: unknown): Promise<string[]> {
	const licenseFiles = (await readdir(directory)).filter((file) => LICENSE_FILE.test(file)).sort();
	const texts = await Promise.all(
		licenseFiles.map(async (file) => await readFile(path.join(directory, file), 'utf8')),
	);
	return texts.length > 0 ? texts : [missingLicenseStatement(manifest)];
}

/** Returns the name, the version, the license identifier and the license texts of one npm package. */
async function licenseNotice(directory: string): Promise<string> {
	const manifest: unknown = JSON.parse(
		await readFile(path.join(directory, 'package.json'), 'utf8'),
	);
	const texts = await licenseTexts(directory, manifest);
	return [
		`${manifestField(manifest, 'name')}@${manifestField(manifest, 'version')}`,
		`License: ${manifestField(manifest, 'license')}`,
		...texts.map((text) => `\n${text.trim()}`),
	].join('\n');
}

/** Returns the license notices of the npm packages that hold the files, in a stable order. */
async function thirdPartyLicenses(files: string[]): Promise<string> {
	const directories = new Set(
		files.map(packageDirectory).filter((directory) => directory !== undefined),
	);
	const notices = await Promise.all([...directories].map(licenseNotice));
	return `${notices.sort().join(NOTICE_SEPARATOR)}\n`;
}

const outfile = path.resolve(
	process.argv[2] ?? path.join(import.meta.dirname, 'dist/snapshot-bundle.js'),
);

const { metafile } = await esbuild.build({
	entryPoints: [path.join(import.meta.dirname, 'src/snapshot.ts')],
	outfile,
	absWorkingDir: import.meta.dirname,
	metafile: true,
	bundle: true,
	platform: 'node',
	format: 'iife',
	target: 'node24',
	plugins: [lazyHttpPlugin],
	logLevel: 'error',
});

// The bundle holds the code of npm packages, so their license notices go with it
await writeFile(
	path.join(path.dirname(outfile), 'third-party-licenses.txt'),
	await thirdPartyLicenses(Object.keys(metafile.inputs)),
);
