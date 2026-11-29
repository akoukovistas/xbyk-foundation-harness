// kfb command dispatcher. Commands are added milestone by milestone (docs/ROADMAP.md); this file only routes.
import { readFile } from 'node:fs/promises';

import { loadPackSet, PackError } from '../packs/loader.ts';
import { compileCommand, confirmCommand, initCommand, prepareCommand, readyCommand, resolveCommand } from './commands/brief.ts';
import { buildCommand } from './commands/build.ts';
import { DETACHED_RUN_COMMAND, detachedRunCommand } from './detach.ts';
import { doctorCommand } from './commands/doctor.ts';
import { gateCommand } from './commands/gate.ts';
import { ingestCommand } from './commands/ingest.ts';
import { modelCommand } from './commands/model.ts';
import { statusCommand } from './commands/status.ts';

export const EXIT = { ok: 0, notGreen: 1, harnessError: 2 } as const;

interface Command {
  summary: string;
  run: (args: string[]) => Promise<number>;
}

async function packageVersion(): Promise<string> {
  const raw = await readFile(new URL('../../package.json', import.meta.url), 'utf8');
  return (JSON.parse(raw) as { version: string }).version;
}

async function packsCommand(args: string[]): Promise<number> {
  const [action = 'list', ...rest] = args;
  const profileIndex = rest.indexOf('--profile');
  const profile = profileIndex >= 0 ? rest[profileIndex + 1] : undefined;
  if (action !== 'list' && action !== 'validate') {
    console.error('usage: kfb packs list|validate [--profile <id>]');
    return EXIT.harnessError;
  }
  let set;
  try {
    set = await loadPackSet({ profile });
  } catch (error) {
    if (!(error instanceof PackError)) throw error;
    console.error(error.message);
    return EXIT.harnessError;
  }
  if (action === 'list') {
    for (const pack of set.packs) {
      const stages = set.stages.filter((s) => s.packId === pack.id).map((s) => s.stageId);
      console.log(`${pack.id}@${pack.version}  ${pack.title}${stages.length ? `  [${stages.join(', ')}]` : ''}`);
    }
  }
  for (const warning of set.warnings) console.warn(`warning: ${warning}`);
  if (action === 'validate') {
    console.log(`${set.packs.length} packs, ${set.stages.length} stages, ${Object.keys(set.gates).length} gates: valid`);
  }
  return EXIT.ok;
}

const commands: Record<string, Command> = {
  doctor: {
    summary: 'Check this machine is ready for kfb; --fix installs plugins, MCP servers and Playwright safely (doctor [--fix] [--probe] [--json]; --help)',
    run: doctorCommand,
  },
  init: {
    summary: 'Start an empty foundation brief (init <dir> --brand <name> --prefix <Prefix> [--source-url <url>])',
    run: initCommand,
  },
  ingest: {
    summary: 'An existing project (KX13, KX12, ...): scan it into a source inventory and the ingest gates, run its site locally, stop it (ingest [scan|run|stop] --source <dir> --out <dir> ...; --help)',
    run: ingestCommand,
  },
  prepare: {
    summary: 'Import a source into a brief (prepare --brief <dir> --source staged|ingest|markdown|content-model|poc-run:<path> [--json]; --help)',
    run: prepareCommand,
  },
  model: {
    summary: 'Propose or verify the content model of a brief with the P2 modeler/verifier (model --brief <dir> [--verify-only] [--dry-run] [--json]; --help)',
    run: modelCommand,
  },
  ready: {
    summary: 'Check a brief is ready to build; writes readiness/READINESS.json + .md (ready --brief <dir>)',
    run: readyCommand,
  },
  resolve: {
    summary: "Settle a source conflict in a brief with the owner's choice (resolve --brief <dir> --conflict <id> --keep <n|source-id> [--note] [--json]; --help)",
    run: resolveCommand,
  },
  confirm: {
    summary: 'Record the owner\'s scope answer (confirm --brief <dir> --languages|--second-channel|--placeholders ...)',
    run: confirmCommand,
  },
  compile: {
    summary: 'Turn a ready brief into stage specs and print the stage plan (compile --brief <dir> [--preview] [--dry-run] [--responses <dir>] [--json])',
    run: compileCommand,
  },
  build: {
    summary: 'Build a foundation project from prepared stage inputs or a ready brief (build --inputs <path>|--brief <dir> [--project <Name>] [--detach [--json]]; --help)',
    run: (args) => buildCommand('build', args),
  },
  resume: {
    summary: 'Continue an interrupted build in its workspace, or revise a green stage (resume <workspace> [--detach [--json]]; --help)',
    run: (args) => buildCommand('resume', args),
  },
  status: {
    summary: 'Summarise a run: state, stage, gates, judges, fixes, rate-limit waits, spend (status [<runDir>|<workspace>|--latest] [--json] [--follow]; --help)',
    run: (args) => statusCommand(args),
  },
  gate: {
    summary: 'Run the active stage gates in a workspace as the build does (gate --workspace <dir> [--gate <id,...>] [--json]; --help)',
    run: gateCommand,
  },
  packs: {
    summary: 'List or validate the feature packs (packs list|validate [--profile <id>])',
    run: packsCommand,
  },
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
  return ['Usage: kfb <command> [options]', '', 'Commands:', ...lines, '', 'Exit codes: 0 ok, 1 a stage is not green (or the brief is not ready, or a refusal), 2 harness or usage error.', "Each command's --help states its output contract and exit codes."].join('\n');
}

export async function main(argv: string[]): Promise<number> {
  const [name, ...rest] = argv;
  if (name === undefined || name === 'help' || name === '--help' || name === '-h') {
    console.log(usage());
    return EXIT.ok;
  }
  if (name === '--version' || name === '-v') return commands.version.run(rest);
  // The launcher side of build/resume --detach; not a user command, so not in the usage.
  if (name === DETACHED_RUN_COMMAND) return detachedRunCommand(rest);
  const command = commands[name];
  if (!command) {
    console.error(`kfb: unknown command '${name}'\n\n${usage()}`);
    return EXIT.harnessError;
  }
  return command.run(rest);
}
