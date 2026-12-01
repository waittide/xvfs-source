# xvfs-source

[XVFS](https://github.com/waittide/xvfs) 的官方外部存储驱动插件仓库（独立 **ES2023 JavaScript 模块插件**）：每个 `.js` 文件对应一个云存储/协议驱动（`export default defineDriver({ ... })`），运行于 XVFS 内置的 QuickJS 沙箱中。

支持通过仓库根目录 [`index.min.json`](./index.min.json) 在 XVFS「驱动插件 → 插件市场」中订阅、校验 SHA-256 并一键安装或更新，亦支持手动导入或在线编辑单个 `.js` 文件。

完整 SDK 类型声明见 [`types/driver-sdk.d.ts`](./types/driver-sdk.d.ts)。

## 仓库订阅地址

```text
https://raw.githubusercontent.com/waittide/xvfs-source/main/index.min.json
```

## 驱动清单

### 通用存储与云盘协议（`storage/`）

| 文件 | 驱动 ID | 名称 | 说明 |
| --- | --- | --- | --- |
| `storage/local.js` | `local` | 本地存储 | 基于宿主受控 FS 沙箱的本地目录驱动，支持零拷贝流式读写 |
| `storage/webdav.js` | `webdav` | WebDAV | 标准 WebDAV 远程存储驱动（PROPFIND/GET/PUT/MKCOL/MOVE/COPY/DELETE） |
| `storage/s3.js` | `s3` | S3 兼容存储 | 基于 AWS SigV4 签名的通用 S3 对象存储驱动（AWS S3 / MinIO / R2 / OSS / COS） |
| `storage/alist.js` | `alist` | AList v3 | AList v3 远程挂载驱动（自动登录续期、目录列举、直链/代理与完整写操作） |
| `storage/openlist.js` | `openlist` | OpenList | OpenList 远程挂载驱动（兼容 OpenList v4 API 与直链/代理下载） |

## 本地索引构建

新增或修改驱动插件后，重新生成包含 SHA-256 摘要的 `index.min.json`：

```bash
node scripts/build-index.mjs
```
