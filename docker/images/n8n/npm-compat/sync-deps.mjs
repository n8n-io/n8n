import { globSync, readFileSync, writeFileSync } from 'node:fs';

// Keep the dependency declarations of npm's bundled consumers in sync with the files we copied.
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const versions = ['tar', 'glob', 'minimatch'].map((name) => [
	name,
	read(`node_modules/${name}/package.json`).version,
]);

for (const file of ['package.json', ...globSync('node_modules/{*,@*/*}/package.json')]) {
	const manifest = read(file);
	let changed = false;
	for (const [name, version] of versions) {
		if (!Object.hasOwn(manifest.dependencies ?? {}, name)) continue;
		manifest.dependencies[name] = version;
		changed = true;
	}
	if (changed) writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
}
