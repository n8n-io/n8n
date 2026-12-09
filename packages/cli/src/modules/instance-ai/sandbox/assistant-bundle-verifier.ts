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
const EXPECTED_PAYLOAD_TYPE = 'application/vnd.in-toto+json';
const EXPECTED_STATEMENT_TYPE = 'https://in-toto.io/Statement/v1';
const EXPECTED_PREDICATE_TYPE = 'https://slsa.dev/provenance/v1';
const RELEASE_SIGNER_PATTERN =
	/^https:\/\/github\.com\/n8n-io\/n8n\/\.github\/workflows\/release-upload-volume-reusable\.yml@refs\/heads\/release\/\d+\.\d+\.\d+$/;

/**
 * Accepts only an attestation that `release-upload-volume-reusable.yml` signed when
 * `release-publish.yml` called it on a `release/<major>.<minor>.<patch>` branch of `n8n-io/n8n`.
 * Pinning the caller rejects an attestation from any other workflow that calls the reusable one.
 */
export const RELEASE_SIGNER_POLICY = {
	subjectAlternativeNamePattern: RELEASE_SIGNER_PATTERN,
	buildSignerPattern: RELEASE_SIGNER_PATTERN,
	buildConfigPattern:
		/^https:\/\/github\.com\/n8n-io\/n8n\/\.github\/workflows\/release-publish\.yml@refs\/heads\/release\/\d+\.\d+\.\d+$/,
	sourceRefPattern: /^refs\/heads\/release\/\d+\.\d+\.\d+$/,
	sourceRepoUri: 'https://github.com/n8n-io/n8n',
	// The immutable GitHub IDs of the repository and its owner. A name can be re-created
	// by someone else after a rename or delete, an ID cannot.
	repositoryId: '193215554',
	ownerId: '45487711',
};

type SignerPolicy = typeof RELEASE_SIGNER_POLICY;

// Fulcio X.509 v2 extension OIDs (sigstore/fulcio oid-info.md).
const OID_BUILD_SIGNER_URI = '1.3.6.1.4.1.57264.1.9';
const OID_SOURCE_REPO_URI = '1.3.6.1.4.1.57264.1.12';
const OID_SOURCE_REPO_REF = '1.3.6.1.4.1.57264.1.14';
const OID_SOURCE_REPO_ID = '1.3.6.1.4.1.57264.1.15';
const OID_SOURCE_OWNER_ID = '1.3.6.1.4.1.57264.1.17';
const OID_BUILD_CONFIG_URI = '1.3.6.1.4.1.57264.1.18';

/** The raw archive paths of the root manifest. Release archives use the `./` form. */
const MANIFEST_ENTRY_PATHS = new Set([
	'.assistant-bundle-manifest.json',
	'./.assistant-bundle-manifest.json',
]);
const MANIFEST_SCHEMA_VERSION = 1;
/** Manifest JSON is a few hundred bytes; 64 KiB bounds untrusted archive reads. */
const MAX_MANIFEST_BYTES = 64 * 1024;

let cachedTrustMaterial: TrustMaterial | undefined;

function getTrustMaterial(): TrustMaterial {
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

/** The release archive that the attestation must name as its statement subject. */
export interface AttestedArchive {
	name: string;
	sha256Hex: string;
}

function hasMatchingStatementSubject(payloadBytes: Buffer, archive: AttestedArchive): boolean {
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
			isRecord(subject) &&
			subject.name === archive.name &&
			isRecord(subject.digest) &&
			subject.digest.sha256 === archive.sha256Hex,
	);
}

/** Returns why the signing certificate of an attestation breaks the policy, or `undefined`. */
function findSignerPolicyViolation(
	identity: { subjectAlternativeName?: string; oids?: readonly ObjectIdentifierValuePair[] },
	policy: SignerPolicy,
): string | undefined {
	const { subjectAlternativeName, oids } = identity;
	const buildSignerUri = findOidString(oids, OID_BUILD_SIGNER_URI);
	const buildConfigUri = findOidString(oids, OID_BUILD_CONFIG_URI);
	const sourceRepoUri = findOidString(oids, OID_SOURCE_REPO_URI);
	const sourceRepoRef = findOidString(oids, OID_SOURCE_REPO_REF);
	const repositoryId = findOidString(oids, OID_SOURCE_REPO_ID);
	const ownerId = findOidString(oids, OID_SOURCE_OWNER_ID);

	if (sourceRepoUri !== policy.sourceRepoUri) {
		return `Unexpected source repository URI: ${sourceRepoUri ?? 'missing'}`;
	}
	if (repositoryId !== policy.repositoryId) {
		return `Unexpected source repository ID: ${repositoryId ?? 'missing'}`;
	}
	if (ownerId !== policy.ownerId) {
		return `Unexpected source repository owner ID: ${ownerId ?? 'missing'}`;
	}
	if (
		!subjectAlternativeName ||
		!policy.subjectAlternativeNamePattern.test(subjectAlternativeName)
	) {
		return `Unexpected signer identity: ${subjectAlternativeName ?? 'missing'}`;
	}
	if (!buildSignerUri || !policy.buildSignerPattern.test(buildSignerUri)) {
		return `Unexpected build signer URI: ${buildSignerUri ?? 'missing'}`;
	}
	if (!buildConfigUri || !policy.buildConfigPattern.test(buildConfigUri)) {
		return `Unexpected build config URI: ${buildConfigUri ?? 'missing'}`;
	}
	if (!sourceRepoRef || !policy.sourceRefPattern.test(sourceRepoRef)) {
		return `Unexpected source repository ref: ${sourceRepoRef ?? 'missing'}`;
	}
	return undefined;
}

/** Returns why the Sigstore bundle does not prove `archive` under `policy`, or `undefined`. */
function findAttestationViolation(
	attestation: unknown,
	archive: AttestedArchive,
	policy: SignerPolicy,
): string | undefined {
	const bundle = bundleFromJSON(attestation);
	if (bundle.content.$case !== 'dsseEnvelope') {
		return 'Attestation bundle is not a DSSE envelope';
	}
	const { dsseEnvelope } = bundle.content;
	if (dsseEnvelope.payloadType !== EXPECTED_PAYLOAD_TYPE) {
		return 'Attestation bundle is not an in-toto DSSE envelope';
	}
	if (!hasMatchingStatementSubject(dsseEnvelope.payload, archive)) {
		return 'Attestation statement subject does not match the archive name and sha256';
	}

	const verifier = new Verifier(getTrustMaterial(), { ctlogThreshold: 1, tlogThreshold: 1 });
	const signer = verifier.verify(toSignedEntity(bundle), {
		subjectAlternativeName: policy.subjectAlternativeNamePattern,
		extensions: { issuer: GITHUB_OIDC_ISSUER },
	});
	return findSignerPolicyViolation(signer.identity ?? {}, policy);
}

/**
 * Verifies that the Sigstore bundle of the release (`<archive>.sigstore.json`)
 * cryptographically signs `archive` (name and sha256) and that its signer satisfies
 * `policy`. Production code passes no policy, so the release policy applies.
 */
export function verifyAssistantBundleAttestation(
	attestation: unknown,
	archive: AttestedArchive,
	policy: SignerPolicy = RELEASE_SIGNER_POLICY,
): void {
	let violation: string | undefined;
	try {
		violation = findAttestationViolation(attestation, archive, policy);
	} catch (error: unknown) {
		violation = error instanceof Error ? error.message : String(error);
	}
	if (violation !== undefined) {
		throw new AssistantBundleSourceError(
			'integrity',
			`Assistant bundle attestation verification failed: ${violation}`,
		);
	}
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
				if (!MANIFEST_ENTRY_PATHS.has(entry.path)) {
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
