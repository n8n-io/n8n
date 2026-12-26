#!/usr/bin/env node
/**
 * Finds the base image digests that remove fixable OS findings from the
 * release images.
 *
 * Each upstream source is a pin in docker/docker-bake.hcl. The script resolves
 * the newest digest of the pinned tag, then scans the pinned and the newest
 * digest with Trivy on each platform. The newest digest is a candidate when it
 * removes at least one finding. A candidate is ready when its publisher is
 * verified and it passed the upstream gate (see applyGate): it is at least
 * UPSTREAM_GATE_HOURS hours old (72 by default). When no digest of
 * the tag removes a finding, the moving tag of the line shows whether a newer
 * patch does (see classifyNoFix), and a person updates the version.
 *
 * A newer Node version of the pinned major (see findNodePatch) updates all
 * Node pins and NODE_VERSION in one PR, so the Alpine and the Debian images
 * stay aligned. A newer minor comes first, then a newer patch.
 *
 * A publisher can push a new digest of a tag more often than once a day, or
 * push a digest that fails the publisher check. When the newest digest is not
 * ready, the newest digest of the same tag that an earlier run saw and that
 * passed the publisher check and the gate takes its place (see pickFallback).
 * --earlier is the directory of the candidates files of the earlier runs.
 *
 * Usage: node base-image-candidates.mjs [--out <file>] [--earlier <dir>] [--skip-gate]
 * Reads the hours of the upstream gate from UPSTREAM_GATE_HOURS (see
 * gateHoursFromEnv). Needs docker buildx, trivy and cosign. Writes JSON to --out, a summary to
 * $GITHUB_STEP_SUMMARY and ready=<count> to $GITHUB_OUTPUT.
 */

import { execFileSync } from 'node:child_process';
import {
	appendFileSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

import { readNodeVersion } from '../resolve-node-version.mjs';
import { DEBIAN_CODENAMES, verifyPublisher } from './base-image-publisher.mjs';

const BAKE_FILE = 'docker/docker-bake.hcl';

/**
 * The upstream images of the release images. runners-distroless also copies
 * libatomic from DEBIAN_BUILDER_IMAGE and libraries from DEBIAN_PYTHON_IMAGE.
 */
export const SOURCES = [
	'ALPINE_IMAGE',
	'DEBIAN_IMAGE',
	'DEBIAN_BUILDER_IMAGE',
	'DISTROLESS_BASE_IMAGE',
	'PYTHON_IMAGE',
	'DEBIAN_PYTHON_IMAGE',
];

export const PLATFORMS = ['linux/amd64', 'linux/arm64'];

const PINNED_REF = /^(?<repository>[^\s@]+):(?<tag>[^\s:@/]+)@(?<digest>sha256:[0-9a-f]{64})$/;

/** Reads a pin from the default of its bake variable. */
export function readPin(hcl, name) {
	const match = hcl.match(new RegExp(`^variable "${name}" \\{\\s*default = "([^"]+)"`, 'm'));
	if (!match) throw new Error(`${BAKE_FILE} has no plain string default for ${name}`);
	const ref = PINNED_REF.exec(match[1]);
	if (!ref) throw new Error(`${name} is not pinned as <repository>:<tag>@sha256:<digest>`);
	return { name, ref: match[1], ...ref.groups };
}

/** The default of a plain string variable of the bake file, or '' when it has none. */
export function readVariable(hcl, name) {
	return (
		new RegExp(`^variable "${name}" \\{\\s*default = "([^"]*)"\\s*\\}`, 'm').exec(hcl)?.[1] ?? ''
	);
}

/** Sets the default of a plain string variable of the bake file, which must be there once. */
export function setVariable(hcl, name, value) {
	const line = new RegExp(`^(variable "${name}" \\{\\s*default = ")[^"]*("\\s*\\})`, 'gm');
	const count = [...hcl.matchAll(line)].length;
	if (count !== 1) throw new Error(`${BAKE_FILE} has ${count} plain string defaults for ${name}`);
	return hcl.replace(line, (_, start, end) => `${start}${value}${end}`);
}

/**
 * A snapshot.debian.org timestamp (20261224T000000Z), rounded down to the hour,
 * so that one hour of runs gives the same snapshot.
 */
export function toSnapshot(ms) {
	const iso = new Date(Math.floor(ms / 3_600_000) * 3_600_000).toISOString();
	return iso.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

/** The time of a snapshot.debian.org timestamp, or NaN when it is not one. */
export function snapshotTime(snapshot) {
	const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(snapshot);
	return m ? Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`) : Number.NaN;
}

/**
 * Sets DEBIAN_SNAPSHOT to the build time of a new DEBIAN_IMAGE when the
 * snapshot is older. An older snapshot can have dependencies that are older
 * than the packages in the image. The snapshot never moves back.
 *
 * A move also clears DEBIAN_UPGRADES. The image is newer than the old
 * snapshot, so it has each listed version or a newer one, and a listed
 * version can be a downgrade or missing in the new snapshot. The next
 * upgrades run makes a new list.
 */
export function moveSnapshot(hcl, created) {
	const current = readVariable(hcl, 'DEBIAN_SNAPSHOT');
	// Round up, so that the snapshot is never before the build of the image.
	const next = toSnapshot(Math.ceil(Date.parse(created) / 3_600_000) * 3_600_000);
	if (snapshotTime(current) >= snapshotTime(next)) return hcl;
	return setVariable(setVariable(hcl, 'DEBIAN_SNAPSHOT', next), 'DEBIAN_UPGRADES', '');
}

/**
 * The severities that Trivy gives, the most severe first. The scans keep every
 * fixable finding: each scanner takes the severity from another source, so a
 * finding that Trivy rates Low can be High in another scanner.
 */
export const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'];

/** Reduces a Trivy JSON report to the fixable findings and the installed package names. */
export function summarizeReport(report) {
	const findings = new Map();
	const packages = new Set();
	for (const result of report.Results ?? []) {
		for (const pkg of result.Packages ?? []) packages.add(pkg.Name);
		for (const vuln of result.Vulnerabilities ?? []) {
			const finding = {
				id: vuln.VulnerabilityID,
				pkg: vuln.PkgName,
				severity: vuln.Severity,
				installed: vuln.InstalledVersion,
				fixed: vuln.FixedVersion,
			};
			findings.set(`${finding.id} ${finding.pkg}`, finding);
		}
	}
	return { findings: [...findings.values()], packages: [...packages].sort() };
}

const keyOf = (finding) => `${finding.id} ${finding.pkg}`;

/** What the newest digest changes on one platform, compared with the pinned digest. */
export function compareScans(pinned, newest) {
	const pinnedKeys = new Set(pinned.findings.map(keyOf));
	const newestKeys = new Set(newest.findings.map(keyOf));
	const pinnedPackages = new Set(pinned.packages);
	return {
		removed: pinned.findings.filter((finding) => !newestKeys.has(keyOf(finding))),
		added: newest.findings.filter((finding) => !pinnedKeys.has(keyOf(finding))),
		addedPackages: newest.packages.filter((name) => !pinnedPackages.has(name)),
		remaining: newest.findings,
	};
}

/**
 * The result for one source. `scans` holds { platform, pinned, newest } entries.
 * When the tag has no newer digest, `newest` is the scan of the pinned digest.
 */
export function evaluateSource(pin, newestDigest, scans) {
	const result = {
		source: pin.name,
		pinned: pin.ref,
		newest: `${pin.repository}:${pin.tag}@${newestDigest}`,
	};
	const platforms = scans.map(({ platform, pinned, newest }) => ({
		platform,
		...compareScans(pinned, newest),
	}));
	if (platforms.some((platform) => platform.removed.length > 0))
		return { ...result, status: 'candidate', platforms };
	const remains = scans.some(({ newest }) => newest.findings.length > 0);
	return { ...result, status: remains ? 'no-fix' : 'current', platforms };
}

/** The moving tag of a pinned tag's line: the same tag without the patch number. */
export function movingTagOf(tag) {
	const match = /^(\d+\.\d+)\.\d+(-.+)?$/.exec(tag);
	return match ? `${match[1]}${match[2] ?? ''}` : null;
}

/**
 * The pins of the Node version. A Node patch changes them together with
 * NODE_VERSION, so the Alpine and the Debian images run the same Node. The
 * builder images compile the native addons and give the runners their Node.
 */
export const NODE_PINS = ['BUILDER_IMAGE', 'DEBIAN_BUILDER_IMAGE'];

export const NODE_RELEASES_URL = 'https://nodejs.org/dist/index.json';

const VERSION = /^\d+\.\d+\.\d+$/;

/** Compares two x.y.z versions: negative when `a` is older than `b`. */
export function compareVersions(a, b) {
	const [x, y] = [a, b].map((version) => version.split('.').map(Number));
	return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

/** The kind of a Node update: `minor` when the minor changes, else `patch`. */
export const updateKindOf = (from, to) =>
	from.split('.')[1] === to.split('.')[1] ? 'patch' : 'minor';

/**
 * The Node versions of the same major that are newer than `current`, newest
 * first, so the newest patch of a newer minor comes before a newer patch of
 * the current minor. `releases` is the release list of nodejs.org.
 */
export function newerVersions(releases, current) {
	const [major] = current.split('.');
	return releases
		.map((release) => ({
			version: String(release.version).replace(/^v/, ''),
			security: release.security === true,
		}))
		.filter(
			({ version }) =>
				VERSION.test(version) &&
				version.split('.')[0] === major &&
				compareVersions(version, current) > 0,
		)
		.sort((a, b) => compareVersions(b.version, a.version));
}

/** The tag of a Node pin for another version: 26.13.0-alpine3.24 -> 26.13.1-alpine3.24. */
export function retag(tag, from, to) {
	return tag.startsWith(`${from}-`) ? `${to}${tag.slice(from.length)}` : null;
}

/**
 * The newest Node version of the pinned major that every Node pin publishes:
 * the newest patch of a newer minor (26.13.1 -> 26.14.2), or else a newer patch
 * of the pinned minor (26.13.1 -> 26.13.2). A new major stays a manual change.
 * `resolve(repository, tag)` returns the digest of a tag, or null. Returns null
 * when nodejs.org has no newer version. Otherwise `pins` holds the new tag and
 * digest of each pin (empty when no newer version is complete), `kind` is
 * `minor` or `patch`, and `waiting` holds the newest version and the tags that
 * it waits for. `security` tells whether nodejs.org marks a release up to `to`
 * (or up to the waiting version) as a security release.
 */
export function findNodePatch(hcl, releases, resolve) {
	const from = readNodeVersion(hcl);
	const pins = NODE_PINS.map((name) => readPin(hcl, name));
	const misaligned = pins.filter((pin) => !retag(pin.tag, from, from)).map((pin) => pin.name);
	if (misaligned.length > 0) return { from, to: null, pins: [], waiting: null, misaligned };

	const versions = newerVersions(releases, from);
	if (versions.length === 0) return null;
	let waiting = null;
	for (const { version } of versions) {
		const found = pins.map((pin) => {
			const tag = retag(pin.tag, from, version);
			return { pin, tag, digest: resolve(pin.repository, tag) };
		});
		const missing = found.filter((entry) => !entry.digest);
		if (missing.length === 0) {
			const security = versions.some(
				(release) => release.security && compareVersions(release.version, version) <= 0,
			);
			const kind = updateKindOf(from, version);
			return { from, to: version, kind, security, pins: found, waiting };
		}
		waiting ??= {
			version,
			tags: missing.map((entry) => `${entry.pin.repository}:${entry.tag}`),
			security: versions.some(
				(release) => release.security && compareVersions(release.version, version) <= 0,
			),
		};
	}
	return { from, to: null, pins: [], waiting };
}

/**
 * Holds the Node patch back until every Node pin is ready: one PR changes them
 * all. A ready pin takes the status of the first pin that is not ready.
 */
export function holdNodePatch(results) {
	const members = results.filter((result) => result.nodePatch);
	const blockers = members.filter((result) => result.status !== 'ready');
	if (blockers.length === 0) return results;
	return results.map((result) =>
		result.nodePatch && result.status === 'ready'
			? { ...result, status: blockers[0].status, heldBy: blockers.map((blocker) => blocker.source) }
			: result,
	);
}

/** The Node release list of nodejs.org, or the error of the request. */
async function nodeReleases() {
	try {
		const response = await fetch(NODE_RELEASES_URL, { signal: AbortSignal.timeout(30_000) });
		if (!response.ok) throw new Error(`${NODE_RELEASES_URL} returned ${response.status}`);
		return { releases: await response.json() };
	} catch (error) {
		console.log(`No Node patch check: ${error.message}`);
		return { error: error.message };
	}
}

/**
 * The result that tells the alerts that a newer Node version waits, because a
 * Node pin does not publish its tag. It has no platforms, so the PRs and the
 * report skip it.
 */
export function nodeWaiting(hcl, waiting) {
	return {
		source: 'NODE_VERSION',
		status: 'node-waiting',
		pinned: readNodeVersion(hcl),
		newest: waiting.version,
		platforms: [],
		waiting,
	};
}

/**
 * The result that tells the alerts that the run could not check for a Node
 * patch: nodejs.org or a registry failed. It has no platforms, so the PRs and
 * the report skip it.
 */
export function nodeCheckFailed(hcl, error) {
	const version = readNodeVersion(hcl);
	return {
		source: 'NODE_VERSION',
		status: 'node-check-failed',
		pinned: version,
		newest: version,
		platforms: [],
		error,
	};
}

/**
 * Classifies a source whose newest digest leaves fixable findings. When the
 * moving tag points to a newer patch that removes a finding, a person must
 * update the version. Otherwise the upstream has no fix yet.
 */
export function classifyNoFix(result, moving) {
	if (!moving?.platforms.some((platform) => platform.removed.length > 0))
		return { ...result, status: 'no-upstream-fix' };
	return { ...result, status: 'version-update', versionUpdate: moving };
}

/** The hours of the upstream gate when the workflow does not set UPSTREAM_GATE_HOURS. */
export const DEFAULT_UPSTREAM_GATE_HOURS = 72;

/**
 * The hours of a gate from the environment variable `name`, or `fallback`
 * when the variable is not set. The workflow sets the value, so a change goes
 * through a reviewed PR. A value that is not a whole number of hours (0 or
 * more) stops the run. 0 turns the gate off.
 */
export function gateHoursFromEnv(name, fallback, env = process.env) {
	const value = env[name];
	if (value === undefined || value === '') return fallback;
	const hours = /^\d+$/.test(value) ? Number(value) : Number.NaN;
	if (!Number.isSafeInteger(hours)) {
		throw new Error(`${name} must be a whole number of hours, 0 or more. It is "${value}".`);
	}
	return hours;
}

export const gateMs = (hours) => hours * 60 * 60 * 1000;

/** The status of a digest in the upstream gate. The name tells the hours: `in-72h-gate`. */
export const upstreamGateStatus = (hours) => `in-${hours}h-gate`;

/** Whether a status is the upstream gate status, for any number of hours. */
export const isUpstreamGateStatus = (status) => /^in-\d+h-gate$/.test(status ?? '');

/**
 * Why a person must review a ready digest or rebuilt image before the merge.
 * CI builds and tests the images, but it does not check these facts. Empty
 * when the digest can auto-merge. `gateHours` are the hours of the gate that
 * the digest or image passed or skipped.
 */
export function reviewReasons({
	platforms = [],
	gateSkipped = false,
	gateHours = DEFAULT_UPSTREAM_GATE_HOURS,
}) {
	const reasons = [];
	if (platforms.some((platform) => (platform.addedPackages ?? []).length > 0))
		reasons.push('a pin adds packages to the image');
	if (gateSkipped) reasons.push(`a manual run skipped the ${gateHours}-hour gate`);
	return reasons;
}

/**
 * Applies the publisher check, the upstream gate and the package-set rule to a
 * candidate. A digest is ready when its publisher is verified and it is at
 * least `gateHours` old. A manual run skips the gate. A gate of 0 hours is off,
 * so a digest without a publish time also passes it. A digest with a reason in
 * reviewReasons is ready without auto-merge, so that a person reviews it.
 * `group` names its PR: `daily`, `review`, or `node` for a Node patch. A PR can
 * auto-merge when none of its pins has a reason: each pin passed the upstream
 * gate (with a publish time from Rekor or Docker Hub) and adds no package. The
 * result keeps `gateHours` for the texts of the PRs and the alerts.
 */
export function applyGate(
	candidate,
	publisher,
	{ now, skipGate, gateHours = DEFAULT_UPSTREAM_GATE_HOURS },
) {
	const checked = { ...candidate, publisher, gateHours };
	if (!publisher.verified) return { ...checked, status: 'unverified' };
	const gated =
		gateHours > 0 &&
		(!publisher.publishedAt || now - Date.parse(publisher.publishedAt) < gateMs(gateHours));
	if (gated && !skipGate) {
		const status = publisher.publishedAt ? upstreamGateStatus(gateHours) : 'no-publish-time';
		return { ...checked, status };
	}
	const autoMerge =
		reviewReasons({ platforms: candidate.platforms, gateSkipped: gated, gateHours }).length === 0;
	const group = candidate.nodePatch ? 'node' : autoMerge ? 'daily' : 'review';
	return { ...checked, status: 'ready', autoMerge, group, gateSkipped: gated };
}

/**
 * The results of the earlier runs, from their candidates files in
 * `<dir>/<artifact id>/base-image-candidates.json`. A file that is missing or
 * not valid gives no results.
 */
export function readEarlierResults(dir) {
	if (!dir || !existsSync(dir)) return [];
	return readdirSync(dir).flatMap((entry) => {
		try {
			const results = JSON.parse(
				readFileSync(path.join(dir, entry, 'base-image-candidates.json'), 'utf8'),
			);
			return Array.isArray(results) ? results : [];
		} catch {
			return [];
		}
	});
}

/** The digests that the earlier runs saw, keyed by `<repository>:<tag>`. */
export function seenDigests(earlierResults) {
	const seen = new Map();
	for (const result of earlierResults) {
		for (const ref of [result?.newest, result?.notPinned?.newest]) {
			const match = typeof ref === 'string' ? PINNED_REF.exec(ref) : null;
			if (!match) continue;
			const key = `${match.groups.repository}:${match.groups.tag}`;
			if (!seen.has(key)) seen.set(key, new Set());
			seen.get(key).add(match.groups.digest);
		}
	}
	return seen;
}

/**
 * Of the earlier digests of a tag, `{ digest, publisher }` each, the newest
 * that passed the publisher check and the upstream gate of `gateHours`, or null.
 */
export function pickFallback(checked, now, gateHours = DEFAULT_UPSTREAM_GATE_HOURS) {
	const passed = checked.filter(
		({ publisher }) =>
			publisher.verified &&
			publisher.publishedAt &&
			now - Date.parse(publisher.publishedAt) >= gateMs(gateHours),
	);
	passed.sort((a, b) => Date.parse(b.publisher.publishedAt) - Date.parse(a.publisher.publishedAt));
	return passed[0] ?? null;
}

/**
 * The newest digest of a tag gets a fallback when it is in the upstream gate,
 * fails the publisher check, or has no publish time.
 */
export const isFallbackStatus = (status) =>
	isUpstreamGateStatus(status) || status === 'unverified' || status === 'no-publish-time';

/** The result of an earlier digest, with the newest digest that the run did not pin. */
export function withNotPinned(result, newest) {
	return {
		...result,
		notPinned: {
			newest: newest.newest,
			status: newest.status,
			gateHours: newest.gateHours,
			publishedAt: newest.publisher?.publishedAt ?? null,
			error: newest.publisher?.error ?? null,
		},
	};
}

/**
 * The hours of the upstream gate that a result passed or skipped. A result
 * from before the `gateHours` field had the 72-hour gate.
 */
export const gateHoursOf = (result) => result?.gateHours ?? DEFAULT_UPSTREAM_GATE_HOURS;

/** Why the run did not pin the newest digest, for the PR body and the job summary. */
export function notPinnedReason(notPinned) {
	if (isUpstreamGateStatus(notPinned.status))
		return `is less than ${gateHoursOf(notPinned)} hours old (published ${notPinned.publishedAt})`;
	if (notPinned.status === 'unverified')
		return `failed the publisher check${notPinned.error ? ` (${notPinned.error})` : ''}`;
	return 'has no publish time';
}

/**
 * The digest of a tag, or null when the registry does not have the tag. Any
 * other error stops the Node patch check, so a registry error never looks
 * like a missing patch.
 */
function findDigest(repository, tag) {
	try {
		return resolveDigest(repository, tag);
	} catch (error) {
		if (/: not found\b/.test(String(error.stderr ?? ''))) return null;
		throw error;
	}
}

/** The build time of an image (`created` of its config), from the first platform that has one. */
export function imageCreated(ref) {
	const out = execFileSync(
		'docker',
		['buildx', 'imagetools', 'inspect', ref, '--format', '{{json .Image}}'],
		{
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'pipe'],
		},
	);
	const image = JSON.parse(out);
	const images = image?.config ? [image] : Object.values(image ?? {});
	const created = images.map((entry) => entry?.created).find(Boolean);
	if (!created) throw new Error(`No build time for ${ref}`);
	return created;
}

function resolveDigest(repository, tag) {
	const out = execFileSync(
		'docker',
		['buildx', 'imagetools', 'inspect', `${repository}:${tag}`, '--format', '{{json .Manifest}}'],
		{ encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
	);
	const digest = JSON.parse(out).digest;
	if (!/^sha256:[0-9a-f]{64}$/.test(digest ?? '')) {
		throw new Error(`No digest for ${repository}:${tag}`);
	}
	return digest;
}

/**
 * The Trivy `--distro` from an image name, or null. Use the Alpine release
 * line (3.24 for 3.24.3) or the Debian version (13 for trixie).
 */
export function distroOf(ref) {
	const name = ref.split('@')[0];
	const alpine = /(?:^alpine:|-alpine)(\d+\.\d+)(?:\.\d+)?$/.exec(name)?.[1];
	if (alpine) return `alpine/${alpine}`;
	const codename = Object.keys(DEBIAN_CODENAMES).find((code) =>
		new RegExp(`(?:^debian:|-)${code}(?:-|$)`).test(name),
	);
	const debian = /-debian(\d+)(?!\d)/.exec(name)?.[1] ?? DEBIAN_CODENAMES[codename];
	return debian ? `debian/${debian}` : null;
}

/**
 * Why a Trivy report did not read the OS packages, or null. Trivy gives no
 * error for an OS that it does not detect: it reads no package and reports no
 * finding, the same as for a clean image.
 */
const osFamily = (report) => {
	const family = report.Metadata?.OS?.Family;
	return family && family !== 'none' ? family : null;
};

export function scanProblem(report) {
	const family = osFamily(report);
	if (!family) return 'Trivy detected no OS';
	const packages = (report.Results ?? []).reduce((sum, r) => sum + (r.Packages?.length ?? 0), 0);
	if (packages === 0) return `Trivy read no ${family} package`;
	return null;
}

function trivy(ref, platform, output, extra = []) {
	execFileSync(
		'trivy',
		[
			'image',
			'--quiet',
			'--image-src',
			'remote',
			'--platform',
			platform,
			'--scanners',
			'vuln',
			'--pkg-types',
			'os',
			'--ignore-unfixed',
			'--list-all-pkgs',
			...extra,
			'--format',
			'json',
			'--output',
			output,
			ref,
		],
		{ stdio: ['ignore', 'inherit', 'inherit'] },
	);
	return JSON.parse(readFileSync(output, 'utf8'));
}

/**
 * Scans an image for fixable OS findings on one platform. `distro` is the OS
 * of the image (see distroOf), when the caller knows it. When Trivy detects no
 * OS, the scan runs again with that distro. A scan that still reads no OS
 * package stops with an error, so that the run alerts instead of counting 0
 * findings. The version must come from the image: the advisories of another
 * version give wrong findings without an error.
 */
export function scan(ref, platform, workDir, distro = null) {
	const output = path.join(workDir, 'trivy.json');
	let report = trivy(ref, platform, output);
	if (!osFamily(report) && distro) {
		console.log(`Trivy detected no OS in ${ref} (${platform}). Scan again as ${distro}.`);
		report = trivy(ref, platform, output, ['--distro', distro]);
	}
	const problem = scanProblem(report);
	if (problem) throw new Error(`${problem} in ${ref} (${platform})`);
	return summarizeReport(report);
}

const count = (findings) => {
	const by = (severity) => findings.filter((finding) => finding.severity === severity).length;
	return `${by('CRITICAL')} C / ${by('HIGH')} H / ${by('MEDIUM')} M / ${by('LOW')} L / ${by('UNKNOWN')} U`;
};

/** The Node patch lines of the job summary. `nodePatch` is the result of findNodePatch. */
export function renderNodePatch(results, nodePatch) {
	if (!nodePatch) return [];
	if (nodePatch.misaligned) {
		return [
			`- The Node pins do not all use \`NODE_VERSION\` \`${nodePatch.from}\`: ${nodePatch.misaligned.map((name) => `\`${name}\``).join(', ')}. A person aligns them.`,
		];
	}
	const lines = [];
	if (nodePatch.to) {
		const members = results.filter((result) => result.nodePatch);
		const status = members.every((result) => result.status === 'ready')
			? 'ready'
			: members.map((result) => `\`${result.source}\` ${result.status}`).join(', ');
		lines.push(
			`- Node \`${nodePatch.from}\` → \`${nodePatch.to}\` (${nodePatch.kind} update${nodePatch.security ? ', security release' : ''}): ${status}.`,
		);
	}
	if (nodePatch.waiting) {
		lines.push(
			`- Node \`${nodePatch.waiting.version}\` waits for: ${nodePatch.waiting.tags.map((tag) => `\`${tag}\``).join(', ')}.`,
		);
	}
	return lines;
}

/** A Markdown table of the results for the job summary. */
export function renderSummary(results, nodePatch = null) {
	const lines = [
		'## Base image candidates',
		'',
		'| Source | Status | Published | Auto-merge | Platform | Removed | Added | Left | New packages |',
		'| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
	];
	const errors = [];
	const notes = [];
	const fallbacks = [];
	for (const result of results) {
		if (result.versionUpdate) {
			// The same finding on each platform counts once.
			const removed = [
				...new Map(
					result.versionUpdate.platforms
						.flatMap((platform) => platform.removed)
						.map((finding) => [keyOf(finding), finding]),
				).values(),
			];
			notes.push(
				`- \`${result.source}\`: version update needed. \`${result.versionUpdate.ref}\` removes ${count(removed)}.`,
			);
		}
		if (result.notPinned) {
			fallbacks.push(
				`- \`${result.source}\`: the newest digest \`${result.notPinned.newest}\` ${notPinnedReason(result.notPinned)}. The run takes the newest earlier digest that passed the publisher check and the ${gateHoursOf(result)}-hour gate.`,
			);
		}
		const published = result.publisher?.publishedAt ?? '-';
		const autoMerge = result.autoMerge === undefined ? '-' : result.autoMerge ? 'yes' : 'no';
		const head = `| \`${result.source}\` | ${result.status} | ${published} | ${autoMerge}`;
		if (result.publisher?.error) errors.push(`- \`${result.source}\`: ${result.publisher.error}`);
		if (result.platforms.length === 0) {
			lines.push(`${head} | - | - | - | - | - |`);
			continue;
		}
		for (const platform of result.platforms) {
			lines.push(
				`${head} | ${platform.platform} | ${count(platform.removed)} | ${count(platform.added)} | ${count(platform.remaining)} | ${platform.addedPackages.join(', ') || '-'} |`,
			);
		}
	}
	const node = renderNodePatch(results, nodePatch);
	if (node.length > 0) lines.push('', '### Node update', '', ...node);
	if (fallbacks.length > 0) lines.push('', '### Earlier digests', '', ...fallbacks);
	if (notes.length > 0) lines.push('', '### Needs a person', '', ...notes);
	if (errors.length > 0) lines.push('', '### Publisher errors', '', ...errors);
	return `${lines.join('\n')}\n`;
}

/**
 * The newest earlier digest of the tag that passed the publisher check and the
 * upstream gate, when the newest digest did not (see isFallbackStatus), or
 * null. A Docker Official Image gives no publish time for an earlier digest,
 * so it gets no fallback.
 */
async function findFallback(result, seen, pinnedDigest, gateHours) {
	if (!isFallbackStatus(result.status)) return null;
	const { repository, tag, digest } = PINNED_REF.exec(result.newest).groups;
	const checked = [];
	for (const earlier of seen.get(`${repository}:${tag}`) ?? []) {
		if (earlier === digest || earlier === pinnedDigest) continue;
		const publisher = await verifyPublisher({ repository, tag }, earlier, PLATFORMS);
		checked.push({ digest: earlier, publisher });
	}
	const fallback = pickFallback(checked, Date.now(), gateHours);
	if (fallback)
		console.log(`${result.source}: ${digest} is ${result.status}, try ${fallback.digest}`);
	return fallback;
}

async function main() {
	const { values } = parseArgs({
		options: {
			out: { type: 'string' },
			earlier: { type: 'string' },
			'skip-gate': { type: 'boolean', default: false },
		},
	});
	const gateHours = gateHoursFromEnv('UPSTREAM_GATE_HOURS', DEFAULT_UPSTREAM_GATE_HOURS);
	console.log(`Upstream gate: ${gateHours} hours.`);
	const hcl = readFileSync(BAKE_FILE, 'utf8');
	const seen = seenDigests(readEarlierResults(values.earlier));
	const gate = () => ({ now: Date.now(), skipGate: values['skip-gate'], gateHours });
	const workDir = mkdtempSync(path.join(tmpdir(), 'base-image-candidates-'));
	let results = [];
	let nodePatch = null;
	try {
		const scansOf = new Map();
		for (const name of SOURCES) {
			const pin = readPin(hcl, name);
			const distro = distroOf(pin.ref);
			const newestDigest = resolveDigest(pin.repository, pin.tag);
			const scans = PLATFORMS.map((platform) => {
				const pinned = scan(`${pin.repository}@${pin.digest}`, platform, workDir, distro);
				const newest =
					newestDigest === pin.digest
						? pinned
						: scan(`${pin.repository}@${newestDigest}`, platform, workDir, distro);
				return { platform, pinned, newest };
			});
			scansOf.set(name, scans);
			let result = evaluateSource(pin, newestDigest, scans);
			if (result.status === 'no-fix') {
				// A pinned tag can freeze on its patch. The moving tag of the line shows a newer patch.
				const movingTag = movingTagOf(pin.tag);
				let movingDigest = null;
				try {
					if (movingTag) movingDigest = resolveDigest(pin.repository, movingTag);
				} catch {
					// Not every line publishes a moving tag. The source stays no-upstream-fix.
					console.log(`${name}: no moving tag ${pin.repository}:${movingTag}`);
				}
				let moving = null;
				if (movingDigest && movingDigest !== newestDigest) {
					moving = {
						ref: `${pin.repository}:${movingTag}@${movingDigest}`,
						platforms: scans.map(({ platform, newest }) => ({
							platform,
							...compareScans(
								newest,
								scan(
									`${pin.repository}@${movingDigest}`,
									platform,
									workDir,
									distroOf(`${pin.repository}:${movingTag}`),
								),
							),
						})),
					};
				}
				result = classifyNoFix(result, moving);
			}
			if (result.status === 'candidate') {
				const publisher = await verifyPublisher(pin, newestDigest, PLATFORMS);
				result = applyGate(result, publisher, gate());
				const fallback = await findFallback(result, seen, pin.digest, gateHours);
				if (fallback) {
					const fallbackScans = scans.map(({ platform, pinned }) => ({
						platform,
						pinned,
						newest: scan(`${pin.repository}@${fallback.digest}`, platform, workDir, distro),
					}));
					// The earlier digest must also remove a finding.
					const earlier = evaluateSource(pin, fallback.digest, fallbackScans);
					if (earlier.status === 'candidate')
						result = withNotPinned(applyGate(earlier, fallback.publisher, gate()), result);
				}
			}
			// A new DEBIAN_IMAGE also moves DEBIAN_SNAPSHOT (see moveSnapshot), so keep its build time.
			if (name === 'DEBIAN_IMAGE' && result.status === 'ready')
				result = { ...result, newestCreated: imageCreated(result.newest) };
			console.log(`${name}: ${result.status} (${result.newest})`);
			results.push(result);
		}

		// The Node patch replaces the results of its pins: one PR changes them all.
		const { releases, error: releasesError } = await nodeReleases();
		let error = releasesError;
		try {
			nodePatch = releases ? findNodePatch(hcl, releases, findDigest) : null;
		} catch (registryError) {
			error =
				String(registryError.stderr ?? '')
					.trim()
					.split('\n')
					.at(-1) || registryError.message;
			console.log(`No Node patch check: ${error}`);
		}
		if (error) results.push(nodeCheckFailed(hcl, error));
		if (nodePatch?.waiting) results.push(nodeWaiting(hcl, nodePatch.waiting));
		for (const { pin, tag, digest } of nodePatch?.pins ?? []) {
			const scans = scansOf.get(pin.name);
			const candidateOf = (candidateDigest) => ({
				source: pin.name,
				pinned: pin.ref,
				newest: `${pin.repository}:${tag}@${candidateDigest}`,
				status: 'candidate',
				// Only the Debian builder supplies an OS library to the release images.
				platforms: scans
					? scans.map(({ platform, pinned }) => ({
							platform,
							...compareScans(
								pinned,
								scan(
									`${pin.repository}@${candidateDigest}`,
									platform,
									workDir,
									distroOf(`${pin.repository}:${tag}`),
								),
							),
						}))
					: [],
				nodePatch: {
					from: nodePatch.from,
					to: nodePatch.to,
					kind: nodePatch.kind,
					security: nodePatch.security,
				},
			});
			const publisher = await verifyPublisher({ ...pin, tag }, digest, PLATFORMS);
			let result = applyGate(candidateOf(digest), publisher, gate());
			const fallback = await findFallback(result, seen, pin.digest, gateHours);
			if (fallback)
				result = withNotPinned(
					applyGate(candidateOf(fallback.digest), fallback.publisher, gate()),
					result,
				);
			const index = results.findIndex((entry) => entry.source === pin.name);
			if (index === -1) results.push(result);
			else results[index] = result;
		}
		results = holdNodePatch(results);
		for (const result of results.filter((entry) => entry.nodePatch)) {
			console.log(`${result.source}: Node ${nodePatch.to}, ${result.status} (${result.newest})`);
		}
	} finally {
		rmSync(workDir, { recursive: true, force: true });
	}

	if (values.out) writeFileSync(values.out, `${JSON.stringify(results, null, 2)}\n`);
	if (process.env.GITHUB_STEP_SUMMARY)
		appendFileSync(process.env.GITHUB_STEP_SUMMARY, renderSummary(results, nodePatch));
	if (process.env.GITHUB_OUTPUT) {
		const ready = results.filter((result) => result.status === 'ready').length;
		appendFileSync(process.env.GITHUB_OUTPUT, `ready=${ready}\n`);
	}
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
