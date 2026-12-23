import cluster from 'node:cluster';
import { availableParallelism } from 'node:os';

// One API process per CPU (plan §16). Alternative on a platform: several container replicas of main.js.
// DATABASE_POOL_MAX applies per process.
if (cluster.isPrimary) {
  const size = Number(process.env.WEB_CONCURRENCY) || availableParallelism();
  let stopping = false;
  const fork = () => {
    const started = Date.now();
    cluster.fork().on('exit', (code, signal) => {
      if (stopping) return;
      console.error(`API process exited (${signal ?? code}); restarting`);
      // A process that dies at once would otherwise spin.
      setTimeout(fork, Date.now() - started < 5_000 ? 5_000 : 0);
    });
  };
  for (let i = 0; i < size; i++) fork();
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      stopping = true;
      for (const w of Object.values(cluster.workers ?? {})) w?.kill(signal);
    });
  }
} else {
  await import('./main.js');
}
