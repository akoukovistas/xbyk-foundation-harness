// kfb command dispatcher. Commands are added milestone by milestone (docs/ROADMAP.md); this file only routes.
import { readFile } from 'node:fs/promises';

export const EXIT = { ok: 0, notGreen: 1, harnessError: 2 } as const;

interface Command {
  summary: string;
  run: (args: string[]) => Promise<number>;
}

async function packageVersion(): Promise<string> {
  const raw = await readFile(new URL('../../package.json', import.meta.url), 'utf8');
  return (JSON.parse(raw) as { version: string }).version;
}

const commands: Record<string, Command> = {
  version: {
    summary: 'Print the kfb version',
    run: async () => {
      console.log(await packageVersion());
      return EXIT.ok;
    },
  },
};

export function usage(): string {
  const width = Math.max(...Object.keys(commands).map((name) => name.length));
  const lines = Object.entries(commands).map(([name, command]) => `  ${name.padEnd(width)}  ${command.summary}`);
  return ['Usage: kfb <command> [options]', '', 'Commands:', ...lines, '', 'Exit codes: 0 ok, 1 a stage is not green, 2 harness error.'].join('\n');
}

export async function main(argv: string[]): Promise<number> {
  const [name, ...rest] = argv;
  if (name === undefined || name === 'help' || name === '--help' || name === '-h') {
    console.log(usage());
    return EXIT.ok;
  }
  if (name === '--version' || name === '-v') return commands.version.run(rest);
  const command = commands[name];
  if (!command) {
    console.error(`kfb: unknown command '${name}'\n\n${usage()}`);
    return EXIT.harnessError;
  }
  return command.run(rest);
}
