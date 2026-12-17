// These keys hold data, not schemas, so an example payload is never rewritten.
export const DATA_VALUED_KEYS = new Set(['example', 'examples', 'default', 'enum']);

// The keys inside these objects are field names, not keywords. Check every value, so a field
// named `example` or `default` is not skipped as sample data.
export const SCHEMA_MAP_KEYS = new Set(['properties', 'patternProperties', '$defs', 'definitions']);
