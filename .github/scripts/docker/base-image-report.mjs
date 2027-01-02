#!/usr/bin/env node
/**
 * Writes the public Trivy report of the released images.
 *
 * The script resolves each release line to its version from the Git tags, then
 * scans each variant of that version and the nightly image of the same variant
 * for fixable OS findings, on each platform. Each finding gets the status of
 * its fix (see statusOf), from the result of the refresh run in
 * base-image-candidates.mjs.
 *
 * Usage: node base-image-report.mjs --candidates <json> --out <dir> [--upgrades <json>]...
 * --upgrades is a plan of base-image-upgrades.mjs (--plan), one for each group.
 * Without a plan, the report does not show the states of its package upgrades.
 * Needs git, docker buildx and trivy. Writes one JSON for each image to --out, and
 * a summary to $GITHUB_STEP_SUMMARY.
 */

import { execFileSync } from 'node:child_process';
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

import { collectPullRequests, upgradesBranchOf } from './base-image-alerts.mjs';
import {
	PLATFORMS,
	SEVERITIES,
	distroOf,
	isUpstreamGateStatus,
	readPin,
	scan,
} from './base-image-candidates.mjs';
import {
	BASE_PINS,
	BASE_WORKFLOW,
	NODE_CHAIN,
	bakeFileAt,
	baseDistro,
	baseLag,
	chainBranchOf,
	commitOf,
	resolveDigest,
} from './base-image-chain-pr.mjs';
import { branchOf } from './base-image-pin-pr.mjs';
import { upgradesAtBuild } from './base-image-rebuild.mjs';

/**
 * Report the stable and beta release tracks against the master nightly.
 */
export const LINES = [
	{ line: 'stable', track: 'stable', nightly: 'nightly' },
	{ line: 'beta', track: 'beta', nightly: 'nightly' },
];

const BAKE_FILE = 'docker/docker-bake.hcl';

const VERSION_TAG = /^n8n@(\d+)\.(\d+)\.(\d+)$/;

/**
 * The variants of a release, and the pins in docker/docker-bake.hcl that bring
 * their OS packages. `runtime` is the pin of the image that the final stage
 * starts from. For an `n8nio/base` runtime, `base` is the OS image pin.
 */
const ALPINE_BASE = { runtime: 'RUNTIME_IMAGE', base: 'ALPINE_IMAGE', sources: ['ALPINE_IMAGE'] };
const DEBIAN_BASE = {
	runtime: 'DEBIAN_RUNTIME_IMAGE',
	base: 'DEBIAN_IMAGE',
	sources: ['DEBIAN_IMAGE'],
};
export const IMAGES = [
	{ name: 'n8n', repository: 'n8nio/n8n', suffix: '', ...ALPINE_BASE },
	{ name: 'n8n-pc', repository: 'n8nio/n8n', suffix: '-pc', ...ALPINE_BASE },
	{
		name: 'n8n-debian',
		repository: 'n8nio/n8n',
		suffix: '-debian',
		...DEBIAN_BASE,
	},
	{
		name: 'runners',
		repository: 'n8nio/runners',
		suffix: '',
		sources: ['PYTHON_IMAGE'],
		runtime: 'PYTHON_IMAGE',
	},
	{
		name: 'runners-debian',
		repository: 'n8nio/runners',
		suffix: '-debian',
		...DEBIAN_BASE,
	},
	{
		name: 'runners-distroless',
		repository: 'n8nio/runners',
		suffix: '-distroless',
		// The runner also copies libatomic from the Node builder.
		sources: ['DISTROLESS_BASE_IMAGE', 'DEBIAN_PYTHON_IMAGE', 'DEBIAN_BUILDER_IMAGE'],
		runtime: 'DISTROLESS_BASE_IMAGE',
	},
];

const keyOf = (finding) => `${finding.id} ${finding.pkg}`;

/** The branches of the chain PRs that pin the bases: the base chain and the Node chain. */
const CHAIN_BRANCHES = [chainBranchOf(BASE_WORKFLOW), NODE_CHAIN.branch];

const has = (findings, key) => findings.some((finding) => keyOf(finding) === key);

/**
 * The status of the fix of one finding, in the order that a fix moves:
 * - `fix-merged`: the nightly image of the line no longer has it. The fix ships with the next release.
 * - `pr-open`: a refresh PR pins a digest that removes it.
 * - `in-<hours>h-gate` (`in-72h-gate` by default): a digest removes it, and
 *   waits for the upstream gate. The name tells the hours of UPSTREAM_GATE_HOURS.
 * - `publisher-check-failed`, `no-publish-time`: a digest removes it, but the refresh holds it back and sends an alert.
 * - `version-update`: a newer patch of the pinned tag removes it. A person updates the version.
 * - `in-package-gate`: the OS repository has a fix, which waits for the package gate (see base-image-upgrades.mjs).
 * - `no-upstream-fix`: the newest digest of the pinned tag still has it, and the OS repository has no fix.
 * - `needs-rebuild`: a build of the base fixes it: the base installs the package, or the
 *   upgrades list on master has it, and the next build of the base and its chain PR take it.
 *   For the Alpine runners image, the next build of the image takes the list.
 *
 * An upgrades PR also gives `pr-open`, with its link. `upgrades` holds the
 * states of the upgrades of each OS image (see upgradeState).
 *
 * After a refresh PR of the OS pin merges, the base pin of the image lags the
 * OS pin (see baseLag) until the chain PR pins the new base. While that chain
 * PR is open, a finding that the new base removes is `pr-open` with the link
 * of the chain PR. `chains` maps a base pin that lags to { link, removed } (see
 * chainFixes).
 */
export function statusOf(key, image, { results, nightlyKeys, prs, runUrl, chains = {}, upgrades }) {
	if (nightlyKeys && !nightlyKeys.has(key)) return { status: 'fix-merged' };
	const [, pkg] = key.split(' ');
	const sources = results.filter(
		({ source }) =>
			image.sources.includes(source) && (source !== 'DEBIAN_BUILDER_IMAGE' || pkg === 'libatomic1'),
	);
	const removes = (platforms) => platforms?.some((platform) => has(platform.removed, key)) ?? false;
	const ready = sources.find((result) => result.status === 'ready' && removes(result.platforms));
	if (ready) {
		const branch = branchOf(ready, results);
		return { status: 'pr-open', link: prs.find((pr) => pr.branch === branch)?.url ?? null };
	}
	// An open upgrades PR comes before a digest that waits: it moves the fix first.
	const osImage = image.base ?? image.runtime;
	const upgrade = upgrades?.find((state) => state.source === osImage);
	if (upgrade?.pr.includes(key)) {
		return {
			status: 'pr-open',
			link: prs.find((pr) => pr.branch === upgradesBranchOf(osImage))?.url ?? null,
		};
	}
	for (const result of sources) {
		if (!removes(result.platforms)) continue;
		if (
			isUpstreamGateStatus(result.status) ||
			['unverified', 'no-publish-time'].includes(result.status)
		) {
			const status = result.status === 'unverified' ? 'publisher-check-failed' : result.status;
			return { status };
		}
	}
	for (const result of sources) {
		if (result.status === 'version-update' && removes(result.versionUpdate.platforms))
			return { status: 'version-update', link: runUrl };
	}
	if (upgrade?.gate.includes(key)) return { status: 'in-package-gate' };
	const chain = image.base ? chains[image.runtime] : undefined;
	if (chain?.removed.has(key)) return { status: 'pr-open', link: chain.link };
	const upstream = sources.some((result) =>
		result.platforms.some((platform) => has(platform.remaining, key)),
	);
	if (upgrade?.listed.includes(pkg)) return { status: 'needs-rebuild' };
	// Without the plan of the upgrades, any package of the Debian base can get a fix.
	if (!upgrade && upgradesAtBuild(image.base, pkg)) return { status: 'needs-rebuild' };
	return { status: upstream ? 'no-upstream-fix' : 'needs-rebuild' };
}

/**
 * For each base pin that lags its OS pin (see baseLag), the first open chain PR
 * that pins another image of that base, and the findings that this image
 * removes: the base pinned on master has them, and the image of the chain PR
 * does not, on the same platform. The scan of the two bases also covers the
 * packages that the base installs or upgrades. A base pin without such a
 * chain PR, or without a commit in a tag, gets no entry.
 * `scanImage(ref, platform, distro)` returns the findings of an image.
 */
export async function chainFixes(hcl, prs, { bakeFileAt: bakeAt, scanImage }) {
	const chains = {};
	const open = prs.filter((pr) => CHAIN_BRANCHES.includes(pr.branch));
	for (const spec of BASE_PINS) {
		if (open.length === 0) break;
		const { lags, built } = await baseLag(hcl, spec, bakeAt);
		if (!lags || !built) continue;
		const pinned = readPin(hcl, spec.pin).ref;
		let chain = null;
		for (const pr of open) {
			const ref = readPin(await bakeAt(pr.branch), spec.pin).ref;
			const commit = ref === pinned ? null : commitOf(ref);
			if (!commit) continue;
			chain = { link: pr.url, ref, hcl: await bakeAt(commit) };
			break;
		}
		if (!chain) continue;
		const removed = new Set();
		for (const platform of PLATFORMS) {
			const now = new Set(
				scanImage(chain.ref, platform, baseDistro(chain.hcl, spec.source)).map(keyOf),
			);
			for (const finding of scanImage(pinned, platform, baseDistro(built, spec.source))) {
				if (!now.has(keyOf(finding))) removed.add(keyOf(finding));
			}
		}
		chains[spec.pin] = { link: chain.link, removed };
	}
	return chains;
}

/**
 * The report of one image. `scans` holds { platform, release, nightly } entries,
 * where `nightly` is null when the nightly image does not exist.
 */
export function buildReport({ line, version, image, ref, nightlyRef, scans, ...context }) {
	const findings = new Map();
	for (const { platform, release } of scans) {
		for (const finding of release.findings) {
			const entry = findings.get(keyOf(finding)) ?? { ...finding, platforms: [] };
			entry.platforms.push(platform);
			findings.set(keyOf(finding), entry);
		}
	}
	const nightlyKeys = scans.every(({ nightly }) => nightly)
		? new Set(scans.flatMap(({ nightly }) => nightly.findings.map(keyOf)))
		: null;
	const list = [...findings.values()]
		.sort(
			(a, b) =>
				SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) ||
				a.id.localeCompare(b.id) ||
				a.pkg.localeCompare(b.pkg),
		)
		.map((finding) => ({
			...finding,
			...statusOf(keyOf(finding), image, { ...context, nightlyKeys }),
		}));
	return { line, version, image: ref, nightly: nightlyRef, findings: list };
}

/** The Markdown summary of the reports. */
export function renderSummary(reports) {
	const count = (report, severity) =>
		report.findings.filter((finding) => finding.severity === severity).length;
	const lines = [
		'## Trivy report of the released images',
		'',
		'| Line | Image | Critical | High | Medium | Low | Unknown | Status of the findings |',
		'| --- | --- | --- | --- | --- | --- | --- | --- |',
	];
	for (const report of reports) {
		const statuses = new Map();
		for (const finding of report.findings.filter((f) => f.status)) {
			statuses.set(finding.status, (statuses.get(finding.status) ?? 0) + 1);
		}
		const status = [...statuses].map(([name, n]) => `${name}: ${n}`).join(', ') || '-';
		lines.push(
			`| ${report.line} | \`${report.image.split('@')[0]}\` | ${count(report, 'CRITICAL')} | ${count(report, 'HIGH')} | ${count(report, 'MEDIUM')} | ${count(report, 'LOW')} | ${count(report, 'UNKNOWN')} | ${status} |`,
		);
	}
	return `${lines.join('\n')}\n`;
}

/** Reads `git ls-remote --tags` output into a map of tag name to commit. */
export function parseTags(output) {
	const tags = new Map();
	const peeled = new Map();
	for (const row of output.split('\n')) {
		const [sha, ref] = row.split('\t');
		if (!ref?.startsWith('refs/tags/')) continue;
		const name = ref.slice('refs/tags/'.length);
		// An annotated tag also lists the commit that it points to as `<name>^{}`.
		if (name.endsWith('^{}')) peeled.set(name.slice(0, -3), sha);
		else tags.set(name, sha);
	}
	for (const [name, sha] of peeled) tags.set(name, sha);
	return tags;
}

/** Verify the image label for the newest version on the track's commit. */
export function resolveVersion(line, tags, { label = imageVersion } = {}) {
	const commit = tags.get(line.track);
	if (!commit) throw new Error(`the ${line.track} tag does not exist`);
	const versions = [];
	for (const [name, sha] of tags) {
		if (sha !== commit) continue;
		const match = VERSION_TAG.exec(name);
		if (match) versions.push(match.slice(1).map(Number));
	}
	if (versions.length === 0) throw new Error(`no version tag matches the ${line.line} line`);
	const [latest] = versions.sort((a, b) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2]);
	const version = latest.join('.');
	if (label(`n8nio/n8n:${version}`) === version) return version;
	throw new Error(`no image of ${version} has the matching version label`);
}

/** The version label of an image, or null when the tag does not exist. */
function imageVersion(ref) {
	let out;
	try {
		out = execFileSync(
			'docker',
			['buildx', 'imagetools', 'inspect', ref, '--format', '{{json .}}'],
			{
				encoding: 'utf8',
				stdio: ['ignore', 'pipe', 'pipe'],
			},
		);
	} catch (error) {
		if (/: not found\b/.test(String(error.stderr ?? ''))) return null;
		throw error;
	}
	const { image } = JSON.parse(out);
	// A multi-platform image maps each platform to its config.
	const config = image.config ?? Object.values(image).find((entry) => entry?.config)?.config;
	return config?.Labels?.['org.opencontainers.image.version'] ?? null;
}

const distros = new Map();

/**
 * The OS of the runtime image of a variant at a release tag or a branch, as a
 * Trivy distro (see distroOf). An `n8nio/base` runtime has the OS of its source
 * pin at the commit that built it. That pin can be newer at `gitRef`: a base
 * update takes two PRs.
 */
export async function runtimeDistro(image, gitRef, { bakeFileAt: bakeAt = bakeFileAt } = {}) {
	const runtime = readPin(await bakeAt(gitRef), image.runtime).ref;
	if (!image.base) return distroOf(runtime);
	const commit = commitOf(runtime);
	return commit ? baseDistro(await bakeAt(commit), image.base) : null;
}

async function cachedRuntimeDistro(image, gitRef) {
	const key = `${image.runtime} ${gitRef}`;
	if (!distros.has(key)) distros.set(key, await runtimeDistro(image, gitRef));
	return distros.get(key);
}

async function main() {
	const { values } = parseArgs({
		options: {
			candidates: { type: 'string' },
			out: { type: 'string' },
			upgrades: { type: 'string', multiple: true, default: [] },
		},
	});
	if (!values.candidates || !values.out) throw new Error('--candidates and --out are required');

	const results = JSON.parse(readFileSync(values.candidates, 'utf8'));
	const prs = await collectPullRequests();
	// The rebuild job can fail before it writes a plan. Then the report has no states of that plan.
	const upgrades = values.upgrades
		.filter((file) => existsSync(file))
		.flatMap((file) => JSON.parse(readFileSync(file, 'utf8')));
	const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
	const runUrl = `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`;
	const trivy = execFileSync('trivy', ['--version', '--format', 'json'], { encoding: 'utf8' });
	const scannedAt = new Date().toISOString();
	const tags = parseTags(
		execFileSync('git', ['ls-remote', '--tags', 'origin'], { encoding: 'utf8' }),
	);

	mkdirSync(values.out, { recursive: true });
	const workDir = mkdtempSync(path.join(tmpdir(), 'base-image-report-'));
	const reports = [];
	const skipped = [];
	try {
		const chains = await chainFixes(readFileSync(BAKE_FILE, 'utf8'), prs, {
			bakeFileAt,
			scanImage: (ref, platform, distro) => scan(ref, platform, workDir, distro).findings,
		});
		for (const line of LINES) {
			// A line without a release version must not stop the report of the other lines.
			let version;
			try {
				version = resolveVersion(line, tags);
			} catch (error) {
				console.log(`::warning::Skipped the ${line.line} line: ${error.message}`);
				skipped.push(`${line.line}: ${error.message}`);
				continue;
			}
			for (const image of IMAGES) {
				// The nightly image builds from master.
				const releaseDistro = await cachedRuntimeDistro(image, `n8n@${version}`);
				const nightlyDistro = await cachedRuntimeDistro(image, 'master');
				const digest = resolveDigest(`${image.repository}:${version}${image.suffix}`);
				if (!digest) {
					console.log(`${line.line}: ${image.repository}:${version}${image.suffix} does not exist`);
					continue;
				}
				const nightlyDigest = resolveDigest(`${image.repository}:${line.nightly}${image.suffix}`);
				const scans = PLATFORMS.map((platform) => ({
					platform,
					release: scan(`${image.repository}@${digest}`, platform, workDir, releaseDistro),
					nightly: nightlyDigest
						? scan(`${image.repository}@${nightlyDigest}`, platform, workDir, nightlyDistro)
						: null,
				}));
				const report = buildReport({
					line: line.line,
					version,
					image,
					ref: `${image.repository}:${version}${image.suffix}@${digest}`,
					nightlyRef: nightlyDigest
						? `${image.repository}:${line.nightly}${image.suffix}@${nightlyDigest}`
						: null,
					scans,
					results,
					prs,
					runUrl,
					chains,
					upgrades,
				});
				reports.push(report);
				writeFileSync(
					path.join(values.out, `${line.line}-${image.name}.json`),
					`${JSON.stringify({ ...report, scannedAt, trivy: JSON.parse(trivy).Version }, null, 2)}\n`,
				);
				console.log(`${line.line}: ${report.image} has ${report.findings.length} findings`);
			}
		}
	} finally {
		rmSync(workDir, { recursive: true, force: true });
	}

	if (process.env.GITHUB_STEP_SUMMARY) {
		const notes = skipped.map((reason) => `- Skipped ${reason}`).join('\n');
		appendFileSync(
			process.env.GITHUB_STEP_SUMMARY,
			`${renderSummary(reports)}${notes ? `\n${notes}\n` : ''}`,
		);
	}
	// The reports of the other lines are written, so the upload step can still run.
	if (skipped.length > 0) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
