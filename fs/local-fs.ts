import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { KernelError } from "../lib/errno.js";
import {
  assertNoDeniedSegment,
  resolveSafePath,
  resolveSafeRealPath,
} from "./path-lookup.js";
import {
  DEFAULT_DENIED_DIRS,
  DEFAULT_IGNORED_DIRS,
  DEFAULT_MAX_GREP_FILE_BYTES,
  DEFAULT_MAX_GREP_MATCHES,
  DEFAULT_MAX_READ_FILE_BYTES,
  type FileStat,
  type FileSystem,
  type MountOptions,
} from "./types.js";

function isLikelyBinary(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 8192);
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

/**
 * Local disk sandbox filesystem implementing VFS FileSystem:
 * - Path traversal & symlink escape defense (AUD-003 / AUD-033)
 * - Skips ignored dirs, symlinks, large files, and binary files (AUD-020)
 * - Overlap-aware unique replacement + temp-file rename atomic write (AUD-019)
 * - Enforces readonly mount flag (-EROFS)
 */
export class LocalSandboxFs implements FileSystem {
  readonly root: string;
  readonly readonly: boolean;
  private readonly ignoredDirs: ReadonlySet<string>;
  private readonly deniedDirs: ReadonlySet<string>;
  private readonly maxReadBytes: number;
  private readonly maxGrepFileBytes: number;
  private readonly maxGrepMatches: number;

  constructor(rootDir: string, options: MountOptions = {}) {
    this.root = path.resolve(rootDir);
    this.readonly = options.readonly ?? false;
    this.ignoredDirs = options.ignoredDirs ?? DEFAULT_IGNORED_DIRS;
    this.deniedDirs = options.deniedDirs ?? DEFAULT_DENIED_DIRS;
    this.maxReadBytes = options.maxReadBytes ?? DEFAULT_MAX_READ_FILE_BYTES;
    this.maxGrepFileBytes =
      options.maxGrepFileBytes ?? DEFAULT_MAX_GREP_FILE_BYTES;
    this.maxGrepMatches = options.maxGrepMatches ?? DEFAULT_MAX_GREP_MATCHES;
  }

  resolveSafePath(relativePath: string): string {
    return resolveSafePath(this.root, relativePath);
  }

  resolveSafeRealPath(relativePath: string): Promise<string> {
    return resolveSafeRealPath(this.root, relativePath);
  }

  private async resolveAllowedRealPath(
    relativePath: string
  ): Promise<{ realRoot: string; target: string }> {
    assertNoDeniedSegment(relativePath, this.deniedDirs);
    const target = await this.resolveSafeRealPath(relativePath);
    const realRoot = await fs.realpath(this.root);
    const realRel = path.relative(realRoot, target);
    assertNoDeniedSegment(realRel, this.deniedDirs);
    return { realRoot, target };
  }

  asReadOnly(): LocalSandboxFs {
    return new LocalSandboxFs(this.root, {
      readonly: true,
      ignoredDirs: this.ignoredDirs,
      deniedDirs: this.deniedDirs,
      maxReadBytes: this.maxReadBytes,
      maxGrepFileBytes: this.maxGrepFileBytes,
      maxGrepMatches: this.maxGrepMatches,
    });
  }

  async stat(relativePath: string): Promise<FileStat> {
    const { target: file } = await this.resolveAllowedRealPath(relativePath);
    try {
      const s = await fs.stat(file);
      return {
        size: s.size,
        isFile: s.isFile(),
        isDirectory: s.isDirectory(),
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        throw new KernelError("ENOENT", `No such file or directory: ${relativePath}`, {
          cause: err,
        });
      }
      throw err;
    }
  }

  async listFiles(): Promise<string> {
    const out: string[] = [];
    const walk = async (dir: string) => {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (this.ignoredDirs.has(entry.name) || this.deniedDirs.has(entry.name)) {
            continue;
          }
          await walk(full);
        } else if (entry.isFile()) {
          out.push(path.relative(this.root, full).replace(/\\/g, "/"));
        }
      }
    };
    await walk(this.root);
    out.sort();
    return out.length === 0 ? "(empty workspace)" : out.join("\n");
  }

  async grepSearch(patternText: string): Promise<string> {
    let regex: RegExp;
    try {
      regex = new RegExp(patternText);
    } catch (err) {
      throw new KernelError(
        "EINVAL",
        `Invalid regex pattern "${patternText}": ${err instanceof Error ? err.message : String(err)}`
      );
    }

    const filesText = await this.listFiles();
    if (filesText === "(empty workspace)") {
      return `No matches for pattern: ${patternText}`;
    }

    const hits: string[] = [];
    let truncated = false;

    for (const rel of filesText.split("\n")) {
      if (hits.length >= this.maxGrepMatches) {
        truncated = true;
        break;
      }
      try {
        const realFile = await this.resolveSafeRealPath(rel);
        const s = await fs.stat(realFile);
        if (s.size > this.maxGrepFileBytes) continue;
        const buf = await fs.readFile(realFile);
        if (isLikelyBinary(buf)) continue;

        const lines = buf.toString("utf8").split(/\r?\n/);
        for (let idx = 0; idx < lines.length; idx++) {
          if (regex.test(lines[idx]!)) {
            hits.push(`${rel}:${idx + 1}: ${lines[idx]!.trim()}`);
            if (hits.length >= this.maxGrepMatches) {
              truncated = true;
              break;
            }
          }
        }
      } catch {
        // Skip unreadable individual files rather than aborting full search
      }
    }

    if (hits.length === 0) return `No matches for pattern: ${patternText}`;
    if (truncated) {
      hits.push(`... [truncated at ${this.maxGrepMatches} matches]`);
    }
    return hits.join("\n");
  }

  async readFile(
    relativePath: string,
    startLine?: number,
    endLine?: number
  ): Promise<string> {
    const { target: file } = await this.resolveAllowedRealPath(relativePath);
    const s = await fs.stat(file);
    if (s.size > this.maxReadBytes) {
      throw new KernelError(
        "EFBIG",
        `File ${relativePath} is too large (${s.size} bytes > ${this.maxReadBytes} bytes limit).`
      );
    }
    const content = await fs.readFile(file, "utf8");
    const lines = content.split(/\r?\n/);
    const from = Math.max(1, startLine ?? 1);
    const to = Math.min(lines.length, endLine ?? lines.length);
    if (from > to) return "(empty range)";
    const out: string[] = [];
    for (let i = from; i <= to; i++) {
      out.push(`${i}: ${lines[i - 1]}`);
    }
    return out.join("\n");
  }

  async writeFile(relativePath: string, content: string): Promise<void> {
    this.ensureWritable(relativePath);
    const { realRoot, target: file } = await this.resolveAllowedRealPath(relativePath);
    if (file === realRoot) {
      throw new KernelError(
        "EINVAL",
        "Path must name a file inside the workspace sandbox, not the workspace root."
      );
    }
    await fs.mkdir(path.dirname(file), { recursive: true });
    await this.atomicWrite(file, content);
  }

  async replaceInFile(
    relativePath: string,
    oldText: string,
    newText: string
  ): Promise<string> {
    this.ensureWritable(relativePath);
    const { target: file } = await this.resolveAllowedRealPath(relativePath);
    if (!oldText) {
      throw new KernelError("EINVAL", "oldText must not be empty.");
    }
    const content = await fs.readFile(file, "utf8");
    const firstIdx = content.indexOf(oldText);
    if (firstIdx < 0) {
      throw new KernelError(
        "ENOENT",
        `oldText not found in ${relativePath}. Call read_file first.`
      );
    }
    // AUD-019: check from firstIdx + 1 to accurately catch overlapping matches ("aa" in "aaa")
    const secondIdx = content.indexOf(oldText, firstIdx + 1);
    if (secondIdx >= 0) {
      throw new KernelError(
        "EINVAL",
        `oldText matched multiple locations in ${relativePath}. Provide more surrounding context.`
      );
    }
    const updated =
      content.slice(0, firstIdx) + newText + content.slice(firstIdx + oldText.length);
    await this.atomicWrite(file, updated);
    return `Updated ${relativePath} successfully (1 replacement applied).`;
  }

  private ensureWritable(relativePath: string): void {
    if (this.readonly) {
      throw new KernelError(
        "EROFS",
        `Read-only filesystem: cannot modify "${relativePath}".`
      );
    }
  }

  private async atomicWrite(targetFile: string, content: string): Promise<void> {
    const tmpFile = `${targetFile}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    try {
      await fs.writeFile(tmpFile, content, "utf8");
      await fs.rename(tmpFile, targetFile);
    } catch (err) {
      await fs.rm(tmpFile, { force: true }).catch(() => {});
      throw err;
    }
  }
}
