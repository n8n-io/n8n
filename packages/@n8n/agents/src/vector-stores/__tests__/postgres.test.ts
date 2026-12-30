import { describe, expect, it } from 'vitest';

import { PgVectorStore } from '../postgres';

describe('PgVectorStore constructor', () => {
	const connectionString = 'postgresql://db.example.invalid/test';

	it.each(['documents', 'support.faq_embeddings'])('accepts table name %s', (tableName) => {
		expect(() => new PgVectorStore('test-store', { connectionString, tableName })).not.toThrow();
	});

	it.each([
		'schema.',
		'.table',
		'a.b.c',
		'schema..table',
		'support.faq_embeddings;drop',
		'support.faq"embeddings',
	])('rejects invalid table name %s', (tableName) => {
		expect(() => new PgVectorStore('test-store', { connectionString, tableName })).toThrow(
			'Invalid PgVectorStore table name',
		);
	});
});
