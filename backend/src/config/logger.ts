import fs from "fs";
import path from "path";
import winston from "winston";

const { combine, timestamp, json, errors, colorize, simple } = winston.format;
const isProduction = process.env.NODE_ENV === "production";

// Serverless/read-only platforms (Vercel, AWS Lambda, Netlify) cannot create a
// local logs directory; they must log to stdout/stderr only.
const isServerless = Boolean(
  process.env.VERCEL ||
    process.env.AWS_LAMBDA_FUNCTION_NAME ||
    process.env.LAMBDA_TASK_ROOT ||
    process.env.NETLIFY,
);

const transports: winston.transport[] = [
  new winston.transports.Console({
    level: "info",
    format: isProduction || isServerless
      ? combine(timestamp(), json())
      : combine(colorize(), timestamp(), simple()),
  }),
];

// File logs are a local-development convenience only. Set LOG_TO_FILE=false to
// disable them, or LOG_TO_FILE=true to force them on a writable server.
const logToFile =
  process.env.LOG_TO_FILE === "true" ||
  (process.env.LOG_TO_FILE !== "false" && !isProduction && !isServerless);

if (logToFile) {
  const logDir = path.resolve(process.env.LOG_DIR || "logs");
  try {
    fs.mkdirSync(logDir, { recursive: true });
    fs.accessSync(logDir, fs.constants.W_OK);
    transports.push(
      new winston.transports.File({ filename: path.join(logDir, "combined.log"), level: "info" }),
      new winston.transports.File({ filename: path.join(logDir, "error.log"), level: "error" }),
    );
  } catch (error) {
    // Never crash the API because the log directory is not writable.
    console.warn(
      `[logger] File logging disabled, cannot write to ${logDir}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

export const logger = winston.createLogger({
  level: isProduction ? "info" : "debug",
  defaultMeta: { service: "leadflow-crm-api" },
  format: combine(timestamp(), errors({ stack: true }), json()),
  transports,
  exitOnError: false,
});
