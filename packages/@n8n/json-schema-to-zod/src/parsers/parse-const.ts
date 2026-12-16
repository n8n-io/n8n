import type { JsonSchemaObject, Serializable } from '../types';
import { jsonValue } from '../utils/json-value';

export const parseConst = (jsonSchema: JsonSchemaObject & { const: Serializable }) => {
	return jsonValue(jsonSchema.const);
};
