import { linkSync, readdirSync, rmSync, statSync, unlinkSync } from 'node:fs';

const store = 'node_modules/.pnpm/';
// pnpm shortens the injected file: path to a hash on Windows.
const workspace = process.platform === 'win32' ? /@file\+/ : /@file\+.*packages\+/;
const browserBin = '/agent-browser/bin/';

// Read directory entries without following pnpm links or statting every file.
// Use slash-separated relative paths for the same rules on all hosts.
function walk(root, visitFile, removeDirectory, prefix = '') {
	for (const entry of readdirSync(`${root}/${prefix}`, { withFileTypes: true })) {
		const file = prefix + entry.name;
		if (entry.isDirectory()) {
			if (removeDirectory?.(file)) rmSync(`${root}/${file}`, { recursive: true });
			else walk(root, visitFile, removeDirectory, `${file}/`);
		} else if (entry.isFile()) {
			visitFile(file, entry.name);
		}
	}
}

function unusedDirectory(dir) {
	if (!dir.startsWith(store)) return false;
	// Test and example packages show up as unlicensed applications in the SBOM.
	return (
		dir.endsWith('/node_modules/resolve/test') ||
		dir.endsWith('/node_modules/import-in-the-middle/test') ||
		dir.endsWith('/node_modules/github-from-package/example') ||
		dir.endsWith('/node_modules/tedious/benchmarks') ||
		// Docker builds these native modules separately.
		dir.endsWith('/isolated-vm/prebuilds') ||
		dir.endsWith('/@confluentinc/kafka-javascript/deps')
	);
}

export function stripProductionFiles(root) {
	const aliases = [];
	walk(
		root,
		(file, name) => {
			// Node definitions include runtime .ts files. Only remove declarations.
			if (name.endsWith('.d.ts') || name.endsWith('.d.ts.map')) {
				unlinkSync(`${root}/${file}`);
			} else if (file.startsWith(store)) {
				if (name.endsWith('.map') && !workspace.test(file)) {
					unlinkSync(`${root}/${file}`);
				} else if (file.includes(browserBin) && name.startsWith('agent-browser-')) {
					if (!name.includes('linux-musl')) unlinkSync(`${root}/${file}`);
					else if (/^agent-browser-linux-musl-(x64|arm64)$/.test(name)) aliases.push(file);
				}
			}
		},
		unusedDirectory,
	);

	// The hardened base has no ldd. The launcher requests the glibc name on musl.
	// Link after the walk so directory order cannot cause us to delete an alias.
	for (const file of aliases) {
		linkSync(`${root}/${file}`, `${root}/${file.replace('linux-musl-', 'linux-')}`);
	}
}

export function verifyProductionFiles(root) {
	const required = new Map([
		['instance-ai/skills', /\/@n8n\/instance-ai\/skills\//],
		['instance-ai/knowledge-base', /\/@n8n\/instance-ai\/knowledge-base\//],
		['SDK manifest', /\/@n8n\/instance-ai\/\.n8n-packages\/manifest\.json$/],
		['SDK packages', /\/@n8n\/instance-ai\/\.n8n-packages\/.*\.tgz$/],
		['node definitions', /(?:^|\/)dist\/node-definitions\//],
		['workspace source maps', new RegExp(`${workspace.source}.*/dist/.*\\.js\\.map$`)],
		['agent-browser musl binary', /\/agent-browser\/bin\/.*linux-musl/],
		['agent-browser launcher', /\/agent-browser\/bin\/agent-browser\.js$/],
	]);
	for (const pkg of ['canvas', 'image']) {
		for (const arch of ['x64', 'arm64']) {
			const binding = `@napi-rs/${pkg}-linux-${arch}-musl`;
			required.set(binding, new RegExp(`/${binding}/.*\\.node$`));
		}
	}

	// Inspect the result independently. A missed strip must fail the build too.
	let count = 0;
	walk(root, (file, name) => {
		count++;
		if (file.startsWith(store) && name.endsWith('.map') && !workspace.test(file)) {
			throw new Error(`Third-party source map survived the strip: ${file}`);
		}
		if (file.includes(browserBin)) {
			if (/^agent-browser-(darwin|win32)-/.test(name))
				throw new Error(`Unexpected binary: ${file}`);
			if (/^agent-browser-linux-musl-(x64|arm64)$/.test(name)) {
				const alias = file.replace('linux-musl-', 'linux-');
				if (statSync(`${root}/${file}`).ino !== statSync(`${root}/${alias}`).ino) {
					throw new Error(`Invalid agent-browser alias: ${alias}`);
				}
			}
		}
		for (const [label, pattern] of required) {
			if (pattern.test(file)) required.delete(label);
		}
	});
	if (required.size) throw new Error(`Missing runtime assets: ${[...required.keys()].join(', ')}`);
	return count;
}

// Record the task runner closure under the project's workspace path and leave
// an empty root importer. `pnpm add` prunes packages no importer needs and
// rewrites only the root importer. See `prepareRunner` in `build-n8n.mjs`.
export function rewriteTaskRunnerImporter(lockfile, runnerProjectDir, lockfilePath) {
	const rootImporter = /^importers:\n\n {2}\.:\n/m;
	if (!rootImporter.test(lockfile)) {
		throw new Error(`Unexpected importers block in ${lockfilePath}`);
	}
	return lockfile.replace(rootImporter, `importers:\n\n  .: {}\n\n  ${runnerProjectDir}:\n`);
}
