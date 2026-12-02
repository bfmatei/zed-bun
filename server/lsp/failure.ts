export interface ToolFailure {
  failure: string;
  path?: string;
  line?: number;
  column?: number;
}

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');
const AT = /\bat (\S+?):(\d+):(\d+)\s*$/m;

export function parseToolFailure(text: string): ToolFailure {
  const clean = text.replace(ANSI, '').trim();
  const lines = clean.split('\n').map((line) => line.trim());
  const first = lines.findIndex((line) => line.startsWith('error:'));
  const after = first === -1 ? [] : lines.slice(first + 1);
  const stop = after.findIndex((line) => line === '' || line.startsWith('at '));

  const failure =
    first === -1
      ? (lines.find((line) => line !== '') ?? 'failed')
      : [lines[first], ...(stop === -1 ? after : after.slice(0, stop))].join(' ');

  const at = AT.exec(clean);

  if (at?.[1] === undefined) {
    return { failure };
  }

  return { failure, path: at[1], line: Number(at[2]), column: Number(at[3]) };
}
