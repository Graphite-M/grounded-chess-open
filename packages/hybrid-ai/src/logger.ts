import { isDevBuild } from "./build-env.js";

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogEntry {
  level: LogLevel;
  scope: string;
  message: string;
  detail?: string;
  timestamp: number;
}

export type LogSink = (entry: LogEntry) => void;
export type LogListener = (entry: LogEntry, recent: LogEntry[]) => void;

export interface Logger {
  debug(message: string, detail?: unknown): void;
  info(message: string, detail?: unknown): void;
  warn(message: string, detail?: unknown): void;
  error(message: string, detail?: unknown): void;
}

const RECENT_CAPACITY = 100;
const recent: LogEntry[] = [];
const listeners = new Set<LogListener>();

/**
 * Default sink: errors and warnings always reach the console; info and debug
 * only in development builds.
 */
function consoleSink(entry: LogEntry): void {
  const line = `[grounded-chess:${entry.scope}] ${entry.message}`;
  const args = entry.detail ? [line, entry.detail] : [line];
  switch (entry.level) {
    case "error":
      console.error(...args);
      return;
    case "warn":
      console.warn(...args);
      return;
    case "info":
      if (isDevBuild()) console.info(...args);
      return;
    case "debug":
      if (isDevBuild()) console.debug(...args);
      return;
  }
}

let sink: LogSink = consoleSink;

function describeDetail(detail: unknown): string | undefined {
  if (detail === undefined || detail === null) return undefined;
  if (detail instanceof Error) return detail.message || detail.name;
  if (typeof detail === "string") return detail;
  try {
    return JSON.stringify(detail);
  } catch {
    return String(detail);
  }
}

function write(level: LogLevel, scope: string, message: string, detail?: unknown): void {
  const entry: LogEntry = {
    level,
    scope,
    message,
    detail: describeDetail(detail),
    timestamp: Date.now(),
  };
  recent.push(entry);
  if (recent.length > RECENT_CAPACITY) {
    recent.splice(0, recent.length - RECENT_CAPACITY);
  }
  try {
    sink(entry);
  } catch {
    // A broken sink must never break the app.
  }
  const snapshot = [...recent];
  for (const listener of listeners) {
    try {
      listener(entry, snapshot);
    } catch {
      // Ignore listener errors.
    }
  }
}

/** Creates a logger tagged with a scope such as "app-check" or "coach". */
export function createLogger(scope: string): Logger {
  return {
    debug: (message, detail) => write("debug", scope, message, detail),
    info: (message, detail) => write("info", scope, message, detail),
    warn: (message, detail) => write("warn", scope, message, detail),
    error: (message, detail) => write("error", scope, message, detail),
  };
}

/** Recent log entries, oldest first (for status screens and tests). */
export function getRecentLogs(): LogEntry[] {
  return [...recent];
}

export function subscribeToLogs(listener: LogListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Replaces the output sink; pass null to restore the console sink. */
export function setLogSink(next: LogSink | null): void {
  sink = next ?? consoleSink;
}

export function clearRecentLogs(): void {
  recent.length = 0;
}
