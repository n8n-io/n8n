import { expr, input, insertRow, trigger, updateRows, workflow } from '../shared/workflow-nodes';

const createTicket = workflow('Support desk: Create ticket', [
	trigger([
		{ name: 'subject', type: 'string' },
		{ name: 'description', type: 'string' },
		{ name: 'requester', type: 'string' },
		{ name: 'priority', type: 'string' },
	]),
	insertRow('Insert ticket', 'tickets', {
		subject: expr(input('subject')),
		description: expr(input('description')),
		requester: expr(input('requester')),
		priority: expr(input('priority')),
		status: 'open',
		assignee: '',
	}),
]);

const updateTicket = workflow('Support desk: Update ticket', [
	trigger([
		{ name: 'ticketId', type: 'number' },
		{ name: 'status', type: 'string' },
		{ name: 'assignee', type: 'string' },
	]),
	updateRows('Update ticket', 'tickets', [{ column: 'id', value: expr(input('ticketId')) }], {
		status: expr(input('status')),
		assignee: expr(input('assignee')),
	}),
]);

const addComment = workflow('Support desk: Add comment', [
	trigger([
		{ name: 'ticketId', type: 'number' },
		{ name: 'author', type: 'string' },
		{ name: 'message', type: 'string' },
	]),
	insertRow('Insert comment', 'ticketComments', {
		ticketId: expr(input('ticketId')),
		author: expr(input('author')),
		message: expr(input('message')),
	}),
]);

export const supportDeskWorkflows = { createTicket, updateTicket, addComment };
