import fs from "node:fs/promises";
import path from "node:path";
import { KernelError } from "../lib/errno.js";

export const MAX_SYMLINK_DEPTH = 8;

/**
 * AUD-033: Precisely detect ".." or "../" escapes without falsely rejecting
 * legal filenames starting with ".." (such as "..foo").
 */
export function isPathEscaping(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
}

/**
 * Lexical chroot boundary check (analogous to VFS follow_dotdot containment).
 */
export function resolveSafePath(root: string, relativePath: string): string {
  if (!relativePath || !relativePath.trim()) {
    throw new KernelError("EINVAL", "Path must not be blank.");
  }
  const absRoot = path.resolve(root);
  const candidate = path.resolve(absRoot, relativePath);
  if (isPathEscaping(absRoot, candidate)) {
    throw new KernelError(
      "EACCES",
      `Security violation: path escapes workspace sandbox -> ${relativePath}`
    );
  }
  return candidate;
}

/**
 * Walk symlinks up to MAX_SYMLINK_DEPTH to guard against symlink loops (-ELOOP).
 */
async function checkSymlinkDepth(
  targetPath: string,
  maxDepth: number
): Promise<void> {
  let current = targetPath;
  let hops = 0;

  while (hops <= maxDepth) {
    try {
      const lstat = await fs.lstat(current);
      if (!lstat.isSymbolicLink()) {
        return;
      }
      hops += 1;
      if (hops > maxDepth) {
        throw new KernelError(
          "ELOOP",
          `Too many levels of symbolic links while resolving -> ${targetPath}`
        );
      }
      const linkTarget = await fs.readlink(current);
      current = path.resolve(path.dirname(current), linkTarget);
    } catch (err) {
      if (err instanceof KernelError) throw err;
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT") return;
      if (code === "ELOOP") {
        throw new KernelError(
          "ELOOP",
          `Too many levels of symbolic links while resolving -> ${targetPath}`,
          { cause: err }
        );
      }
      throw err;
    }
  }
}

/**
 * AUD-003: Resolve real physical path on disk and guarantee that the target
 * (or its nearest existing ancestor) strictly remains inside realRoot.
 */
export async function resolveSafeRealPath(
  root: string,
  relativePath: string,
  maxSymlinkDepth: number = MAX_SYMLINK_DEPTH
): Promise<string> {
  const absRoot = path.resolve(root);
  const candidate = resolveSafePath(absRoot, relativePath);
  await checkSymlinkDepth(candidate, maxSymlinkDepth);

  const realRoot = await fs.realpath(absRoot);
  let probe = candidate;

  while (true) {
    try {
      const realProbe = await fs.realpath(probe);
      if (isPathEscaping(realRoot, realProbe)) {
        throw new KernelError(
          "EACCES",
          `Security violation: symlink escapes workspace sandbox -> ${relativePath}`
        );
      }
      return probe === candidate
        ? realProbe
        : path.join(realProbe, path.relative(probe, candidate));
    } catch (err) {
      if (err instanceof KernelError) throw err;
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ELOOP") {
        throw new KernelError(
          "ELOOP",
          `Too many levels of symbolic links -> ${relativePath}`,
          { cause: err }
        );
      }
      if (code === "ENOENT") {
        const parent = path.dirname(probe);
        if (parent === probe) {
          throw new KernelError(
            "EACCES",
            `Security violation: unable to resolve path -> ${relativePath}`
          );
        }
        probe = parent;
        continue;
      }
      throw err;
    }
  }
}

/**
 * Normalize a sandbox-relative POSIX path for virtual/memory filesystems.
 * Blocks absolute paths and ".." traversal while allowing filenames like "..foo".
 */
export function normalizeSandboxRelativePath(relativePath: string): string {
  if (!relativePath || !relativePath.trim()) {
    throw new KernelError("EINVAL", "Path must not be blank.");
  }
  const slashNorm = relativePath.replace(/\\/g, "/");
  if (slashNorm.startsWith("/")) {
    throw new KernelError(
      "EACCES",
      `Security violation: absolute path escapes sandbox -> ${relativePath}`
    );
  }
  const normalized = path.posix.normalize(slashNorm);
  if (normalized === ".." || normalized.startsWith("../")) {
    throw new KernelError(
      "EACCES",
      `Security violation: path escapes workspace sandbox -> ${relativePath}`
    );
  }
  return normalized === "." ? "" : normalized;
}

/**
 * Reject any path traversing or targeting a security-protected directory segment
 * (e.g., .git, .hg, .svn) so ignored VCS metadata cannot be read or tampered with.
 */
export function assertNoDeniedSegment(
  relativePath: string,
  deniedDirs: ReadonlySet<string>
): void {
  if (deniedDirs.size === 0) return;
  const segments = relativePath.replace(/\\/g, "/").split("/");
  for (const seg of segments) {
    if (seg && deniedDirs.has(seg)) {
      throw new KernelError(
        "EACCES",
        `Security violation: access to protected directory "${seg}" is denied -> ${relativePath}`
      );
    }
  }
}
