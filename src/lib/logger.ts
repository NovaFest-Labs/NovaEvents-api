import pino from "pino";

const configuredLevel = process.env.LOG_LEVEL || "info";
const levels = Object.getOwnPropertyNames(pino.levels.values);
const level = levels.includes(configuredLevel) ? configuredLevel : "info";

if (level !== configuredLevel) {
  console.warn(
    `Invalid LOG_LEVEL ${JSON.stringify(configuredLevel)}. Expected one of ${levels.join(", ")}. Falling back to info.`,
  );
}

export const logger = pino({
  level,
  timestamp: pino.stdTimeFunctions.isoTime,
});
