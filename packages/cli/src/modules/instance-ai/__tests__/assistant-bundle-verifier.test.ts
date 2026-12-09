import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as tar from 'tar';

import {
	AssistantBundleSourceError,
	findSignerPolicyViolation,
	verifyAssistantBundleAttestation,
	verifyAssistantBundleTarVersion,
} from '../sandbox';
import realAttestationFixture from './fixtures/n8n-3.4.1-attestation.json';

const REAL_FIXTURE_SHA256 = '95f4fabd308669b35761ccf5b0d0a63526da06135e7e44d19d14694dbfd340be';
// The real fixture comes from the sibling `docker-build-push.yml` workflow, so the signer patterns
// are overridden for it. Its repository, owner, build config and ref satisfy the real policy. The
// real signer (`release-upload-volume-reusable.yml`) is exercised only by the first real release.
const DOCKER_WORKFLOW_SIGNER_PATTERN =
	/^https:\/\/github\.com\/n8n-io\/n8n\/\.github\/workflows\/docker-build-push\.yml@refs\/heads\/release\/\d+\.\d+\.\d+$/;
const FIXTURE_SIGNER_OVERRIDES = {
	subjectAlternativeNamePattern: DOCKER_WORKFLOW_SIGNER_PATTERN,
	expectedBuildSignerPattern: DOCKER_WORKFLOW_SIGNER_PATTERN,
};

async function buildTarGz(
	entries: Record<string, string | { symlinkTarget: string }>,
): Promise<{ dir: string; filePath: string }> {
	const dir = await mkdtemp(join(tmpdir(), 'n8n-verifier-test-'));
	const stageDir = join(dir, 'stage');
	await mkdtemp(join(dir, 'stage-'));
	await rm(stageDir, { recursive: true, force: true });
	const actualStageDir = await mkdtemp(join(dir, 'content-'));

	for (const [name, content] of Object.entries(entries)) {
		const targetPath = join(actualStageDir, name);
		if (typeof content === 'string') {
			await writeFile(targetPath, content, 'utf8');
		} else {
			await symlink(content.symlinkTarget, targetPath);
		}
	}

	const filePath = join(dir, 'bundle.tar.gz');
	await tar.create(
		{
			gzip: true,
			file: filePath,
			cwd: actualStageDir,
		},
		Object.keys(entries),
	);
	return { dir, filePath };
}

describe('verifyAssistantBundleAttestation', () => {
	it('verifies a real GitHub Actions Sigstore attestation offline against the embedded trusted root', () => {
		expect(() =>
			verifyAssistantBundleAttestation(
				[realAttestationFixture],
				REAL_FIXTURE_SHA256,
				FIXTURE_SIGNER_OVERRIDES,
			),
		).not.toThrow();
	});

	it('rejects a real attestation from a different workflow under the default upload-volume policy', () => {
		expect(() =>
			verifyAssistantBundleAttestation([realAttestationFixture], REAL_FIXTURE_SHA256),
		).toThrow(AssistantBundleSourceError);
	});

	it('rejects when the subject digest does not match', () => {
		expect(() =>
			verifyAssistantBundleAttestation(
				[realAttestationFixture],
				'0'.repeat(64),
				FIXTURE_SIGNER_OVERRIDES,
			),
		).toThrow(/does not match bundle sha256/);
	});

	it('rejects when the build config URI does not match release-publish.yml', () => {
		expect(() =>
			verifyAssistantBundleAttestation([realAttestationFixture], REAL_FIXTURE_SHA256, {
				...FIXTURE_SIGNER_OVERRIDES,
				expectedBuildConfigPattern:
					/^https:\/\/github\.com\/n8n-io\/n8n\/\.github\/workflows\/other-workflow\.yml@/,
			}),
		).toThrow(/Unexpected build config URI/);
	});

	it('rejects when the source repository ref does not match a release ref', () => {
		expect(() =>
			verifyAssistantBundleAttestation([realAttestationFixture], REAL_FIXTURE_SHA256, {
				...FIXTURE_SIGNER_OVERRIDES,
				expectedSourceRefPattern: /^refs\/tags\/n8n@/,
			}),
		).toThrow(/Unexpected source repository ref/);
	});

	it('rejects when the source repository URI does not match', () => {
		expect(() =>
			verifyAssistantBundleAttestation([realAttestationFixture], REAL_FIXTURE_SHA256, {
				...FIXTURE_SIGNER_OVERRIDES,
				expectedSourceRepoUri: 'https://github.com/other-org/n8n',
			}),
		).toThrow(/Unexpected source repository URI/);
	});

	it('rejects a wrong repository ID', () => {
		expect(() =>
			verifyAssistantBundleAttestation([realAttestationFixture], REAL_FIXTURE_SHA256, {
				...FIXTURE_SIGNER_OVERRIDES,
				expectedRepositoryId: '1',
			}),
		).toThrow('Unexpected source repository ID: 193215554');
	});

	it('rejects a wrong owner ID', () => {
		expect(() =>
			verifyAssistantBundleAttestation([realAttestationFixture], REAL_FIXTURE_SHA256, {
				...FIXTURE_SIGNER_OVERRIDES,
				expectedOwnerId: '1',
			}),
		).toThrow('Unexpected source repository owner ID: 45487711');
	});

	it('keeps the default owner ID check when the override is undefined', () => {
		expect(() =>
			verifyAssistantBundleAttestation([realAttestationFixture], REAL_FIXTURE_SHA256, {
				...FIXTURE_SIGNER_OVERRIDES,
				expectedOwnerId: undefined,
			}),
		).not.toThrow();
	});

	it('rejects a build signer URI that does not match the signer policy', () => {
		expect(() =>
			verifyAssistantBundleAttestation([realAttestationFixture], REAL_FIXTURE_SHA256, {
				subjectAlternativeNamePattern: DOCKER_WORKFLOW_SIGNER_PATTERN,
			}),
		).toThrow(
			/Unexpected build signer URI: https:\/\/github\.com\/n8n-io\/n8n\/\.github\/workflows\/docker-build-push\.yml/,
		);
	});

	it('rejects when the DSSE signature is tampered with', () => {
		const tampered = structuredClone(realAttestationFixture);
		const originalSig = tampered.bundle.dsseEnvelope.signatures[0].sig;
		tampered.bundle.dsseEnvelope.signatures[0].sig =
			(originalSig.startsWith('A') ? 'B' : 'A') + originalSig.slice(1);

		expect(() =>
			verifyAssistantBundleAttestation([tampered], REAL_FIXTURE_SHA256, FIXTURE_SIGNER_OVERRIDES),
		).toThrow(AssistantBundleSourceError);
	});

	it('rejects an empty attestations array', () => {
		expect(() => verifyAssistantBundleAttestation([], REAL_FIXTURE_SHA256)).toThrow(
			/No attestations returned/,
		);
	});
});

function utf8String(value: string): Buffer {
	return Buffer.concat([Buffer.from([0x0c, value.length]), Buffer.from(value)]);
}

const SIGNER_URI =
	'https://github.com/n8n-io/n8n/.github/workflows/release-upload-volume-reusable.yml@refs/heads/release/3.4.1';
const CONFIG_URI =
	'https://github.com/n8n-io/n8n/.github/workflows/release-publish.yml@refs/heads/release/3.4.1';

function signerIdentity(
	overrides: { san?: string; oids?: Record<string, string | undefined> } = {},
) {
	const oidValues: Record<string, string | undefined> = {
		'1.3.6.1.4.1.57264.1.9': SIGNER_URI,
		'1.3.6.1.4.1.57264.1.12': 'https://github.com/n8n-io/n8n',
		'1.3.6.1.4.1.57264.1.14': 'refs/heads/release/3.4.1',
		'1.3.6.1.4.1.57264.1.15': '193215554',
		'1.3.6.1.4.1.57264.1.17': '45487711',
		'1.3.6.1.4.1.57264.1.18': CONFIG_URI,
		...overrides.oids,
	};
	return {
		subjectAlternativeName: 'san' in overrides ? overrides.san : SIGNER_URI,
		oids: Object.entries(oidValues).flatMap(([oid, value]) =>
			value === undefined
				? []
				: [{ oid: { id: oid.split('.').map(Number) }, value: utf8String(value) }],
		),
	};
}

describe('findSignerPolicyViolation', () => {
	it('accepts the release signer on a release branch', () => {
		expect(findSignerPolicyViolation(signerIdentity())).toBeUndefined();
	});

	it.each([
		[
			'a tag ref',
			{
				san: SIGNER_URI.replace('refs/heads/release/3.4.1', 'refs/tags/n8n@3.4.1'),
				oids: {
					'1.3.6.1.4.1.57264.1.9': SIGNER_URI.replace(
						'refs/heads/release/3.4.1',
						'refs/tags/n8n@3.4.1',
					),
				},
			},
			/Unexpected signer identity/,
		],
		[
			'a release branch with a suffix in the signer',
			{ san: `${SIGNER_URI}-rc.1`, oids: { '1.3.6.1.4.1.57264.1.9': `${SIGNER_URI}-rc.1` } },
			/Unexpected signer identity/,
		],
		[
			'a source ref with a tag',
			{ oids: { '1.3.6.1.4.1.57264.1.14': 'refs/tags/n8n@3.4.1' } },
			/Unexpected source repository ref/,
		],
		[
			'a source ref with a suffix',
			{ oids: { '1.3.6.1.4.1.57264.1.14': 'refs/heads/release/3.4.1-rc.1' } },
			/Unexpected source repository ref/,
		],
		[
			'a build config on a release branch with a suffix',
			{ oids: { '1.3.6.1.4.1.57264.1.18': `${CONFIG_URI}-exp.1` } },
			/Unexpected build config URI/,
		],
		[
			'a build signer that differs from the signer identity',
			{
				oids: {
					'1.3.6.1.4.1.57264.1.9': SIGNER_URI.replace(
						'release-upload-volume-reusable',
						'docker-build-push',
					),
				},
			},
			/Unexpected build signer URI/,
		],
		[
			'a wrong repository ID',
			{ oids: { '1.3.6.1.4.1.57264.1.15': '1' } },
			/Unexpected source repository ID: 1$/,
		],
		[
			'a wrong owner ID',
			{ oids: { '1.3.6.1.4.1.57264.1.17': '1' } },
			/Unexpected source repository owner ID: 1$/,
		],
		[
			'a missing repository ID extension',
			{ oids: { '1.3.6.1.4.1.57264.1.15': undefined } },
			/Unexpected source repository ID: missing/,
		],
		[
			'a missing owner ID extension',
			{ oids: { '1.3.6.1.4.1.57264.1.17': undefined } },
			/Unexpected source repository owner ID: missing/,
		],
		[
			'a missing build signer extension',
			{ oids: { '1.3.6.1.4.1.57264.1.9': undefined } },
			/Unexpected build signer URI: missing/,
		],
	])('rejects %s', (_name, overrides, expected) => {
		expect(findSignerPolicyViolation(signerIdentity(overrides))).toMatch(expected);
	});
});

describe('verifyAssistantBundleTarVersion', () => {
	const tempDirs: string[] = [];

	afterEach(async () => {
		while (tempDirs.length > 0) {
			const dir = tempDirs.pop();
			if (dir) await rm(dir, { recursive: true, force: true });
		}
	});

	it('accepts a tar.gz whose manifest has schemaVersion 1 and matching n8nVersion', async () => {
		const { dir, filePath } = await buildTarGz({
			'.assistant-bundle-manifest.json': JSON.stringify({
				schemaVersion: 1,
				n8nVersion: '3.4.1',
			}),
			'package.json': '{}',
		});
		tempDirs.push(dir);

		await expect(verifyAssistantBundleTarVersion(filePath, '3.4.1')).resolves.toBeUndefined();
	});

	it('rejects a tar.gz whose manifest has a different n8nVersion', async () => {
		const { dir, filePath } = await buildTarGz({
			'.assistant-bundle-manifest.json': JSON.stringify({
				schemaVersion: 1,
				n8nVersion: '3.4.0',
			}),
		});
		tempDirs.push(dir);

		await expect(verifyAssistantBundleTarVersion(filePath, '3.4.1')).rejects.toMatchObject({
			name: 'AssistantBundleSourceError',
			kind: 'integrity',
		});
	});

	it('rejects a tar.gz with an unsupported schemaVersion', async () => {
		const { dir, filePath } = await buildTarGz({
			'.assistant-bundle-manifest.json': JSON.stringify({
				schemaVersion: 2,
				n8nVersion: '3.4.1',
			}),
		});
		tempDirs.push(dir);

		await expect(verifyAssistantBundleTarVersion(filePath, '3.4.1')).rejects.toMatchObject({
			name: 'AssistantBundleSourceError',
			kind: 'integrity',
		});
	});

	it('rejects a tar.gz missing .assistant-bundle-manifest.json', async () => {
		const { dir, filePath } = await buildTarGz({
			'package.json': '{}',
		});
		tempDirs.push(dir);

		await expect(verifyAssistantBundleTarVersion(filePath, '3.4.1')).rejects.toMatchObject({
			name: 'AssistantBundleSourceError',
			kind: 'integrity',
		});
	});

	it('rejects a tar.gz where .assistant-bundle-manifest.json is a symlink', async () => {
		const { dir, filePath } = await buildTarGz({
			'other.json': JSON.stringify({ schemaVersion: 1, n8nVersion: '3.4.1' }),
			'.assistant-bundle-manifest.json': { symlinkTarget: 'other.json' },
		});
		tempDirs.push(dir);

		await expect(verifyAssistantBundleTarVersion(filePath, '3.4.1')).rejects.toMatchObject({
			name: 'AssistantBundleSourceError',
			kind: 'integrity',
		});
	});
});
