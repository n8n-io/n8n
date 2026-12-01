import type { AppTemplateManifest } from '../app-template.schema';

export const approvalPortalManifest: AppTemplateManifest = {
	id: 'approval-portal',
	name: 'Approval portal',
	description: 'Collect requests and let a reviewer approve or reject each one.',
	category: 'approvals',
	defaultNamespace: 'approvals',
	dataTables: [
		{
			ref: 'requests',
			name: 'Approval requests',
			columns: [
				{ name: 'title', type: 'string' },
				{ name: 'details', type: 'string' },
				{ name: 'requester', type: 'string' },
				{ name: 'status', type: 'string' },
				{ name: 'decidedAt', type: 'date' },
			],
		},
	],
	workflows: [{ ref: 'submitRequest' }, { ref: 'decideRequest' }],
	bindings: [
		// The app reads the table. Only the workflows change it.
		{ key: 'requests', kind: 'dataTable', ref: 'requests', permissions: ['read'] },
		{ key: 'submitRequest', kind: 'workflow', ref: 'submitRequest' },
		{ key: 'decideRequest', kind: 'workflow', ref: 'decideRequest' },
	],
};
