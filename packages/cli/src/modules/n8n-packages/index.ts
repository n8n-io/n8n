// The public entry of the n8n-packages module. Code outside the module imports from here.
// Older imports of internal files are legacy: move them here when you change them.
export { CUSTOM_FIELDS_FILE, FORMAT_VERSION, MANIFEST_FILE } from './spec/constants';
export {
	packageSkillName,
	serializedVersionedSkillSchema,
} from './spec/serialized/skill-snapshot.schema';
export type { PackageManifest } from './spec/manifest.schema';
export type { PackageRequirements } from './spec/requirements.schema';
export { PackageImportConfig } from './n8n-packages.config';
export { DataTableRequirementsExtractor } from './entities/data-table/data-table-requirements.extractor';
export {
	PackageDirectoryInventoryReader,
	type PackageDirectoryInventory,
	type PackageFileSource,
} from './io/directory/package-directory-inventory-reader';
export { gitBlobSha } from './io/hashing-package-writer';
export {
	SKILL_METADATA_FILE_NAME,
	skillMetadataFilePath,
} from './io/manifest-entry';
export { readSkillFiles } from './io/skill-files';
export { readWorkflowMetadataFile } from './io/workflow-metadata-file';
