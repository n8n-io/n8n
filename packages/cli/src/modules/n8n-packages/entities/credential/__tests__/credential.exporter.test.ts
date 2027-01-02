import type { CredentialsEntity, User } from '@n8n/db';
import { CredentialDataError, Credentials } from 'n8n-core';
import {
	DOMAIN_RESTRICTION_FIELDS,
	jsonParse,
	type ICredentialDataDecryptedObject,
} from 'n8n-workflow';
import isEqual from 'lodash/isEqual';
import { mock } from 'vitest-mock-extended';

import type { CredentialsFinderService } from '@n8n/backend-services';

import type { CredentialTypes } from '@/credential-types';

import { CapturingWriter } from '../../../io/__tests__/utils/capturing-writer';
import { CredentialExporter } from '../credential.exporter';
import { CredentialSerializer } from '../credential.serializer';
import type { CredentialRequirement, WorkflowCredentialRequirement } from '../credential.types';
import { postgresLikeCredentialType } from './postgres-like-credential-type';
import type { CredentialExportPolicy } from '../../../n8n-packages.types';

const user = mock<User>({ id: 'user-1' });

async function encryptedData(data: ICredentialDataDecryptedObject): Promise<string> {
	const credentials = new Credentials({ id: 'fixture', name: 'fixture' }, 'httpHeaderAuth');
	await credentials.setData(data);
	return credentials.getDataToSave().data!;
}

let literalOnlyCiphertext: string;

beforeAll(async () => {
	literalOnlyCiphertext = await encryptedData({ apiKey: 'literal-secret' });
});

function makeCredential(overrides: Partial<CredentialsEntity> = {}): CredentialsEntity {
	return {
		id: 'cred_1',
		name: 'My Credential',
		type: 'httpHeaderAuth',
		data: literalOnlyCiphertext,
		isManaged: false,
		isGlobal: false,
		isResolvable: false,
		resolvableAllowFallback: false,
		resolverId: null,
		shared: [],
		...overrides,
	} as unknown as CredentialsEntity;
}

function makeRequirement(
	overrides: Partial<WorkflowCredentialRequirement> = {},
): WorkflowCredentialRequirement {
	return {
		workflowId: 'wf-1',
		credentialId: 'cred_1',
		credentialName: 'My Credential',
		credentialType: 'httpHeaderAuth',
		...overrides,
	};
}

function makeExporter() {
	const finder = mock<CredentialsFinderService>();
	// The user can update every credential unless a test says otherwise.
	finder.findCredentialIdsWithScopeForUser.mockImplementation(async (ids) => new Set(ids));
	const credentialTypes = mock<CredentialTypes>();
	const exporter = new CredentialExporter(finder, new CredentialSerializer(), credentialTypes);
	return { exporter, finder, credentialTypes };
}

describe('CredentialExporter', () => {
	it.each([
		{ selection: 'agent-only', usedBy: [{ kind: 'agent', id: 'wf-1' }] },
		{
			selection: 'agent-first',
			usedBy: [
				{ kind: 'agent', id: 'wf-1' },
				{ kind: 'workflow', id: 'wf-1' },
			],
		},
		{
			selection: 'workflow-first',
			usedBy: [
				{ kind: 'workflow', id: 'wf-1' },
				{ kind: 'agent', id: 'wf-1' },
			],
		},
	])(
		'preserves credential metadata and attribution for $selection consumers',
		async ({ selection, usedBy }) => {
			const { exporter, finder } = makeExporter();
			finder.findReadableCredentialsByIdsForUser.mockResolvedValue([]);
			const agent = { agentId: 'wf-1', projectId: 'proj-1', credentialId: 'cred_1' };
			const requirements: CredentialRequirement[] = [agent, agent];
			if (selection === 'agent-first') requirements.push(makeRequirement());
			if (selection === 'workflow-first') requirements.unshift(makeRequirement());
			const before = structuredClone(requirements);
			const result = await exporter.export({
				user,
				requirements,
				writer: new CapturingWriter(),
				credentialExportPolicy: 'no-values',
			});
			expect(result.entries).toEqual([]);
			expect(result.requirements).toEqual([
				{
					id: 'cred_1',
					...(selection === 'agent-only' ? {} : { name: 'My Credential', type: 'httpHeaderAuth' }),
					usedBy,
				},
			]);
			expect(requirements).toEqual(before);
		},
	);

	describe('additional credentials', () => {
		it('writes a credential that no requirement covers, without a requirement row', async () => {
			const { exporter, finder } = makeExporter();
			finder.findReadableCredentialsByIdsForUser.mockResolvedValue([makeCredential()]);
			const writer = new CapturingWriter();

			const result = await exporter.export({
				user,
				requirements: [],
				writer,
				credentialExportPolicy: 'no-values',
				additionalCredentialIds: ['cred_1'],
			});

			expect(result.entries.map(({ id }) => id)).toEqual(['cred_1']);
			expect(result.requirements).toEqual([]);
			expect(writer.files.map(({ path }) => path)).toContain(
				`${result.entries[0].target}/credential.json`,
			);
		});

		it('reads required and additional credentials once and writes each in selection order', async () => {
			const { exporter, finder } = makeExporter();
			finder.findReadableCredentialsByIdsForUser.mockResolvedValue([
				makeCredential({ id: 'cred_2' }),
				makeCredential(),
			]);

			const result = await exporter.export({
				user,
				requirements: [makeRequirement()],
				writer: new CapturingWriter(),
				credentialExportPolicy: 'no-values',
				additionalCredentialIds: ['cred_2', 'cred_1', 'cred_2'],
			});

			expect(finder.findReadableCredentialsByIdsForUser).toHaveBeenCalledExactlyOnceWith(
				['cred_1', 'cred_2'],
				user,
			);
			expect(result.entries.map(({ id }) => id)).toEqual(['cred_1', 'cred_2']);
			expect(result.requirements.map(({ id }) => id)).toEqual(['cred_1']);
		});

		it('fails for a selected credential that the user cannot read', async () => {
			const { exporter, finder } = makeExporter();
			finder.findReadableCredentialsByIdsForUser.mockResolvedValue([]);
			const writer = new CapturingWriter();

			await expect(
				exporter.export({
					user,
					requirements: [],
					writer,
					credentialExportPolicy: 'no-values',
					additionalCredentialIds: ['cred_1'],
				}),
			).rejects.toThrow('You cannot read the credential');
			expect(writer.files).toEqual([]);
		});
	});

	describe('with `omitCredentialsOutsideExportedProjects`', () => {
		const ownedBy = (projectId: string) =>
			makeCredential({ shared: [{ role: 'credential:owner', projectId }] as never });
		const exportWith = async (credential: CredentialsEntity) => {
			const { exporter, finder } = makeExporter();
			finder.findReadableCredentialsByIdsForUser.mockResolvedValue([credential]);
			const writer = new CapturingWriter();
			const result = await exporter.export({
				user,
				requirements: [makeRequirement()],
				writer,
				credentialExportPolicy: 'no-values',
				projectTargetsById: new Map([['proj-1', 'projects/alpha-proj-1']]),
				omitCredentialsOutsideExportedProjects: true,
			});
			return { result, writer };
		};
		const requirementRow = {
			id: 'cred_1',
			name: 'My Credential',
			type: 'httpHeaderAuth',
			usedBy: [{ kind: 'workflow', id: 'wf-1' }],
		};

		it('writes a credential of an exported project under the folder of that project', async () => {
			const { result, writer } = await exportWith(ownedBy('proj-1'));

			expect(result.entries).toEqual([
				{
					id: 'cred_1',
					name: 'My Credential',
					target: 'projects/alpha-proj-1/credentials/my-credential-cred_1',
				},
			]);
			expect(result.requirements).toEqual([requirementRow]);
			expect(writer.files).toHaveLength(1);
		});

		it.each([
			['another project owns', () => ownedBy('proj-2')],
			['no project owns', () => makeCredential()],
		])(
			'keeps the requirement row and writes no file for a credential that %s',
			async (_, makeOwned) => {
				const { result, writer } = await exportWith(makeOwned());

				expect(result.entries).toEqual([]);
				expect(result.requirements).toEqual([requirementRow]);
				expect(writer.files).toEqual([]);
				expect(writer.directories).toEqual([]);
			},
		);
	});

	describe('empty input', () => {
		it('returns empty result and writes nothing when given no requirements', async () => {
			const { exporter, finder } = makeExporter();
			const writer = new CapturingWriter();

			const result = await exporter.export({
				user,
				requirements: [],
				writer,
				credentialExportPolicy: 'expressions-and-settings',
			});

			expect(result).toEqual({ entries: [], requirements: [] });
			expect(writer.files).toEqual([]);
			expect(writer.directories).toEqual([]);
			expect(finder.findReadableCredentialsByIdsForUser).not.toHaveBeenCalled();
		});
	});

	describe('description', () => {
		const exportDescription = async (description: string | null) => {
			const { exporter, finder } = makeExporter();
			finder.findReadableCredentialsByIdsForUser.mockResolvedValue([
				makeCredential({ description }),
			]);
			const writer = new CapturingWriter();

			await exporter.export({
				user,
				requirements: [makeRequirement()],
				writer,
				credentialExportPolicy: 'no-values',
			});

			return jsonParse<Record<string, unknown>>(writer.files[0].content);
		};

		it('writes the description', async () => {
			expect(await exportDescription('Prod key')).toMatchObject({ description: 'Prod key' });
		});

		it('writes null for an empty description, so an import can clear it', async () => {
			expect(await exportDescription(null)).toMatchObject({ description: null });
		});
	});

	describe('happy path', () => {
		it('writes one accessible credential to its slugged folder and emits matching entry + requirement', async () => {
			const { exporter, finder } = makeExporter();
			finder.findReadableCredentialsByIdsForUser.mockResolvedValue([makeCredential()]);
			const writer = new CapturingWriter();

			const result = await exporter.export({
				user,
				requirements: [makeRequirement()],
				writer,
				credentialExportPolicy: 'expressions-and-settings',
			});

			expect(finder.findReadableCredentialsByIdsForUser).toHaveBeenCalledWith(['cred_1'], user);

			expect(result.entries).toEqual([
				{ id: 'cred_1', name: 'My Credential', target: 'credentials/my-credential-cred_1' },
			]);
			expect(result.requirements).toEqual([
				{
					id: 'cred_1',
					name: 'My Credential',
					type: 'httpHeaderAuth',
					usedBy: [{ kind: 'workflow', id: 'wf-1' }],
				},
			]);

			expect(writer.directories).toEqual(['credentials/my-credential-cred_1']);
			expect(writer.files).toHaveLength(1);
			expect(writer.files[0].path).toBe('credentials/my-credential-cred_1/credential.json');

			const parsed = jsonParse<Record<string, unknown>>(writer.files[0].content);
			// A literal secret stays behind. The file names its field, never its value.
			expect(parsed).toEqual({
				id: 'cred_1',
				name: 'My Credential',
				type: 'httpHeaderAuth',
				description: null,
				omittedFields: ['apiKey'],
			});
			expect(writer.files[0].content).not.toContain('literal-secret');
		});

		it('dedupes by credential id and aggregates workflow consumers when requirements come from multiple workflows', async () => {
			const { exporter, finder } = makeExporter();
			finder.findReadableCredentialsByIdsForUser.mockResolvedValue([makeCredential()]);
			const writer = new CapturingWriter();

			const result = await exporter.export({
				user,
				requirements: [
					makeRequirement({ workflowId: 'wf-a' }),
					makeRequirement({ workflowId: 'wf-b' }),
					makeRequirement({ workflowId: 'wf-a' }),
				],
				writer,
				credentialExportPolicy: 'expressions-and-settings',
			});

			expect(finder.findReadableCredentialsByIdsForUser).toHaveBeenCalledTimes(1);
			expect(result.entries).toEqual([
				{ id: 'cred_1', name: 'My Credential', target: 'credentials/my-credential-cred_1' },
			]);
			expect(result.requirements).toEqual([
				{
					id: 'cred_1',
					name: 'My Credential',
					type: 'httpHeaderAuth',
					usedBy: [
						{ kind: 'workflow', id: 'wf-a' },
						{ kind: 'workflow', id: 'wf-b' },
					],
				},
			]);
			expect(writer.files).toHaveLength(1);
		});

		it('disambiguates targets when two credentials share a name', async () => {
			const { exporter, finder } = makeExporter();
			finder.findReadableCredentialsByIdsForUser.mockResolvedValue([
				makeCredential({ id: 'cred_b', name: 'Same Name' }),
				makeCredential({ id: 'cred_a', name: 'Same Name' }),
			]);
			const writer = new CapturingWriter();

			const result = await exporter.export({
				user,
				requirements: [
					makeRequirement({ credentialId: 'cred_a', credentialName: 'Same Name' }),
					makeRequirement({ credentialId: 'cred_b', credentialName: 'Same Name' }),
				],
				writer,
				credentialExportPolicy: 'expressions-and-settings',
			});

			expect(finder.findReadableCredentialsByIdsForUser).toHaveBeenCalledExactlyOnceWith(
				['cred_a', 'cred_b'],
				user,
			);
			const targets = result.entries.map((e) => e.target);
			expect(targets).toEqual(['credentials/same-name-cred_a', 'credentials/same-name-cred_b']);

			const writtenPaths = writer.files.map((f) => f.path);
			expect(writtenPaths).toContain('credentials/same-name-cred_a/credential.json');
			expect(writtenPaths).toContain('credentials/same-name-cred_b/credential.json');
		});

		it('emits a requirements-only entry when the credential is unfindable for the caller', async () => {
			// The finder omits both missing and unreadable credentials.
			const { exporter, finder } = makeExporter();
			finder.findReadableCredentialsByIdsForUser.mockResolvedValue([]);
			const writer = new CapturingWriter();

			const result = await exporter.export({
				user,
				requirements: [
					makeRequirement({
						credentialId: 'cred_unavailable',
						credentialName: 'Stale node name',
						credentialType: 'httpHeaderAuth',
						workflowId: 'wf-1',
					}),
				],
				writer,
				credentialExportPolicy: 'expressions-and-settings',
			});

			expect(finder.findReadableCredentialsByIdsForUser).toHaveBeenCalledWith(
				['cred_unavailable'],
				user,
			);

			expect(result.entries).toEqual([]);
			expect(result.requirements).toEqual([
				{
					id: 'cred_unavailable',
					name: 'Stale node name',
					type: 'httpHeaderAuth',
					usedBy: [{ kind: 'workflow', id: 'wf-1' }],
				},
			]);
			expect(writer.files).toEqual([]);
			expect(writer.directories).toEqual([]);
		});

		it('handles a mix of accessible and unavailable requirements in one call', async () => {
			const { exporter, finder } = makeExporter();
			finder.findReadableCredentialsByIdsForUser.mockResolvedValue([makeCredential()]);
			const writer = new CapturingWriter();

			const result = await exporter.export({
				user,
				requirements: [
					makeRequirement({ credentialId: 'cred_1', workflowId: 'wf-1' }),
					makeRequirement({
						credentialId: 'cred_unavailable',
						credentialName: 'Unavailable',
						credentialType: 'slackOAuth2Api',
						workflowId: 'wf-1',
					}),
				],
				writer,
				credentialExportPolicy: 'expressions-and-settings',
			});

			expect(result.entries).toEqual([
				{ id: 'cred_1', name: 'My Credential', target: 'credentials/my-credential-cred_1' },
			]);
			expect(result.requirements).toEqual([
				{
					id: 'cred_1',
					name: 'My Credential',
					type: 'httpHeaderAuth',
					usedBy: [{ kind: 'workflow', id: 'wf-1' }],
				},
				{
					id: 'cred_unavailable',
					name: 'Unavailable',
					type: 'slackOAuth2Api',
					usedBy: [{ kind: 'workflow', id: 'wf-1' }],
				},
			]);
			expect(writer.files).toHaveLength(1);
		});
	});

	describe('credential data policy', () => {
		it('bundles only expression values under expressions-and-settings', async () => {
			const { exporter, finder } = makeExporter();
			finder.findReadableCredentialsByIdsForUser.mockResolvedValue([
				makeCredential({
					data: await encryptedData({
						name: 'X-Api-Key',
						value: '={{ $secrets.api.key }}',
					}),
				}),
			]);
			const writer = new CapturingWriter();

			await exporter.export({
				user,
				requirements: [makeRequirement()],
				writer,
				credentialExportPolicy: 'expressions-and-settings',
			});

			const parsed = jsonParse<Record<string, unknown>>(writer.files[0].content);
			expect(parsed.data).toEqual({ value: '={{ $secrets.api.key }}' });
			expect(writer.files[0].content).not.toContain('X-Api-Key');
		});

		it('keeps the older file shape under expression-values-only', async () => {
			const { exporter, finder, credentialTypes } = makeExporter();
			credentialTypes.recognizes.mockReturnValue(true);
			credentialTypes.getProperties.mockReturnValue(
				{
					...postgresLikeCredentialType,
					properties: [
						...postgresLikeCredentialType.properties,
						{ displayName: 'Port', name: 'port', type: 'number' as const, default: 5432 },
					],
				}.properties,
			);
			finder.findReadableCredentialsByIdsForUser.mockResolvedValue([
				makeCredential({
					type: 'postgres',
					data: await encryptedData({ host: '={{ $secrets.db.host }}', port: 5433, ssl: true }),
				}),
			]);
			const writer = new CapturingWriter();

			await exporter.export({
				user,
				requirements: [makeRequirement({ credentialType: 'postgres' })],
				writer,
				credentialExportPolicy: 'expression-values-only',
			});

			const parsed = jsonParse<Record<string, unknown>>(writer.files[0].content);
			expect(parsed.data).toEqual({ host: '={{ $secrets.db.host }}' });
			expect(parsed).not.toHaveProperty('omittedFields');
			expect(parsed.dataIsComplete).toBe(false);
		});

		it.each<CredentialExportPolicy>(['expression-values-only', 'expressions-and-settings'])(
			'writes no values under %s for a credential the user cannot update',
			async (credentialExportPolicy) => {
				const { exporter, finder } = makeExporter();
				const data = await encryptedData({ value: '={{ $secrets.api.key }}' });
				// Decrypting the read-only credential would fail the export.
				finder.findReadableCredentialsByIdsForUser.mockImplementation(async (ids) =>
					ids.map((id) =>
						makeCredential({
							id,
							name: id,
							data: id === 'cred_editable' ? data : 'not-ciphertext',
						}),
					),
				);
				finder.findCredentialIdsWithScopeForUser.mockImplementation(
					async (ids, _user, scopes) =>
						new Set(
							isEqual(scopes, ['credential:read', 'credential:update'])
								? ids.filter((id) => id === 'cred_editable')
								: ids,
						),
				);
				const writer = new CapturingWriter();

				await exporter.export({
					user,
					requirements: [
						makeRequirement({ credentialId: 'cred_editable' }),
						makeRequirement({ credentialId: 'cred_read_only' }),
					],
					writer,
					credentialExportPolicy,
				});

				const files = writer.files.map(({ content }) =>
					jsonParse<Record<string, unknown>>(content),
				);
				expect(files.find(({ id }) => id === 'cred_editable')?.data).toEqual({
					value: '={{ $secrets.api.key }}',
				});
				expect(files.find(({ id }) => id === 'cred_read_only')).toEqual({
					id: 'cred_read_only',
					name: 'cred_read_only',
					type: 'httpHeaderAuth',
					description: null,
				});
			},
		);

		it('writes no data and never decrypts under no-values', async () => {
			const { exporter, finder } = makeExporter();
			finder.findReadableCredentialsByIdsForUser.mockResolvedValue([
				makeCredential({ data: 'not-ciphertext' }),
			]);
			const writer = new CapturingWriter();

			await exporter.export({
				user,
				requirements: [makeRequirement()],
				writer,
				credentialExportPolicy: 'no-values',
			});

			expect(jsonParse<Record<string, unknown>>(writer.files[0].content)).toEqual({
				id: 'cred_1',
				name: 'My Credential',
				type: 'httpHeaderAuth',
				description: null,
			});
		});

		it('fails the export when credential data cannot be decrypted', async () => {
			const { exporter, finder } = makeExporter();
			finder.findReadableCredentialsByIdsForUser.mockResolvedValue([
				makeCredential({ data: 'not-ciphertext' }),
			]);
			const writer = new CapturingWriter();

			await expect(
				exporter.export({
					user,
					requirements: [makeRequirement()],
					writer,
					credentialExportPolicy: 'expressions-and-settings',
				}),
			).rejects.toThrow(CredentialDataError);
		});
	});

	describe('settings', () => {
		const postgresWithPort = {
			...postgresLikeCredentialType,
			properties: [
				...postgresLikeCredentialType.properties,
				{ displayName: 'Port', name: 'port', type: 'number' as const, default: 5432 },
				...DOMAIN_RESTRICTION_FIELDS,
			],
		};

		async function exportPostgresLike(
			data: ICredentialDataDecryptedObject,
			{
				policy = 'expressions-and-settings',
				recognized = true,
			}: { policy?: CredentialExportPolicy; recognized?: boolean } = {},
		) {
			const { exporter, finder, credentialTypes } = makeExporter();
			credentialTypes.recognizes.mockReturnValue(recognized);
			credentialTypes.getProperties.mockReturnValue(postgresWithPort.properties);
			finder.findReadableCredentialsByIdsForUser.mockResolvedValue([
				makeCredential({ type: 'postgres', data: await encryptedData(data) }),
			]);
			const writer = new CapturingWriter();

			await exporter.export({
				user,
				requirements: [makeRequirement({ credentialType: 'postgres' })],
				writer,
				credentialExportPolicy: policy,
			});

			return {
				content: writer.files[0].content,
				parsed: jsonParse<{
					data?: Record<string, unknown>;
					omittedFields?: string[];
					dataIsComplete?: boolean;
				}>(writer.files[0].content),
			};
		}

		it('exports settings and expressions, and names the fields that stay behind', async () => {
			const { content, parsed } = await exportPostgresLike({
				host: 'db.internal',
				password: 'plain-secret',
				user: '={{ $vars.DB_USER }}',
				port: 6543,
				allowUnauthorizedCerts: false,
				ssl: 'require',
			});

			expect(parsed.data).toEqual({
				user: '={{ $vars.DB_USER }}',
				port: 6543,
				ssl: 'require',
				allowUnauthorizedCerts: false,
			});
			expect(parsed.omittedFields).toEqual(['host', 'password']);
			expect(parsed.dataIsComplete).toBe(false);
			expect(content).not.toContain('db.internal');
			expect(content).not.toContain('plain-secret');
		});

		it('exports settings when the credential has no expression', async () => {
			const { parsed } = await exportPostgresLike({ ssl: 'require', port: 5432 });

			expect(parsed.data).toEqual({ ssl: 'require', port: 5432 });
			expect(parsed.omittedFields).toBeUndefined();
			expect(parsed.dataIsComplete).toBe(true);
		});

		it('exports the allowed domains list together with its mode', async () => {
			const { parsed } = await exportPostgresLike({
				allowedHttpRequestDomains: 'domains',
				allowedDomains: 'api.example.com',
				password: 'plain-secret',
			});

			expect(parsed.data).toEqual({
				allowedHttpRequestDomains: 'domains',
				allowedDomains: 'api.example.com',
			});
			expect(parsed.omittedFields).toEqual(['password']);
		});

		it('keeps the allowed domains list back when the mode does not use it', async () => {
			const { parsed } = await exportPostgresLike({
				allowedHttpRequestDomains: 'all',
				allowedDomains: 'api.example.com',
			});

			expect(parsed.data).toEqual({ allowedHttpRequestDomains: 'all' });
			expect(parsed.omittedFields).toEqual(['allowedDomains']);
		});

		it('adds nothing under no-values', async () => {
			const { parsed } = await exportPostgresLike(
				{ ssl: 'require', caCertificate: '={{ $secrets.ca }}' },
				{ policy: 'no-values' },
			);

			expect(parsed.data).toBeUndefined();
			expect(parsed.omittedFields).toBeUndefined();
		});

		it('exports only expressions when the credential type is not recognized', async () => {
			const { parsed } = await exportPostgresLike(
				{ ssl: 'require', caCertificate: '={{ $secrets.ca }}' },
				{ recognized: false },
			);

			expect(parsed.data).toEqual({ caCertificate: '={{ $secrets.ca }}' });
			expect(parsed.omittedFields).toEqual(['ssl']);
		});

		it('does not export a setting value that the field cannot hold', async () => {
			const { parsed } = await exportPostgresLike({
				ssl: 'hunter2',
				allowUnauthorizedCerts: 'false',
				port: '5432',
				caCertificate: '={{ $secrets.ca }}',
			});

			expect(parsed.data).toEqual({ caCertificate: '={{ $secrets.ca }}' });
			expect(parsed.omittedFields).toEqual(['allowUnauthorizedCerts', 'port', 'ssl']);
		});
	});
});
