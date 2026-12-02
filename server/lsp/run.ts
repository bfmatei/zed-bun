export interface Outcome {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface Running {
  outcome: Promise<Outcome | undefined>;
  stop: () => void;
}

export interface RunOptions {
  cwd: string;
  stdin?: string;
  limit?: number;
}

export interface Runner {
  run: (args: string[], options: RunOptions) => Running;
  stopAll: () => void;
}

export function createRunner(): Runner {
  const running = new Set<() => void>();
  let closed = false;

  return {
    run: (args, options) => {
      if (closed) {
        return { outcome: Promise.resolve(undefined), stop: () => undefined };
      }

      const run = runBun(args, options);

      running.add(run.stop);

      const forget = (): void => {
        running.delete(run.stop);
      };

      run.outcome.then(forget, forget);

      return run;
    },
    stopAll: () => {
      closed = true;

      for (const stop of running) {
        stop();
      }

      running.clear();
    },
  };
}

export function runBun(args: string[], options: RunOptions): Running {
  const child = Bun.spawn([process.execPath, ...args], {
    cwd: options.cwd,
    stdin: options.stdin === undefined ? 'ignore' : Buffer.from(options.stdin),
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
  });

  let stopped = false;

  const outcome = Promise.all([
    readOutput(child.stdout, options.limit),
    readOutput(child.stderr, options.limit),
    child.exited,
  ]).then(([stdout, stderr, exitCode]) => (stopped ? undefined : { exitCode, stdout, stderr }));

  return {
    outcome,
    stop: () => {
      stopped = true;
      child.kill();
    },
  };
}

async function readOutput(stream: ReadableStream<Uint8Array>, limit?: number): Promise<string> {
  if (limit === undefined) {
    return new Response(stream).text();
  }

  const half = Math.floor(limit / 2);
  const head: Uint8Array[] = [];
  const tail: Uint8Array[] = [];
  let headSize = 0;
  let tailSize = 0;
  let dropped = 0;

  for await (const chunk of stream) {
    const taken = chunk.subarray(0, Math.max(half - headSize, 0));

    head.push(taken);
    headSize += taken.length;

    const rest = chunk.subarray(taken.length);

    tail.push(rest);
    tailSize += rest.length;

    while (tail.length > 1 && tailSize - (tail[0]?.length ?? 0) >= half) {
      const first = tail.shift()?.length ?? 0;

      tailSize -= first;
      dropped += first;
    }
  }

  let end = Buffer.concat(tail);

  if (end.length > half) {
    dropped += end.length - half;
    end = end.subarray(end.length - half);
  }

  const gap = dropped > 0 ? `\n[${dropped} bytes left out]\n` : '';

  return `${Buffer.concat(head).toString('utf8')}${gap}${end.toString('utf8')}`;
}
