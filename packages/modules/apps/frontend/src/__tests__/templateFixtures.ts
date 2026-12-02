import type { AppTemplateSummary } from '@n8n/api-types';

export const approvalPortal: AppTemplateSummary = {
	id: 'approval-portal',
	name: 'Approval portal',
	description: 'Collect requests and let a reviewer approve or reject each one.',
	category: 'approvals',
	includes: { dataTables: 1, workflows: 2 },
	dataTableNames: ['Approval requests'],
	workflowNames: ['Approval portal: Submit request', 'Approval portal: Decide request'],
};

export const supportDesk: AppTemplateSummary = {
	id: 'support-desk',
	name: 'Support desk',
	description: 'Collect tickets, assign them, and keep a comment thread on each one.',
	category: 'support',
	includes: { dataTables: 2, workflows: 3 },
	dataTableNames: ['Support tickets', 'Ticket comments'],
	workflowNames: [
		'Support desk: Create ticket',
		'Support desk: Update ticket',
		'Support desk: Add comment',
	],
};
