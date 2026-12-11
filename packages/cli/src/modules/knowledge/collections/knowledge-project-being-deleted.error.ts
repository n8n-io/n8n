import { BadRequestError } from '@n8n/errors';

/** An upload to a collection of a project that is being deleted. */
export class KnowledgeProjectBeingDeletedError extends BadRequestError {
	constructor() {
		super("This project is being deleted. Files can't be uploaded to its knowledge collections.");
	}
}
