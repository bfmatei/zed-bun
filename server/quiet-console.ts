console.log = console.error;
console.info = console.error;
console.debug = console.error;
console.dir = console.error;

console.table = (data: unknown) => {
  console.error(data);
};

console.write = (...data) => {
  for (const chunk of data) {
    if (typeof chunk === 'string') {
      process.stderr.write(chunk);
    } else if (ArrayBuffer.isView(chunk)) {
      process.stderr.write(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
    } else {
      process.stderr.write(new Uint8Array(chunk));
    }
  }

  return 0;
};
