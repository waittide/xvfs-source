// XVFS Driver Plugin TypeScript SDK Ambient Declarations
// Compatible with ES2023 modules evaluated in XVFS's QuickJS sandbox.

export interface DriverSettingOption {
  label: string;
  value: string;
}

export interface DriverSettingField {
  key: string;
  label: string;
  type: "text" | "password" | "number" | "switch" | "select" | "textarea";
  required?: boolean;
  default?: string | number | boolean;
  placeholder?: string;
  description?: string;
  options?: DriverSettingOption[];
}

export interface DriverCapabilities {
  read?: boolean;
  write?: boolean;
  mkdir?: boolean;
  rename?: boolean;
  move?: boolean;
  copy?: boolean;
  remove?: boolean;
  proxy?: boolean;
}

export interface DriverObject {
  id?: string;
  name: string;
  path?: string;
  size: number;
  isDir: boolean;
  modified?: string;
  created?: string;
  etag?: string;
  mimeType?: string;
  hashInfo?: Record<string, string>;
  thumb?: string;
}

export interface DriverLink {
  kind: "http" | "local";
  url?: string;
  localPath?: string;
  headers?: Record<string, string>;
  proxy?: boolean;
  contentType?: string;
  size?: number;
  etag?: string;
}

export interface DriverUploadFile {
  name: string;
  size: number;
  contentType?: string;
  uploadId: string;
  overwrite?: boolean;
}

export interface DriverHttpRequestOptions {
  method?: string;
  query?: Record<string, string | number | boolean | null | undefined>;
  headers?: Record<string, string>;
  body?: string | Record<string, unknown>;
  uploadId?: string;
  followRedirects?: boolean;
  timeoutMs?: number;
}

export interface DriverHttpResponse {
  readonly status: number;
  readonly url: string;
  readonly headers: Record<string, string>;
  text(): string;
  json<T = any>(): T;
  base64(): string;
}

export interface DriverHttpClient {
  request(url: string, options?: DriverHttpRequestOptions): DriverHttpResponse;
  get(url: string, options?: DriverHttpRequestOptions): DriverHttpResponse;
  post(url: string, options?: DriverHttpRequestOptions): DriverHttpResponse;
  put(url: string, options?: DriverHttpRequestOptions): DriverHttpResponse;
  delete(url: string, options?: DriverHttpRequestOptions): DriverHttpResponse;
}

export interface DriverHostFs {
  list(relPath: string): DriverObject[];
  stat(relPath: string): DriverObject | null;
  mkdir(relPath: string): void;
  rename(srcRelPath: string, dstRelPath: string): void;
  move(srcRelPath: string, dstRelPath: string): void;
  copy(srcRelPath: string, dstRelPath: string): void;
  remove(relPath: string): void;
  commitUpload(uploadId: string, dstRelPath: string, overwrite?: boolean): DriverObject;
  resolveLocalPath(relPath: string): string;
}

export interface DriverCrypto {
  md5Hex(input: string): string;
  md5Base64(input: string): string;
  sha1Hex(input: string): string;
  sha256Hex(input: string): string;
  sha256UploadHex(uploadId: string): string;
  hmacSha256Hex(key: string, data: string): string;
  hmacSha256HexKey(keyHex: string, data: string): string;
  base64Encode(input: string): string;
  base64Decode(input: string): string;
}

export interface XmlNode {
  name: string;
  localName: string;
  attrs: Record<string, string>;
  text: string;
  children: XmlNode[];
}

export interface DriverXml {
  parse(xml: string): XmlNode | null;
  findAll(node: XmlNode | null, localName: string): XmlNode[];
  findFirst(node: XmlNode | null, localName: string): XmlNode | null;
  textOf(node: XmlNode | null, localName?: string): string;
}

export interface DriverStateStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
  getJson<T = any>(key: string): T | null;
  setJson(key: string, value: unknown): void;
}

export interface DriverContext<C extends Record<string, any> = Record<string, any>> {
  readonly config: Readonly<C>;
  readonly mountPath: string;
  readonly http: DriverHttpClient;
  readonly fs: DriverHostFs;
  readonly crypto: DriverCrypto;
  readonly xml: DriverXml;
  readonly state: DriverStateStore;
  log(...args: unknown[]): void;
}

export interface DriverDefinition<C extends Record<string, any> = Record<string, any>> {
  id: string;
  name: string;
  version?: string;
  description?: string;
  group?: string;
  capabilities?: DriverCapabilities;
  settings: DriverSettingField[];
  init?(ctx: DriverContext<C>): void | Promise<void>;
  list(ctx: DriverContext<C>, path: string, args?: { refresh?: boolean }): DriverObject[] | Promise<DriverObject[]>;
  get?(ctx: DriverContext<C>, path: string): DriverObject | null | Promise<DriverObject | null>;
  link(ctx: DriverContext<C>, file: DriverObject, args?: { method?: string }): DriverLink | Promise<DriverLink>;
  mkdir?(ctx: DriverContext<C>, parentPath: string, name: string): void | Promise<void>;
  rename?(ctx: DriverContext<C>, path: string, newName: string): void | Promise<void>;
  move?(ctx: DriverContext<C>, srcPath: string, dstDirPath: string): void | Promise<void>;
  copy?(ctx: DriverContext<C>, srcPath: string, dstDirPath: string): void | Promise<void>;
  remove?(ctx: DriverContext<C>, path: string): void | Promise<void>;
  put?(ctx: DriverContext<C>, parentPath: string, file: DriverUploadFile): DriverObject | void | Promise<DriverObject | void>;
}

declare global {
  function defineDriver<C extends Record<string, any> = Record<string, any>>(
    def: DriverDefinition<C>
  ): DriverDefinition<C>;
}

export {};
