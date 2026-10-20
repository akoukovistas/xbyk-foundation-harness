// The workspace repository operations step 01 and the checkpoint share.
import { rmSync } from 'node:fs';
import path from 'node:path';

import { runNative } from '../core/proc.ts';
import { findSecretLeak } from './secrets.ts';

/**
 * Find-SecretLeak over `git diff --cached` (stdout and stderr, as the POC's `2>&1 | Out-String`). The diff goes through
 * a temporary file under .harness that is removed afterwards, never a kept log: a leaking diff holds the secret.
 */
export async function scanStagedDiff(workspacePath: string, secrets: Record<string, string>, licenseFile: string | undefined): Promise<string[]> {
  const diffFile = path.join(workspacePath, '.harness', `staged-${process.pid}-${Date.now()}.diff`);
  try {
    const diff = await runNative('git', ['diff', '--cached'], { cwd: workspacePath, logFile: diffFile, timeoutMs: 10 * 60_000 });
    return await findSecretLeak(`${diff.stdout}\n${diff.stderr}`, { secret: secrets, licenseFile });
  } finally {
    rmSync(diffFile, { force: true });
  }
}
