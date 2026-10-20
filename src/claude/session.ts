// Port of New-ClaudeSessionId in the POC's scripts/modules/claude.psm1.
import { randomUUID } from 'node:crypto';

/**
 * A fresh session id to pass as --session-id, so the transcript and a later --resume survive a killed process.
 * Same shape as [guid]::NewGuid().ToString(): lowercase, hyphenated.
 */
export function newClaudeSessionId(): string {
  return randomUUID();
}
