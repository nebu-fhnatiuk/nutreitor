import { describe, expect, it } from "vitest";

import { isFinalFailure, queueMetricsLine } from "../src/metrics.js";

describe("queueMetricsLine", () => {
  it("arma una línea JSON con los conteos de la cola y los fallos finales", () => {
    const line = queueMetricsLine({ waiting: 3, delayed: 1, active: 2 }, 4);
    expect(line).not.toContain("\n");
    expect(JSON.parse(line)).toEqual({ metric: "worker_queue", waiting: 3, delayed: 1, active: 2, failed_final: 4 });
  });
});

describe("isFinalFailure", () => {
  it("es final cuando se agotaron los intentos", () => {
    expect(isFinalFailure({ attemptsMade: 5, opts: { attempts: 5 } })).toBe(true);
  });
  it("no es final si quedan reintentos", () => {
    expect(isFinalFailure({ attemptsMade: 2, opts: { attempts: 5 } })).toBe(false);
  });
  it("sin attempts configurado, el primer fallo es final", () => {
    expect(isFinalFailure({ attemptsMade: 1, opts: {} })).toBe(true);
  });
});
