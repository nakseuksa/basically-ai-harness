package com.harness.coding;

import java.io.IOException;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.FileVisitResult;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.SimpleFileVisitor;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;
import java.util.regex.PatternSyntaxException;

/**
 * v11 本地代码沙箱环境（WorkspaceEnvironment）：
 * 对标 BrowserEnvironment，演示同一套 Harness 架构如何无缝托管文件系统沙箱：
 *  - `resolveSafePath(...)` 同时校验词法路径与真实路径（`toRealPath()`），彻底阻断 `../` 与符号链接逃逸（AUD-003）
 *  - `grepSearch` 自动忽略 `.git`/`node_modules`/`build` 与二进制/超大文件，避免单文件损坏导致整次检索崩溃（AUD-020）
 *  - `replaceInFile` 从 `firstIdx + 1` 检测重叠歧义匹配（AUD-019），并采用临时文件原子替换落盘
 */
public final class WorkspaceEnvironment implements AutoCloseable {
    private static final Set<String> IGNORED_DIRS = Set.of(".git", "node_modules", "build", "target", ".gradle", "dist");
    private static final long MAX_GREP_FILE_BYTES = 1_024 * 1_024L;   // 1 MB
    private static final long MAX_READ_FILE_BYTES = 2 * 1_024 * 1_024L; // 2 MB
    private static final int MAX_GREP_HITS = 200;

    private final Path root;
    private final Path realRoot;
    private boolean closed = false;

    public WorkspaceEnvironment(Path root) {
        this.root = root.toAbsolutePath().normalize();
        this.realRoot = resolveRealRoot(this.root);
    }

    private static Path resolveRealRoot(Path normalizedRoot) {
        try {
            return Files.exists(normalizedRoot) ? normalizedRoot.toRealPath() : normalizedRoot;
        } catch (IOException e) {
            return normalizedRoot;
        }
    }

    public Path root() {
        return root;
    }

    public boolean isClosed() {
        return closed;
    }

    public Path resolveSafePath(String relativePath) {
        ensureOpen();
        if (relativePath == null || relativePath.isBlank()) {
            throw new IllegalArgumentException("Path must not be blank.");
        }
        Path candidate = root.resolve(relativePath).normalize();
        if (!candidate.startsWith(root)) {
            throw new SecurityException("Security violation: path escapes workspace sandbox -> " + relativePath);
        }
        verifyRealPathWithinRoot(candidate, relativePath);
        return candidate;
    }

    private void verifyRealPathWithinRoot(Path candidate, String rawRelativePath) {
        try {
            Path current = candidate;
            while (current != null && !Files.exists(current, LinkOption.NOFOLLOW_LINKS)) {
                current = current.getParent();
            }
            if (current != null && Files.exists(current)) {
                Path realTarget = current.toRealPath();
                if (!realTarget.startsWith(realRoot)) {
                    throw new SecurityException("Security violation: symlink escapes workspace sandbox -> " + rawRelativePath);
                }
            }
        } catch (SecurityException se) {
            throw se;
        } catch (IOException e) {
            throw new SecurityException("Security violation: unable to resolve real path -> " + rawRelativePath, e);
        }
    }

    public String listFiles() {
        ensureOpen();
        List<Path> files = collectWorkspaceFiles();
        if (files.isEmpty()) {
            return "(empty workspace)";
        }
        return files.stream()
                .map(p -> root.relativize(p).toString().replace('\\', '/'))
                .sorted()
                .reduce((a, b) -> a + "\n" + b)
                .orElse("(empty workspace)");
    }

    public String grepSearch(String patternText) {
        ensureOpen();
        if (patternText == null || patternText.isEmpty()) {
            throw new IllegalArgumentException("pattern must not be empty.");
        }
        Pattern pattern;
        try {
            pattern = Pattern.compile(patternText);
        } catch (PatternSyntaxException e) {
            throw new IllegalArgumentException("Invalid regex pattern: " + e.getDescription());
        }

        List<String> hits = new ArrayList<>();
        boolean truncated = false;
        List<Path> files = collectWorkspaceFiles();
        files.sort(Comparator.comparing(p -> root.relativize(p).toString()));

        for (Path file : files) {
            if (hits.size() >= MAX_GREP_HITS) {
                truncated = true;
                break;
            }
            try {
                if (Files.size(file) > MAX_GREP_FILE_BYTES) {
                    continue;
                }
                byte[] bytes = Files.readAllBytes(file);
                if (looksBinary(bytes)) {
                    continue;
                }
                String rel = root.relativize(file).toString().replace('\\', '/');
                List<String> lines = Files.readAllLines(file, StandardCharsets.UTF_8);
                for (int i = 0; i < lines.size(); i++) {
                    if (pattern.matcher(lines.get(i)).find()) {
                        hits.add(rel + ":" + (i + 1) + ": " + lines.get(i).trim());
                        if (hits.size() >= MAX_GREP_HITS) {
                            truncated = true;
                            break;
                        }
                    }
                }
            } catch (CharacterCodingException ignored) {
                // 非 UTF-8 二进制文件直接跳过，绝不中断整次搜索（AUD-020）
            } catch (IOException ignored) {
                // 跳过单文件读取错误
            }
        }

        if (hits.isEmpty()) {
            return "No matches for pattern: " + patternText;
        }
        String joined = String.join("\n", hits);
        return truncated ? joined + "\n... [truncated, showing first " + MAX_GREP_HITS + " matches]" : joined;
    }

    public String readFile(String relativePath, Integer startLine, Integer endLine) {
        Path file = resolveSafePath(relativePath);
        if (!Files.isRegularFile(file)) {
            throw new IllegalArgumentException("File not found: " + relativePath + ". Call list_files first.");
        }
        try {
            long size = Files.size(file);
            if (size > MAX_READ_FILE_BYTES) {
                throw new IllegalArgumentException("File too large to read in full (" + size + " bytes > "
                        + MAX_READ_FILE_BYTES + " bytes): " + relativePath);
            }
            List<String> lines = Files.readAllLines(file, StandardCharsets.UTF_8);
            int from = startLine != null ? Math.max(1, startLine) : 1;
            int to = endLine != null ? Math.min(lines.size(), endLine) : lines.size();
            if (from > to || lines.isEmpty()) {
                return "(empty range)";
            }
            StringBuilder out = new StringBuilder();
            for (int i = from; i <= to; i++) {
                out.append(i).append(": ").append(lines.get(i - 1)).append('\n');
            }
            return out.toString().trim();
        } catch (IOException e) {
            throw new RuntimeException("Failed to read file " + relativePath + ": " + e.getMessage(), e);
        }
    }

    public String replaceInFile(String relativePath, String oldText, String newText) {
        Path file = resolveSafePath(relativePath);
        if (!Files.isRegularFile(file)) {
            throw new IllegalArgumentException("File not found: " + relativePath);
        }
        if (oldText == null || oldText.isEmpty()) {
            throw new IllegalArgumentException("oldText must not be empty.");
        }
        try {
            String content = Files.readString(file, StandardCharsets.UTF_8);
            int firstIdx = content.indexOf(oldText);
            if (firstIdx < 0) {
                throw new IllegalArgumentException(
                        "oldText not found in " + relativePath + ". Call read_file to inspect exact lines before editing."
                );
            }
            // 从 firstIdx + 1 检测，彻底捕获重叠匹配（例如 "aaa" 中的 "aa"，AUD-019）
            int secondIdx = content.indexOf(oldText, firstIdx + 1);
            if (secondIdx >= 0) {
                throw new IllegalArgumentException(
                        "oldText matched multiple locations in " + relativePath
                                + ". Provide more surrounding context so the replacement target is unique."
                );
            }

            String updated = content.substring(0, firstIdx)
                    + (newText != null ? newText : "")
                    + content.substring(firstIdx + oldText.length());
            writeAtomically(file, updated);
            return "Updated " + relativePath + " successfully (1 replacement applied).";
        } catch (IOException e) {
            throw new RuntimeException("Failed to edit file " + relativePath + ": " + e.getMessage(), e);
        }
    }

    private List<Path> collectWorkspaceFiles() {
        List<Path> files = new ArrayList<>();
        if (!Files.exists(root)) {
            return files;
        }
        try {
            Files.walkFileTree(root, new SimpleFileVisitor<>() {
                @Override
                public FileVisitResult preVisitDirectory(Path dir, BasicFileAttributes attrs) {
                    if (!dir.equals(root)) {
                        Path name = dir.getFileName();
                        if (name != null && IGNORED_DIRS.contains(name.toString())) {
                            return FileVisitResult.SKIP_SUBTREE;
                        }
                        if (Files.isSymbolicLink(dir)) {
                            return FileVisitResult.SKIP_SUBTREE;
                        }
                    }
                    return FileVisitResult.CONTINUE;
                }

                @Override
                public FileVisitResult visitFile(Path file, BasicFileAttributes attrs) {
                    if (!Files.isSymbolicLink(file) && attrs.isRegularFile()) {
                        files.add(file);
                    }
                    return FileVisitResult.CONTINUE;
                }
            });
        } catch (IOException e) {
            throw new RuntimeException("Failed to walk workspace: " + e.getMessage(), e);
        }
        return files;
    }

    private static boolean looksBinary(byte[] bytes) {
        int checkLen = Math.min(bytes.length, 8192);
        for (int i = 0; i < checkLen; i++) {
            if (bytes[i] == 0) {
                return true;
            }
        }
        return false;
    }

    private static void writeAtomically(Path target, String content) throws IOException {
        Path parent = target.getParent();
        Path tmp = Files.createTempFile(parent, ".harness-edit-", ".tmp");
        try {
            Files.writeString(tmp, content, StandardCharsets.UTF_8);
            try {
                Files.move(tmp, target, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
            } catch (AtomicMoveNotSupportedException e) {
                Files.move(tmp, target, StandardCopyOption.REPLACE_EXISTING);
            }
        } catch (IOException e) {
            Files.deleteIfExists(tmp);
            throw e;
        }
    }

    @Override
    public void close() {
        closed = true;
    }

    private void ensureOpen() {
        if (closed) {
            throw new IllegalStateException("WorkspaceEnvironment is already closed.");
        }
    }
}
