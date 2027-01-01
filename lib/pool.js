export async function runPool(jobs, workers, run, flowOf) {
  const queues = new Map();
  for (const job of jobs) {
    const flow = flowOf(job);
    if (!queues.has(flow)) queues.set(flow, { left: [], workers: 0 });
    queues.get(flow).left.push(job);
  }
  const next = () => [...queues.values()].filter(({ left }) => left.length).sort((a, b) => a.workers - b.workers || b.left.length - a.left.length)[0];
  await Promise.all(workers.map(async (worker) => {
    for (let queue = next(); queue; queue = next()) {
      ++queue.workers;
      while (queue.left.length) await run(worker, queue.left.shift());
      --queue.workers;
    }
  }));
}
