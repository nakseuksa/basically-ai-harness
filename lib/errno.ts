export type KernelErrorCode =
  | "EPERM"
  | "EACCES"
  | "ENOENT"
  | "ELOOP"
  | "ENODEV"
  | "EROFS"
  | "EFBIG"
  | "EINVAL"
  | "ETIMEDOUT"
  | "ECANCELED"
  | "ENOSYS"
  | "EBUSY"
  | "EAGAIN"
  | "EIO";

export class KernelError extends Error {
  readonly code: KernelErrorCode;

  constructor(code: KernelErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "KernelError";
    this.code = code;
  }
}

export function isKernelError(
  err: unknown,
  code?: KernelErrorCode
): err is KernelError {
  if (!(err instanceof KernelError)) {
    return false;
  }
  return code === undefined ? true : err.code === code;
}
