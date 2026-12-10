// A launcher can exit while its Electron window is still open. Node emits
// write failures on the output stream, even for process.emitWarning().
for (const stream of [process.stdout, process.stderr]) {
  stream?.on("error", (error) => {
    if (error.code !== "EPIPE" && stream.listenerCount("error") === 1) {
      throw error;
    }
  });
}
