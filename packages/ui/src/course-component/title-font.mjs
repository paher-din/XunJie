import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export default readFileSync(join(import.meta.dirname, '../assets/fonts/lxgw-wenkai-regular.woff2'), 'base64');
