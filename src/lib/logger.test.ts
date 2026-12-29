import { afterEach, describe, expect, it, vi } from "vitest";

async function loadLogger(level: string | undefined) {
  vi.resetModules();
  vi.stubEnv("LOG_LEVEL", level);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { logger } = await import("./logger");
  return { logger, warn };
}

describe("LOG_LEVEL", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([undefined, ""])("defaults to info without a warning for %j", async (level) => {
    const { logger, warn } = await loadLogger(level);
    expect(logger.level).toBe("info");
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(["trace", "debug", "info", "warn", "error", "fatal", "silent"])(
    "preserves the valid level %s",
    async (level) => {
      const { logger, warn } = await loadLogger(level);
      expect(logger.level).toBe(level);
      expect(warn).not.toHaveBeenCalled();
    },
  );

  it.each(["warning", "constructor"])("warns and uses info for %s", async (level) => {
    const { logger, warn } = await loadLogger(level);
    expect(logger.level).toBe("info");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("LOG_LEVEL"));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(level));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("info"));
  });
});
