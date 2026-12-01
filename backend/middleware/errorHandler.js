/**
 * Centralized Error Handling Middleware for Express App.
 */

export function notFoundHandler(req, res) {
  return res.status(404).json({
    success: false,
    error: 'Not Found',
    message: 'Resource not found',
  });
}

export function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);

  if (err?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
    return res.status(400).json({
      success: false,
      error: 'Bad Request',
      message: String(err?.message || 'Invalid JSON'),
    });
  }

  const status = err?.status || err?.statusCode || 500;
  if (status === 400) {
    return res.status(400).json({
      success: false,
      error: 'Bad Request',
      message: String(err?.message || 'Bad Request'),
    });
  }
  if (status === 429) {
    return res.status(429).json({
      success: false,
      error: 'Too Many Requests',
      message: 'Rate limit exceeded',
    });
  }

  console.error('[Express Error]', err);
  return res.status(500).json({
    success: false,
    error: 'Internal Server Error',
    message: 'An unexpected error occurred',
  });
}
