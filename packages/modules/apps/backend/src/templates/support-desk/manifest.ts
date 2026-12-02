import type { AppTemplateManifest } from '../app-template.schema';

export const supportDeskManifest: AppTemplateManifest = {
	id: 'support-desk',
	name: 'Support desk',
	description:
		'Collect tickets, assign them, track their status, and keep a comment thread on each one.',
	category: 'support',
	defaultNamespace: 'support',
	dataTables: [
		{
			ref: 'tickets',
			name: 'Support tickets',
			columns: [
				{ name: 'subject', type: 'string' },
				{ name: 'description', type: 'string' },
				{ name: 'requester', type: 'string' },
				{ name: 'priority', type: 'string' },
				{ name: 'status', type: 'string' },
				{ name: 'assignee', type: 'string' },
			],
		},
		{
			ref: 'ticketComments',
			name: 'Ticket comments',
			columns: [
				{ name: 'ticketId', type: 'number' },
				{ name: 'author', type: 'string' },
				{ name: 'message', type: 'string' },
			],
		},
	],
	workflows: [{ ref: 'createTicket' }, { ref: 'updateTicket' }, { ref: 'addComment' }],
	bindings: [
		// The app reads the tables. Only the workflows change them.
		{ key: 'tickets', kind: 'dataTable', ref: 'tickets', permissions: ['read'] },
		{ key: 'comments', kind: 'dataTable', ref: 'ticketComments', permissions: ['read'] },
		{ key: 'createTicket', kind: 'workflow', ref: 'createTicket' },
		{ key: 'updateTicket', kind: 'workflow', ref: 'updateTicket' },
		{ key: 'addComment', kind: 'workflow', ref: 'addComment' },
	],
};
