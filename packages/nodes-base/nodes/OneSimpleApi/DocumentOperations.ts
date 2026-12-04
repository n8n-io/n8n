import { requestPath } from 'n8n-workflow';

import type { OsaOperation } from './AdditionalOperations';

const documentId = { name: 'id', label: 'Document ID', required: true, inPath: true } as const;
const definition = [
	{ name: 'title', label: 'Title', required: true },
	{ name: 'recipients', label: 'Recipients', type: 'json', required: true },
	{ name: 'fields', label: 'Signature Fields', type: 'json' },
	{ name: 'append_signing_record', label: 'Append Signing Record', type: 'boolean' },
	{ name: 'expires_at', label: 'Expires At' },
	{ name: 'webhook_url', label: 'Webhook URL' },
	{ name: 'webhook_secret', label: 'Webhook Secret', sensitive: true },
] as const;
const idempotency = {
	name: 'idempotencyKey',
	label: 'Idempotency Key',
	required: true,
	header: 'Idempotency-Key',
} as const;
const url = { name: 'url', label: 'File URL', required: true } as const;

export const documentActions: Record<string, readonly OsaOperation[]> = {
	pdfSigning: [
		{
			label: 'Cancel Document',
			value: 'cancelDocument',
			method: 'POST',
			path: ({ id }) => requestPath`/pdf/signing/${id}/cancel`,
			fields: [documentId],
		},
		{
			label: 'Create Draft From Binary PDF',
			value: 'createDraftFromBinaryPdf',
			method: 'POST',
			path: () => requestPath`/pdf/signing`,
			fields: [
				idempotency,
				{ name: 'pdf', label: 'Input Binary Field', required: true, binaryInput: true },
				...definition,
			],
		},
		{
			label: 'Create Draft From Stored PDF',
			value: 'createDraftFromStoredPdf',
			method: 'POST',
			path: () => requestPath`/pdf/signing`,
			fields: [
				idempotency,
				{ name: 'file_id', label: 'Stored PDF File ID', type: 'number', required: true },
				...definition,
			],
		},
		{
			label: 'Download Final PDF',
			value: 'downloadFinalPdf',
			method: 'GET',
			path: ({ id }) => requestPath`/pdf/signing/${id}/files/final`,
			fields: [documentId],
			binary: true,
			binaryName: 'final.pdf',
		},
		{
			label: 'Download Original PDF',
			value: 'downloadOriginalPdf',
			method: 'GET',
			path: ({ id }) => requestPath`/pdf/signing/${id}/files/original`,
			fields: [documentId],
			binary: true,
			binaryName: 'original.pdf',
		},
		{
			label: 'Download Signing Record Preview',
			value: 'downloadSigningRecordPreview',
			method: 'GET',
			path: ({ id }) => requestPath`/pdf/signing/${id}/files/record-preview`,
			fields: [documentId],
			binary: true,
			binaryName: 'signing-record-preview.pdf',
		},
		{
			label: 'Finalize Document',
			value: 'finalizeDocument',
			method: 'POST',
			path: ({ id }) => requestPath`/pdf/signing/${id}/finalize`,
			fields: [documentId],
		},
		{
			label: 'Get Audit Record',
			value: 'getAuditRecord',
			method: 'GET',
			path: ({ id }) => requestPath`/pdf/signing/${id}/files/audit`,
			fields: [documentId],
		},
		{
			label: 'Get Document',
			value: 'getDocument',
			method: 'GET',
			path: ({ id }) => requestPath`/pdf/signing/${id}`,
			fields: [documentId],
		},
		{
			label: 'List Documents',
			value: 'listDocuments',
			method: 'GET',
			path: () => requestPath`/pdf/signing`,
			fields: [
				{ name: 'search', label: 'Search' },
				{ name: 'page', label: 'Page', type: 'number' },
			],
		},
		{
			label: 'Resend Invitation',
			value: 'resendInvitation',
			method: 'POST',
			path: ({ id, recipientId }) =>
				requestPath`/pdf/signing/${id}/recipients/${recipientId}/resend`,
			fields: [
				documentId,
				{ name: 'recipientId', label: 'Recipient ID', required: true, inPath: true },
			],
		},
		{
			label: 'Send Document',
			value: 'sendDocument',
			method: 'POST',
			path: ({ id }) => requestPath`/pdf/signing/${id}/send`,
			fields: [documentId],
		},
		{
			label: 'Update Draft',
			value: 'updateDraft',
			method: 'PATCH',
			path: ({ id }) => requestPath`/pdf/signing/${id}`,
			fields: [documentId, ...definition],
		},
	],
	fileManagement: [
		{
			label: 'Delete File',
			value: 'deleteFile',
			method: 'DELETE',
			path: () => requestPath`/files`,
			fields: [url],
		},
		{
			label: 'List Files',
			value: 'listFiles',
			method: 'GET',
			path: () => requestPath`/files`,
			fields: [
				{ name: 'status', label: 'Status' },
				{ name: 'page', label: 'Page', type: 'number' },
			],
		},
		{
			label: 'Renew Private Capture Link',
			value: 'renewPrivateCaptureLink',
			method: 'POST',
			path: () => requestPath`/files/capture-link`,
			fields: [url],
		},
	],
	imageRecipe: [
		{
			label: 'Delete Recipe',
			value: 'deleteRecipe',
			method: 'DELETE',
			path: ({ name }) => requestPath`/image-recipes/${name}`,
			fields: [{ name: 'name', label: 'Recipe Name', required: true, inPath: true }],
		},
		{
			label: 'List Recipes',
			value: 'listRecipes',
			method: 'GET',
			path: () => requestPath`/image-recipes`,
			fields: [],
		},
		{
			label: 'Save Recipe',
			value: 'saveRecipe',
			method: 'PUT',
			path: () => requestPath`/image-recipes`,
			fields: [
				{ name: 'name', label: 'Recipe Name', required: true },
				{ name: 'options', label: 'Transformation Options', type: 'json', required: true },
			],
		},
	],
};
