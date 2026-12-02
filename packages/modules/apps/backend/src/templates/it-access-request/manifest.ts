import type { AppTemplateManifest } from '../app-template.schema';

export const itAccessRequestManifest: AppTemplateManifest = {
	id: 'it-access-request',
	name: 'IT access request',
	description:
		'Employees ask for access to a tool, a manager decides, IT marks it granted, and every step is logged.',
	category: 'approvals',
	defaultNamespace: 'it-access',
	dataTables: [
		{
			ref: 'accessRequests',
			name: 'Access requests',
			columns: [
				{ name: 'requester', type: 'string' },
				{ name: 'system', type: 'string' },
				{ name: 'accessLevel', type: 'string' },
				{ name: 'justification', type: 'string' },
				{ name: 'status', type: 'string' },
				{ name: 'reviewer', type: 'string' },
				{ name: 'decidedAt', type: 'date' },
				{ name: 'grantedAt', type: 'date' },
			],
		},
		{
			ref: 'accessEvents',
			name: 'Access audit log',
			columns: [
				{ name: 'requestId', type: 'number' },
				{ name: 'action', type: 'string' },
				{ name: 'actor', type: 'string' },
			],
		},
	],
	workflows: [{ ref: 'submitRequest' }, { ref: 'decideRequest' }, { ref: 'markGranted' }],
	bindings: [
		// The app reads the tables. Only the workflows change them.
		{ key: 'requests', kind: 'dataTable', ref: 'accessRequests', permissions: ['read'] },
		{ key: 'events', kind: 'dataTable', ref: 'accessEvents', permissions: ['read'] },
		{ key: 'submitRequest', kind: 'workflow', ref: 'submitRequest' },
		{ key: 'decideRequest', kind: 'workflow', ref: 'decideRequest' },
		{ key: 'markGranted', kind: 'workflow', ref: 'markGranted' },
	],
};
