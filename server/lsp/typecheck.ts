import { isOn } from './project.ts';
import type { Project } from './project.ts';
import type { Settings } from './settings.ts';

export interface TypeProblem {
  path: string;
  line: number;
  column: number;
  category: string;
  code: string;
  message: string;
}

const PROBLEM = /^(.+)\((\d+),(\d+)\): (error|warning|message) (TS\d+): (.*)$/;
const CONTINUATION = /^\s{2,}\S/;

export function buildCheckArgs(settings: Settings, project: Project, noScript = true): string[] {
  const args = [
    'check',
    noScript ? '--no-script' : `--cwd=${project.root}`,
    '--no-pretty',
    '--all',
  ];

  if (isOn(settings.typecheck.build, project.references)) {
    args.push('--build');
  }

  if (settings.typecheck.project !== undefined) {
    args.push('--project', settings.typecheck.project);
  }

  return args;
}

export function buildAotArgs(entries: string[]): string[] {
  return ['check', '--no-script', '--no-pretty', '--all', '--aot', ...entries];
}

export function isAotProblem(problem: TypeProblem): boolean {
  return Number(problem.code.slice(2)) >= 100_000;
}

export function isInDependencies(problem: TypeProblem): boolean {
  return problem.path.split(/[\\/]/).includes('node_modules');
}

export function parseCheckOutput(stdout: string): TypeProblem[] {
  const problems: TypeProblem[] = [];
  let last: TypeProblem | undefined;

  for (const raw of stdout.split('\n')) {
    const line = raw.replace(/\r$/, '');
    const match = PROBLEM.exec(line);

    if (match !== null) {
      last = {
        path: match[1] ?? '',
        line: Number(match[2]),
        column: Number(match[3]),
        category: match[4] ?? 'error',
        code: match[5] ?? '',
        message: match[6] ?? '',
      };

      problems.push(last);
    } else if (last !== undefined && CONTINUATION.test(line)) {
      last.message += `\n${line.trim()}`;
    } else {
      last = undefined;
    }
  }

  return problems;
}
