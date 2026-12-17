import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  LocalSandboxFs,
  MemoryFs,
  mountReadOnly,
  MountTable,
} from "../fs/index.js";
import { isKernelError } from "../lib/index.js";

describe("fs/: VFS Sandbox Path Lookup, LocalSandboxFs, MemoryFs & MountTable", () => {
  it("LocalSandboxFs blocks traversal/symlinks (AUD-003), allows ..foo (AUD-033), rejects overlap (AUD-019), and skips .git/binary (AUD-020)", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "vfs-local-"));
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "vfs-outside-"));
    try {
      const secretPath = path.join(outside, "secret.txt");
      await fs.writeFile(secretPath, "TOP_SECRET", "utf8");
      await fs.symlink(secretPath, path.join(tmp, "escape.txt"));
      await fs.writeFile(path.join(tmp, "..foo"), "dotdot-ok\n", "utf8");
      await fs.writeFile(path.join(tmp, "overlap.txt"), "aaa", "utf8");
      await fs.mkdir(path.join(tmp, ".git"), { recursive: true });
      await fs.writeFile(path.join(tmp, ".git", "config"), "needle_git", "utf8");
      await fs.writeFile(
        path.join(tmp, "blob.bin"),
        Buffer.from([0x00, 0x01, 0x6e, 0x65, 0x65, 0x64, 0x6c, 0x65])
      );
      await fs.writeFile(path.join(tmp, "ok.txt"), "needle_text\n", "utf8");

      const localFs = new LocalSandboxFs(tmp);

      await assert.rejects(
        () => localFs.readFile("../../etc/passwd"),
        (err) => isKernelError(err, "EACCES")
      );
      await assert.rejects(
        () => localFs.readFile("escape.txt"),
        (err) => isKernelError(err, "EACCES")
      );
      await assert.rejects(
        () => localFs.replaceInFile("escape.txt", "TOP", "HACK"),
        (err) => isKernelError(err, "EACCES")
      );

      assert.equal(await localFs.readFile("..foo", 1, 1), "1: dotdot-ok");

      await assert.rejects(
        () => localFs.replaceInFile("overlap.txt", "aa", "b"),
        (err) => isKernelError(err, "EINVAL") && /multiple locations/.test(err.message)
      );

      const files = await localFs.listFiles();
      assert.ok(!files.includes(".git"));
      assert.ok(!files.includes("escape.txt"));
      assert.ok(files.includes("ok.txt"));

      const grep = await localFs.grepSearch("needle");
      assert.ok(grep.includes("ok.txt:1: needle_text"));
      assert.ok(!grep.includes(".git"));
      assert.ok(!grep.includes("blob.bin"));

      await assert.rejects(
        () => localFs.grepSearch("[unclosed"),
        (err) => isKernelError(err, "EINVAL")
      );

      // Read-only view rejects writes with EROFS
      const roFs = localFs.asReadOnly();
      await assert.rejects(
        () => roFs.replaceInFile("ok.txt", "needle_text", "edited"),
        (err) => isKernelError(err, "EROFS")
      );
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it("MemoryFs & MountTable route multiple mounts and enforce read-only bindings", async () => {
    const wsMem = new MemoryFs({
      "src/pricing.ts": "export const discount = 1.10;\n",
      "src/overlap.txt": "aaa",
    });
    const tmpMem = new MemoryFs({ "scratch.txt": "hello" });

    const table = new MountTable();
    table.mount("/workspace", wsMem, { readonly: true });
    table.mount("/tmp", tmpMem);

    assert.equal(
      await table.readFile("/workspace/src/pricing.ts", 1, 1),
      "1: export const discount = 1.10;"
    );
    assert.equal(await table.readFile("/tmp/scratch.txt"), "1: hello");

    // Read-only mount rejects writes via EROFS while underlying rw MemoryFs still allows writes
    const roMount = table.resolve("/workspace/src/pricing.ts").fs;
    await assert.rejects(
      () => roMount.replaceInFile("src/pricing.ts", "1.10", "0.90"),
      (err) => isKernelError(err, "EROFS")
    );

    const updated = await wsMem.replaceInFile("src/pricing.ts", "1.10", "0.90");
    assert.ok(updated.includes("1 replacement applied"));
    assert.equal(await wsMem.readFile("src/pricing.ts", 1, 1), "1: export const discount = 0.90;");

    await assert.rejects(
      () => wsMem.replaceInFile("src/overlap.txt", "aa", "b"),
      (err) => isKernelError(err, "EINVAL")
    );
    await assert.rejects(
      () => mountReadOnly(tmpMem).writeFile("x.txt", "nope"),
      (err) => isKernelError(err, "EROFS")
    );
  });

  it("blocks direct and symlinked access to protected VCS dirs (.git/.hg/.svn) and rejects root writeFile (F-09)", async () => {
    const parentTmp = await fs.mkdtemp(path.join(os.tmpdir(), "vfs-parent-"));
    const sandbox = path.join(parentTmp, "repo");
    await fs.mkdir(path.join(sandbox, ".git"), { recursive: true });
    await fs.writeFile(
      path.join(sandbox, ".git", "config"),
      "[core]\n\tbare = false\n",
      "utf8"
    );
    await fs.symlink(
      path.join(sandbox, ".git", "config"),
      path.join(sandbox, "git-link")
    );

    try {
      const localFs = new LocalSandboxFs(sandbox);

      for (const target of [".git/config", "git-link"]) {
        await assert.rejects(
          () => localFs.readFile(target),
          (err) => isKernelError(err, "EACCES")
        );
        await assert.rejects(
          () => localFs.stat(target),
          (err) => isKernelError(err, "EACCES")
        );
        await assert.rejects(
          () => localFs.replaceInFile(target, "bare = false", "bare = true"),
          (err) => isKernelError(err, "EACCES")
        );
      }
      await assert.rejects(
        () => localFs.writeFile(".git/hooks/pre-commit", "#!/bin/sh\necho pwn\n"),
        (err) => isKernelError(err, "EACCES")
      );

      // writeFile(".") must fail with EINVAL and leave no temp file in parentTmp
      await assert.rejects(
        () => localFs.writeFile(".", "bad"),
        (err) => isKernelError(err, "EINVAL")
      );
      const parentEntries = await fs.readdir(parentTmp);
      assert.deepEqual(parentEntries, ["repo"]);

      // MemoryFs enforces the exact same deniedDirs protection
      const memFs = new MemoryFs({ ".git/config": "[core]\n\tbare = false\n" });
      await assert.rejects(
        () => memFs.readFile(".git/config"),
        (err) => isKernelError(err, "EACCES")
      );
      await assert.rejects(
        () => memFs.writeFile(".git/config", "evil"),
        (err) => isKernelError(err, "EACCES")
      );
      await assert.rejects(
        () => memFs.replaceInFile(".git/config", "false", "true"),
        (err) => isKernelError(err, "EACCES")
      );
      await assert.rejects(
        () => memFs.stat(".git/config"),
        (err) => isKernelError(err, "EACCES")
      );
    } finally {
      await fs.rm(parentTmp, { recursive: true, force: true });
    }
  });
});
