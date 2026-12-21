/**
 * Métrica de la cola (KAN-18, ADR 0056). El worker imprime una línea JSON por minuto y
 * un metric filter de CloudWatch sobre su log la convierte en `QueueWaiting` y
 * `JobsFailedFinal`. Sin SDK: el log ya llega a CloudWatch por el driver `awslogs`.
 */
export interface QueueCounts {
  waiting: number;
  delayed: number;
  active: number;
}

export function queueMetricsLine(counts: QueueCounts, failedFinal: number): string {
  return JSON.stringify({
    metric: "worker_queue",
    waiting: counts.waiting,
    delayed: counts.delayed,
    active: counts.active,
    failed_final: failedFinal,
  });
}

/**
 * En el evento `failed` de BullMQ, `attemptsMade` ya cuenta el intento que falló:
 * el fallo es final cuando no quedan reintentos.
 */
export function isFinalFailure(job: { attemptsMade: number; opts: { attempts?: number } }): boolean {
  return job.attemptsMade >= (job.opts.attempts ?? 1);
}
