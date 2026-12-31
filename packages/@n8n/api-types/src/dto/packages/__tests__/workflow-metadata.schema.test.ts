import { serializedWorkflowMetadataSchema } from '../workflow-metadata.schema';

describe('serializedWorkflowMetadataSchema', () => {
	it('rejects an empty published version id', () => {
		const metadata = { versionId: 'version-1', publishedVersionId: '' };

		expect(() => serializedWorkflowMetadataSchema.parse(metadata)).toThrow();
	});

	it('rejects a missing publishedVersionId, which is not the same as null', () => {
		expect(() => serializedWorkflowMetadataSchema.parse({ versionId: 'version-1' })).toThrow();
	});

	it('rejects a missing versionId', () => {
		expect(() => serializedWorkflowMetadataSchema.parse({ publishedVersionId: null })).toThrow();
	});
});
