// kfb doctor: machine readiness for kfb (src/doctor/doctor.ts). Output contract in DOCTOR_USAGE.
// Exit codes: 0 ready (no blocker), 1 a blocker remains, 2 usage error.
import { parseArgs } from 'node:util';

import { DOCTOR_USAGE, runDoctor, type DoctorReport } from '../../doctor/doctor.ts';

const MARK: Record<string, string> = { ok: '[ok]     ', warning: '[warn]   ', blocker: '[BLOCKER]', skipped: '[skip]   ' };

export function formatDoctorReport(report: DoctorReport): string {
  const width = Math.max(...report.checks.map((c) => c.id.length));
  const lines: string[] = [];
  for (const check of report.checks) {
    lines.push(`${MARK[check.status]} ${check.id.padEnd(width)}  ${check.message}`);
    if (check.fix && check.status !== 'ok' && check.status !== 'skipped') lines.push(`${' '.repeat(10 + width + 2)}-> ${check.fix}`);
  }
  for (const fix of report.fixesApplied) lines.push(`fixed ${fix.ok ? 'ok    ' : 'FAILED'} ${fix.command}${fix.ok ? '' : ` (exit ${fix.exitCode ?? 'n/a'})`}`);
  lines.push('', report.message);
  if (report.restartRequired) lines.push('', '*** restart Claude Code now ***');
  return lines.join('\n');
}

export async function doctorCommand(args: string[]): Promise<number> {
  let values;
  try {
    values = parseArgs({
      args, strict: true,
      options: {
        fix: { type: 'boolean' }, probe: { type: 'boolean' }, json: { type: 'boolean' }, license: { type: 'string' },
        'sql-server': { type: 'string' }, 'workspace-root': { type: 'string' }, project: { type: 'string' }, 'xperience-version': { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    }).values;
  } catch (error) {
    if (args.includes('--json')) console.log(JSON.stringify({ schemaVersion: 1, kind: 'kfb-doctor', error: (error as Error).message, exitCode: 2 }, null, 2));
    else console.error(`kfb doctor: ${(error as Error).message}\n\n${DOCTOR_USAGE}`);
    return 2;
  }
  if (values.help) {
    console.log(DOCTOR_USAGE);
    return 0;
  }
  const json = values.json ?? false;
  const report = await runDoctor({
    fix: values.fix ?? false, probe: values.probe ?? false,
    ...(values.license ? { licenseFile: values.license } : {}),
    ...(values['sql-server'] ? { sqlServer: values['sql-server'] } : {}),
    ...(values['workspace-root'] ? { workspaceRoot: values['workspace-root'] } : {}),
    ...(values.project ? { projectDir: values.project } : {}),
    ...(values['xperience-version'] ? { xperienceVersion: values['xperience-version'] } : {}),
    log: (line) => console.error(line),
  });
  const exitCode = report.ready ? 0 : 1;
  console.log(json ? JSON.stringify({ ...report, kind: 'kfb-doctor', exitCode, error: null }, null, 2) : formatDoctorReport(report));
  return exitCode;
}
