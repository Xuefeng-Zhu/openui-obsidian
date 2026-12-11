export async function streamInBatches(
  tokens: AsyncIterable<string>,
  controller: AbortController,
  delay: number,
  apply: (chunk: string) => void,
) {
  const { signal } = controller;
  let pending = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failure: unknown;
  const stop = () => {
    clearTimeout(timer);
    timer = undefined;
  };

  const flush = () => {
    timer = undefined;
    if (!pending) return;
    const chunk = pending;
    pending = "";
    try {
      apply(chunk);
    } catch (error) {
      failure = error;
      controller.abort();
    }
  };

  signal.addEventListener("abort", stop, { once: true });
  try {
    for await (const token of tokens) {
      if (signal.aborted) break;
      pending += token;
      if (delay === 0) flush();
      else timer ??= setTimeout(flush, delay);
    }
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
    if (failure) throw failure;
    flush();
    if (failure) throw failure;
  }
}
