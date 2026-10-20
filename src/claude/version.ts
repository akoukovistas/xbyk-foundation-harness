// The Claude Code version string. Port of the parsing half of Get-ClaudeVersion in the POC's
// scripts/modules/claude.psm1; running `claude --version` belongs with the process runner.
import { dotnetTrim } from '../core/text.ts';

/**
 * `(claude --version 2>&1) -join ' '` then .Trim(): PowerShell splits native output into lines (a final line
 * break adds no empty line), joins them with spaces and trims, e.g. '2.1.296 (Claude Code)'. Empty output gives ''.
 */
export function parseClaudeVersion(output: string): string {
  const lines = output.split(/\r\n|\r|\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return dotnetTrim(lines.join(' '));
}
