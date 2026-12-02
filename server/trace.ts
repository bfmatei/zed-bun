import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export function createTrace(
  mode: 'lsp' | 'dap',
): (direction: 'in' | 'out', message: unknown) => void {
  const folder = process.env['ZED_BUN_TRACE'];

  if (folder === undefined || folder === '') {
    return () => undefined;
  }

  mkdirSync(folder, { recursive: true });

  const path = join(folder, `${mode}-${process.pid}.jsonl`);

  return (direction, message) => {
    try {
      appendFileSync(
        path,
        `${JSON.stringify({ at: new Date().toISOString(), direction, message })}\n`,
      );
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);

      process.stderr.write(`zed-bun: could not write the trace: ${reason}\n`);
    }
  };
}
