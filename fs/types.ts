export interface FileStat {
  readonly size: number;
  readonly isFile: boolean;
  readonly isDirectory: boolean;
}

export interface MountOptions {
  readonly readonly?: boolean;
  readonly ignoredDirs?: ReadonlySet<string>;
  readonly maxReadBytes?: number;
  readonly maxGrepFileBytes?: number;
  readonly maxGrepMatches?: number;
}

export const DEFAULT_IGNORED_DIRS: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
  "build",
  "target",
  "dist",
]);

export const DEFAULT_MAX_GREP_FILE_BYTES = 1024 * 1024; // 1 MB
export const DEFAULT_MAX_GREP_MATCHES = 200;
export const DEFAULT_MAX_READ_FILE_BYTES = 2 * 1024 * 1024; // 2 MB

/**
 * VFS FileSystem contract decoupling sandbox file operations from concrete storage backends.
 */
export interface FileSystem {
  readonly root: string;
  readonly readonly: boolean;
  listFiles(): Promise<string>;
  grepSearch(patternText: string): Promise<string>;
  readFile(relativePath: string, startLine?: number, endLine?: number): Promise<string>;
  writeFile(relativePath: string, content: string): Promise<void>;
  replaceInFile(
    relativePath: string,
    oldText: string,
    newText: string
  ): Promise<string>;
  stat(relativePath: string): Promise<FileStat>;
}
