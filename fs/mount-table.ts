import path from "node:path";
import { KernelError } from "../lib/errno.js";
import type { FileStat, FileSystem } from "./types.js";

/**
 * Wrap any FileSystem as a read-only mount view (analogous to Linux MS_RDONLY bind-mount).
 * Rejects any mutating call at the VFS boundary with -EROFS.
 */
export function mountReadOnly(base: FileSystem): FileSystem {
  if (base.readonly) {
    return base;
  }
  return {
    root: base.root,
    readonly: true,
    listFiles: () => base.listFiles(),
    grepSearch: (pattern) => base.grepSearch(pattern),
    readFile: (rel, start, end) => base.readFile(rel, start, end),
    stat: (rel) => base.stat(rel),
    writeFile: async (rel) => {
      throw new KernelError(
        "EROFS",
        `Read-only mount: cannot write "${rel}".`
      );
    },
    replaceInFile: async (rel) => {
      throw new KernelError(
        "EROFS",
        `Read-only mount: cannot modify "${rel}".`
      );
    },
  };
}

export interface MountEntry {
  readonly mountPoint: string;
  readonly fs: FileSystem;
}

export interface ResolvedMount {
  readonly mountPoint: string;
  readonly relativePath: string;
  readonly fs: FileSystem;
}

function normalizeMountPoint(raw: string): string {
  const norm = path.posix.normalize(raw.startsWith("/") ? raw : `/${raw}`);
  return norm.length > 1 && norm.endsWith("/") ? norm.slice(0, -1) : norm;
}

/**
 * Multi-mountpoint VFS routing table (analogous to Linux vfsmount / mnt_namespace).
 * Routes virtual paths to the longest-matching mounted FileSystem.
 */
export class MountTable {
  private readonly mounts = new Map<string, FileSystem>();

  mount(
    mountPoint: string,
    fs: FileSystem,
    options?: { readonly?: boolean }
  ): void {
    const key = normalizeMountPoint(mountPoint);
    const effective = options?.readonly ? mountReadOnly(fs) : fs;
    this.mounts.set(key, effective);
  }

  unmount(mountPoint: string): boolean {
    return this.mounts.delete(normalizeMountPoint(mountPoint));
  }

  list(): readonly MountEntry[] {
    return [...this.mounts.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([mountPoint, fs]) => ({ mountPoint, fs }));
  }

  resolve(virtualPath: string): ResolvedMount {
    const clean = path.posix.normalize(
      virtualPath.startsWith("/") ? virtualPath : `/${virtualPath}`
    );

    let bestPoint: string | null = null;
    let bestFs: FileSystem | null = null;

    for (const [point, fs] of this.mounts.entries()) {
      const exactMatch = clean === point;
      const prefixMatch =
        point === "/"
          ? clean.startsWith("/")
          : clean.startsWith(`${point}/`);

      if ((exactMatch || prefixMatch) && (!bestPoint || point.length > bestPoint.length)) {
        bestPoint = point;
        bestFs = fs;
      }
    }

    if (!bestPoint || !bestFs) {
      throw new KernelError(
        "ENOENT",
        `No filesystem mounted for path "${virtualPath}".`
      );
    }

    const relativePath =
      bestPoint === "/"
        ? clean.slice(1)
        : clean === bestPoint
        ? ""
        : clean.slice(bestPoint.length + 1);

    return { mountPoint: bestPoint, relativePath, fs: bestFs };
  }

  async readFile(
    virtualPath: string,
    startLine?: number,
    endLine?: number
  ): Promise<string> {
    const { fs, relativePath } = this.resolve(virtualPath);
    return fs.readFile(relativePath, startLine, endLine);
  }

  async stat(virtualPath: string): Promise<FileStat> {
    const { fs, relativePath } = this.resolve(virtualPath);
    return fs.stat(relativePath);
  }
}
