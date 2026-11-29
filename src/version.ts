import fs from 'node:fs';
import path from 'node:path';

// dist/ nests the sources one level deeper than src/ does, so look upwards for package.json.
export function toolVersion(): string {
  let dir = import.meta.dirname;
  for (;;) {
    const file = path.join(dir, 'package.json');
    if (fs.existsSync(file)) return (JSON.parse(fs.readFileSync(file, 'utf8')) as { version: string }).version;
    const up = path.dirname(dir);
    if (up === dir) throw new Error('package.json not found next to reviewproof');
    dir = up;
  }
}
