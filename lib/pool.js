export async function runPool(jobs, workers, run) {
  const left = [...jobs];
  await Promise.all(workers.map(async (worker) => {
    while (left.length) await run(worker, left.shift());
  }));
}
