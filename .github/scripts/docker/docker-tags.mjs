#!/usr/bin/env node

import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const variants = {
	n8n: ['n8n', ''],
	'n8n-pc': ['n8n', '-pc'],
	'n8n-debian': ['n8n', '-debian'],
	runners: ['runners', ''],
	'runners-distroless': ['runners', '-distroless'],
	'runners-debian': ['runners', '-debian'],
};

export function generate(image, { version, platform, sha, date, 'include-docker': includeDocker }) {
	const [repo, suffix] = Object.hasOwn(variants, image) ? variants[image] : [image, ''];
	const arch = platform ? `-${platform.split('/').pop()}` : '';
	const owner = process.env.GITHUB_REPOSITORY_OWNER || 'n8n-io';
	const user = process.env.DOCKER_USERNAME || 'n8nio';
	const tags = { ghcr: [], docker: [], all: [] };
	for (const [kind, alias] of [
		['', version],
		['sha', sha && `${version}-${sha}`],
		['date', date && `${version}-${date}`],
	]) {
		if (!alias) continue;
		const name = `${repo}:${alias}${suffix}`;
		const primary = `ghcr.io/${owner}/${name}`;
		tags.ghcr.push(primary + arch);
		tags.all.push(primary + arch);
		if (includeDocker) {
			const docker = `${user}/${name}${arch}`;
			tags.docker.push(docker);
			tags.all.push(docker);
		}
		if (kind) tags[`${kind}PrimaryTag`] = primary;
	}
	return tags;
}

export function releaseTags(env) {
	return {
		version: env.N8N_VERSION,
		sha: env.SHORT_SHA,
		date: env.DATE_TAG,
		'include-docker': env.PUSH_TO_DOCKER === 'true',
	};
}

function main() {
	const string = { type: 'string' };
	const { values } = parseArgs({
		options: {
			version: string,
			platform: string,
			image: string,
			sha: string,
			date: string,
			bake: { type: 'boolean' },
			all: { type: 'boolean' },
			'include-docker': { type: 'boolean' },
		},
	});
	if (values.bake) {
		const options = { ...releaseTags(process.env), platform: process.env.PLATFORMS };
		if (!options.version || !options.platform)
			throw new Error('Bake requires N8N_VERSION and PLATFORMS');
		const target = {};
		for (const label of Object.keys(variants))
			target[label] = { tags: generate(label, options).all };
		console.log(JSON.stringify({ target }));
		return;
	}
	if (!values.version) throw new Error('--version is required');
	if (!values.all && !values.image) throw new Error('Either --image or --all is required');

	const results = {};
	for (const image of values.all ? Object.keys(variants) : [values.image]) {
		results[image.replaceAll('-', '_')] = generate(image, values);
	}
	console.log(JSON.stringify(values.all ? results : Object.values(results)[0], null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	try {
		main();
	} catch (error) {
		console.error('Error:', error.message);
		process.exitCode = 1;
	}
}
