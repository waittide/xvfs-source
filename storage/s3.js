/**
 * XVFS S3-Compatible Storage Driver
 * Implements AWS Signature Version 4 purely in JS using ctx.crypto + ctx.xml.
 * Works with AWS S3, MinIO, Cloudflare R2, Aliyun OSS, Tencent COS, and XVFS S3 itself.
 */
const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

function awsUriEncode(str, encodeSlash = true) {
  let out = "";
  const bytes = encodeURIComponent(str);
  for (let i = 0; i < bytes.length; i++) {
    const ch = bytes[i];
    if (ch === "!") out += "%21";
    else if (ch === "'") out += "%27";
    else if (ch === "(") out += "%28";
    else if (ch === ")") out += "%29";
    else if (ch === "*") out += "%2A";
    else out += ch;
  }
  return encodeSlash ? out : out.replace(/%2F/g, "/");
}

function formatAmzDate(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  const y = date.getUTCFullYear();
  const m = pad(date.getUTCMonth() + 1);
  const d = pad(date.getUTCDate());
  const hh = pad(date.getUTCHours());
  const mm = pad(date.getUTCMinutes());
  const ss = pad(date.getUTCSeconds());
  return {
    dateStamp: `${y}${m}${d}`,
    amzDate: `${y}${m}${d}T${hh}${mm}${ss}Z`,
  };
}

function parseEndpoint(endpointRaw) {
  const trimmed = String(endpointRaw || "").trim().replace(/\/+$/g, "");
  const m = trimmed.match(/^(https?):\/\/([^/]+)(\/.*)?$/i);
  if (!m) {
    throw new Error(`Invalid S3 endpoint URL: ${endpointRaw}`);
  }
  return {
    scheme: m[1].toLowerCase(),
    host: m[2],
    basePath: (m[3] || "").replace(/\/+$/g, ""),
  };
}

function normalizeRelPath(p) {
  const cleaned = String(p || "/")
    .replace(/\\/g, "/")
    .replace(/\/+$/g, "");
  if (!cleaned || cleaned === "/") return "/";
  return cleaned.startsWith("/") ? cleaned : `/${cleaned}`;
}

function joinRelPath(a, b) {
  const left = normalizeRelPath(a);
  const right = String(b || "").replace(/^\/+|\/+$/g, "");
  if (!right) return left;
  return left === "/" ? `/${right}` : `${left}/${right}`;
}

function toObjectKey(ctx, relPath, asDir = false) {
  const rootPrefix = String(ctx.config.root_prefix || "")
    .replace(/^\/+|\/+$/g, "");
  const rel = normalizeRelPath(relPath).replace(/^\/+|\/+$/g, "");
  const parts = [];
  if (rootPrefix) parts.push(rootPrefix);
  if (rel) parts.push(rel);
  let key = parts.join("/");
  if (asDir && key && !key.endsWith("/")) {
    key += "/";
  }
  return key;
}

function buildTarget(ctx, key) {
  const ep = parseEndpoint(ctx.config.endpoint);
  const bucket = String(ctx.config.bucket || "").trim();
  const forcePathStyle = ctx.config.force_path_style !== false;
  const cleanKey = String(key || "").replace(/^\/+/, "");

  let host = ep.host;
  let canonicalUri = "";
  if (forcePathStyle) {
    const base = ep.basePath ? `${ep.basePath}/${bucket}` : `/${bucket}`;
    canonicalUri = cleanKey ? `${base}/${awsUriEncode(cleanKey, false)}` : `${base}/`;
  } else {
    host = `${bucket}.${ep.host}`;
    canonicalUri = cleanKey ? `/${awsUriEncode(cleanKey, false)}` : "/";
  }

  return {
    host,
    canonicalUri,
    url: `${ep.scheme}://${host}${canonicalUri}`,
  };
}

function buildCanonicalQuery(query) {
  const entries = Object.entries(query || {})
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => [awsUriEncode(k, true), awsUriEncode(String(v), true)]);
  entries.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
  return entries.map(([k, v]) => `${k}=${v}`).join("&");
}

function deriveSigningKey(ctx, dateStamp, region) {
  const kDate = ctx.crypto.hmacSha256Hex(`AWS4${ctx.config.secret_access_key}`, dateStamp);
  const kRegion = ctx.crypto.hmacSha256HexKey(kDate, region);
  const kService = ctx.crypto.hmacSha256HexKey(kRegion, "s3");
  return ctx.crypto.hmacSha256HexKey(kService, "aws4_request");
}

function s3Request(ctx, { method, key = "", query = {}, headers = {}, body, uploadId }) {
  const region = String(ctx.config.region || "us-east-1").trim();
  const target = buildTarget(ctx, key);
  const { dateStamp, amzDate } = formatAmzDate();

  let payloadHash = EMPTY_SHA256;
  if (uploadId) {
    payloadHash = ctx.crypto.sha256UploadHex(uploadId);
  } else if (typeof body === "string" && body.length > 0) {
    payloadHash = ctx.crypto.sha256Hex(body);
  }

  const lowerHeaders = {
    host: target.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  for (const [k, v] of Object.entries(headers || {})) {
    if (v !== undefined && v !== null) {
      lowerHeaders[k.toLowerCase()] = String(v).trim();
    }
  }

  const sortedHeaderKeys = Object.keys(lowerHeaders).sort();
  const canonicalHeaders = sortedHeaderKeys
    .map((k) => `${k}:${lowerHeaders[k]}\n`)
    .join("");
  const signedHeaders = sortedHeaderKeys.join(";");
  const canonicalQuery = buildCanonicalQuery(query);

  const canonicalRequest = [
    method.toUpperCase(),
    target.canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    ctx.crypto.sha256Hex(canonicalRequest),
  ].join("\n");

  const signingKey = deriveSigningKey(ctx, dateStamp, region);
  const signature = ctx.crypto.hmacSha256HexKey(signingKey, stringToSign);
  const authorization = `AWS4-HMAC-SHA256 Credential=${ctx.config.access_key_id}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const reqHeaders = {
    ...headers,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
    Authorization: authorization,
  };

  const fullUrl = canonicalQuery ? `${target.url}?${canonicalQuery}` : target.url;
  return ctx.http.request(fullUrl, {
    method,
    headers: reqHeaders,
    body,
    uploadId,
  });
}

function presignGetUrl(ctx, key, expiresSec = 3600) {
  const region = String(ctx.config.region || "us-east-1").trim();
  const target = buildTarget(ctx, key);
  const { dateStamp, amzDate } = formatAmzDate();
  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;

  const query = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${ctx.config.access_key_id}/${credentialScope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(expiresSec),
    "X-Amz-SignedHeaders": "host",
  };
  const canonicalQuery = buildCanonicalQuery(query);
  const canonicalRequest = [
    "GET",
    target.canonicalUri,
    canonicalQuery,
    `host:${target.host}\n`,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    ctx.crypto.sha256Hex(canonicalRequest),
  ].join("\n");

  const signingKey = deriveSigningKey(ctx, dateStamp, region);
  const signature = ctx.crypto.hmacSha256HexKey(signingKey, stringToSign);
  return `${target.url}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

export default defineDriver({
  id: "s3",
  name: "S3 对象存储",
  version: "1.0.0",
  group: "storage",
  description: "挂载 AWS S3 / MinIO / Cloudflare R2 / 阿里云 OSS / XVFS S3 等 S3 兼容对象存储。",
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
      key: "endpoint",
      label: "Endpoint 地址",
      type: "text",
      required: true,
      placeholder: "https://s3.amazonaws.com",
      description: "包含协议头的 S3 Endpoint（如 http://127.0.0.1:9000 或 http://127.0.0.1:8094/s3）。",
    },
    {
      key: "bucket",
      label: "Bucket 名称",
      type: "text",
      required: true,
      placeholder: "my-bucket",
    },
    {
      key: "region",
      label: "Region",
      type: "text",
      default: "us-east-1",
      placeholder: "us-east-1",
    },
    {
      key: "access_key_id",
      label: "Access Key ID",
      type: "text",
      required: true,
    },
    {
      key: "secret_access_key",
      label: "Secret Access Key",
      type: "password",
      required: true,
    },
    {
      key: "root_prefix",
      label: "根前缀路径",
      type: "text",
      default: "",
      placeholder: "可选，例如 photos/",
    },
    {
      key: "force_path_style",
      label: "使用 Path-Style 路径风格",
      type: "switch",
      default: true,
      description: "MinIO、自建 S3 及 XVFS S3 建议保持开启。",
    },
    {
      key: "proxy",
      label: "启用代理下载",
      type: "switch",
      default: false,
      description: "关闭时直接返回预签名 URL 重定向，开启时经由 XVFS 服务端中转。",
    },
  ],

  init(ctx) {
    if (!ctx.config.endpoint || !ctx.config.bucket) {
      throw new Error("S3 endpoint and bucket are required");
    }
    const res = s3Request(ctx, {
      method: "GET",
      query: { "list-type": "2", "max-keys": "1", prefix: toObjectKey(ctx, "/", true) },
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`S3 init check failed with HTTP ${res.status}: ${res.text().slice(0, 200)}`);
    }
  },

  list(ctx, path) {
    const rel = normalizeRelPath(path);
    const prefix = toObjectKey(ctx, rel, true);
    const items = [];
    const seen = new Set();
    let continuationToken = "";

    for (let page = 0; page < 50; page++) {
      const query = {
        "list-type": "2",
        delimiter: "/",
        prefix,
        "max-keys": "1000",
      };
      if (continuationToken) {
        query["continuation-token"] = continuationToken;
      }
      const res = s3Request(ctx, { method: "GET", query });
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`S3 ListObjectsV2 failed with HTTP ${res.status}`);
      }
      const doc = ctx.xml.parse(res.text());
      if (!doc) break;

      for (const cp of ctx.xml.findAll(doc, "CommonPrefixes")) {
        const rawPrefix = ctx.xml.textOf(cp, "Prefix");
        const stripped = rawPrefix.slice(prefix.length).replace(/\/+$/g, "");
        if (!stripped || seen.has(`d:${stripped}`)) continue;
        seen.add(`d:${stripped}`);
        items.push({
          name: stripped,
          path: joinRelPath(rel, stripped),
          size: 0,
          isDir: true,
        });
      }

      for (const entry of ctx.xml.findAll(doc, "Contents")) {
        const key = ctx.xml.textOf(entry, "Key");
        if (!key || key === prefix) continue;
        const name = key.slice(prefix.length);
        if (!name || name.endsWith("/")) continue;
        if (seen.has(`f:${name}`)) continue;
        seen.add(`f:${name}`);
        const size = Number(ctx.xml.textOf(entry, "Size") || "0") || 0;
        const modified = ctx.xml.textOf(entry, "LastModified") || undefined;
        const etag = ctx.xml.textOf(entry, "ETag").replace(/^"|"$/g, "") || undefined;
        items.push({
          name,
          path: joinRelPath(rel, name),
          size,
          isDir: false,
          modified,
          etag,
        });
      }

      const truncated = ctx.xml.textOf(doc, "IsTruncated") === "true";
      continuationToken = ctx.xml.textOf(doc, "NextContinuationToken");
      if (!truncated || !continuationToken) break;
    }

    return items;
  },

  get(ctx, path) {
    const rel = normalizeRelPath(path);
    if (rel === "/") {
      return { name: "", path: "/", size: 0, isDir: true };
    }
    const key = toObjectKey(ctx, rel, false);
    const head = s3Request(ctx, { method: "HEAD", key });
    if (head.status >= 200 && head.status < 300) {
      const name = rel.split("/").filter(Boolean).pop() || "";
      const size = Number(head.headers["content-length"] || "0") || 0;
      const etag = (head.headers.etag || "").replace(/^"|"$/g, "") || undefined;
      const lastMod = head.headers["last-modified"];
      const modified = lastMod && !Number.isNaN(Date.parse(lastMod))
        ? new Date(Date.parse(lastMod)).toISOString()
        : undefined;
      return {
        name,
        path: rel,
        size,
        isDir: false,
        modified,
        etag,
        mimeType: head.headers["content-type"] || undefined,
      };
    }
    // Check if directory prefix exists
    const dirPrefix = toObjectKey(ctx, rel, true);
    const probe = s3Request(ctx, {
      method: "GET",
      query: { "list-type": "2", prefix: dirPrefix, "max-keys": "1" },
    });
    if (probe.status >= 200 && probe.status < 300) {
      const doc = ctx.xml.parse(probe.text());
      const count = Number(ctx.xml.textOf(doc, "KeyCount") || "0") || 0;
      if (count > 0) {
        const name = rel.split("/").filter(Boolean).pop() || "";
        return { name, path: rel, size: 0, isDir: true };
      }
    }
    return null;
  },

  link(ctx, file) {
    const rel = normalizeRelPath(file.path || file.name);
    const key = toObjectKey(ctx, rel, false);
    const url = presignGetUrl(ctx, key, 3600);
    return {
      kind: "http",
      url,
      proxy: Boolean(ctx.config.proxy),
      size: file.size,
      etag: file.etag,
      contentType: file.mimeType,
    };
  },

  mkdir(ctx, parentPath, name) {
    const target = joinRelPath(parentPath, name);
    const key = toObjectKey(ctx, target, true);
    const res = s3Request(ctx, { method: "PUT", key, body: "" });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`S3 mkdir failed with HTTP ${res.status}`);
    }
  },

  copy(ctx, srcPath, dstDirPath) {
    const src = normalizeRelPath(srcPath);
    const name = src.split("/").filter(Boolean).pop() || "";
    const dst = joinRelPath(dstDirPath, name);
    const srcKey = toObjectKey(ctx, src, false);
    const dstKey = toObjectKey(ctx, dst, false);
    const copySource = `/${ctx.config.bucket}/${awsUriEncode(srcKey, false)}`;
    const res = s3Request(ctx, {
      method: "PUT",
      key: dstKey,
      headers: { "x-amz-copy-source": copySource },
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`S3 copy failed with HTTP ${res.status}`);
    }
  },

  rename(ctx, path, newName) {
    const src = normalizeRelPath(path);
    const idx = src.lastIndexOf("/");
    const parent = idx <= 0 ? "/" : src.slice(0, idx);
    const dst = joinRelPath(parent, newName);
    const srcKey = toObjectKey(ctx, src, false);
    const dstKey = toObjectKey(ctx, dst, false);
    const copySource = `/${ctx.config.bucket}/${awsUriEncode(srcKey, false)}`;
    const cp = s3Request(ctx, {
      method: "PUT",
      key: dstKey,
      headers: { "x-amz-copy-source": copySource },
    });
    if (cp.status < 200 || cp.status >= 300) {
      throw new Error(`S3 rename copy failed with HTTP ${cp.status}`);
    }
    const del = s3Request(ctx, { method: "DELETE", key: srcKey });
    if (del.status < 200 || del.status >= 300) {
      throw new Error(`S3 rename delete failed with HTTP ${del.status}`);
    }
  },

  move(ctx, srcPath, dstDirPath) {
    const src = normalizeRelPath(srcPath);
    const name = src.split("/").filter(Boolean).pop() || "";
    const dst = joinRelPath(dstDirPath, name);
    const srcKey = toObjectKey(ctx, src, false);
    const dstKey = toObjectKey(ctx, dst, false);
    const copySource = `/${ctx.config.bucket}/${awsUriEncode(srcKey, false)}`;
    const cp = s3Request(ctx, {
      method: "PUT",
      key: dstKey,
      headers: { "x-amz-copy-source": copySource },
    });
    if (cp.status < 200 || cp.status >= 300) {
      throw new Error(`S3 move copy failed with HTTP ${cp.status}`);
    }
    const del = s3Request(ctx, { method: "DELETE", key: srcKey });
    if (del.status < 200 || del.status >= 300) {
      throw new Error(`S3 move delete failed with HTTP ${del.status}`);
    }
  },

  remove(ctx, path) {
    const rel = normalizeRelPath(path);
    const fileKey = toObjectKey(ctx, rel, false);
    // Delete direct object first
    s3Request(ctx, { method: "DELETE", key: fileKey });
    // Also clean up any nested keys under directory prefix
    const dirPrefix = toObjectKey(ctx, rel, true);
    const listRes = s3Request(ctx, {
      method: "GET",
      query: { "list-type": "2", prefix: dirPrefix, "max-keys": "1000" },
    });
    if (listRes.status >= 200 && listRes.status < 300) {
      const doc = ctx.xml.parse(listRes.text());
      if (doc) {
        for (const entry of ctx.xml.findAll(doc, "Contents")) {
          const k = ctx.xml.textOf(entry, "Key");
          if (k) {
            s3Request(ctx, { method: "DELETE", key: k });
          }
        }
      }
    }
  },

  put(ctx, parentPath, file) {
    const dst = joinRelPath(parentPath, file.name);
    const key = toObjectKey(ctx, dst, false);
    const res = s3Request(ctx, {
      method: "PUT",
      key,
      headers: {
        "Content-Type": file.contentType || "application/octet-stream",
      },
      uploadId: file.uploadId,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`S3 PutObject failed with HTTP ${res.status}`);
    }
    return {
      name: file.name,
      path: dst,
      size: file.size,
      isDir: false,
      etag: (res.headers.etag || "").replace(/^"|"$/g, "") || undefined,
      modified: new Date().toISOString(),
    };
  },
});
