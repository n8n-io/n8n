import type { Logger } from '@n8n/backend-common';
import { mock } from 'vitest-mock-extended';

import type { CredentialTypes } from '@/credential-types';
import type { NodeTypes } from '@/node-types';

import type { WorkflowSerializer } from '../../entities/workflow/workflow.serializer';
import type { PackageReader } from '../../io/package-reader';
import { N8nPackageParser } from '../n8n-package-parser';

const parser = new N8nPackageParser(
	mock<Logger>(),
	mock<NodeTypes>(),
	mock<WorkflowSerializer>(),
	mock<CredentialTypes>(),
);
const manifest = { sourceId: 'source', sourceN8nVersion: '3.6.0' };

it.each(['1', '2', '3'])('keeps production format %s available', async (packageFormatVersion) => {
	const reader = mock<PackageReader>();
	reader.readManifest.mockResolvedValue({ ...manifest, packageFormatVersion });
	await expect(parser.getManifest(reader)).resolves.toEqual({ ...manifest, packageFormatVersion });
});

it.each(['4', '99', '999999'])(
	'rejects unsupported format %s before reading any entity',
	async (packageFormatVersion) => {
		const reader = mock<PackageReader>();
		reader.readManifest.mockResolvedValue({ packageFormatVersion, futureField: true });
		for (const method of [
			'getManifest',
			'getWorkflows',
			'getAgents',
			'getSkills',
			'getProjects',
		] as const) {
			await expect(parser[method](reader)).rejects.toThrow(
				`Package format ${packageFormatVersion} is not supported. Update the destination n8n instance`,
			);
		}
		expect(reader.readFile).not.toHaveBeenCalled();
	},
);

it.each([7, 1024 * 1024])('rejects a %i-digit format version as malformed', async (length) => {
	const reader = mock<PackageReader>();
	reader.readManifest.mockResolvedValue({ ...manifest, packageFormatVersion: '9'.repeat(length) });
	const error: unknown = await parser.getManifest(reader).catch((error: unknown) => error);
	if (!(error instanceof Error)) throw new Error('Expected the manifest to be rejected');
	expect(error.message.length).toBe(34);
	expect(error.message).toBe('Package manifest failed validation');
});

it.each([undefined, null, 3, '', 'v3', '03', {}, []])(
	'distinguishes malformed version %j from an unsupported format',
	async (packageFormatVersion) => {
		const reader = mock<PackageReader>();
		reader.readManifest.mockResolvedValue({ ...manifest, packageFormatVersion });
		await expect(parser.getManifest(reader)).rejects.toThrow('Package manifest failed validation');
	},
);

it('rejects snapshot payloads mislabeled as format 2', async () => {
	const reader = mock<PackageReader>();
	reader.readManifest.mockResolvedValue({
		...manifest,
		packageFormatVersion: '2',
		selectedSkillIds: ['skill'],
		skills: [{ id: 'skill', name: 'Skill', target: 'skills/skill' }],
	});
	reader.readFile.mockResolvedValue(
		Buffer.from(
			JSON.stringify({
				id: 'skill',
				scope: 'project',
				snapshots: [{ versionId: 'a3f66800-1111-4111-8111-000000000001' }],
			}),
		),
	);
	await expect(parser.getSkills(reader)).rejects.toThrow('failed schema validation');
});
