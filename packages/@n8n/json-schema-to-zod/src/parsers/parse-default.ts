import { z } from 'zod/v3';

import type { JsonSchemaObject } from '../types';

export const parseDefault = (_jsonSchema: JsonSchemaObject) => {
	return z.any();
};
