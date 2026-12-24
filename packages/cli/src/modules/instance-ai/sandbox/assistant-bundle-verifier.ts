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

import trustedRootJson from './sigstore-trusted-root.json';

const GITHUB_OIDC_ISSUER = 'https://token.actions.githubusercontent.com';
const EXPECTED_PAYLOAD_TYPE = 'application/vnd.in-toto+json';
const EXPECTED_STATEMENT_TYPE = 'https://in-toto.io/Statement/v1';
const EXPECTED_PREDICATE_TYPE = 'https://slsa.dev/provenance/v1';
const RELEASE_REPOSITORY_URI = 'https://github.com/n8n-io/n8n';

/**
 * Accepts only an attestation that `release-upload-volume-reusable.yml` signed when
 * `release-publish.yml` called it on the `release/<releaseVersion>` branch of `n8n-io/n8n`.
 * Pinning the caller rejects an attestation from any other workflow that calls the reusable one,
 * and pinning the branch rejects the archive of another release. All values compare as exact strings.
 */
export function buildReleaseSignerPolicy(releaseVersion: string) {
	const releaseRef = `refs/heads/release/${releaseVersion}`;
	const signerUri = `${RELEASE_REPOSITORY_URI}/.github/workflows/release-upload-volume-reusable.yml@${releaseRef}`;
	return {
		subjectAlternativeName: signerUri,
		buildSignerUri: signerUri,
		buildConfigUri: `${RELEASE_REPOSITORY_URI}/.github/workflows/release-publish.yml@${releaseRef}`,
		sourceRepoRef: releaseRef,
		sourceRepoUri: RELEASE_REPOSITORY_URI,
		// The immutable GitHub IDs of the repository and its owner. A name can be re-created
		// by someone else after a rename or delete, an ID cannot.
		repositoryId: '193215554',
		ownerId: '45487711',
	};
}

type SignerPolicy = ReturnType<typeof buildReleaseSignerPolicy>;

// Fulcio X.509 v2 extension OIDs (sigstore/fulcio oid-info.md).
const OID_BUILD_SIGNER_URI = '1.3.6.1.4.1.57264.1.9';
const OID_SOURCE_REPO_URI = '1.3.6.1.4.1.57264.1.12';
const OID_SOURCE_REPO_REF = '1.3.6.1.4.1.57264.1.14';
const OID_SOURCE_REPO_ID = '1.3.6.1.4.1.57264.1.15';
const OID_SOURCE_OWNER_ID = '1.3.6.1.4.1.57264.1.17';
const OID_BUILD_CONFIG_URI = '1.3.6.1.4.1.57264.1.18';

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

/** The release archive that the attestation must sign. */
export interface AttestedArchive {
	/** The version of the `n8n@<version>` release, whose release branch must have signed the archive. */
	releaseVersion: string;
	/** The subject names that the attestation can sign the archive under, such as one for each architecture. */
	acceptedSubjectNames: readonly string[];
	sha256Hex: string;
}

/** Returns why the in-toto statement does not sign `archive`, or `undefined`. */
function findStatementViolation(
	payloadBytes: Buffer,
	archive: AttestedArchive,
): string | undefined {
	let statement: unknown;
	try {
		statement = JSON.parse(payloadBytes.toString('utf8'));
	} catch {
		return 'Attestation statement is not valid JSON';
	}
	if (!isRecord(statement) || statement._type !== EXPECTED_STATEMENT_TYPE) {
		return 'Attestation statement is not an in-toto v1 statement';
	}
	if (statement.predicateType !== EXPECTED_PREDICATE_TYPE) {
		return 'Attestation predicate is not SLSA provenance v1';
	}
	if (!Array.isArray(statement.subject)) return 'Attestation statement has no subjects';

	const signedNames = statement.subject.flatMap((subject) =>
		isRecord(subject) &&
		typeof subject.name === 'string' &&
		isRecord(subject.digest) &&
		subject.digest.sha256 === archive.sha256Hex
			? [subject.name]
			: [],
	);
	if (signedNames.length === 0) {
		return 'Attestation statement does not sign the sha256 of the archive';
	}
	if (!signedNames.some((name) => archive.acceptedSubjectNames.includes(name))) {
		return `Attestation signs the archive as ${JSON.stringify(signedNames)}, expected one of ${JSON.stringify(archive.acceptedSubjectNames)}`;
	}
	return undefined;
}

/** Returns why the signing certificate of an attestation breaks the policy, or `undefined`. */
export function findSignerPolicyViolation(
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
	if (subjectAlternativeName !== policy.subjectAlternativeName) {
		return `Unexpected signer identity: ${subjectAlternativeName ?? 'missing'}`;
	}
	if (buildSignerUri !== policy.buildSignerUri) {
		return `Unexpected build signer URI: ${buildSignerUri ?? 'missing'}`;
	}
	if (buildConfigUri !== policy.buildConfigUri) {
		return `Unexpected build config URI: ${buildConfigUri ?? 'missing'}`;
	}
	if (sourceRepoRef !== policy.sourceRepoRef) {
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
	const statementViolation = findStatementViolation(dsseEnvelope.payload, archive);
	if (statementViolation !== undefined) return statementViolation;

	const verifier = new Verifier(getTrustMaterial(), { ctlogThreshold: 1, tlogThreshold: 1 });
	// The signer identity is checked below by exact comparison. `@sigstore/verify` would
	// treat a string identity as an unanchored regular expression.
	const signer = verifier.verify(toSignedEntity(bundle), {
		extensions: { issuer: GITHUB_OIDC_ISSUER },
	});
	return findSignerPolicyViolation(signer.identity ?? {}, policy);
}

/**
 * Returns why the Sigstore bundle of a release archive (`<archive>.sigstore.json`) does not
 * cryptographically sign `archive` (sha256 and an accepted subject name) under `policy`,
 * or `undefined`. Production code passes no policy, so the policy of the archive's release applies.
 */
export function findReleaseAttestationViolation(
	attestation: unknown,
	archive: AttestedArchive,
	policy: SignerPolicy = buildReleaseSignerPolicy(archive.releaseVersion),
): string | undefined {
	try {
		return findAttestationViolation(attestation, archive, policy);
	} catch (error: unknown) {
		return error instanceof Error ? error.message : String(error);
	}
}
