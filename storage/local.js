/**
 * XVFS Local Filesystem Storage Driver
 * Runs inside QuickJS and delegates sandboxed filesystem operations to ctx.fs
 * while preserving zero-copy streaming for reads and uploads.
 */
function normalizeRelPath(p) {
  const cleaned = String(p || "/")
    .replace(/\\/g, "/")
    .replace(/\/+$/g, "");
  if (!cleaned || cleaned === "/") return "/";
  return cleaned.startsWith("/") ? cleaned : `/${cleaned}`;
}

function joinPath(base, name) {
  const b = normalizeRelPath(base);
  const n = String(name || "").replace(/^\/+|\/+$/g, "");
  if (!n) return b;
  return b === "/" ? `/${n}` : `${b}/${n}`;
}

function parentDir(p) {
  const norm = normalizeRelPath(p);
  if (norm === "/") return "/";
  const idx = norm.lastIndexOf("/");
  return idx <= 0 ? "/" : norm.slice(0, idx);
}

function baseName(p) {
  const norm = normalizeRelPath(p);
  if (norm === "/") return "";
  const idx = norm.lastIndexOf("/");
  return idx < 0 ? norm : norm.slice(idx + 1);
}

export default defineDriver({
  id: "local",
  name: "本地存储",
  version: "1.0.0",
  group: "storage",
  description: "挂载服务器本地文件系统目录，支持零拷贝流式读写与完整文件管理操作。",
  capabilities: {
    read: true,
    write: true,
    mkdir: true,
    rename: true,
    move: true,
    copy: true,
    remove: true,
    proxy: true,
  },
  settings: [
    {
      key: "root_folder",
      label: "根目录路径",
      type: "text",
      required: true,
      placeholder: "/data/files",
      description: "需要挂载的服务器本地目录绝对或相对路径，所有读写均严格限制在该目录内。",
    },
    {
      key: "show_hidden",
      label: "显示隐藏文件",
      type: "switch",
      default: false,
      description: "是否列出以点号（.）开头的隐藏文件与目录。",
    },
    {
      key: "create_root_if_missing",
      label: "目录不存在时自动创建",
      type: "switch",
      default: true,
      description: "初始化挂载时若根目录不存在则自动创建。",
    },
  ],

  init(ctx) {
    const stat = ctx.fs.stat("/");
    if (!stat) {
      if (ctx.config.create_root_if_missing !== false) {
        ctx.fs.mkdir("/");
      } else {
        throw new Error(`Local root folder does not exist: ${ctx.config.root_folder || ""}`);
      }
    }
  },

  list(ctx, path) {
    const rel = normalizeRelPath(path);
    const items = ctx.fs.list(rel) || [];
    const showHidden = Boolean(ctx.config.show_hidden);
    return items.filter((item) => showHidden || !String(item.name || "").startsWith("."));
  },

  get(ctx, path) {
    const rel = normalizeRelPath(path);
    const item = ctx.fs.stat(rel);
    if (!item) return null;
    if (!ctx.config.show_hidden && rel !== "/" && String(item.name || "").startsWith(".")) {
      return null;
    }
    return item;
  },

  link(ctx, file) {
    const rel = normalizeRelPath(file.path || file.name);
    const stat = ctx.fs.stat(rel);
    if (!stat) {
      throw new Error(`File not found: ${rel}`);
    }
    if (stat.isDir) {
      throw new Error(`Cannot open direct stream for directory: ${rel}`);
    }
    const localPath = ctx.fs.resolveLocalPath(rel);
    return {
      kind: "local",
      localPath,
      size: stat.size,
      etag: stat.etag,
      contentType: stat.mimeType,
      proxy: true,
    };
  },

  mkdir(ctx, parentPath, name) {
    ctx.fs.mkdir(joinPath(parentPath, name));
  },

  rename(ctx, path, newName) {
    const src = normalizeRelPath(path);
    const dst = joinPath(parentDir(src), newName);
    ctx.fs.rename(src, dst);
  },

  move(ctx, srcPath, dstDirPath) {
    const src = normalizeRelPath(srcPath);
    const dst = joinPath(dstDirPath, baseName(src));
    ctx.fs.move(src, dst);
  },

  copy(ctx, srcPath, dstDirPath) {
    const src = normalizeRelPath(srcPath);
    const dst = joinPath(dstDirPath, baseName(src));
    ctx.fs.copy(src, dst);
  },

  remove(ctx, path) {
    ctx.fs.remove(normalizeRelPath(path));
  },

  put(ctx, parentPath, file) {
    const dst = joinPath(parentPath, file.name);
    return ctx.fs.commitUpload(file.uploadId, dst, file.overwrite !== false);
  },
});
