import {
  LocalSandboxFs,
  mountReadOnly,
  type FileStat,
  type FileSystem,
  type MountOptions,
} from "../../fs/index.js";
import { KernelError } from "../../lib/errno.js";
import { ManagedDevice } from "../base/device.js";

/**
 * Kernel-managed workspace device backed by any VFS FileSystem
 * (LocalSandboxFs on disk or MemoryFs in RAM).
 */
export class WorkspaceDevice extends ManagedDevice {
  private readonly fs: FileSystem;

  constructor(
    fsOrRootDir: FileSystem | string,
    options?: MountOptions & { name?: string }
  ) {
    super(options?.name ?? "workspace", "workspace");
    this.fs =
      typeof fsOrRootDir === "string"
        ? new LocalSandboxFs(fsOrRootDir, options)
        : fsOrRootDir;
  }

  get root(): string {
    return this.fs.root;
  }

  get readonly(): boolean {
    return this.fs.readonly;
  }

  /**
   * Create a read-only sibling device view backed by the same VFS mount.
   * Automatically revoked when the parent WorkspaceDevice closes.
   */
  async createReadOnlyView(name: string = `${this.name}:ro`): Promise<WorkspaceDevice> {
    if (!this.isOpen) {
      throw new KernelError(
        "ENODEV",
        `Device "${this.name}" (${this.kind}) is not open (state=${this.state}).`
      );
    }
    const ro = new WorkspaceDevice(mountReadOnly(this.fs), { name });
    await ro.open();
    this.registerDependent(ro);
    return ro;
  }

  protected onOpen(): void {
    // No-op: underlying VFS is ready immediately
  }

  protected onClose(): void {
    // Active-operation revocation in ManagedDevice blocks further operations with -ENODEV
  }

  listFiles(): Promise<string> {
    return this.withActive(() => this.fs.listFiles());
  }

  grepSearch(patternText: string): Promise<string> {
    return this.withActive(() => this.fs.grepSearch(patternText));
  }

  readFile(
    relativePath: string,
    startLine?: number,
    endLine?: number
  ): Promise<string> {
    return this.withActive(() =>
      this.fs.readFile(relativePath, startLine, endLine)
    );
  }

  writeFile(relativePath: string, content: string): Promise<void> {
    return this.withActive(() => this.fs.writeFile(relativePath, content));
  }

  replaceInFile(
    relativePath: string,
    oldText: string,
    newText: string
  ): Promise<string> {
    return this.withActive(() =>
      this.fs.replaceInFile(relativePath, oldText, newText)
    );
  }

  stat(relativePath: string): Promise<FileStat> {
    return this.withActive(() => this.fs.stat(relativePath));
  }
}
