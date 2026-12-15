import { listAssistantBundleArchiveNames } from '../sandbox/assistant-bundle-source';
import {
	buildReleaseSignerPolicy,
	findReleaseAttestationViolation,
	findSignerPolicyViolation,
} from '../sandbox/assistant-bundle-verifier';
// The Sigstore bundles that `actions/attest` made for the n8n@3.6.0 archives, in the form that
// releases attach as `<archive>.sigstore.json`. Taken from `bundle` in the GitHub attestations API.
import releaseArm64Attestation from './fixtures/n8n-assistant-3.6.0-linux-arm64.tar.gz.sigstore.json';
import releaseAttestation from './fixtures/n8n-assistant-3.6.0.tar.gz.sigstore.json';

const WORKFLOWS_URI = 'https://github.com/n8n-io/n8n/.github/workflows';

/** The AMD64 release asset that `releaseAttestation` attests, under the names of its version. */
const RELEASE_ARCHIVE = {
	releaseVersion: '3.6.0',
	acceptedSubjectNames: listAssistantBundleArchiveNames('3.6.0'),
	sha256Hex: 'e75829f245575fa8b7cd5aa08e86014095fabf815ab4a92e4bae4a371ebb60ed',
};
const RELEASE_ARM64_ARCHIVE = {
	...RELEASE_ARCHIVE,
	sha256Hex: 'cba7a24a4a67463b82848d5a965b7bfe58026d1fd13c4b5b4de27412a598f85e',
};

/** Changes the in-toto statement of the AMD64 attestation without signing it again. */
function withStatement(change: (statement: Record<string, unknown>) => void) {
	const changed = structuredClone(releaseAttestation);
	const statement = JSON.parse(
		Buffer.from(changed.dsseEnvelope.payload, 'base64').toString('utf8'),
	) as Record<string, unknown>;
	change(statement);
	changed.dsseEnvelope.payload = Buffer.from(JSON.stringify(statement)).toString('base64');
	return changed;
}

describe('findReleaseAttestationViolation', () => {
	it.each([
		['AMD64', releaseAttestation, RELEASE_ARCHIVE],
		['ARM64', releaseArm64Attestation, RELEASE_ARM64_ARCHIVE],
	])(
		'accepts the %s attestation of a real release offline against the embedded trusted root',
		(_label, attestation, archive) => {
			expect(findReleaseAttestationViolation(attestation, archive)).toBeUndefined();
		},
	);

	it.each([
		[
			'a signer identity of another workflow',
			{ subjectAlternativeName: `${WORKFLOWS_URI}/docker-build-push.yml@refs/heads/release/3.6.0` },
			/Unexpected signer identity/,
		],
		[
			'a build signer of another workflow',
			{ buildSignerUri: `${WORKFLOWS_URI}/docker-build-push.yml@refs/heads/release/3.6.0` },
			/Unexpected build signer URI/,
		],
		[
			'another caller workflow',
			{ buildConfigUri: `${WORKFLOWS_URI}/release-preview.yml@refs/heads/release/3.6.0` },
			/Unexpected build config URI/,
		],
		['another ref', { sourceRepoRef: 'refs/tags/n8n@3.6.0' }, /Unexpected source repository ref/],
		[
			'another repository URI',
			{ sourceRepoUri: 'https://github.com/other-org/n8n' },
			/Unexpected source repository URI/,
		],
		['another repository ID', { repositoryId: '1' }, /Unexpected source repository ID: 193215554/],
		['another owner ID', { ownerId: '1' }, /Unexpected source repository owner ID: 45487711/],
	])('rejects a policy that requires %s', (_label, policyOverride, expectedMessage) => {
		expect(
			findReleaseAttestationViolation(releaseAttestation, RELEASE_ARCHIVE, {
				...buildReleaseSignerPolicy('3.6.0'),
				...policyOverride,
			}),
		).toMatch(expectedMessage);
	});

	it.each(['3.6.1', '3.6', '3.6.0-exp.0'])(
		'rejects an archive signed on the release branch of 3.6.0 for release %s',
		(releaseVersion) => {
			expect(
				findReleaseAttestationViolation(releaseAttestation, { ...RELEASE_ARCHIVE, releaseVersion }),
			).toBe(
				`Unexpected signer identity: ${WORKFLOWS_URI}/release-upload-volume-reusable.yml@refs/heads/release/3.6.0`,
			);
		},
	);

	it('names the signed archive and the accepted names when the archive is of another version', () => {
		expect(
			findReleaseAttestationViolation(releaseAttestation, {
				...RELEASE_ARCHIVE,
				acceptedSubjectNames: listAssistantBundleArchiveNames('3.7.0'),
			}),
		).toBe(
			'Attestation signs the archive as ["n8n-assistant-3.6.0.tar.gz"], expected one of ["n8n-assistant-3.7.0.tar.gz","n8n-assistant-3.7.0-linux-arm64.tar.gz"]',
		);
	});

	it.each([
		['of another product', ['n8n-code-runtime-3.6.0.tar.gz']],
		['of another architecture only', ['n8n-assistant-3.6.0-linux-arm64.tar.gz']],
		['a prefix of it', ['n8n-assistant-3.6.0']],
		['a suffix of it', ['assistant-3.6.0.tar.gz']],
		['of a renamed archive', ['n8n-assistant-3.6.0.tgz']],
	])('rejects the signed name when the accepted names are %s', (_label, acceptedSubjectNames) => {
		expect(
			findReleaseAttestationViolation(releaseAttestation, {
				...RELEASE_ARCHIVE,
				acceptedSubjectNames,
			}),
		).toMatch(/^Attestation signs the archive as \["n8n-assistant-3\.6\.0\.tar\.gz"\]/);
	});

	it.each([
		[
			'another digest',
			releaseAttestation,
			{ ...RELEASE_ARCHIVE, sha256Hex: '0'.repeat(64) },
			/does not sign the sha256 of the archive/,
		],
		[
			'a tampered payload',
			withStatement((statement) => {
				const predicate = statement.predicate as {
					buildDefinition: { externalParameters: { workflow: { ref: string } } };
				};
				predicate.buildDefinition.externalParameters.workflow.ref = 'refs/heads/main';
			}),
			RELEASE_ARCHIVE,
			/DSSE payload hash mismatch/,
		],
		[
			'a statement of another type',
			withStatement((statement) => {
				statement._type = 'https://in-toto.io/Statement/v0.1';
			}),
			RELEASE_ARCHIVE,
			/not an in-toto v1 statement/,
		],
		[
			'another predicate type',
			withStatement((statement) => {
				statement.predicateType = 'https://spdx.dev/Document';
			}),
			RELEASE_ARCHIVE,
			/not SLSA provenance v1/,
		],
		[
			'another payload type',
			{
				...releaseAttestation,
				dsseEnvelope: { ...releaseAttestation.dsseEnvelope, payloadType: 'application/json' },
			},
			RELEASE_ARCHIVE,
			/not an in-toto DSSE envelope/,
		],
		[
			'a message signature instead of a DSSE envelope',
			{
				mediaType: releaseAttestation.mediaType,
				verificationMaterial: releaseAttestation.verificationMaterial,
				messageSignature: {
					messageDigest: {
						algorithm: 'SHA2_256',
						digest: Buffer.from(RELEASE_ARCHIVE.sha256Hex, 'hex').toString('base64'),
					},
					signature: releaseAttestation.dsseEnvelope.signatures[0].sig,
				},
			},
			RELEASE_ARCHIVE,
			/not a DSSE envelope/,
		],
		['JSON that is not a Sigstore bundle', {}, RELEASE_ARCHIVE, /invalid bundle/],
	])('rejects %s', (_label, attestation, archive, expectedMessage) => {
		expect(findReleaseAttestationViolation(attestation, archive)).toMatch(expectedMessage);
	});
});

describe('findSignerPolicyViolation', () => {
	const EXPERIMENTAL_SIGNER_URI = `${WORKFLOWS_URI}/release-upload-volume-reusable.yml@refs/heads/release/3.45.6-exp.0`;

	/** A Fulcio certificate extension value: an ASN.1 UTF8String of up to 127 bytes. */
	function oidValue(dotted: string, value: string) {
		const bytes = Buffer.from(value, 'utf8');
		return {
			oid: { id: dotted.split('.').map(Number) },
			value: Buffer.concat([Buffer.from([0x0c, bytes.length]), bytes]),
		};
	}

	/** The certificate identity that the release workflow of 3.45.6-exp.0 signs with. */
	const EXPERIMENTAL_RELEASE_SIGNER = {
		subjectAlternativeName: EXPERIMENTAL_SIGNER_URI,
		oids: [
			oidValue('1.3.6.1.4.1.57264.1.9', EXPERIMENTAL_SIGNER_URI),
			oidValue('1.3.6.1.4.1.57264.1.12', 'https://github.com/n8n-io/n8n'),
			oidValue('1.3.6.1.4.1.57264.1.14', 'refs/heads/release/3.45.6-exp.0'),
			oidValue('1.3.6.1.4.1.57264.1.15', '193215554'),
			oidValue('1.3.6.1.4.1.57264.1.17', '45487711'),
			oidValue(
				'1.3.6.1.4.1.57264.1.18',
				`${WORKFLOWS_URI}/release-publish.yml@refs/heads/release/3.45.6-exp.0`,
			),
		],
	};

	it('accepts the signer of an experimental release for that release', () => {
		expect(
			findSignerPolicyViolation(
				EXPERIMENTAL_RELEASE_SIGNER,
				buildReleaseSignerPolicy('3.45.6-exp.0'),
			),
		).toBeUndefined();
	});

	it.each(['3.45.6', '3.45.6-exp.1', '3.45.6-exp'])(
		'rejects the signer of an experimental release for release %s',
		(releaseVersion) => {
			expect(
				findSignerPolicyViolation(
					EXPERIMENTAL_RELEASE_SIGNER,
					buildReleaseSignerPolicy(releaseVersion),
				),
			).toBe(`Unexpected signer identity: ${EXPERIMENTAL_SIGNER_URI}`);
		},
	);

	it('rejects a signer whose source ref is the release branch of another version', () => {
		const signer = {
			...EXPERIMENTAL_RELEASE_SIGNER,
			oids: EXPERIMENTAL_RELEASE_SIGNER.oids.with(
				2,
				oidValue('1.3.6.1.4.1.57264.1.14', 'refs/heads/release/3.45.5'),
			),
		};

		expect(findSignerPolicyViolation(signer, buildReleaseSignerPolicy('3.45.6-exp.0'))).toBe(
			'Unexpected source repository ref: refs/heads/release/3.45.5',
		);
	});
});
