import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { generate, variants } from './docker-tags.mjs';

export function bakePlan(mode, env) {
	const dir = join(env.RUNNER_TEMP, 'oci');
	const output = [];
	const tags = {};
	if (mode === 'publish') {
		output.push('*.output=type=image,oci-mediatypes=true,push=true');
		for (const label of Object.keys(variants)) {
			const { all } = generate(label, {
				version: env.N8N_VERSION,
				platform: env.PLATFORMS,
				sha: env.SHORT_SHA,
				date: env.DATE_TAG,
				'include-docker': env.PUSH_TO_DOCKER === 'true',
			});
			tags[`${label.toUpperCase().replaceAll('-', '_')}_TAGS`] = all.join(',');
		}
	} else if (mode === 'rehearse') {
		for (const label of Object.keys(variants))
			output.push(`${label}.output=type=oci,dest=${dir}/${label}.tar`);
	} else if (mode !== 'build') throw new Error('Invalid Bake mode');
	return { dir, group: mode === 'build' ? 'distroless' : 'release', output, tags };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const mode = process.argv[2];
	const { dir, group, output, tags } = bakePlan(mode, process.env);
	mkdirSync(dir, { recursive: true });
	const args = [
		'buildx',
		'bake',
		'-f',
		'docker/docker-bake.hcl',
		group,
		'--provenance=false',
		'--sbom=false',
		'--metadata-file',
		join(dir, 'metadata.json'),
	];
	if (mode === 'rehearse') args.push('--allow', `fs.write=${dir}`);
	for (const setting of output) args.push('--set', setting);
	execFileSync('docker', args, { stdio: 'inherit', env: { ...process.env, ...tags } });
}
