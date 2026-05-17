export interface ShutdownDependencies {
  maintenance: { stop(): unknown };
  client: { destroy(): unknown };
  db: { close(): unknown };
  logger?: Pick<Console, "log" | "error">;
}

export function createGracefulShutdownHandler(dependencies: ShutdownDependencies): (signal: NodeJS.Signals) => Promise<void> {
  let shuttingDown = false;
  const logger = dependencies.logger ?? console;

  return async (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.log(`shutdown signal received: ${signal}`);
    try {
      dependencies.maintenance.stop();
      dependencies.client.destroy();
      dependencies.db.close();
      logger.log("graceful shutdown complete");
    } catch (error) {
      logger.error("graceful shutdown failed", error);
      throw error;
    }
  };
}
