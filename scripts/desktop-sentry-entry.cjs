const Sentry = require("@sentry/electron/main");

module.exports = {
  init: Sentry.init,
  IPCMode: Sentry.IPCMode,
  startupTracingIntegration: Sentry.startupTracingIntegration,
  captureException: Sentry.captureException,
  captureMessage: Sentry.captureMessage,
  addBreadcrumb: Sentry.addBreadcrumb,
  setUser: Sentry.setUser,
  setTag: Sentry.setTag,
  setContext: Sentry.setContext,
  startSpan: Sentry.startSpan,
  withScope: Sentry.withScope,
  flush: Sentry.flush,
  logger: Sentry.logger,
};
