import { StressTest } from './base';
import type { TestConfig, TestResult } from '../../types/stress';
import type { Logger } from '../../utils/logger';

/**
 * SEC-020: the memory test runs inside the application process, so it is bounded: a few MB per step, at most
 * MAX_TOTAL_MB held in total, no further allocation once the process RSS passes MAX_RSS_MB, and it stops within
 * a fraction of a second when the client disconnects. The held memory is always released at the end.
 */
export const MEMORY_TEST_STEP_MB = { low: 8, medium: 16, high: 32, extreme: 64 } as const;
export const MEMORY_TEST_MAX_TOTAL_MB = 256;
export const MEMORY_TEST_MAX_RSS_MB = 1536;
const STEP_INTERVAL_MS = 2000;
const POLL_MS = 100;

export class MemoryLeakTest extends StressTest {
  async run(config: TestConfig, logger: Logger): Promise<TestResult> {
    const mbPerStep = MEMORY_TEST_STEP_MB[config.intensity] ?? MEMORY_TEST_STEP_MB.medium;
    const testDuration = config.duration * 1000;
    const startTime = Date.now();
    const held: Buffer[] = [];
    let heldMb = 0;

    const metrics = {
      totalRequests: 0,
      successfulRequests: 0,
      failedRequests: 0,
      responseTimes: [] as number[],
      errors: new Map<string, number>()
    };

    logger.info(`Starting Memory Stress Test [${config.intensity}]`);
    logger.log(`Allocation: ${mbPerStep}MB per step, at most ${MEMORY_TEST_MAX_TOTAL_MB}MB held | Tracking RSS/Heap`);

    try {
      let nextStep = startTime + STEP_INTERVAL_MS;
      while (!logger.isCancelled && Date.now() - startTime < testDuration) {
        if (Date.now() >= nextStep) {
          nextStep += STEP_INTERVAL_MS;
          const mem = process.memoryUsage();
          const rssMb = Math.round(mem.rss / 1024 / 1024);
          logger.log(`Memory Usage: RSS=${rssMb}MB | Heap=${Math.round(mem.heapUsed / 1024 / 1024)}MB | Held=${heldMb}MB`);
          metrics.totalRequests++;
          if (heldMb + mbPerStep > MEMORY_TEST_MAX_TOTAL_MB || rssMb + mbPerStep > MEMORY_TEST_MAX_RSS_MB) {
            metrics.failedRequests++;
            metrics.errors.set('LIMIT_REACHED', (metrics.errors.get('LIMIT_REACHED') ?? 0) + 1);
          } else {
            held.push(Buffer.alloc(mbPerStep * 1024 * 1024, 'leak'));
            heldMb += mbPerStep;
            metrics.successfulRequests++;
          }
        }
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      }
    } finally {
      held.length = 0;
    }

    this.checkCancellation(logger);
    logger.info("Released the held memory.");
    return this.calculateResults('memory-leak', startTime, metrics);
  }
}
