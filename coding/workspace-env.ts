import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const IGNORED_DIRS = new Set([".git", "node_modules", "build", "target", "dist"]);
const MAX_GREP_FILE_BYTES = 1024 * 1024; // 1 MB
const MAX_GREP_MATCHES = 200;
const MAX_READ_FILE_BYTES = 2 * 1024 * 1024; // 2 MB

function isPathEscaping(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  // AUD-033：精确判断 ".." 或 "../"，不误伤以 ".." 开头的合法文件名（如 "..foo"）
  return rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
}

function isLikelyBinary(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 8192);
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

/**
 * v11 本地代码沙箱环境（WorkspaceEnvironment）：
 *  - resolveSafePath + resolveSafeRealPath 双重防护：同时阻断 `../` 路径穿越与符号链接逃逸（AUD-003 / AUD-033）
 *  - listFiles / grepSearch 跳过 .git/node_modules/build/target/dist、符号链接、大文件与二进制文件（AUD-020）
 *  - replaceInFile 检测重叠匹配（firstIdx + 1）并采用临时文件 rename 原子写入（AUD-019）
 */
export class WorkspaceEnvironment {
  readonly root: string;
  private closed = false;

  constructor(rootDir: string) {
    this.root = path.resolve(rootDir);
  }

  resolveSafePath(relativePath: string): string {
    this.ensureOpen();
    if (!relativePath || !relativePath.trim()) {
      throw new Error("Path must not be blank.");
    }
    const candidate = path.resolve(this.root, relativePath);
    if (isPathEscaping(this.root, candidate)) {
      throw new Error(`Security violation: path escapes workspace sandbox -> ${relativePath}`);
    }
    return candidate;
  }

  /**
   * AUD-003：在真实文件系统上解析符号链接，确保目标或其最近存在的祖先严格落在 realRoot 之内。
   */
  async resolveSafeRealPath(relativePath: string): Promise<string> {
    const candidate = this.resolveSafePath(relativePath);
    const realRoot = await fs.realpath(this.root);

    let probe = candidate;
    while (true) {
      try {
        const realProbe = await fs.realpath(probe);
        if (isPathEscaping(realRoot, realProbe)) {
          throw new Error(
            `Security violation: symlink escapes workspace sandbox -> ${relativePath}`
          );
        }
        return probe === candidate
          ? realProbe
          : path.join(realProbe, path.relative(probe, candidate));
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
          const parent = path.dirname(probe);
          if (parent === probe) {
            throw new Error(`Security violation: unable to resolve path -> ${relativePath}`);
          }
          probe = parent;
          continue;
        }
        throw err;
      }
    }
  }

  async listFiles(): Promise<string> {
    this.ensureOpen();
    const out: string[] = [];
    const walk = async (dir: string) => {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        // AUD-003 & AUD-020：跳过所有符号链接与忽略目录
        if (entry.isSymbolicLink()) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (IGNORED_DIRS.has(entry.name)) continue;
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
    this.ensureOpen();
    let regex: RegExp;
    try {
      regex = new RegExp(patternText);
    } catch (err) {
      throw new Error(
        `Invalid regex pattern "${patternText}": ${err instanceof Error ? err.message : String(err)}`
      );
    }

    const filesText = await this.listFiles();
    if (filesText === "(empty workspace)") return `No matches for pattern: ${patternText}`;
    const hits: string[] = [];
    let truncated = false;

    for (const rel of filesText.split("\n")) {
      if (hits.length >= MAX_GREP_MATCHES) {
        truncated = true;
        break;
      }
      try {
        const realFile = await this.resolveSafeRealPath(rel);
        const stat = await fs.stat(realFile);
        if (stat.size > MAX_GREP_FILE_BYTES) continue;
        const buf = await fs.readFile(realFile);
        if (isLikelyBinary(buf)) continue;

        const lines = buf.toString("utf8").split(/\r?\n/);
        for (let idx = 0; idx < lines.length; idx++) {
          if (regex.test(lines[idx]!)) {
            hits.push(`${rel}:${idx + 1}: ${lines[idx]!.trim()}`);
            if (hits.length >= MAX_GREP_MATCHES) {
              truncated = true;
              break;
            }
          }
        }
      } catch {
        // 单文件读取/权限异常跳过，不中断全局搜索
      }
    }

    if (hits.length === 0) return `No matches for pattern: ${patternText}`;
    if (truncated) {
      hits.push(`... [truncated at ${MAX_GREP_MATCHES} matches]`);
    }
    return hits.join("\n");
  }

  async readFile(relativePath: string, startLine?: number, endLine?: number): Promise<string> {
    const file = await this.resolveSafeRealPath(relativePath);
    const stat = await fs.stat(file);
    if (stat.size > MAX_READ_FILE_BYTES) {
      throw new Error(
        `File ${relativePath} is too large (${stat.size} bytes > ${MAX_READ_FILE_BYTES} bytes limit).`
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

  async replaceInFile(relativePath: string, oldText: string, newText: string): Promise<string> {
    const file = await this.resolveSafeRealPath(relativePath);
    if (!oldText) throw new Error("oldText must not be empty.");
    const content = await fs.readFile(file, "utf8");
    const firstIdx = content.indexOf(oldText);
    if (firstIdx < 0) {
      throw new Error(`oldText not found in ${relativePath}. Call read_file first.`);
    }
    // AUD-019：从 firstIdx + 1 查找，准确捕获重叠匹配（例如在 "aaa" 中匹配 "aa"）
    const secondIdx = content.indexOf(oldText, firstIdx + 1);
    if (secondIdx >= 0) {
      throw new Error(
        `oldText matched multiple locations in ${relativePath}. Provide more surrounding context.`
      );
    }
    const updated =
      content.slice(0, firstIdx) + newText + content.slice(firstIdx + oldText.length);

    // AUD-019：同目录临时文件 + rename 原子替换
    const tmpFile = `${file}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    try {
      await fs.writeFile(tmpFile, updated, "utf8");
      await fs.rename(tmpFile, file);
    } catch (err) {
      await fs.rm(tmpFile, { force: true }).catch(() => {});
      throw err;
    }
    return `Updated ${relativePath} successfully (1 replacement applied).`;
  }

  close(): void {
    this.closed = true;
  }

  private ensureOpen(): void {
    if (this.closed) {
      throw new Error("WorkspaceEnvironment is already closed.");
    }
  }
}
