import { chmodSync, linkSync, readdirSync, rmSync, statSync, unlinkSync } from 'node:fs';

export function dockerBuildTargets(target, withDebian = false) {
	if (target !== undefined && target !== 'n8n' && target !== 'runners') {
		throw new Error('DOCKER_BUILD_TARGET must be n8n or runners');
	}
	const app = target !== 'runners';
	// Both Debian images copy the npm runtime from the deployed app dependencies.
	return { app, runners: target !== 'n8n', deployApp: app || withDebian };
}

export const linuxBindingTargets = ['x64-musl', 'arm64-musl', 'x64-gnu', 'arm64-gnu'];
// Bake defaults to the host CPU. Keep all bindings for shared deployments,
// explicit platform overrides, Debian and release license generation.
export function deploymentBindings(env, arch) {
	if (
		env.DOCKER_BUILD_TARGET === 'n8n' &&
		env.DOCKER_BUILD_TARBALL_DIR &&
		!env.DOCKER_PLATFORM &&
		!env.PLATFORMS &&
		env.DOCKER_BUILD_DEBIAN !== 'true' &&
		env.N8N_GENERATE_LICENSES !== 'true'
	) {
		return [`${arch}-musl`];
	}
	return linuxBindingTargets;
}

const store = 'node_modules/.pnpm/';
// pnpm can truncate the injected file: path before +packages+ in long worktrees.
export const workspace = /(?:^|\/)([^/]+?)@file\+[^/]*(?:packages\+|_[a-f0-9]{32}(?=\/|$))/;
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
		dir.endsWith('/node_modules/@mixmark-io/domino/test') ||
		dir.endsWith('/node_modules/bintrees/test') ||
		dir.endsWith('/node_modules/imapflow/test') ||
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
			// Node definitions include runtime .ts files. Keep them.
			if (name.endsWith('.d.ts') || name.endsWith('.d.ts.map') || name.endsWith('.tsbuildinfo')) {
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
		// The non-root CLI cannot change the mode of a root-owned file.
		chmodSync(`${root}/${file}`, 0o755);
		linkSync(`${root}/${file}`, `${root}/${file.replace('linux-musl-', 'linux-')}`);
	}
}

export function verifyProductionFiles(root, bindingTargets = linuxBindingTargets) {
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
		for (const target of bindingTargets) {
			const binding = `@napi-rs/${pkg}-linux-${target}`;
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
