const SEPARATOR = Buffer.from('\r\n\r\n');

export function createFramer(onMessage: (message: unknown) => void): (chunk: Uint8Array) => void {
  let buffer = Buffer.alloc(0);
  let waiting: Uint8Array[] = [];
  let waitingSize = 0;
  let needed = 0;

  return (chunk) => {
    waiting.push(chunk);
    waitingSize += chunk.length;

    if (buffer.length + waitingSize < needed) {
      return;
    }

    buffer = Buffer.concat([buffer, ...waiting]);
    waiting = [];
    waitingSize = 0;
    needed = 0;

    for (;;) {
      const end = buffer.indexOf(SEPARATOR);

      if (end === -1) {
        return;
      }

      const header = buffer.subarray(0, end).toString('ascii');
      const length = /content-length:\s*(\d+)/i.exec(header)?.[1];

      if (length === undefined) {
        process.stderr.write(`zed-bun: dropped a frame without Content-Length: ${header}\n`);
        buffer = buffer.subarray(end + SEPARATOR.length);

        continue;
      }

      const start = end + SEPARATOR.length;
      const stop = start + Number(length);

      if (buffer.length < stop) {
        needed = stop;

        return;
      }

      const body = buffer.subarray(start, stop).toString('utf8');

      buffer = buffer.subarray(stop);

      let message: unknown;

      try {
        message = JSON.parse(body);
      } catch {
        process.stderr.write(`zed-bun: dropped a frame that is not JSON: ${body.slice(0, 200)}\n`);

        continue;
      }

      onMessage(message);
    }
  };
}

export function formatFrame(message: unknown): string {
  const body = JSON.stringify(message);

  return `Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n${body}`;
}
