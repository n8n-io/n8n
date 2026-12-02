import type { AppTemplateManifest } from '../app-template.schema';

export const clientIntakeManifest: AppTemplateManifest = {
	id: 'client-intake',
	name: 'Client intake',
	description: 'Collect new client details and move each one through a simple pipeline.',
	category: 'intake',
	defaultNamespace: 'intake',
	dataTables: [
		{
			ref: 'clients',
			name: 'Client intake',
			columns: [
				{ name: 'company', type: 'string' },
				{ name: 'contactName', type: 'string' },
				{ name: 'contactEmail', type: 'string' },
				{ name: 'service', type: 'string' },
				{ name: 'notes', type: 'string' },
				{ name: 'status', type: 'string' },
				{ name: 'owner', type: 'string' },
			],
		},
	],
	workflows: [{ ref: 'submitIntake' }, { ref: 'updateClient' }],
	bindings: [
		// The app reads the table. Only the workflows change it.
		{ key: 'clients', kind: 'dataTable', ref: 'clients', permissions: ['read'] },
		{ key: 'submitIntake', kind: 'workflow', ref: 'submitIntake' },
		{ key: 'updateClient', kind: 'workflow', ref: 'updateClient' },
	],
};
