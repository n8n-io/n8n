/**
 * Node Definition Generation Utilities
 *
 * Exports functions for generating the node definitions that builder agents
 * read, and the Zod schemas that validate node parameters.
 * Used by both the build-time script and the runtime CLI service.
 */

export {
	// Types
	type NodeProperty,
	type NodeTypeDescription,
	type DiscriminatorCombination,
	type DiscriminatorTree,
	type VersionGroup,
	type OutputSchema,
	type JsonSchema,
	type ConfigTypeInfo,
	type DiscriminatedUnionResult,
	type DefinitionOptions,
	type DefinitionSection,
	type PropertyCommentOptions,
	// Core functions
	mapPropertyType,
	extractDiscriminatorCombinations,
	getPropertiesForCombination,
	propertyAppliesToVersion,
	filterPropertiesForVersion,
	generateDiscriminatedUnion,
	buildDiscriminatorTree,
	generatePropertyComment,
	generatePropertyJSDoc,
	generateNodeJSDoc,
	generatePropertyLine,
	groupVersionsByProperties,
	getHighestVersion,
	versionToTypeName,
	nodeNameToFileName,
	getPackageName,
	versionToFileName,
	// File generation
	generateSingleVersionTypeFile,
	generateVersionIndexFile,
	generateNodeTypeFile,
	generateIndexFile,
	// Split version generation (for nodes with discriminators)
	hasDiscriminatorPattern,
	planSplitVersionFiles,
	// Subnode utilities
	extractOutputTypes,
	groupNodesByOutputType,
	generateSubnodeUnionTypes,
	generateSubnodesFile,
	getSubnodeOutputType,
	// Schema discovery
	discoverSchemasForNode,
	jsonSchemaToTypeScript,
	findSchemaForOperation,
	// Async utilities
	loadNodeTypes,
	generateTypes,
	// Orchestration
	orchestrateGeneration,
	type GenerationOptions,
	type GenerationResult,
} from './generate-types';

// Zod schema generation
export {
	// Types
	type SchemaGenerationResult,
	type SchemaInfo,
	// Core functions
	mapPropertyToZodSchema,
	generateSchemaPropertyLine,
	// File generation (flat versions)
	generateSingleVersionSchemaFile,
	generateSchemaIndexFile,
	// File generation (split versions with discriminators)
	generateDiscriminatorSchemaFile,
	generateResourceIndexSchemaFile,
	generateSplitVersionIndexSchemaFile,
	planSplitVersionSchemaFiles,
} from './generate-zod-schemas';

// Text format of the generated definitions
export { DEFINITION_FORMAT_VERSION } from './definition-text';

// JSON Schema inference from data
export { generateJsonSchemaFromData } from './json-schema-from-data';

// Zod helpers (for use in generated files)
export * from './zod-helpers';
