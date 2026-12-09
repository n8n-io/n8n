import { posix } from 'node:path';

import { bundleFromJSON } from '@sigstore/bundle';
import { TrustedRoot } from '@sigstore/protobuf-specs';
import {
	toSignedEntity,
	toTrustMaterial,
	Verifier,
	type ObjectIdentifierValuePair,
	type TrustMaterial,
} from '@sigstore/verify';
import { isRecord } from '@n8n/utils/is-record';
import * as tar from 'tar';

import { AssistantBundleSourceError } from './assistant-bundle-source';
import trustedRootJson from './sigstore-trusted-root.json';

const GITHUB_OIDC_ISSUER = 'https://token.actions.githubusercontent.com';
const EXPECTED_SOURCE_REPO_URI = 'https://github.com/n8n-io/n8n';
// The immutable GitHub IDs of the repository and its owner. A name can be re-created
// by someone else after a rename or delete, an ID cannot.
const EXPECTED_REPOSITORY_ID = '193215554';
const EXPECTED_OWNER_ID = '45487711';
// Only `release/<major>.<minor>.<patch>` branches run the release workflows: no tags, no suffixes.
const EXPECTED_SOURCE_REF_PATTERN = /^refs\/heads\/release\/\d+\.\d+\.\d+$/;
const EXPECTED_BUILD_CONFIG_PATTERN =
	/^https:\/\/github\.com\/n8n-io\/n8n\/\.github\/workflows\/release-publish\.yml@refs\/heads\/release\/\d+\.\d+\.\d+$/;
const EXPECTED_SIGNER_PATTERN =
	/^https:\/\/github\.com\/n8n-io\/n8n\/\.github\/workflows\/release-upload-volume-reusable\.yml@refs\/heads\/release\/\d+\.\d+\.\d+$/;
const EXPECTED_PAYLOAD_TYPE = 'application/vnd.in-toto+json';
const EXPECTED_STATEMENT_TYPE = 'https://in-toto.io/Statement/v1';
const EXPECTED_PREDICATE_TYPE = 'https://slsa.dev/provenance/v1';

// Fulcio X.509 v2 extension OIDs (sigstore/fulcio oid-info.md).
const OID_BUILD_SIGNER_URI = '1.3.6.1.4.1.57264.1.9';
const OID_SOURCE_REPO_URI = '1.3.6.1.4.1.57264.1.12';
const OID_SOURCE_REPO_REF = '1.3.6.1.4.1.57264.1.14';
const OID_SOURCE_REPO_ID = '1.3.6.1.4.1.57264.1.15';
const OID_SOURCE_OWNER_ID = '1.3.6.1.4.1.57264.1.17';
const OID_BUILD_CONFIG_URI = '1.3.6.1.4.1.57264.1.18';

const MANIFEST_ENTRY_NAME = '.assistant-bundle-manifest.json';
const MANIFEST_SCHEMA_VERSION = 1;
/** Manifest JSON is a few hundred bytes; 64 KiB bounds untrusted archive reads. */
const MAX_MANIFEST_BYTES = 64 * 1024;

let cachedTrustMaterial: TrustMaterial | undefined;

function getDefaultTrustMaterial(): TrustMaterial {
	cachedTrustMaterial ??= toTrustMaterial(TrustedRoot.fromJSON(trustedRootJson));
	return cachedTrustMaterial;
}

/**
 * Fulcio v2 certificate extensions encode strings as ASN.1 UTF8String (tag 0x0c).
 * Decode a single short-form or 1-byte long-form UTF8String to plain UTF-8.
 */
function decodeFulcioOidString(raw: Buffer): string | undefined {
	if (raw.length >= 2 && raw[0] === 0x0c) {
		const lengthByte = raw[1];
		if (lengthByte < 0x80 && raw.length === 2 + lengthByte) {
			return raw.subarray(2).toString('utf8');
		}
		if (lengthByte === 0x81 && raw.length >= 3 && raw.length === 3 + raw[2]) {
			return raw.subarray(3).toString('utf8');
		}
	}
	return undefined;
}

function findOidString(
	oids: readonly ObjectIdentifierValuePair[] | undefined,
	oidDotString: string,
): string | undefined {
	if (!oids) return undefined;
	for (const entry of oids) {
		if (entry.oid?.id?.join('.') === oidDotString && Buffer.isBuffer(entry.value)) {
			return decodeFulcioOidString(entry.value);
		}
	}
	return undefined;
}

function hasMatchingStatementSubject(payloadBytes: Buffer, expectedSha256Hex: string): boolean {
	let statement: unknown;
	try {
		statement = JSON.parse(payloadBytes.toString('utf8'));
	} catch {
		return false;
	}
	if (!isRecord(statement)) return false;
	if (statement._type !== EXPECTED_STATEMENT_TYPE) return false;
	if (statement.predicateType !== EXPECTED_PREDICATE_TYPE) return false;
	if (!Array.isArray(statement.subject)) return false;

	return statement.subject.some(
		(subject) =>
			isRecord(subject) && isRecord(subject.digest) && subject.digest.sha256 === expectedSha256Hex,
	);
}

/** Test-only overrides: production code passes none, so every check below is mandatory. */
export interface VerifyAttestationOptions {
	trustedRoot?: unknown;
	subjectAlternativeNamePattern?: RegExp;
	expectedBuildSignerPattern?: RegExp;
	expectedBuildConfigPattern?: RegExp;
	expectedSourceRefPattern?: RegExp;
	expectedSourceRepoUri?: string;
	expectedRepositoryId?: string;
	expectedOwnerId?: string;
}

type SignerPolicy = Required<Omit<VerifyAttestationOptions, 'trustedRoot'>>;

const RELEASE_SIGNER_POLICY: SignerPolicy = {
	subjectAlternativeNamePattern: EXPECTED_SIGNER_PATTERN,
	expectedBuildSignerPattern: EXPECTED_SIGNER_PATTERN,
	expectedBuildConfigPattern: EXPECTED_BUILD_CONFIG_PATTERN,
	expectedSourceRefPattern: EXPECTED_SOURCE_REF_PATTERN,
	expectedSourceRepoUri: EXPECTED_SOURCE_REPO_URI,
	expectedRepositoryId: EXPECTED_REPOSITORY_ID,
	expectedOwnerId: EXPECTED_OWNER_ID,
};

/** Returns why the signing certificate of an attestation breaks the policy, or `undefined`. */
export function findSignerPolicyViolation(
	identity: { subjectAlternativeName?: string; oids?: readonly ObjectIdentifierValuePair[] },
	policy: SignerPolicy = RELEASE_SIGNER_POLICY,
): string | undefined {
	const { subjectAlternativeName, oids } = identity;
	const buildSignerUri = findOidString(oids, OID_BUILD_SIGNER_URI);
	const buildConfigUri = findOidString(oids, OID_BUILD_CONFIG_URI);
	const sourceRepoUri = findOidString(oids, OID_SOURCE_REPO_URI);
	const sourceRepoRef = findOidString(oids, OID_SOURCE_REPO_REF);
	const repositoryId = findOidString(oids, OID_SOURCE_REPO_ID);
	const ownerId = findOidString(oids, OID_SOURCE_OWNER_ID);

	if (sourceRepoUri !== policy.expectedSourceRepoUri) {
		return `Unexpected source repository URI: ${sourceRepoUri ?? 'missing'}`;
	}
	if (repositoryId !== policy.expectedRepositoryId) {
		return `Unexpected source repository ID: ${repositoryId ?? 'missing'}`;
	}
	if (ownerId !== policy.expectedOwnerId) {
		return `Unexpected source repository owner ID: ${ownerId ?? 'missing'}`;
	}
	if (
		!subjectAlternativeName ||
		!policy.subjectAlternativeNamePattern.test(subjectAlternativeName)
	) {
		return `Unexpected signer identity: ${subjectAlternativeName ?? 'missing'}`;
	}
	if (!buildSignerUri || !policy.expectedBuildSignerPattern.test(buildSignerUri)) {
		return `Unexpected build signer URI: ${buildSignerUri ?? 'missing'}`;
	}
	if (!buildConfigUri || !policy.expectedBuildConfigPattern.test(buildConfigUri)) {
		return `Unexpected build config URI: ${buildConfigUri ?? 'missing'}`;
	}
	if (!sourceRepoRef || !policy.expectedSourceRefPattern.test(sourceRepoRef)) {
		return `Unexpected source repository ref: ${sourceRepoRef ?? 'missing'}`;
	}
	return undefined;
}

/**
 * Verifies that at least one GitHub attestation bundle cryptographically signs
 * `expectedSha256Hex` from `n8n-io/n8n`'s release volume upload workflow.
 */
export function verifyAssistantBundleAttestation(
	attestations: readonly unknown[],
	expectedSha256Hex: string,
	options: VerifyAttestationOptions = {},
): void {
	if (attestations.length === 0) {
		throw new AssistantBundleSourceError(
			'integrity',
			'No attestations returned for Assistant bundle',
		);
	}

	const trustMaterial = options.trustedRoot
		? toTrustMaterial(TrustedRoot.fromJSON(options.trustedRoot))
		: getDefaultTrustMaterial();
	const verifier = new Verifier(trustMaterial, { ctlogThreshold: 1, tlogThreshold: 1 });
	// `??` per field: an explicit `undefined` in `options` must not switch a check off.
	const policy: SignerPolicy = {
		subjectAlternativeNamePattern:
			options.subjectAlternativeNamePattern ?? RELEASE_SIGNER_POLICY.subjectAlternativeNamePattern,
		expectedBuildSignerPattern:
			options.expectedBuildSignerPattern ?? RELEASE_SIGNER_POLICY.expectedBuildSignerPattern,
		expectedBuildConfigPattern:
			options.expectedBuildConfigPattern ?? RELEASE_SIGNER_POLICY.expectedBuildConfigPattern,
		expectedSourceRefPattern:
			options.expectedSourceRefPattern ?? RELEASE_SIGNER_POLICY.expectedSourceRefPattern,
		expectedSourceRepoUri:
			options.expectedSourceRepoUri ?? RELEASE_SIGNER_POLICY.expectedSourceRepoUri,
		expectedRepositoryId:
			options.expectedRepositoryId ?? RELEASE_SIGNER_POLICY.expectedRepositoryId,
		expectedOwnerId: options.expectedOwnerId ?? RELEASE_SIGNER_POLICY.expectedOwnerId,
	};

	let lastReason = 'No attestation matched the required policy';
	for (const item of attestations) {
		if (!isRecord(item) || !isRecord(item.bundle)) {
			lastReason = 'Attestation entry is missing bundle payload';
			continue;
		}
		try {
			const bundle = bundleFromJSON(item.bundle);
			if (bundle.content.$case !== 'dsseEnvelope') {
				lastReason = 'Attestation bundle is not a DSSE envelope';
				continue;
			}
			const { dsseEnvelope } = bundle.content;
			if (dsseEnvelope.payloadType !== EXPECTED_PAYLOAD_TYPE) {
				lastReason = `Unexpected DSSE payloadType: ${dsseEnvelope.payloadType}`;
				continue;
			}
			if (!hasMatchingStatementSubject(dsseEnvelope.payload, expectedSha256Hex)) {
				lastReason = 'Attestation statement subject does not match bundle sha256';
				continue;
			}

			const signedEntity = toSignedEntity(bundle);
			const signer = verifier.verify(signedEntity, {
				subjectAlternativeName: policy.subjectAlternativeNamePattern,
				extensions: { issuer: GITHUB_OIDC_ISSUER },
			});

			const violation = findSignerPolicyViolation(signer.identity ?? {}, policy);
			if (violation) {
				lastReason = violation;
				continue;
			}

			return;
		} catch (error: unknown) {
			lastReason = error instanceof Error ? error.message : String(error);
		}
	}

	throw new AssistantBundleSourceError(
		'integrity',
		`Assistant bundle attestation verification failed: ${lastReason}`,
	);
}

/**
 * Reads `.assistant-bundle-manifest.json` from the downloaded `.tar.gz` and
 * binds the signed archive to `expectedVersion` (`schemaVersion: 1`).
 */
export async function verifyAssistantBundleTarVersion(
	filePath: string,
	expectedVersion: string,
): Promise<void> {
	let manifestRaw: string | undefined;
	let manifestMatches = 0;
	let invalidReason: string | undefined;

	try {
		await tar.list({
			file: filePath,
			onReadEntry(entry) {
				if (posix.normalize(entry.path) !== MANIFEST_ENTRY_NAME) {
					entry.resume();
					return;
				}
				manifestMatches++;
				if (manifestMatches > 1) {
					invalidReason = 'Assistant bundle archive contains duplicate manifest entries';
					entry.resume();
					return;
				}
				if (entry.type !== 'File') {
					invalidReason = 'Manifest entry is not a regular file';
					entry.resume();
					return;
				}
				if (entry.size > MAX_MANIFEST_BYTES) {
					invalidReason = 'Manifest entry exceeds maximum size';
					entry.resume();
					return;
				}

				const chunks: Buffer[] = [];
				let totalBytes = 0;
				entry.on('data', (chunk: Buffer) => {
					totalBytes += chunk.length;
					if (totalBytes > MAX_MANIFEST_BYTES) {
						invalidReason = 'Manifest entry exceeds maximum size';
						entry.resume();
						return;
					}
					chunks.push(chunk);
				});
				entry.on('end', () => {
					if (!invalidReason) {
						manifestRaw = Buffer.concat(chunks).toString('utf8');
					}
				});
			},
		});
	} catch (error: unknown) {
		throw new AssistantBundleSourceError(
			'integrity',
			`Failed to read Assistant bundle archive: ${error instanceof Error ? error.message : String(error)}`,
			{ cause: error },
		);
	}

	if (invalidReason) {
		throw new AssistantBundleSourceError('integrity', invalidReason);
	}
	if (manifestRaw === undefined) {
		throw new AssistantBundleSourceError(
			'integrity',
			'Assistant bundle archive is missing .assistant-bundle-manifest.json',
		);
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(manifestRaw);
	} catch (error: unknown) {
		throw new AssistantBundleSourceError(
			'integrity',
			'Assistant bundle manifest is not valid JSON',
			{ cause: error },
		);
	}

	if (!isRecord(parsed) || parsed.schemaVersion !== MANIFEST_SCHEMA_VERSION) {
		throw new AssistantBundleSourceError(
			'integrity',
			'Assistant bundle manifest has unsupported schemaVersion',
		);
	}
	if (parsed.n8nVersion !== expectedVersion) {
		throw new AssistantBundleSourceError(
			'integrity',
			`Assistant bundle manifest n8nVersion (${JSON.stringify(parsed.n8nVersion)}) does not match expected version ${expectedVersion}`,
		);
	}
}
