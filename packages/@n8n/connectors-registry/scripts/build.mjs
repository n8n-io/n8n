// Validates the registry sources and writes static registries to `dist/`:
// - dist/n8n: the default n8n registry
// - dist/ghe-overlay: an example private registry that patches GitHub
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { parseRegistryEntry, REGISTRY_PROTOCOL_VERSION } = require('@n8n/connectors-manifest');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');

function sha256(text) {
	return createHash('sha256').update(text).digest('hex');
}

/**
 * @param {string} name
 * @param {Array<{ kind: 'manifest' | 'overlay', file: string, assets?: string[] }>} sources
 */
function buildRegistry(name, sources) {
	const outDir = join(dist, name);
	mkdirSync(outDir, { recursive: true });
	const integrations = [];
	const problems = [];

	for (const source of sources) {
		const raw = JSON.parse(readFileSync(source.file, 'utf8'));
		let entry;
		try {
			entry = parseRegistryEntry(source.kind, raw);
		} catch (error) {
			problems.push(`${source.file}: ${error.message}`);
			continue;
		}
		const text = `${JSON.stringify(entry.data, null, '\t')}\n`;
		const path = `${entry.data.slug}.json`;
		writeFileSync(join(outDir, path), text);
		for (const asset of source.assets ?? []) {
			copyFileSync(asset, join(outDir, asset.split('/').at(-1)));
		}
		integrations.push({
			slug: entry.data.slug,
			version: entry.data.version ?? '0.0.0',
			path,
			sha256: sha256(text),
			kind: source.kind,
		});
	}

	if (problems.length > 0) {
		console.error(`Registry "${name}" has invalid entries:\n${problems.join('\n')}`);
		process.exit(1);
	}

	const index = { protocolVersion: REGISTRY_PROTOCOL_VERSION, name, integrations };
	writeFileSync(join(outDir, 'index.json'), `${JSON.stringify(index, null, '\t')}\n`);
	console.log(`Built registry "${name}" with ${integrations.length} entries`);
}

rmSync(dist, { recursive: true, force: true });

const integrationsDir = join(root, 'integrations');
buildRegistry(
	'n8n',
	readdirSync(integrationsDir).map((slug) => {
		const dir = join(integrationsDir, slug);
		const icon = join(dir, `${slug}.svg`);
		return {
			kind: 'manifest',
			file: join(dir, 'manifest.json'),
			assets: existsSync(icon) ? [icon] : [],
		};
	}),
);

const overlayDir = join(root, 'examples', 'ghe-overlay');
buildRegistry(
	'ghe-overlay',
	readdirSync(overlayDir)
		.filter((file) => file.endsWith('.json'))
		.map((file) => ({ kind: 'overlay', file: join(overlayDir, file) })),
);
