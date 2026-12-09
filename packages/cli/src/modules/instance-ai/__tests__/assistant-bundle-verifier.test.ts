import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as tar from 'tar';

import {
	RELEASE_SIGNER_POLICY,
	verifyAssistantBundleAttestation,
	verifyAssistantBundleTarVersion,
} from '../sandbox/assistant-bundle-verifier';
// The Sigstore bundle that `actions/attest` made for the n8n@3.6.0 archive, in the form that
// releases attach as `<archive>.sigstore.json`. Taken from `bundle` in the GitHub attestations API.
import releaseAttestation from './fixtures/n8n-assistant-3.6.0.tar.gz.sigstore.json';

/** The release asset that the fixture attests. */
const RELEASE_ARCHIVE = {
	name: 'n8n-assistant-3.6.0.tar.gz',
	sha256Hex: 'e75829f245575fa8b7cd5aa08e86014095fabf815ab4a92e4bae4a371ebb60ed',
};

/** Changes a signed field of the in-toto statement but keeps its subject digest. */
function withTamperedPayload() {
	const tampered = structuredClone(releaseAttestation);
	const statement = JSON.parse(
		Buffer.from(tampered.dsseEnvelope.payload, 'base64').toString('utf8'),
	);
	statement.predicate.buildDefinition.externalParameters.workflow.ref = 'refs/heads/main';
	tampered.dsseEnvelope.payload = Buffer.from(JSON.stringify(statement)).toString('base64');
	return tampered;
}

describe('verifyAssistantBundleAttestation', () => {
	it('accepts the attestation of a real release offline against the embedded trusted root', () => {
		expect(() =>
			verifyAssistantBundleAttestation(releaseAttestation, RELEASE_ARCHIVE),
		).not.toThrow();
	});

	it.each([
		[
			'a signer identity of another workflow',
			{ subjectAlternativeNamePattern: /docker-build-push\.yml/ },
			/certificate identity/i,
		],
		[
			'a build signer of another workflow',
			{ buildSignerPattern: /docker-build-push\.yml/ },
			/Unexpected build signer URI/,
		],
		[
			'another caller workflow',
			{ buildConfigPattern: /release-preview\.yml/ },
			/Unexpected build config URI/,
		],
		['another ref', { sourceRefPattern: /^refs\/tags\// }, /Unexpected source repository ref/],
		[
			'another repository URI',
			{ sourceRepoUri: 'https://github.com/other-org/n8n' },
			/Unexpected source repository URI/,
		],
		['another repository ID', { repositoryId: '1' }, /Unexpected source repository ID: 193215554/],
		['another owner ID', { ownerId: '1' }, /Unexpected source repository owner ID: 45487711/],
	])('rejects a policy that requires %s', (_label, policyOverride, expectedMessage) => {
		expect(() =>
			verifyAssistantBundleAttestation(releaseAttestation, RELEASE_ARCHIVE, {
				...RELEASE_SIGNER_POLICY,
				...policyOverride,
			}),
		).toThrow(expectedMessage);
	});

	it.each([
		[
			'another digest',
			releaseAttestation,
			{ ...RELEASE_ARCHIVE, sha256Hex: '0'.repeat(64) },
			/does not match the archive/,
		],
		[
			'another archive name',
			releaseAttestation,
			{ ...RELEASE_ARCHIVE, name: 'n8n-assistant-3.6.0-linux-arm64.tar.gz' },
			/does not match the archive/,
		],
		['a tampered payload', withTamperedPayload(), RELEASE_ARCHIVE, /DSSE payload hash mismatch/],
		['JSON that is not a Sigstore bundle', {}, RELEASE_ARCHIVE, /failed: invalid bundle/],
	])('rejects %s', (_label, attestation, archive, expectedMessage) => {
		expect(() => verifyAssistantBundleAttestation(attestation, archive)).toThrow(expectedMessage);
	});
});

describe('verifyAssistantBundleTarVersion', () => {
	let workDir: string;

	beforeEach(async () => {
		workDir = await mkdtemp(join(tmpdir(), 'n8n-verifier-test-'));
	});

	afterEach(async () => {
		await rm(workDir, { recursive: true, force: true });
	});

	/** Archives `entries` under their keys as raw member paths. */
	async function buildTarGz(entries: Record<string, string | { symlinkTarget: string }>) {
		const contentDir = await mkdtemp(join(workDir, 'content-'));
		await mkdir(join(contentDir, 'subdir'));
		for (const [name, content] of Object.entries(entries)) {
			if (typeof content === 'string') {
				await writeFile(join(contentDir, name), content, 'utf8');
			} else {
				await symlink(content.symlinkTarget, join(contentDir, name));
			}
		}
		const filePath = join(workDir, 'bundle.tar.gz');
		await tar.create(
			{ gzip: true, file: filePath, cwd: contentDir, preservePaths: true },
			Object.keys(entries),
		);
		return filePath;
	}

	it.each(['.assistant-bundle-manifest.json', './.assistant-bundle-manifest.json'])(
		'accepts a manifest at %s with schemaVersion 1 and this n8n version',
		async (manifestPath) => {
			const filePath = await buildTarGz({
				[manifestPath]: JSON.stringify({ schemaVersion: 1, n8nVersion: '3.4.1' }),
				'package.json': '{}',
			});

			await expect(verifyAssistantBundleTarVersion(filePath, '3.4.1')).resolves.toBeUndefined();
		},
	);

	it.each([
		[
			'another n8n version',
			{ '.assistant-bundle-manifest.json': '{"schemaVersion":1,"n8nVersion":"3.4.0"}' },
			/does not match expected version 3.4.1/,
		],
		[
			'an unsupported schemaVersion',
			{ '.assistant-bundle-manifest.json': '{"schemaVersion":2,"n8nVersion":"3.4.1"}' },
			/unsupported schemaVersion/,
		],
		['no manifest', { 'package.json': '{}' }, /missing .assistant-bundle-manifest.json/],
		[
			'a manifest path that only resolves to the root',
			{ 'subdir/../.assistant-bundle-manifest.json': '{"schemaVersion":1,"n8nVersion":"3.4.1"}' },
			/missing .assistant-bundle-manifest.json/,
		],
		[
			'a manifest that is a symlink',
			{
				'other.json': '{"schemaVersion":1,"n8nVersion":"3.4.1"}',
				'.assistant-bundle-manifest.json': { symlinkTarget: 'other.json' },
			},
			/not a regular file/,
		],
	])('rejects an archive with %s', async (_label, entries, expectedMessage) => {
		const filePath = await buildTarGz(entries);

		await expect(verifyAssistantBundleTarVersion(filePath, '3.4.1')).rejects.toThrow(
			expectedMessage,
		);
	});
});
