import { z } from 'zod';

import { dataTableRowSchema, insertRowReturnType } from '../../schemas/data-table.schema';
import { Z } from '../../zod-class';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

export class AddDataTableRowsDto extends Z.class({
	data: z.array(dataTableRowSchema).max(ARRAY_MAX_LENGTH),
	returnType: insertRowReturnType.prefault('count'),
}) {}
