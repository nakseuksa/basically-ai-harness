import { KernelError } from "../lib/errno.js";
import {
  assertNoDeniedSegment,
  normalizeSandboxRelativePath,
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

/**
 * Pure in-memory VFS backend (analogous to Linux tmpfs/ramfs).
 * Ideal for fast deterministic unit tests and ephemeral workspaces without touching disk.
 */
export class MemoryFs implements FileSystem {
  readonly root: string;
  readonly readonly: boolean;
  private readonly files: Map<string, string>;
  private readonly ignoredDirs: ReadonlySet<string>;
  private readonly deniedDirs: ReadonlySet<string>;
  private readonly maxReadBytes: number;
  private readonly maxGrepFileBytes: number;
  private readonly maxGrepMatches: number;

  constructor(
    initialFiles: Record<string, string> = {},
    options: MountOptions & { root?: string; backingStore?: Map<string, string> } = {}
  ) {
    this.root = options.root ?? "mem://workspace";
    this.readonly = options.readonly ?? false;
    this.ignoredDirs = options.ignoredDirs ?? DEFAULT_IGNORED_DIRS;
    this.deniedDirs = options.deniedDirs ?? DEFAULT_DENIED_DIRS;
    this.maxReadBytes = options.maxReadBytes ?? DEFAULT_MAX_READ_FILE_BYTES;
    this.maxGrepFileBytes =
      options.maxGrepFileBytes ?? DEFAULT_MAX_GREP_FILE_BYTES;
    this.maxGrepMatches = options.maxGrepMatches ?? DEFAULT_MAX_GREP_MATCHES;

    if (options.backingStore) {
      this.files = options.backingStore;
    } else {
      this.files = new Map<string, string>();
      for (const [k, v] of Object.entries(initialFiles)) {
        const norm = normalizeSandboxRelativePath(k);
        if (norm) this.files.set(norm, v);
      }
    }
  }

  asReadOnly(): MemoryFs {
    return new MemoryFs(
      {},
      {
        root: this.root,
        readonly: true,
        backingStore: this.files,
        ignoredDirs: this.ignoredDirs,
        deniedDirs: this.deniedDirs,
        maxReadBytes: this.maxReadBytes,
        maxGrepFileBytes: this.maxGrepFileBytes,
        maxGrepMatches: this.maxGrepMatches,
      }
    );
  }

  private isIgnored(relPath: string): boolean {
    const parts = relPath.split("/");
    return (
      parts.some((seg) => this.deniedDirs.has(seg)) ||
      parts.slice(0, -1).some((seg) => this.ignoredDirs.has(seg))
    );
  }

  async stat(relativePath: string): Promise<FileStat> {
    const norm = normalizeSandboxRelativePath(relativePath);
    assertNoDeniedSegment(norm, this.deniedDirs);
    const content = this.files.get(norm);
    if (content === undefined) {
      throw new KernelError("ENOENT", `No such file: ${relativePath}`);
    }
    return {
      size: Buffer.byteLength(content, "utf8"),
      isFile: true,
      isDirectory: false,
    };
  }

  async listFiles(): Promise<string> {
    const visible = [...this.files.keys()]
      .filter((p) => !this.isIgnored(p))
      .sort();
    return visible.length === 0 ? "(empty workspace)" : visible.join("\n");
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

    const visible = [...this.files.keys()]
      .filter((p) => !this.isIgnored(p))
      .sort();
    if (visible.length === 0) return `No matches for pattern: ${patternText}`;

    const hits: string[] = [];
    let truncated = false;

    for (const rel of visible) {
      if (hits.length >= this.maxGrepMatches) {
        truncated = true;
        break;
      }
      const text = this.files.get(rel)!;
      if (Buffer.byteLength(text, "utf8") > this.maxGrepFileBytes) continue;
      const lines = text.split(/\r?\n/);
      for (let idx = 0; idx < lines.length; idx++) {
        if (regex.test(lines[idx]!)) {
          hits.push(`${rel}:${idx + 1}: ${lines[idx]!.trim()}`);
          if (hits.length >= this.maxGrepMatches) {
            truncated = true;
            break;
          }
        }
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
    const norm = normalizeSandboxRelativePath(relativePath);
    assertNoDeniedSegment(norm, this.deniedDirs);
    const content = this.files.get(norm);
    if (content === undefined) {
      throw new KernelError("ENOENT", `No such file: ${relativePath}`);
    }
    const size = Buffer.byteLength(content, "utf8");
    if (size > this.maxReadBytes) {
      throw new KernelError(
        "EFBIG",
        `File ${relativePath} is too large (${size} bytes > ${this.maxReadBytes} bytes limit).`
      );
    }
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
    if (this.readonly) {
      throw new KernelError(
        "EROFS",
        `Read-only filesystem: cannot modify "${relativePath}".`
      );
    }
    const norm = normalizeSandboxRelativePath(relativePath);
    if (!norm) {
      throw new KernelError("EINVAL", "Path must name a file.");
    }
    assertNoDeniedSegment(norm, this.deniedDirs);
    this.files.set(norm, content);
  }

  async replaceInFile(
    relativePath: string,
    oldText: string,
    newText: string
  ): Promise<string> {
    if (this.readonly) {
      throw new KernelError(
        "EROFS",
        `Read-only filesystem: cannot modify "${relativePath}".`
      );
    }
    if (!oldText) {
      throw new KernelError("EINVAL", "oldText must not be empty.");
    }
    const norm = normalizeSandboxRelativePath(relativePath);
    assertNoDeniedSegment(norm, this.deniedDirs);
    const content = this.files.get(norm);
    if (content === undefined) {
      throw new KernelError("ENOENT", `No such file: ${relativePath}`);
    }
    const firstIdx = content.indexOf(oldText);
    if (firstIdx < 0) {
      throw new KernelError(
        "ENOENT",
        `oldText not found in ${relativePath}. Call read_file first.`
      );
    }
    const secondIdx = content.indexOf(oldText, firstIdx + 1);
    if (secondIdx >= 0) {
      throw new KernelError(
        "EINVAL",
        `oldText matched multiple locations in ${relativePath}. Provide more surrounding context.`
      );
    }
    const updated =
      content.slice(0, firstIdx) + newText + content.slice(firstIdx + oldText.length);
    this.files.set(norm, updated);
    return `Updated ${relativePath} successfully (1 replacement applied).`;
  }
}
