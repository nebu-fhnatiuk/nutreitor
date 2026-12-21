import { createDb } from "@nutreitor/db";
import { Queue, Worker, type Job } from "bullmq";

import { ConsoleEmail, SesEmail, type EmailChannel } from "./channels/email.js";
import { loadConfig } from "./config.js";
import { isFinalDeliveryFailure, isFinalFailure, queueMetricsLine } from "./metrics.js";
import { deliver, scanTenant, tenantIds, type Delivery } from "./pipeline.js";

/**
 * Worker de notificaciones (Fase 4.3, ADR 0023). Una cola BullMQ en Redis:
 *  - `scan` (programado cada SCAN_EVERY_MS): recorre los consultorios bajo RLS y
 *    genera recordatorios de turno, avisos de mensajes sin leer y recordatorios de
 *    registro diario;
 *  - `deliver`: manda cada aviso (reintentos con backoff exponencial).
 */
const cfg = loadConfig();
const { db, pool } = createDb(cfg.DATABASE_WORKER_URL);
const connection = { url: cfg.REDIS_URL, maxRetriesPerRequest: null };
const email: EmailChannel = cfg.MAIL_PROVIDER === "ses" ? new SesEmail(cfg.AWS_REGION, cfg.MAIL_FROM) : new ConsoleEmail();

const QUEUE = "notifications";
const DELIVER_ATTEMPTS = 5;
const queue = new Queue(QUEUE, { connection });

async function enqueue(deliveries: Delivery[]): Promise<void> {
  await queue.addBulk(
    deliveries.map((d) => ({
      name: "deliver",
      data: d,
      opts: {
        // Mismo aviso → mismo job: si se encola dos veces, BullMQ lo deduplica.
        jobId: d.notificationId,
        attempts: DELIVER_ATTEMPTS,
        backoff: { type: "exponential", delay: 30_000 },
        removeOnComplete: true,
        removeOnFail: { age: 7 * 24 * 3600 },
      },
    })),
  );
}

async function runScan(): Promise<number> {
  const now = new Date();
  let total = 0;
  for (const tenantId of await tenantIds(db)) {
    try {
      total += (await scanTenant(db, tenantId, now, { webUrlTemplate: cfg.WEB_URL_TEMPLATE, enqueue, inviteTtlDays: cfg.INVITE_TTL_DAYS })).length;
    } catch (err) {
      // Un consultorio con problemas no frena a los demás; el próximo escaneo reintenta.
      console.error(`[worker] scan tenant=${tenantId} falló: ${String(err)}`);
    }
  }
  return total;
}

// Fallos finales (sin reintentos) desde la última línea de métricas.
let failedFinal = 0;

const worker = new Worker(
  QUEUE,
  async (job: Job) => {
    if (job.name === "scan") {
      const n = await runScan();
      if (n) console.log(`[worker] scan: ${n} aviso(s) encolado(s)`);
      return n;
    }
    if (job.name === "deliver") {
      const final = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      const outcome = await deliver(db, email, job.data as Delivery, final);
      if (isFinalDeliveryFailure(outcome, final)) failedFinal += 1;
      return outcome;
    }
    throw new Error(`job desconocido: ${job.name}`);
  },
  // Limitador de la cola: nunca más de SEND_PER_SECOND jobs por segundo (rate de SES).
  { connection, concurrency: 4, limiter: { max: cfg.SEND_PER_SECOND, duration: 1000 } },
);
// Jobs que tiran error en su último intento (scan, o un deliver que falla antes de
// llegar a registrar el envío).
worker.on("failed", (job, err) => {
  console.warn(`[worker] ${job?.name} ${job?.id} falló: ${err.message}`);
  if (job && isFinalFailure(job)) failedFinal += 1;
});

// Una línea por minuto para el metric filter de CloudWatch (KAN-18). Si Redis no
// responde, no se imprime nada y el contador se conserva para la próxima.
const METRICS_EVERY_MS = 60_000;
const metricsTimer = setInterval(() => {
  queue
    .getJobCounts("waiting", "delayed", "active")
    .then((c) => {
      console.log(queueMetricsLine({ waiting: c.waiting ?? 0, delayed: c.delayed ?? 0, active: c.active ?? 0 }, failedFinal));
      failedFinal = 0;
    })
    .catch((err: unknown) => console.warn(`[worker] métricas de la cola: ${String(err)}`));
}, METRICS_EVERY_MS);

await queue.upsertJobScheduler("scan", { every: cfg.SCAN_EVERY_MS }, { name: "scan" });
console.log(`[worker] listo · mail=${cfg.MAIL_PROVIDER} · scan cada ${Math.round(cfg.SCAN_EVERY_MS / 1000)} s`);

async function shutdown(signal: string) {
  console.log(`[worker] ${signal}: cerrando…`);
  clearInterval(metricsTimer);
  await worker.close();
  await queue.close();
  await pool.end();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
