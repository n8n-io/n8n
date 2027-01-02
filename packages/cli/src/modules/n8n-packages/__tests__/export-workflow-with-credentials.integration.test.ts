import { EventService } from '@n8n/backend-services';
import {
	createTeamProject,
	createWorkflow,
	shareWorkflowWithUsers,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import { Container } from '@n8n/di';
import { jsonParse, type INode } from 'n8n-workflow';

import type { RelayEventMap } from '@/events/maps/relay.event-map';

import { saveCredential } from '@test-integration/db/credentials';
import { createMember, createOwner } from '@test-integration/db/users';

import { N8nPackagesService } from '../n8n-packages.service';
import { readExport, type UnpackedEntry } from './utils/tar-support';
import {
	buildWorkflowReferencingCredential,
	buildWorkflowReferencingCredentialById,
	credentialNode,
} from './utils/test-builders';

const parseEntry = <T>(entries: UnpackedEntry[], name: string): T =>
	jsonParse<T>(entries.find((e) => e.name === name)!.content.toString());

beforeAll(async () => {
	await testModules.loadModules(['n8n-packages']);
	await testDb.init();
});

afterAll(async () => {
	await testDb.terminate();
});

beforeEach(async () => {
	await testDb.truncate([
		'WorkflowEntity',
		'SharedWorkflow',
		'CredentialsEntity',
		'SharedCredentials',
		'ProjectRelation',
		'Project',
	]);
});

describe('workflow package export — with credentials', () => {
	let service: N8nPackagesService;

	beforeAll(() => {
		service = Container.get(N8nPackagesService);
	});

	it('bundles a referenced credential and lists it in manifest.credentials + requirements', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Project A', owner);
		const credential = await saveCredential(
			{
				name: 'Header credential',
				type: 'httpHeaderAuth',
				data: { name: 'X-Auth', value: 'secret' },
				description: 'Header for the reporting API',
			},
			{ project, role: 'credential:owner' },
		);
		const workflow = await buildWorkflowReferencingCredential({
			name: 'Workflow with creds',
			project,
			credential,
		});

		const { stream } = await service.exportPackage({
			user: owner,
			workflowIds: [workflow.id],
			credentialExportPolicy: 'expressions-and-settings',
		});
		const { manifest, entries } = await readExport(stream);

		expect(manifest.credentials).toEqual([
			{
				id: credential.id,
				name: credential.name,
				target: expect.any(String) as string,
			},
		]);
		expect(manifest.requirements).toEqual({
			nodeTypes: expect.any(Array),
			credentials: [
				{
					id: credential.id,
					name: credential.name,
					type: 'httpHeaderAuth',
					usedBy: [{ kind: 'workflow', id: workflow.id }],
				},
			],
		});

		const credentialFile = entries.find(
			(e) => e.name === `${manifest.credentials![0].target}/credential.json`,
		);

		const parsed = jsonParse<Record<string, unknown>>(credentialFile!.content.toString());
		expect(parsed).toEqual({
			id: credential.id,
			name: credential.name,
			type: 'httpHeaderAuth',
			description: 'Header for the reporting API',
			omittedFields: ['name', 'value'],
		});
		// The file names the fields that stay behind, never their values.
		expect(credentialFile!.content.toString()).not.toContain('secret');
	});

	it('writes the credential names that the nodes hold into the workflow JSON, also in an inline sub-workflow', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Project A', owner);
		const credential = await saveCredential(
			{ name: 'Renamed credential', type: 'httpHeaderAuth', data: { name: 'X-Auth', value: 's' } },
			{ project, role: 'credential:owner' },
		);
		// Both nodes still carry the pre-rename label from the last workflow save.
		const staleNode = credentialNode({
			id: credential.id,
			name: 'Old credential name',
			type: credential.type,
		});
		const workflow = await createWorkflow(
			{
				name: 'Stale cred names',
				nodes: [
					staleNode,
					{
						id: 'n1',
						name: 'Execute Workflow',
						type: 'n8n-nodes-base.executeWorkflow',
						typeVersion: 1,
						position: [0, 0],
						parameters: {
							source: 'parameter',
							workflowJson: JSON.stringify({ nodes: [staleNode], connections: {} }),
						},
					},
				],
				connections: {},
			},
			project,
		);

		const { stream } = await service.exportPackage({ user: owner, workflowIds: [workflow.id] });
		const { manifest, entries } = await readExport(stream);
		const wf = parseEntry<{ nodes: INode[] }>(
			entries,
			`${manifest.workflows![0].target}/workflow.json`,
		);
		const inlineWf = jsonParse<{ nodes: INode[] }>(wf.nodes[1].parameters.workflowJson as string);
		const cred = parseEntry<{ name: string }>(
			entries,
			`${manifest.credentials![0].target}/credential.json`,
		);

		// The workflow keeps the name from its last save. The credential file has the current name.
		const savedReference = { id: credential.id, name: 'Old credential name' };
		expect(wf.nodes[0].credentials?.httpHeaderAuth).toEqual(savedReference);
		expect(inlineWf.nodes[0].credentials?.httpHeaderAuth).toEqual(savedReference);
		expect(cred.name).toBe('Renamed credential');
	});

	it('bundles only expression values under expressions-and-settings and no data under no-values', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Project A', owner);
		const credential = await saveCredential(
			{
				name: 'Expression credential',
				type: 'httpHeaderAuth',
				data: { name: 'X-Plaintext-Header', value: '={{ $secrets.api.key }}' },
			},
			{ project, role: 'credential:owner' },
		);
		const workflow = await buildWorkflowReferencingCredential({
			name: 'Workflow with expression creds',
			project,
			credential,
		});
		const exportWithPolicy = async (
			credentialExportPolicy: 'expressions-and-settings' | 'no-values',
		) => {
			const { stream } = await service.exportPackage({
				user: owner,
				workflowIds: [workflow.id],
				credentialExportPolicy,
			});
			const { manifest, entries } = await readExport(stream);
			const credentialFile = parseEntry<Record<string, unknown>>(
				entries,
				`${manifest.credentials![0].target}/credential.json`,
			);
			return { entries, credentialFile };
		};

		const withExpressions = await exportWithPolicy('expressions-and-settings');

		expect(Object.keys(withExpressions.credentialFile).sort()).toEqual([
			'data',
			'dataIsComplete',
			'description',
			'id',
			'name',
			'omittedFields',
			'type',
		]);
		expect(withExpressions.credentialFile.dataIsComplete).toBe(false);
		expect(withExpressions.credentialFile.data).toEqual({ value: '={{ $secrets.api.key }}' });
		expect(withExpressions.credentialFile.omittedFields).toEqual(['name']);
		// The literal field value must not appear anywhere in the archive.
		for (const entry of withExpressions.entries) {
			expect(entry.content.toString()).not.toContain('X-Plaintext-Header');
		}

		const { credentialFile } = await exportWithPolicy('no-values');

		expect(Object.keys(credentialFile).sort()).toEqual(['description', 'id', 'name', 'type']);
		expect(credentialFile.description).toBeNull();
	});

	it('bundles a credential used by two workflows once and reports both workflows in telemetry', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Project A', owner);
		const credential = await saveCredential(
			{
				name: 'Shared credential',
				type: 'httpHeaderAuth',
				data: { name: 'X-Auth', value: 'secret' },
			},
			{ project, role: 'credential:owner' },
		);

		const wfA = await buildWorkflowReferencingCredential({
			name: 'Workflow A',
			project,
			credential,
		});
		const wfB = await buildWorkflowReferencingCredential({
			name: 'Workflow B',
			project,
			credential,
		});

		const emit = vi.spyOn(Container.get(EventService), 'emit');
		const { stream } = await service.exportPackage({
			projectIds: [],
			user: owner,
			workflowIds: [wfA.id, wfB.id],
		});
		const { manifest, entries } = await readExport(stream);
		const events = emit.mock.calls.filter(([name]) => name === 'n8n-package-exported');
		expect(events).toHaveLength(1);
		const payload = events[0][1] as RelayEventMap['n8n-package-exported'];
		expect(payload).toMatchObject({
			counts: { workflows: 2, credentials: 1 },
			user: { id: owner.id },
		});
		expect(payload.workflowIds?.slice().sort()).toEqual([wfA.id, wfB.id].sort());
		expect(payload).not.toHaveProperty('projectIds');

		expect(manifest.credentials).toHaveLength(1);
		expect(manifest.credentials![0].id).toBe(credential.id);

		expect(manifest.requirements?.credentials).toHaveLength(1);
		expect(manifest.requirements!.credentials![0].usedBy).toHaveLength(2);
		expect(manifest.requirements!.credentials![0].usedBy).toEqual(
			expect.arrayContaining([
				{ kind: 'workflow', id: wfA.id },
				{ kind: 'workflow', id: wfB.id },
			]),
		);

		const credentialFiles = entries.filter((e) => e.name.endsWith('/credential.json'));
		expect(credentialFiles).toHaveLength(1);
	});

	it('lists orphan credential references in requirements without writing a file', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Project A', owner);

		const workflow = await buildWorkflowReferencingCredentialById({
			name: 'Workflow with orphan',
			project,
			credentialId: 'does-not-exist',
			credentialName: 'Stale cred name',
			credentialType: 'httpHeaderAuth',
		});

		const emit = vi.spyOn(Container.get(EventService), 'emit');
		const { stream } = await service.exportPackage({
			projectIds: [],
			user: owner,
			workflowIds: [workflow.id],
		});
		const { manifest, entries } = await readExport(stream);
		const events = emit.mock.calls.filter(([name]) => name === 'n8n-package-exported');
		expect(events).toHaveLength(1);
		const payload = events[0][1] as RelayEventMap['n8n-package-exported'];
		expect(payload.counts).toMatchObject({ workflows: 1, credentials: 0 });

		expect(manifest.credentials).toBeUndefined();
		expect(manifest.requirements).toEqual({
			nodeTypes: expect.any(Array),
			credentials: [
				{
					id: 'does-not-exist',
					name: 'Stale cred name',
					type: 'httpHeaderAuth',
					usedBy: [{ kind: 'workflow', id: workflow.id }],
				},
			],
		});

		const credentialFiles = entries.filter((e) => e.name.endsWith('/credential.json'));
		expect(credentialFiles).toEqual([]);
	});

	it('emits a requirements-only entry when the caller can read the workflow but not its credential', async () => {
		const owner = await createOwner();
		const ownerProject = await createTeamProject('Owner Project', owner);
		const credential = await saveCredential(
			{
				name: 'Owner-only credential',
				type: 'httpHeaderAuth',
				data: { name: 'X-Auth', value: 'secret' },
			},
			{ project: ownerProject, role: 'credential:owner' },
		);
		const workflow = await buildWorkflowReferencingCredential({
			name: 'Shared workflow with private cred',
			project: ownerProject,
			credential,
		});

		const sharee = await createMember();
		await shareWorkflowWithUsers(workflow, [sharee]);

		// The sharee can reach the workflow via the direct share, but the
		// credential was never shared with them. The export must still succeed,
		// recording the credential as a requirement using the name+type carried
		// in the workflow JSON.
		const { stream } = await service.exportPackage({
			user: sharee,
			workflowIds: [workflow.id],
		});
		const { manifest, entries } = await readExport(stream);

		expect(manifest.credentials).toBeUndefined();
		expect(manifest.requirements).toEqual({
			nodeTypes: expect.any(Array),
			credentials: [
				{
					id: credential.id,
					name: credential.name,
					type: 'httpHeaderAuth',
					usedBy: [{ kind: 'workflow', id: workflow.id }],
				},
			],
		});

		const credentialFiles = entries.filter((e) => e.name.endsWith('/credential.json'));
		expect(credentialFiles).toEqual([]);
	});
});
