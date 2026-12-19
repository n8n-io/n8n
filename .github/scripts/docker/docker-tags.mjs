#!/usr/bin/env node

import { appendFileSync } from 'node:fs';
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

function main() {
	const string = { type: 'string' };
	const { values } = parseArgs({
		options: {
			version: string,
			platform: string,
			image: string,
			sha: string,
			date: string,
			all: { type: 'boolean' },
			'include-docker': { type: 'boolean' },
		},
	});
	if (!values.version) throw new Error('--version is required');
	if (!values.all && !values.image) throw new Error('Either --image or --all is required');

	const results = {};
	const lines = [];
	for (const image of values.all ? Object.keys(variants) : [values.image]) {
		const key = image.replaceAll('-', '_');
		const tags = generate(image, values);
		results[values.all ? key : image] = tags;
		if (!process.env.GITHUB_OUTPUT) continue;
		const outputs = {
			tags: tags.all.join(','),
			ghcr_tag: tags.ghcr[0],
			docker_tag: tags.docker[0] ?? '',
			primary_tag: tags.ghcr[0].replace(/-(amd64|arm64)$/, ''),
			sha_primary_tag: tags.shaPrimaryTag,
			date_primary_tag: tags.datePrimaryTag,
		};
		const prefix = values.all ? `${key}_` : '';
		for (const [name, value] of Object.entries(outputs)) {
			if (value !== undefined) lines.push(`${prefix}${name}=${value}`);
		}
	}
	if (process.env.GITHUB_OUTPUT) {
		appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
	} else {
		console.log(JSON.stringify(values.all ? results : results[values.image], null, 2));
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	try {
		main();
	} catch (error) {
		console.error('Error:', error.message);
		process.exitCode = 1;
	}
}
