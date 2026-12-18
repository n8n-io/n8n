import { credentialIdsOfOtherProjects } from '../base-branch-files';

describe('credentialIdsOfOtherProjects', () => {
	const paths = [
		'n8n/manifest.json',
		'n8n/credentials/shared-c3/credential.json',
		'n8n/projects/alpha-p1/credentials/own-c1/credential.json',
		'n8n/projects/beta-p2/credentials/key-c2/credential.json',
		'n8n/projects/beta-p2/credentials/key-c2/notes.json',
		'n8n/projects/gamma-p10/credentials/other-c4/credential.json',
		'n8n/projects/beta-p2/workflows/sync-w2/workflow.json',
	];

	it('lists the credentials in the folders of other projects', () => {
		expect(credentialIdsOfOtherProjects(paths, { exportRoot: 'n8n', projectId: 'p1' })).toEqual(
			new Set(['c2', 'c4']),
		);
	});

	it('does not take a project whose id only starts like the id of another', () => {
		expect(credentialIdsOfOtherProjects(paths, { exportRoot: 'n8n', projectId: 'p10' })).toEqual(
			new Set(['c1', 'c2']),
		);
	});

	it('leaves out a credential in the shared folder and a path outside the package', () => {
		expect(
			credentialIdsOfOtherProjects(
				['n8n/credentials/shared-c3/credential.json', 'other/projects/beta-p2/x.json'],
				{ exportRoot: 'n8n', projectId: 'p1' },
			),
		).toEqual(new Set());
	});
});
