import { randomUUID } from 'crypto';
import { renameSync, unlinkSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';

/**
 * Write a file atomically: temp file in the same directory + rename.
 * A plain writeFileSync truncates first, so a crash or a full disk
 * mid-save destroyed the previous environment file; with rename the
 * old file stays intact until the new one is complete. Node-only —
 * imported by the Electron main process and the MCP server, never by
 * the renderer.
 */
export function writeFileAtomicSync(path: string, content: string): void {
  const tmp = join(dirname(path), `.tmp-${randomUUID()}`);
  try {
    writeFileSync(tmp, content, 'utf-8');
    renameSync(tmp, path);
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      // temp may not exist if the write itself failed early
    }
    throw error;
  }
}
