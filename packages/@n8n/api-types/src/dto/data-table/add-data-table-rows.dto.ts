import { z } from 'zod';

import { dataTableRowSchema, insertRowReturnType } from '../../schemas/data-table.schema';
import { Z } from '../../zod-class';

export class AddDataTableRowsDto extends Z.class({
	data: z.array(dataTableRowSchema),
	returnType: insertRowReturnType.prefault('count'),
}) {}
