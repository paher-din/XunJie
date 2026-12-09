import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const tokensCss = readFileSync(join(import.meta.dirname, '../styles/tokens.css'), 'utf8');
export default readFileSync(join(import.meta.dirname, 'controls.css'), 'utf8');
