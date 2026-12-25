import { runDiskWritesBaseline } from './disk-writes-baseline.test.utils';

runDiskWritesBaseline({ name: 'idle', owner: 'Core Application', maxWritesPerSecond: 1.3 });
