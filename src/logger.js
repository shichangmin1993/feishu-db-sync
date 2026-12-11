const LEVELS = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

function serializeError(error) {
  if (!(error instanceof Error)) {
    return error;
  }
  return {
    name: error.name,
    message: error.message,
    code: error.code,
    status: error.status,
    requestId: error.requestId,
    body: error.body,
    stack: error.stack,
  };
}

export function createLogger(level = "info") {
  const threshold = LEVELS[level] ?? LEVELS.info;

  function write(eventLevel, message, context = {}) {
    if (LEVELS[eventLevel] < threshold) {
      return;
    }
    const output = {
      time: new Date().toISOString(),
      level: eventLevel,
      message,
      ...context,
    };
    const serialized = JSON.stringify(output, (_, value) =>
      value instanceof Error ? serializeError(value) : value,
    );
    if (eventLevel === "error" || eventLevel === "warn") {
      console.error(serialized);
    } else {
      console.log(serialized);
    }
  }

  return {
    debug: (message, context) => write("debug", message, context),
    info: (message, context) => write("info", message, context),
    warn: (message, context) => write("warn", message, context),
    error: (message, context) => write("error", message, context),
  };
}
