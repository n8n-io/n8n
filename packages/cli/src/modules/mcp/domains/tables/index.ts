import { exportCsv, importCsv } from './csv';
import { query } from './query';
import type { Operation } from '../../operation';

export function tableActions(): Operation[] {
	return [query, exportCsv, importCsv];
}
