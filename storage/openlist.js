/**
 * XVFS OpenList Storage Driver
 * Compatible with OpenList HTTP API (/api/auth/login, /api/fs/*).
 */
function trimSlash(s) {
  return String(s || "").trim().replace(/\/+$/g, "");
}

function normalizePath(p) {
  const cleaned = String(p || "/")
    .replace(/\\/g, "/")
    .replace(/\/+$/g, "");
  if (!cleaned || cleaned === "/") return "/";
  return cleaned.startsWith("/") ? cleaned : `/${cleaned}`;
}

function joinPath(base, sub) {
  const b = normalizePath(base);
  const s = String(sub || "").replace(/^\/+|\/+$/g, "");
  if (!s) return b;
  return b === "/" ? `/${s}` : `${b}/${s}`;
}

function resolveRemotePath(ctx, relPath) {
  const root = normalizePath(ctx.config.root_folder || "/");
  return joinPath(root, relPath);
}

function login(ctx) {
  const baseUrl = trimSlash(ctx.config.url);
  const username = String(ctx.config.username || "").trim();
  const password = String(ctx.config.password || "");
  if (!username) {
    ctx.state.remove("token");
    return "";
  }

  let res;
  if (ctx.config.use_hash_login !== false) {
    const hashed = ctx.crypto.sha256Hex(`${password}-https://github.com/alist-org/alist`);
    res = ctx.http.post(`${baseUrl}/api/auth/login/hash`, {
      body: { username, password: hashed },
    });
  } else {
    res = ctx.http.post(`${baseUrl}/api/auth/login`, {
      body: { username, password },
    });
  }

  const data = res.json();
  if (!data || data.code !== 200 || !data.data?.token) {
    // Fallback to plain login if hash login is unsupported
    if (ctx.config.use_hash_login !== false) {
      const fallback = ctx.http.post(`${baseUrl}/api/auth/login`, {
        body: { username, password },
      });
      const fbData = fallback.json();
      if (fbData && fbData.code === 200 && fbData.data?.token) {
        ctx.state.set("token", fbData.data.token);
        return fbData.data.token;
      }
      throw new Error(`OpenList login failed: ${fbData?.message || data?.message || fallback.status}`);
    }
    throw new Error(`OpenList login failed: ${data?.message || res.status}`);
  }
  ctx.state.set("token", data.data.token);
  return data.data.token;
}

function apiRequest(ctx, endpoint, { method = "POST", body, headers = {}, uploadId, retry = true } = {}) {
  const baseUrl = trimSlash(ctx.config.url);
  let token = String(ctx.config.token || "").trim() || ctx.state.get("token") || "";
  if (!token && ctx.config.username) {
    token = login(ctx);
  }

  const reqHeaders = { ...headers };
  if (token) {
    reqHeaders.Authorization = token;
  }

  const res = ctx.http.request(`${baseUrl}/api${endpoint}`, {
    method,
    headers: reqHeaders,
    body,
    uploadId,
  });

  const payload = res.json();
  if (payload && payload.code === 401 && retry && ctx.config.username && !ctx.config.token) {
    login(ctx);
    return apiRequest(ctx, endpoint, { method, body, headers, uploadId, retry: false });
  }
  if (!payload || payload.code !== 200) {
    throw new Error(`OpenList API ${endpoint} failed: ${payload?.message || `HTTP ${res.status}`}`);
  }
  return payload.data;
}

function mapObject(item, parentRelPath) {
  const name = String(item.name || "");
  return {
    name,
    path: joinPath(parentRelPath, name),
    size: Number(item.size || 0) || 0,
    isDir: Boolean(item.is_dir),
    modified: item.modified || undefined,
    created: item.created || undefined,
    thumb: item.thumb || undefined,
    hashInfo: item.hash_info && typeof item.hash_info === "object" ? item.hash_info : undefined,
  };
}

export default defineDriver({
  id: "openlist",
  name: "OpenList",
  version: "1.0.0",
  group: "storage",
  description: "挂载远程 OpenList 实例，兼容 OpenList v4 API、令牌续期与直链/代理流式访问。",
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
      key: "url",
      label: "服务地址",
      type: "text",
      required: true,
      placeholder: "https://pan.example.com",
      description: "OpenList 站点根地址（不含 /api）。",
    },
    {
      key: "root_folder",
      label: "远程根目录",
      type: "text",
      default: "/",
      placeholder: "/",
    },
    {
      key: "username",
      label: "用户名",
      type: "text",
      placeholder: "留空则以访客访问",
    },
    {
      key: "password",
      label: "密码",
      type: "password",
    },
    {
      key: "token",
      label: "静态 Token（可选）",
      type: "password",
      description: "如已配置永久 Token，将优先使用该 Token 跳过账号登录。",
    },
    {
      key: "meta_password",
      label: "目录访问密码（可选）",
      type: "password",
    },
    {
      key: "proxy",
      label: "启用代理下载",
      type: "switch",
      default: false,
      description: "开启后通过 XVFS 中转流式下载，关闭则直接重定向至上游 raw_url。",
    },
  ],

  init(ctx) {
    if (!ctx.config.url) {
      throw new Error("OpenList url is required");
    }
    if (ctx.config.username && !ctx.config.token) {
      login(ctx);
    }
    apiRequest(ctx, "/me", { method: "GET" });
  },

  list(ctx, path, args) {
    const rel = normalizePath(path);
    const data = apiRequest(ctx, "/fs/list", {
      body: {
        path: resolveRemotePath(ctx, rel),
        password: String(ctx.config.meta_password || ""),
        page: 1,
        per_page: 0,
        refresh: Boolean(args?.refresh),
      },
    });
    const content = Array.isArray(data?.content) ? data.content : [];
    return content.map((item) => mapObject(item, rel));
  },

  get(ctx, path) {
    const rel = normalizePath(path);
    try {
      const data = apiRequest(ctx, "/fs/get", {
        body: {
          path: resolveRemotePath(ctx, rel),
          password: String(ctx.config.meta_password || ""),
        },
      });
      if (!data) return null;
      return {
        name: String(data.name || rel.split("/").filter(Boolean).pop() || ""),
        path: rel,
        size: Number(data.size || 0) || 0,
        isDir: Boolean(data.is_dir),
        modified: data.modified || undefined,
        created: data.created || undefined,
        thumb: data.thumb || undefined,
      };
    } catch {
      return null;
    }
  },

  link(ctx, file) {
    const rel = normalizePath(file.path || file.name);
    const data = apiRequest(ctx, "/fs/get", {
      body: {
        path: resolveRemotePath(ctx, rel),
        password: String(ctx.config.meta_password || ""),
      },
    });
    if (!data?.raw_url) {
      throw new Error(`OpenList did not return a raw_url for ${rel}`);
    }
    return {
      kind: "http",
      url: data.raw_url,
      headers: data.header && typeof data.header === "object" ? data.header : {},
      proxy: Boolean(ctx.config.proxy),
      size: Number(data.size || file.size || 0) || 0,
    };
  },

  mkdir(ctx, parentPath, name) {
    apiRequest(ctx, "/fs/mkdir", {
      body: { path: resolveRemotePath(ctx, joinPath(parentPath, name)) },
    });
  },

  rename(ctx, path, newName) {
    apiRequest(ctx, "/fs/rename", {
      body: {
        path: resolveRemotePath(ctx, path),
        name: newName,
      },
    });
  },

  move(ctx, srcPath, dstDirPath) {
    const src = normalizePath(srcPath);
    const idx = src.lastIndexOf("/");
    const srcDir = idx <= 0 ? "/" : src.slice(0, idx);
    const name = idx < 0 ? src : src.slice(idx + 1);
    apiRequest(ctx, "/fs/move", {
      body: {
        src_dir: resolveRemotePath(ctx, srcDir),
        dst_dir: resolveRemotePath(ctx, dstDirPath),
        names: [name],
      },
    });
  },

  copy(ctx, srcPath, dstDirPath) {
    const src = normalizePath(srcPath);
    const idx = src.lastIndexOf("/");
    const srcDir = idx <= 0 ? "/" : src.slice(0, idx);
    const name = idx < 0 ? src : src.slice(idx + 1);
    apiRequest(ctx, "/fs/copy", {
      body: {
        src_dir: resolveRemotePath(ctx, srcDir),
        dst_dir: resolveRemotePath(ctx, dstDirPath),
        names: [name],
      },
    });
  },

  remove(ctx, path) {
    const src = normalizePath(path);
    const idx = src.lastIndexOf("/");
    const dir = idx <= 0 ? "/" : src.slice(0, idx);
    const name = idx < 0 ? src : src.slice(idx + 1);
    apiRequest(ctx, "/fs/remove", {
      body: {
        dir: resolveRemotePath(ctx, dir),
        names: [name],
      },
    });
  },

  put(ctx, parentPath, file) {
    const dst = joinPath(parentPath, file.name);
    const remotePath = resolveRemotePath(ctx, dst);
    apiRequest(ctx, "/fs/put", {
      method: "PUT",
      headers: {
        "File-Path": encodeURIComponent(remotePath),
        "Content-Type": file.contentType || "application/octet-stream",
      },
      uploadId: file.uploadId,
    });
    return {
      name: file.name,
      path: dst,
      size: file.size,
      isDir: false,
      modified: new Date().toISOString(),
    };
  },
});
