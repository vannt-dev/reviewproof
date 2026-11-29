import fs from 'node:fs';
import path from 'node:path';
import { toSarif } from '../sarif.ts';
import { toolVersion } from '../version.ts';
import { openReview, str, take, type Command } from './context.ts';

const exportCommand: Command = {
  args: '--sarif [--out FILE]',
  about: 'latest round as SARIF 2.1.0 (stdout, or FILE and its path)',
  options: { sarif: { type: 'boolean' }, out: { type: 'string' } },
  async run(env, a) {
    take(a);
    if (a.values.sarif !== true) throw new Error('say the format: --sarif');
    const r = openReview(env);
    const json = `${JSON.stringify(toSarif(r.ledger, toolVersion(), r.config.requiredGates), null, 2)}\n`;
    const out = str(a, 'out');
    if (out === undefined) {
      process.stdout.write(json);
    } else {
      const file = path.resolve(env.cwd, out);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, json);
      console.log(file);
    }
    return 0;
  },
};

export const exportCommands: Record<string, Command> = { export: exportCommand };
