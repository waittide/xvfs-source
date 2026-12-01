/**
 * XVFS WebDAV Storage Driver
 * Connects to any RFC 4918 WebDAV server (Nextcloud, Alist/OpenList WebDAV, Nginx, Synology, etc.).
 */
function trimSlash(s) {
  return String(s || "").replace(/\/+$/g, "");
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

function encodePathSegments(p) {
  return normalizePath(p)
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

function decodeHrefPath(href) {
  let raw = String(href || "").trim();
  const schemeIdx = raw.indexOf("://");
  if (schemeIdx >= 0) {
    const slashIdx = raw.indexOf("/", schemeIdx + 3);
    raw = slashIdx >= 0 ? raw.slice(slashIdx) : "/";
  }
  const qIdx = raw.indexOf("?");
  if (qIdx >= 0) raw = raw.slice(0, qIdx);
  try {
    return normalizePath(decodeURIComponent(raw));
  } catch {
    return normalizePath(raw);
  }
}

function buildHeaders(ctx, extra = {}) {
  const headers = { ...extra };
  const user = String(ctx.config.username || "");
  const pass = String(ctx.config.password || "");
  if (user || pass) {
    headers.Authorization = `Basic ${ctx.crypto.base64Encode(`${user}:${pass}`)}`;
  }
  return headers;
}

function resolveRemotePath(ctx, relPath) {
  const rootFolder = normalizePath(ctx.config.root_folder || "/");
  return joinPath(rootFolder, relPath);
}

function buildUrl(ctx, relPath, trailingSlash = false) {
  const endpoint = trimSlash(ctx.config.url || "");
  const remotePath = resolveRemotePath(ctx, relPath);
  const encoded = encodePathSegments(remotePath);
  const suffix = trailingSlash && !encoded.endsWith("/") ? "/" : "";
  return `${endpoint}${encoded === "/" ? "/" : encoded + suffix}`;
}

function parseUrlBasePath(endpointUrl) {
  const s = trimSlash(endpointUrl);
  const idx = s.indexOf("://");
  if (idx < 0) return "/";
  const slash = s.indexOf("/", idx + 3);
  return slash < 0 ? "/" : normalizePath(s.slice(slash));
}

function parsePropfindResponses(ctx, xmlText, targetRelPath) {
  const doc = ctx.xml.parse(xmlText);
  if (!doc) return [];
  const responses = ctx.xml.findAll(doc, "response");
  const endpointBase = parseUrlBasePath(ctx.config.url || "");
  const rootFolder = normalizePath(ctx.config.root_folder || "/");
  const expectedBase = joinPath(endpointBase, joinPath(rootFolder, targetRelPath));

  const results = [];
  for (const resp of responses) {
    const href = decodeHrefPath(ctx.xml.textOf(resp, "href"));
    const propstat = ctx.xml.findFirst(resp, "propstat");
    const prop = ctx.xml.findFirst(propstat || resp, "prop");
    if (!prop) continue;

    const statusText = ctx.xml.textOf(propstat || resp, "status");
    if (statusText && !statusText.includes(" 200 ")) {
      continue;
    }

    const resType = ctx.xml.findFirst(prop, "resourcetype");
    const isDir = Boolean(resType && ctx.xml.findFirst(resType, "collection"));
    const contentLength = Number(ctx.xml.textOf(prop, "getcontentlength") || "0") || 0;
    const lastModRaw = ctx.xml.textOf(prop, "getlastmodified");
    const etag = ctx.xml.textOf(prop, "getetag").replace(/^W\//, "").replace(/^"|"$/g, "");
    const contentType = ctx.xml.textOf(prop, "getcontenttype");
    const displayName = ctx.xml.textOf(prop, "displayname");

    let modified;
    if (lastModRaw) {
      const parsed = Date.parse(lastModRaw);
      if (!Number.isNaN(parsed)) {
        modified = new Date(parsed).toISOString();
      }
    }

    if (normalizePath(href) === normalizePath(expectedBase)) {
      results.push({
        _self: true,
        name: displayName || href.split("/").filter(Boolean).pop() || "",
        path: normalizePath(targetRelPath),
        size: isDir ? 0 : contentLength,
        isDir,
        modified,
        etag: etag || undefined,
        mimeType: contentType || undefined,
      });
      continue;
    }

    const segs = href.split("/").filter(Boolean);
    const name = segs.pop() || displayName;
    if (!name) continue;
    results.push({
      _self: false,
      name,
      path: joinPath(targetRelPath, name),
      size: isDir ? 0 : contentLength,
      isDir,
      modified,
      etag: etag || undefined,
      mimeType: contentType || undefined,
    });
  }
  return results;
}

const PROPFIND_BODY = `<?xml version="1.0" encoding="utf-8" ?>
<D:propfind xmlns:D="DAV:">
  <D:prop>
    <D:displayname/>
    <D:getcontentlength/>
    <D:getcontenttype/>
    <D:getetag/>
    <D:getlastmodified/>
    <D:resourcetype/>
  </D:prop>
</D:propfind>`;

export default defineDriver({
  id: "webdav",
  name: "WebDAV",
  version: "1.0.0",
  group: "storage",
  description: "挂载任意兼容 RFC 4918 的远程 WebDAV 服务。",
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
      label: "WebDAV 地址",
      type: "text",
      required: true,
      placeholder: "https://dav.example.com/dav",
      description: "WebDAV 服务根地址，不含尾部斜杠。",
    },
    {
      key: "username",
      label: "用户名",
      type: "text",
      placeholder: "admin",
    },
    {
      key: "password",
      label: "密码",
      type: "password",
      placeholder: "••••••",
    },
    {
      key: "root_folder",
      label: "远程根目录",
      type: "text",
      default: "/",
      placeholder: "/",
    },
    {
      key: "proxy",
      label: "启用代理下载",
      type: "switch",
      default: true,
      description: "开启后通过 XVFS 服务端转发文件流（带鉴权头与断点续传），关闭则直接重定向。",
    },
  ],

  init(ctx) {
    if (!ctx.config.url) {
      throw new Error("WebDAV url is required");
    }
    const res = ctx.http.request(buildUrl(ctx, "/", true), {
      method: "PROPFIND",
      headers: buildHeaders(ctx, { Depth: "0", "Content-Type": "application/xml" }),
      body: PROPFIND_BODY,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`WebDAV init failed with HTTP ${res.status}`);
    }
  },

  list(ctx, path) {
    const rel = normalizePath(path);
    const res = ctx.http.request(buildUrl(ctx, rel, true), {
      method: "PROPFIND",
      headers: buildHeaders(ctx, { Depth: "1", "Content-Type": "application/xml" }),
      body: PROPFIND_BODY,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`WebDAV PROPFIND failed with HTTP ${res.status}`);
    }
    return parsePropfindResponses(ctx, res.text(), rel)
      .filter((item) => !item._self)
      .map(({ _self, ...obj }) => obj);
  },

  get(ctx, path) {
    const rel = normalizePath(path);
    const res = ctx.http.request(buildUrl(ctx, rel, false), {
      method: "PROPFIND",
      headers: buildHeaders(ctx, { Depth: "0", "Content-Type": "application/xml" }),
      body: PROPFIND_BODY,
    });
    if (res.status === 404) return null;
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`WebDAV stat failed with HTTP ${res.status}`);
    }
    const items = parsePropfindResponses(ctx, res.text(), rel);
    const found = items.find((i) => i._self) || items[0];
    if (!found) return null;
    const { _self, ...obj } = found;
    return obj;
  },

  link(ctx, file) {
    const rel = normalizePath(file.path || file.name);
    return {
      kind: "http",
      url: buildUrl(ctx, rel, false),
      headers: buildHeaders(ctx),
      proxy: ctx.config.proxy !== false,
      size: file.size,
      etag: file.etag,
      contentType: file.mimeType,
    };
  },

  mkdir(ctx, parentPath, name) {
    const target = joinPath(parentPath, name);
    const res = ctx.http.request(buildUrl(ctx, target, true), {
      method: "MKCOL",
      headers: buildHeaders(ctx),
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`WebDAV MKCOL failed with HTTP ${res.status}`);
    }
  },

  rename(ctx, path, newName) {
    const src = normalizePath(path);
    const idx = src.lastIndexOf("/");
    const parent = idx <= 0 ? "/" : src.slice(0, idx);
    const dst = joinPath(parent, newName);
    const res = ctx.http.request(buildUrl(ctx, src, false), {
      method: "MOVE",
      headers: buildHeaders(ctx, {
        Destination: buildUrl(ctx, dst, false),
        Overwrite: "T",
      }),
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`WebDAV MOVE failed with HTTP ${res.status}`);
    }
  },

  move(ctx, srcPath, dstDirPath) {
    const src = normalizePath(srcPath);
    const name = src.split("/").filter(Boolean).pop() || "";
    const dst = joinPath(dstDirPath, name);
    const res = ctx.http.request(buildUrl(ctx, src, false), {
      method: "MOVE",
      headers: buildHeaders(ctx, {
        Destination: buildUrl(ctx, dst, false),
        Overwrite: "T",
      }),
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`WebDAV MOVE failed with HTTP ${res.status}`);
    }
  },

  copy(ctx, srcPath, dstDirPath) {
    const src = normalizePath(srcPath);
    const name = src.split("/").filter(Boolean).pop() || "";
    const dst = joinPath(dstDirPath, name);
    const res = ctx.http.request(buildUrl(ctx, src, false), {
      method: "COPY",
      headers: buildHeaders(ctx, {
        Destination: buildUrl(ctx, dst, false),
        Overwrite: "T",
      }),
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`WebDAV COPY failed with HTTP ${res.status}`);
    }
  },

  remove(ctx, path) {
    const res = ctx.http.request(buildUrl(ctx, path, false), {
      method: "DELETE",
      headers: buildHeaders(ctx),
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`WebDAV DELETE failed with HTTP ${res.status}`);
    }
  },

  put(ctx, parentPath, file) {
    const dst = joinPath(parentPath, file.name);
    const headers = buildHeaders(ctx, {
      "Content-Type": file.contentType || "application/octet-stream",
    });
    const res = ctx.http.put(buildUrl(ctx, dst, false), {
      headers,
      uploadId: file.uploadId,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`WebDAV PUT failed with HTTP ${res.status}`);
    }
    return {
      name: file.name,
      path: dst,
      size: file.size,
      isDir: false,
      modified: new Date().toISOString(),
    };
  },
});
