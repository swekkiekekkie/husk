export class AppError extends Error {
  override name = "AppError";
}
export class HttpError extends AppError {
  override name = "HttpError";
}
