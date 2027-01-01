// Before a tool that needs the video memory: unload the chat model only if the tool really gets to work.
const pause = (ms, signal) => new Promise(done => {
  const finish = () => { clearTimeout(timer); signal?.removeEventListener('abort', finish); done(); };
  const timer = setTimeout(finish, ms);
  signal?.addEventListener('abort', finish);
});

// call(signal, shown, images, meta) runs the tool; free = { unload, delay (ms), probe }
// dry = the tool can check its arguments without starting the work
async function withVram(call, { unload, delay = 1000, probe = true }, dry, signal, shown, images) {
  if (probe && dry) {                                    // throws = the error of the tool, nothing is unloaded
    const answer = await call(signal, [], [], { 'soulchat/dry': true });
    if (signal?.aborted || answer.startsWith('Error:')) return answer;
    await unload();
    return call(signal, shown, images);
  }
  const trial = new AbortController();
  const stop = () => trial.abort();
  signal?.addEventListener('abort', stop);
  try {
    // what the first run collects counts only if it is not stopped
    const seen = [], pictures = [...images];
    let done = false;
    const first = call(trial.signal, seen, pictures);
    const ended = first.finally(() => { done = true; }).catch(() => {});
    const keep = async () => { const answer = await first; shown.push(...seen); images.push(...pictures.slice(images.length)); return answer; };
    const wait = new AbortController();
    await Promise.race([ended, pause(delay, wait.signal)]);
    wait.abort();
    if (done || signal?.aborted) return await keep();    // finished or failed at once: the model stays
    if (!probe) { await unload(); return await keep(); } // it goes on while the memory is freed
    trial.abort();
    await ended;
    if (signal?.aborted) return 'Error: cancelled';
    await unload();
    return await call(signal, shown, images);
  } finally { signal?.removeEventListener('abort', stop); }
}

module.exports = { withVram };
