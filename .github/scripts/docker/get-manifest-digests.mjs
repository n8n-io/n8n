#!/usr/bin/env node
/**
 * Extracts manifest digests and image names for SLSA provenance and VEX attestation.
 *
 * Usage:
 *   N8N_TAG=ghcr.io/n8n-io/n8n:1.0.0 node get-manifest-digests.mjs
 *
 * Environment variables:
 *   N8N_TAG              - Full image reference for n8n image
 *   N8N_PC_TAG           - Full image reference for the pointer-compressed n8n image
 *   N8N_DEBIAN_TAG       - Full image reference for the Debian (glibc) n8n image
 *   RUNNERS_TAG          - Full image reference for runners image
 *   DISTROLESS_TAG       - Full image reference for runners-distroless image
 *   RUNNERS_DEBIAN_TAG   - Full image reference for the Debian (glibc) runners image
 *   GITHUB_OUTPUT        - Path to GitHub Actions output file (optional)
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function getDigest(imageRef, execFile = execFileSync) {
	if (!imageRef) return '';
	if (imageRef.startsWith('-') || /[\s\r\n]/.test(imageRef)) {
		throw new Error(`Invalid image reference: ${JSON.stringify(imageRef)}`);
	}
	const raw = execFile('docker', ['buildx', 'imagetools', 'inspect', imageRef, '--raw'], {
		maxBuffer: 10 * 1024 * 1024,
	});
	const hash = createHash('sha256').update(raw).digest('hex');
	return `sha256:${hash}`;
}

export function getImageName(imageRef) {
	if (!imageRef) return '';
	return imageRef.replace(/@[^@]+$/, '').replace(/:([^/:]+)$/, '');
}

function setOutput(githubOutput, name, value) {
	if (!githubOutput || !value) return;
	if (/[\r\n]/.test(value)) {
		throw new Error(`Invalid output value for ${name}: contains newline`);
	}
	appendFileSync(githubOutput, `${name}=${value}\n`);
}

function main() {
	const githubOutput = process.env.GITHUB_OUTPUT || null;

	const n8nTag = process.env.N8N_TAG || '';
	const n8nPcTag = process.env.N8N_PC_TAG || '';
	const n8nDebianTag = process.env.N8N_DEBIAN_TAG || '';
	const runnersTag = process.env.RUNNERS_TAG || '';
	const distrolessTag = process.env.DISTROLESS_TAG || '';
	const runnersDebianTag = process.env.RUNNERS_DEBIAN_TAG || '';

	const results = {
		n8n: { digest: getDigest(n8nTag), image: getImageName(n8nTag) },
		n8n_pc: { digest: getDigest(n8nPcTag), image: getImageName(n8nPcTag) },
		n8n_debian: { digest: getDigest(n8nDebianTag), image: getImageName(n8nDebianTag) },
		runners: { digest: getDigest(runnersTag), image: getImageName(runnersTag) },
		runners_distroless: { digest: getDigest(distrolessTag), image: getImageName(distrolessTag) },
		runners_debian: { digest: getDigest(runnersDebianTag), image: getImageName(runnersDebianTag) },
	};

	setOutput(githubOutput, 'n8n_digest', results.n8n.digest);
	setOutput(githubOutput, 'n8n_image', results.n8n.image);
	setOutput(githubOutput, 'n8n_pc_digest', results.n8n_pc.digest);
	setOutput(githubOutput, 'n8n_pc_image', results.n8n_pc.image);
	setOutput(githubOutput, 'n8n_debian_digest', results.n8n_debian.digest);
	setOutput(githubOutput, 'n8n_debian_image', results.n8n_debian.image);
	setOutput(githubOutput, 'runners_digest', results.runners.digest);
	setOutput(githubOutput, 'runners_image', results.runners.image);
	setOutput(githubOutput, 'runners_distroless_digest', results.runners_distroless.digest);
	setOutput(githubOutput, 'runners_distroless_image', results.runners_distroless.image);
	setOutput(githubOutput, 'runners_debian_digest', results.runners_debian.digest);
	setOutput(githubOutput, 'runners_debian_image', results.runners_debian.image);

	console.log('=== Manifest Digests ===');
	console.log(`n8n: ${results.n8n.digest || 'N/A'}`);
	console.log(`n8n-pc: ${results.n8n_pc.digest || 'N/A'}`);
	console.log(`n8n-debian: ${results.n8n_debian.digest || 'N/A'}`);
	console.log(`runners: ${results.runners.digest || 'N/A'}`);
	console.log(`runners-distroless: ${results.runners_distroless.digest || 'N/A'}`);
	console.log(`runners-debian: ${results.runners_debian.digest || 'N/A'}`);
	console.log('');
	console.log('=== Image Names ===');
	console.log(`n8n: ${results.n8n.image || 'N/A'}`);
	console.log(`n8n-pc: ${results.n8n_pc.image || 'N/A'}`);
	console.log(`n8n-debian: ${results.n8n_debian.image || 'N/A'}`);
	console.log(`runners: ${results.runners.image || 'N/A'}`);
	console.log(`runners-distroless: ${results.runners_distroless.image || 'N/A'}`);
	console.log(`runners-debian: ${results.runners_debian.image || 'N/A'}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	main();
}
