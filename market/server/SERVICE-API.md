# 市场管理 API（`/api/v1`）

市场只有这一套管理接口：后台页面用它，TokensAPI 后端、脚本和 Swagger 也用它。
**市场只负责插件**：身份、用户和组织的事实来源在 TokensAPI，市场按组织号（TokensAPI 的组织 ID）记录授权，
不复制用户表，不存储任何原始 Key（单独登记的 Key 只存不可逆指纹，原文加密保存以便后台复制）。

基址 `https://market.tokensapi.ai/api/v1`。所有请求和响应为 JSON；请求体上限 16 KB。

可交互的接口参考在 `/admin/api-docs.html`（生产 <https://market.tokensapi.ai/admin/api-docs.html>），
由 `admin/assets/openapi.json` 渲染。渲染器（Swagger UI 5.33.0）整份放在 `admin/assets/vendor/`，
页面只加载同源文件，断网也能打开，也不会把文档地址交给任何第三方校验服务。
文档页本身不含任何凭据，公开可读，接口地址用相对路径 `/api/v1`，即总是调用打开它的那个实例。
文档页默认沿用后台的登录会话：先在后台登录（口令，或 TokensAPI 用户 ID + 访问令牌），再打开文档页，「Try it out」就以该身份调用，
页面顶部会写明当前身份。组织管理员同样可用，只是平台接口返回 `403`。也可以点「Authorize」粘后台口令，只存在于当前标签页，
带了口令时以口令为准。本地开发实例（`npm run dev`）会从仅它才有的 `/__dev/docs-credential` 自动预填口令。

`/v1/plugins`、`/roster.json`、`/source.json`、`/registry/*` 是给桌面端的消费接口，不在本文范围内，形状保持不变。
插件版本的更新说明 `GET /v1/plugins/:pluginId/notes` 是新增的客户端接口，见下文「插件更新说明」。
会话日志上传 `POST /v1/session-logs` 也是客户端接口，见下文「会话日志」；应用更新检查 `GET /v1/app/update`（0.7.x）与官方底座的更新源 `GET /dsh-desk/feeds/<target>/<渠道>.yml`（0.8.0 起）见下文「应用版本发布」「应用更新源」。
插件打开「灰度发布」后，`/v1/plugins` 的 `latestVersion` 与 `/registry/*` 包元数据的 `dist-tags.latest` 按调用者回答，见下文「插件版本发布」；开关关着时一切照旧。
模型插件读取的模型显示规则 `GET /v1/model-policy` 也是客户端接口，见下文「模型显示规则」。

## TokensAPI 接入速查

所有请求带 `Authorization: Bearer <后台口令>`（见下文「认证」），身份等同平台管理员，口令只能放在服务端。常用的就这几步：

| 要做的事 | 请求 |
| --- | --- |
| 看有哪些插件 | `GET /plugins` → `items[].id`，`items[].visibility` 为 `public` 或 `restricted` |
| 登记组织 | `POST /organizations/sync`（从 TokensAPI 拉全量），或 `PUT /organizations/{orgId}` `{"name":"…","enabled":true}` |
| 给组织配插件 | `PUT /organizations/{orgId}/grants` `{"plugins":["a","b"]}` |
| 给某个用户配插件 | 先 `PUT /users/{userId}` `{"name":"…"}` 登记，再 `PUT /users/{userId}/grants` `{"plugins":["a"]}` |
| 查组织实际能用哪些 | `GET /organizations/{orgId}/plugins`，`visible` 为 `true` 的就是 |
| 代组织管理员开关、指定成员 | `PUT /organizations/{orgId}/plugins/{pluginId}` `{"enabled":false}` 或 `{"members":[102]}` |

- `grants` 是**全量替换**：传的就是最终名单，空数组即全部撤销。组织、用户须先登记，否则 `404`。撤掉某个组织的授权时，该组织对这个插件的开关和成员名单一并清掉，再授予即从全员可见重新开始。
- 授权只对**受限**插件起作用，公开插件人人可见；公开/受限由 `PUT /plugins/{pluginId}/access` 或后台设置。
- 可选：代某个组织管理员操作时带上 `X-TokensAPI-Operator-Id`（操作人用户号）和 `X-TokensAPI-Operator-Org-Id`（其组织号），操作记录会写成「TokensAPI 代用户 N · 组织 #M」。这两个头只作记录，不影响权限：市场只认口令，操作人是否该组织的管理员由 TokensAPI 自己把关。
- 标着「后台专用」的接口（登录、退出、导入 npm 资料）是后台页面自己用的，TokensAPI 不需要调。

## 认证

两种方式，服务端按请求决定身份：

| 方式 | 身份 | 用途 |
| --- | --- | --- |
| `Authorization: Bearer <后台口令>` | 平台管理员 | TokensAPI 后端、脚本、Swagger |
| `__Host-market_session` Cookie | 平台管理员或组织管理员 | 后台页面，由 `PUT /session` 签发 |

- 后台口令就是 `MARKET_ADMIN_TOKEN`，开发与生产同一套机制，没有单独的服务凭据。
- **带了 Bearer 就只看 Bearer**：口令错了直接 `401`，不会退回去用同一请求里的 Cookie。
- 走 Cookie 的写请求（非 GET）必须带同源 `Origin`，否则 `403`；Cookie 本身是 `SameSite=Strict`。这样浏览器会话进同一套接口也没有 CSRF 面。
- 失败限流：同一边缘 IP 在 15 分钟窗口内累计 8 次失败后返回 `429`，响应体 `retryAfter` 和 `Retry-After` 头给出秒数。
  Bearer 口令与后台登录（`PUT /session`）是**两个独立的桶**：脚本里口令打错不会把人工登录锁在门外，反之亦然。
  不带任何凭证的请求（如未登录时打开页面）不计入失败。

### 会话

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/session` | 当前身份。未登录 `{authenticated:false, tokensapiLogin}`；已登录 `{authenticated:true, role, organizationId, organizationName, userId}`，平台管理员另带 `environment`（各项上游是否就绪，不含任何凭据） |
| PUT | `/session` | 登录。体为 `{credential}`（后台口令），或 `{tokensapi:true, userId, accessToken}`（组织管理员，见 [TokensAPI 集成](TOKENSAPI.md#组织管理员身份)）。成功 `{ok:true}` 并下发 Cookie（7 天） |
| DELETE | `/session` | 退出，清掉 Cookie |

`role` 为 `platform` 或 `organization`。**普通成员、无组织账号、组织未登记或已停用一律 `401`**，后台没有只读席位。

## 端点

| 方法 | 路径 | 组织管理员 |
| --- | --- | --- |
| GET / POST | `/plugins` | ✗ |
| GET / PATCH | `/plugins/:id` | ✗ |
| PUT | `/plugins/:id/access` | ✗ |
| POST | `/plugins/:id/{publish,archive,trash,restore,purge}` | ✗ |
| PUT / DELETE | `/plugins/:id/icon` | ✗ |
| GET / POST | `/plugins/:id/docs` | ✗ |
| PUT / DELETE | `/plugins/:id/docs/:docId` | ✗ |
| GET / POST | `/plugins/:id/docs/images` | ✗ |
| DELETE | `/plugins/:id/docs/images/:imageId` | ✗ |
| GET | `/plugins/:id/notes` | ✗ |
| GET / PUT | `/plugins/:id/notes/:version` | ✗ |
| GET / PUT | `/plugins/:id/releases` | ✗ |
| GET / PATCH | `/plugins/:id/releases/:version` | ✗ |
| GET | `/plugin-releases` | ✗ |
| GET | `/organizations` | ✗ |
| GET | `/organizations/lookup?keyword=&page=&pageSize=` | ✗ |
| POST | `/organizations/sync` | ✗ |
| GET | `/organizations/:orgId` | ✓（限本组织） |
| PUT | `/organizations/:orgId` | ✗ |
| GET | `/organizations/:orgId/grants` | ✓（限本组织） |
| PUT | `/organizations/:orgId/grants` | ✗ |
| GET | `/organizations/:orgId/plugins` | ✓（限本组织） |
| PUT | `/organizations/:orgId/plugins/:pluginId` | ✓（限本组织） |
| GET | `/organizations/:orgId/members?keyword=` | ✓（限本组织） |
| GET | `/organizations/:orgId/rollouts` | ✗ |
| GET / POST | `/keys` | ✗ |
| GET | `/keys/lookup?keyword=&page=&pageSize=` | ✗ |
| GET / PATCH / DELETE | `/keys/:fingerprint` | ✗ |
| GET / PUT | `/keys/:fingerprint/grants` | ✗ |
| GET | `/users` | ✗ |
| GET | `/users/lookup?keyword=&page=&pageSize=` | ✗ |
| GET | `/users/search?keyword=&page=` | ✗ |
| GET | `/users/names?ids=` | ✗ |
| GET / PUT / DELETE | `/users/:userId` | ✗ |
| GET / PUT | `/users/:userId/grants` | ✗ |
| GET | `/users/:userId/plugins` | ✗ |
| GET | `/users/:userId/rollouts` | ✗ |
| GET / DELETE | `/session-logs` | ✗ |
| GET | `/session-logs/models?keyword=&page=&pageSize=` | ✗ |
| GET | `/session-logs/tags?keyword=&page=&pageSize=` | ✗ |
| GET / PUT | `/session-logs/settings` | ✗ |
| GET / DELETE | `/session-logs/:sessionId/:formatVersion` | ✗ |
| GET | `/session-logs/:sessionId/:formatVersion/raw?format=` | ✗ |
| GET / POST | `/session-logs/export` | ✗ |
| GET / DELETE | `/session-logs/export/:exportId` | ✗ |
| GET | `/session-logs/export/:exportId/:part` | ✗ |
| GET / POST | `/app-releases` | ✗ |
| GET | `/app-releases/available` | ✗ |
| GET | `/app-releases/info` | ✗ |
| GET / PATCH / DELETE | `/app-releases/:version` | ✗ |
| GET | `/app-releases/:version/info` | ✗ |
| GET | `/model-policy?organization=` | ✗ |
| POST | `/model-policy/rules` | ✗ |
| PUT / DELETE | `/model-policy/key` | ✗ |
| PATCH / DELETE | `/model-policy/rules/:ruleId` | ✗ |
| GET | `/audit` | ✗ |
| GET | `/npm-package?name=&registry=&version=` | ✗ |

组织管理员访问 ✗ 的接口或别的组织号返回 `403`。未列出的方法返回 `405`，未知路径返回 `404`。

### 插件

`GET /plugins` → `{ publisher, components, items: [ … ] }`。`components` 是应用内置组件（只读，由客户端发布决定，
不能上下架也不能配权限）；`items` 是市场管理的插件，每条除资料外还带 `effectiveRegistry`（本实例实际给桌面的来源）
与 `npmLatestVersion`（已上架 npm 插件当前的稳定 latest），以及图标地址 `icon`（见「插件图标」，没有为 `null`）。

`GET /plugins` 还有两种用法，看查询参数：

- **分页**：带 `page`、`pageSize`、`stage`、`kind`、`visibility`、`q` 任意一个 → `{ publisher, items, total, page, pageSize, counts }`。
  服务端筛选后只返回一页，只为这一页查 npm latest 和授权。`items` 先列内置组件（`category: "builtin"`、`state: "builtin"`，只读，后台不能改，按产品清单顺序），再按插件 ID 排列市场插件。
  `stage` 是状态页签：`all`（缺省，内置组件加未进回收站的市场插件）/ `published` / `draft` / `archived` / `deleted`，内置组件没有上下架，只出现在 `all`；
  `kind` 是类型：`all`（缺省）/ `market`（市场插件）/ `builtin`（内置组件）；`visibility` 为 `all` / `public` / `restricted`（内置组件算公开）；
  `q` 在 ID、名称、包名、简介里包含匹配（最多 100 字，英文字母不分大小写）；`pageSize` 为 10 / 20（缺省）/ 50 / 100，其他值 `400`；`page` 超过末页时按末页返回。
  `counts` 是整个插件库的数量 `{ all, builtin, market, published, draft, archived, deleted }`，不受筛选影响：`all` = `builtin + published + draft + archived`，
  `market` = `published + draft + archived`，回收站 `deleted` 单独计。后台「插件」页的页签和类型筛选用这个。
- **名录**：`view=index` → `{ items: [{ id, displayName, package, state, visibility }] }`，全部市场插件（含回收站），不查 npm、不带授权，给后台的名称显示和插件选择框用。

不带参数时形状不变，TokensAPI 和脚本照旧用。`GET /plugins/:id` 返回单条：

```json
{
  "id": "example-tool", "package": "@tokensapi/example-tool",
  "displayName": "示例插件", "summary": "说明插件解决什么问题",
  "version": "1.0.0", "npm": true, "registry": "tokenscowork",
  "repository": "https://github.com/TokensAPI/example-tool",
  "visibility": "restricted", "state": "published",
  "revision": 3, "versionMode": "latest", "reviewedVersion": "1.0.0",
  "access": { "organizations": [7], "keys": ["<64 位指纹>"], "users": [102] }
}
```

`state` 为 `draft | published | archived | deleted`；`visibility` 为 `public | restricted`。

`revision` 是这条插件**唯一的**乐观锁：资料、生命周期、访问配置共用它。除新建外，每个写请求都要带上你读到的 `revision`；
不匹配返回 `409`，重新读取后再试。写成功后 `revision` 加一，响应里会带回新值。

新建：

```http
POST /api/v1/plugins
{ "id": "example-tool", "metadata": { "package": "@tokensapi/example-tool",
  "displayName": "示例插件", "summary": "…", "version": "1.0.0", "npm": true, "registry": "tokenscowork",
  "repository": "https://github.com/TokensAPI/example-tool" } }
```

→ `{ "ok": true, "state": "draft", "revision": 1 }`。新建总是草稿，草稿不会出现在任何人的目录里。
**访问范围默认 `restricted`（受限）**：上架后只有授权的组织、Key 或用户能看到（见「访问判定」），一个都没授权就谁也看不到；
授权或改成公开都用 `PUT /plugins/:id/access`，公开插件上架时还要带 `confirmPublic`。这条默认只管新建，已有插件的访问范围不变。资料可以先用 `GET /npm-package?name=<包名>` 从 npm 读出来再改。

- `npm: true` 时 `registry` 取 `npm`（公开 npm）或 `tokenscowork`（自建仓库），版本跟随稳定 `latest`。
- `npm: false` 表示 GitHub 来源，必须给 `installSource.commit`（完整 40 位），版本固定不跟随。
- 与应用内置组件同 ID 或同包名返回 `409`；ID 已存在（含回收站）返回 `409`。

编辑：`PATCH /plugins/:id`，体为 `{ "revision": 3, "metadata": { … } }`。**改动包名、来源或安装源会把条目退回草稿**，需要重新上架。

生命周期：`POST /plugins/:id/<操作>`，体为 `{ "revision": 3 }`，返回 `{ ok, state, revision }`。

| 操作 | 前置状态 | 备注 |
| --- | --- | --- |
| `publish` | `draft` / `archived` | 访问范围为公开时须加 `"confirmPublic": true`，否则 `409`；预发布版本不能上架，npm 来源须已有稳定 `latest` |
| `archive` | `published` | 停止展示与受控下载，不卸载用户本地插件 |
| `trash` | `archived` | 移入回收站，保留资料与授权 |
| `restore` | `deleted` | 恢复为草稿，不会自动上架 |
| `purge` | `deleted` | 须加 `"confirmId": "<完整插件 ID>"`，删除后无法恢复；返回 `{ ok, state: "purged" }` |

顺序不对返回 `409`。

### 访问配置

一个请求写完整个访问配置：

```http
PUT /api/v1/plugins/example-tool/access
{ "visibility": "restricted", "organizations": [7, 9], "keys": ["<指纹>"], "users": [102], "revision": 3 }
```

→ `{ "ok": true, "visibility": "restricted", "revision": 4 }`。`organizations`、`keys`、`users` 是**全量替换**，各最多 100 个；
组织必须已在市场登记（先 `sync`），Key 必须已在 `/keys` 登记，用户必须已在 `/users` 登记，否则 `400`。
`users` 可以不传，不传即清空。回收站里的条目先恢复再改，否则 `409`。

公开插件也可以保留授权：改回受限时原样生效。

### 按组织 / Key / 用户配置插件

上面是从插件这一侧配；也可以从授权对象那一侧，一次配完它能用的插件。三处形状相同：

| 路径 | 授权对象 |
| --- | --- |
| `/organizations/:orgId/grants` | 一个组织（组织管理员可以读本组织，写只有平台） |
| `/keys/:fingerprint/grants` | 一个 Key |
| `/users/:userId/grants` | 一个用户 |

`GET` → `{ "plugins": ["example-tool"] }`（不含回收站里的插件）。

```http
PUT /api/v1/users/102/grants
{ "plugins": ["example-tool", "another-tool"] }
```

→ `{ "ok": true, "plugins": [ … ] }`。**全量替换**，传空数组即全部撤销，最多 500 个；插件必须存在且不在回收站，
对象必须已登记，否则 `400` / `404`。授权有变化的每条插件 `revision` 加一（所以同时开着的插件访问对话框再保存会拿到 `409`，
刷新即可）。不改插件的公开/受限：授给公开插件的记录会保留，但要等插件改成受限才起作用。

### 访问判定

**几个来源相互独立，任意一个命中就可见**：

```
可见  ⇔  已上架  且  (
      访问范围为公开
   或 插件授权给了这个 Key
   或 插件授权给了 Key 的所属用户
   或 (插件授权给了 Key 所在组织  且  该组织启用  且  组织管理员没把它关掉) )
```

- 访问范围（`public | restricted`）只由平台管理员设置。授权谁、撤谁，都不会移动它。
- 单独 Key 授权只管这一个 Key，组织和组织开关都影响不到它。
- 用户授权跟着人走：该用户名下的每个 Key 都命中，组织和组织开关同样影响不到它。
- Key 的所属组织与所属用户由 TokensAPI `/api/current/organization` 一次解析；只有在答案取决于它们时才会去问上游。
  解析结果在进程内按 Key 指纹记 60 秒（失败不记）：后台改授权、组织启停与开关立即生效，只有 TokensAPI 里 Key 换了组织或所属用户最多晚 1 分钟。

### 插件图标

- `PUT /plugins/:id/icon` `{ contentType, data }`：上传或替换图标。`contentType` 只能是 `image/png`、`image/jpeg`、`image/webp`，`data` 是图片的 base64，不超过 256 KB；声明的格式必须和文件内容一致，否则 `400`。返回 `{ ok, updatedAt }`。`DELETE` 移除，没有图标时 `404`。
- 公开地址 `GET /v1/icons/:pluginId`（不需要凭据，`Cache-Control: public, max-age=86400`，`nosniff`）。插件目录 `/v1/plugins` 对有图标的插件带 `media: { icon: { url, alt } }`（上游标准目录的同一个字段，地址带 `?v=<更新时间>`，换图后客户端会重新取），桌面端插件市场直接显示；文档中心 `/v1/docs` 的条目带 `icon`。
- 桌面端只接受与目录同一个 origin 的 PNG、JPEG、WebP，取回后统一转成固定尺寸的 PNG；SVG 不支持。
- 每次上传、移除写一条操作记录（`plugin.icon.updated` / `plugin.icon.deleted`）。
- 只有一份数据：后台插件卡片（`GET /plugins` 的 `icon`）、文档中心（`/v1/docs` 的 `icon`）、桌面端市场卡片（`/v1/plugins` 的 `media.icon`）都指向同一个 `/v1/icons/:pluginId`，地址里的版本相同。
- 后台入口：「插件」页卡片上的「图标」，或「插件文档」页的「编辑图标」，两处打开同一个对话框（当前图与新图对比预览，可替换、移除）。
  对话框接受浏览器能显示的常见图片：PNG、JPEG、WebP 在 256 KB 以内原样上传；GIF、SVG、BMP 等其他格式或超过 256 KB 的图片先在浏览器里转成 PNG（最长边 512 像素）再上传，接口本身仍只收这三种格式。

### 插件文档

插件的 Markdown 使用文档，一个插件可以有多篇。平台管理员管理；读者只读，见下面的 `/v1/docs`。

- `GET /plugins/:id/docs` → `{ items: [{ id, title, body, position, updatedAt }] }`，按 `position` 再按 `id` 排序。
- `POST /plugins/:id/docs` `{ title, body, position? }` → 新文档。`title` 1-120 字符；`body` 是 Markdown 正文，非空，最多 200000 字符（这两个接口的请求体上限因此放宽，其余写接口仍是 16 KB）；`position` 0-10000，默认 0，小的在前。
- `PUT /plugins/:id/docs/:docId` 同样的字段，整篇替换；`DELETE` 删除。文档只能通过它所属的插件访问，换个插件号访问同一篇返回 `404`。
- 删除插件（`purge`）时它的文档一并删除。每次新增、修改、删除写一条操作记录（`plugin.doc.saved` / `plugin.doc.deleted`，目标是 `插件号:文档号`）。

**文档图片**（平台管理员上传，读者按文档同样的权限读取，**不是公开地址**）：

- `POST /plugins/:id/docs/images?name=<文件名>`，请求体就是图片文件本身（不是 JSON、不是 base64）。只收 PNG、JPEG、WebP，按文件头判断，不看文件名和 Content-Type，伪装的文件 `400`；单张不超过 1000 KB（市场的前端代理和 Node 服务都把请求体限制在 1 MiB，原样上传正好放得下，文档截图通常 150-450 KB），超过 `400`；每个插件最多 200 张，超过 `409`。→ `{ id, name, contentType, bytes, url, createdAt, existing }`，`url` 即正文里该写的地址 `/v1/docs/:pluginId/images/:imageId`（`imageId` 为 32 位随机十六进制）。同一插件再次上传相同内容（按 SHA-256）返回已有的那张，`existing: true`。
- `GET /plugins/:id/docs/images` → `{ items: [...] }`（不含图片内容，新的在前）；`DELETE /plugins/:id/docs/images/:imageId` 删除，仍引用它的文档只显示图片说明文字。
- 图片存在市场数据库（`market_plugin_doc_images`，与插件图标同样以 BLOB 存放），删除插件时一并删除。上传、删除写操作记录（`plugin.doc.image.uploaded` / `plugin.doc.image.deleted`，目标是 `插件号:图片号`）。

**读者接口**（不在 `/api/v1` 下，用读者自己的 TokensAPI Key 作 Bearer，与桌面端读插件目录用的是同一个 Key）：

- `GET /v1/docs?locale=` → `{ items: [{ id, displayName, summary, docs: [{ id, title }] }] }`：这个 Key 能看到的全部插件及各自的文档标题（没有文档的插件 `docs` 为空）。
- `GET /v1/docs/:pluginId` → `{ pluginId, items: [{ id, title, body, position, updatedAt }] }`：一个插件的全部文档正文。
- `GET /v1/docs/:pluginId/images/:imageId` → 图片本身：与 `/v1/docs/:pluginId` 同样的读者校验和插件权限（平台管理员的后台登录也可读），看不到的插件、别的插件的图片、不存在的图片都是 `404`。响应带真实的 `Content-Type`、`X-Content-Type-Options: nosniff`、`Content-Security-Policy: default-src 'none'; sandbox`、`Cross-Origin-Resource-Policy: same-origin`；图片按编号内容不变，`Cache-Control: private, max-age=31536000, immutable`、`Vary: Authorization, Cookie`，只进读者自己的浏览器缓存，不进公共缓存。
- 能看到哪些插件与插件目录完全一致（同一个访问判定，见上文「访问判定」）；看不到的插件和不存在的插件一样返回 `404`。
- 没带 Key 或 Key 不认识返回 `401`：Key 必须在市场登记过，或能在 TokensAPI 解析出组织或用户。TokensAPI 暂时连不上返回 `503`。响应 `Cache-Control: no-store`。
- 网页入口：`/docs`，用 Key 登录（只存在当前浏览器标签页），左侧列出能看到的插件，右侧渲染 Markdown。正文里 `![说明](/v1/docs/<本插件>/images/<图片号>)` 显示为图片：页面用读者的 Key 取图、以 blob 地址显示（后台 CSP 的 `img-src` 因此放行 `blob:`），宽度不超过正文，点击在页面内看原图，取不到时显示说明文字和「图片加载失败」。其他地址的图片（外链、别的插件、相对路径）仍按原样显示成链接或文字；会话日志的 Markdown 渲染不变。
- **一次性登录码**（TokensCowork 从插件市场跳转文档时用，Key 不进网址）：`POST /v1/docs/codes`（Bearer 读者 Key）→ `{ code, expiresIn: 60 }`；`POST /v1/docs/codes/redeem { code }` → `{ key }`，只能换一次，过期、用过或不存在都返回 `404`。登录码只保存在市场服务进程的内存里，重启即作废。桌面端打开 `/docs?code=…#/<插件ID>`，页面换回 Key 后立刻把登录码从地址栏去掉。
- 管理员入口：后台「插件文档」页的「打开文档中心」打开 `/docs?admin`，用平台管理员的后台登录读取，显示全部已上架插件；组织管理员的会话不放行，带 Key 时仍按 Key 判定。
- 后台入口：左侧导航「插件文档」，选插件后上传在别处写好的 `.md` 文件，可替换、删除；标题取文件里第一个一级标题，没有就用文件名。选文件时可以把 `.md` 和它引用的图片一起选上：正文里的相对路径（如 `images/step-1.png`）按文件名（不分大小写）换成上传后的地址；正文引用了但没选的图片会在上传前列出来确认。

### 插件更新说明

每个插件的每个版本一段「更新说明」，中文、英文各一份（`market_plugin_notes`，删除插件时一并删除）。每种语言两个来源：

- **自动**：这一版安装包里的 `CHANGELOG.md`（以及可选的 `CHANGELOG.en.md`，只认包的根目录，不分大小写）中 `## [x.y.z]` 或 `## x.y.z` 标题下的那一段（`## [1.2.0] - 2026-11-20`、`## v1.2.0`、`## [1.2.0](链接)` 都算），到下一个 `#` / `##` 标题为止；`## [Unreleased]` 不取。含中文字符的归中文，否则归英文；两个文件给出同一种语言时 `CHANGELOG.md` 优先。只保留文字和安全子集：去掉 HTML 标签与注释、图片、链接地址（保留链接文字）、代码围栏、链接定义；`###` 小标题变成加粗的一行，`*` / `+` 列表统一成 `- `；最长 4000 字符，超出在换行处截断并以 `…` 结尾。包里没有更新记录就是空（`null`）。
- **后台**：平台管理员写的文字，同一语言**后台写的优先**；清空后读者重新看到自动内容。

**什么时候读安装包**：不预先下载历史版本。某个版本第一次被问到时才读它的安装包（从目录安装用的同一个 Registry：公开 npm 或自建 Registry），结果存进数据库，之后不再读（版本发布后不会变）。问到的时机：应用调 `GET /v1/plugins/:id/notes` 时范围内还没读过的版本；后台打开「更新说明」时的最新版本，以及在后台切换到的那个版本。读取失败不记结果，5 分钟后再问会重试；插件改指向另一个包后，旧包读出的内容不再使用，按新包重新读。版本列表在进程内缓存 1 分钟。

**后台接口**（平台管理员）：

- `GET /plugins/:id/notes` → `{ pluginId, source, package, versionsAvailable, items: [{ version, publishedAt, auto: { zh, en }, admin: { zh, en }, extractedAt, updatedAt }] }`：版本新的在前，最多 100 个（稳定版，以及写过说明的其他版本）。`source` 为 `npm` / `tokenscowork` / `github`；`versionsAvailable: false` 表示暂时读不到 Registry 的版本列表，只列出插件当前版本和已保存过的版本。`extractedAt` 为 `null` 表示这个版本还没读过安装包（或上次读取失败）。
- `GET /plugins/:id/notes/:version` → 一个版本（同上一项的条目），还没读过的先读安装包。不是这个插件发布过的版本 `404`。
- `PUT /plugins/:id/notes/:version` `{ zh?, en? }` → 同上的条目。不传的语言保持不变；空字符串或 `null` 清空。每种语言最多 4000 字符。Registry 暂时读不到、版本又不在已保存的范围内时 `503`。写一条操作记录 `plugin.notes.saved`（目标 `插件号:版本`，`details` 只记 `{ zh, en }` 两种语言各有没有后台内容，不含正文）。
- 后台入口：「插件」页每个市场插件的「更多操作 → 更新说明」：上方选版本（新到旧，标出最新版和各版本的状态），下方中文、英文两栏，各自显示自动取出的内容（只读，注明来源）和可编辑的后台内容（「清空」回到自动内容），保存只保存当前版本。

**读取接口**（不在 `/api/v1` 下，给应用用）：

- `GET /v1/plugins/:pluginId/notes?from=<已装版本>&to=<目标版本>` → `{ items: [{ version, publishedAt, zh, en }] }`，版本新的在前，只含 `from` < 版本 ≤ `to`，最多 20 个（超出时取最新的 20 个）；不带 `from` 时只返回 `to` 这一版。范围内的预发布版本不列（`to` 本身是预发布时照常返回它）。`to` 不是发布过的版本时 `items` 为空。`zh` / `en` = 后台写的，否则自动取的，都没有为 `null`；`publishedAt` 为 ISO 时间或 `null`。
- 文字是纯文本或 Markdown 的安全子集（段落、`- ` 无序列表、`**加粗**`、`` `行内代码` ``）；后台写的内容原样保存，客户端按纯文本或这个子集渲染，不执行 HTML。
- 鉴权与可见性同 `/v1/plugins`：匿名可读公开插件；带 Bearer Key 时按 Key 的授权（同一个访问判定，见「访问判定」）。看不到的插件、未上架、内置组件和不存在的插件一律 `404`。`to` 缺失或不是版本号、`from` 不是版本号 `400`；判定所需的上游暂时不可用 `503`。响应带与 `/v1/plugins` 相同的 CORS 头，`Cache-Control: no-store`。
- Registry 暂时读不到时，只返回已经存进数据库的版本说明。

### 组织

`GET /organizations` → `{ items: [{ id, name, enabled, granted, hidden }], syncReady }`，`granted` 是授给该组织的插件数，
`hidden` 是组织管理员关掉的数量，`syncReady` 表示是否配置了 TokensAPI 组织列表。

`GET /organizations/lookup?keyword=北辰&page=1&pageSize=20` → `{ items: [{ id, name, enabled }], total, page, pageSize }`：后台选择组织时分页搜索已登记的组织，
按名称片段或组织号（精确匹配，排在最前）查，其余按名称排序；只读市场自己的表，不访问 TokensAPI。参数：`keyword`（可省略，最多 100 字）、`page`（1-10000，不超过 10000 但超过末页时返回空页）、`pageSize`（1-50，缺省 20），越界 `400`。

`GET /organizations/:orgId` → `{ id, name, enabled }`。`PUT /organizations/:orgId` 体为 `{ "name": "Seven", "enabled": true }`，
登记或更新一条组织记录，返回 `{ ok: true }`。`enabled: false` 立刻停掉该组织的全部组织授权，并让该组织管理员的会话失效。

`POST /organizations/sync` 从 TokensAPI 拉全量组织名录，返回 `{ "count": 12 }`。同步保留本地停用状态与既有授权，
不因上游缺项删除数据。未配置 `MARKET_ORGANIZATIONS_TOKEN` 返回 `503`。

### 组织内的开关

平台把插件**授予**组织之后，组织管理员可以决定**给不给自己的成员看**——只能收窄，永远不能放宽。

`GET /organizations/:orgId/plugins` →

```json
{ "organizationId": 7, "items": [
  { "id": "example-tool", "displayName": "示例插件", "package": "@tokensapi/example-tool", "summary": "…",
    "version": "1.0.0", "source": "organization", "switchable": true, "enabled": true,
    "members": [ { "id": 102, "name": "Alice" } ], "visible": true } ] }
```

列出该组织成员能看到的已上架插件：`source` 为 `public`（公开，不可关）或 `organization`（授给本组织，可关）；
`visible` 是开关与组织启用状态合起来的结果，即该组织会拿到的插件；`members` 为空表示全员可见，
不为空时只有名单里的成员能看到（有单独 Key 或用户授权的人不受名单限制）。这条接口按组织号回答，
不需要任何成员 Key，适合 TokensAPI 自己的界面直接展示。

`PUT /organizations/:orgId/plugins/:pluginId` 体为 `{ "enabled": false }`、`{ "members": [102, 103] }` 或两者一起，
→ `{ ok: true, enabled, members: [{ id, name }] }`。`members` 是可见成员的用户 ID（不重复，最多 200 个），整体替换原名单，
空数组恢复全员可见；新加入名单的用户须经 TokensAPI 确认属于本组织，否则 `400`，未配置用户搜索时 `503`。
公开插件、没授给本组织的插件返回 `400`；内置组件返回 `409`；插件不存在或未上架返回 `404`。

`GET /organizations/:orgId/members?keyword=alice` → `{ items: [{ id, name, username }], more }`：在 TokensAPI 按用户名、
显示名或用户 ID 搜索，只返回本组织成员，供指定成员时挑选。一次读 100 条匹配结果再过滤，`more` 为 `true` 时换更具体的关键词；
结果不落库，未配置或上游不可用 `503`。

### Key

单独授权用的 `sk-` Key 名录。登记后才能在访问配置里选择。后台各处只显示打码后的 Key，需要全文时用「复制」。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/keys` | `{ items: [{ fingerprint, apiKey, label, createdAt, stored, plugins }], displayReady }`；`apiKey` 是解密后的原文（没存或解不开为 `null`），`plugins` 是单独授给它的插件；`fingerprint` 只作接口里的 Key 标识 |
| POST | `/keys` | `{ key: "sk-…", label }` → `{ ok, fingerprint }`；已登记返回 `409` |
| GET | `/keys/:fingerprint` | 单个 Key，字段同上 |
| PATCH | `/keys/:fingerprint` | `{ label }`，最多 120 字 |
| DELETE | `/keys/:fingerprint` | 删除 Key，**连同它的所有插件授权** |
| GET | `/keys/lookup?keyword=&page=&pageSize=` | 只读：后台选择 Key 时分页搜索 → `{ items: [{ fingerprint, label, masked, stored }], total, page, pageSize }`，按备注或 Key 原文片段匹配，按备注排序。`masked` 是打码后的 Key（`sk-` 后前 4 位…后 6 位，如 `sk-abcd…uvwxyz`；原文没存或解不开为 `null`），**不返回原文**。参数：`keyword`（可省略，最多 100 字）、`page`（1-10000，不超过 10000 但超过末页时返回空页）、`pageSize`（1-50，缺省 20） |

### 用户

单独授权用的 TokensAPI 用户名录。账号在 TokensAPI，市场只记用户号和一个显示名。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/users` | `{ items: [{ id, name, createdAt, plugins }], searchReady }`；`searchReady` 表示本实例能否在 TokensAPI 搜用户 |
| GET | `/users/lookup?keyword=&page=&pageSize=` | 只读：后台选择用户时分页搜索**市场用户名录** → `{ items: [{ id, name }], total, page, pageSize }`，按名称片段或用户号（精确匹配，排在最前）查，不访问 TokensAPI。参数：`keyword`（可省略，最多 100 字）、`page`（1-10000，不超过 10000 但超过末页时返回空页）、`pageSize`（1-50，缺省 20） |
| GET | `/users/search?keyword=alice&page=1` | 转发 TokensAPI 用户搜索 → `{ items: [{ id, name, username }], total }`，结果不落库；未配置或上游不可用 `503` |
| GET | `/users/names?ids=102,531` | 只读：按用户号配显示名（1-100 个，逗号分隔）→ `{ items: [{ id, name, source, organization? }] }`；`source` 为 `directory`（名录）或 `tokensapi`（按号查得）。`organization` 为 TokensAPI 里的当前所属组织 `{ id, name }`（`name` 取市场登记名，未登记为 `null`），`null` 表示无组织，TokensAPI 说不出时不带此字段。每个号都向 TokensAPI 查（进程内缓存 5 分钟，不落库）；查不到或不可用时名录内用户照常返回名称，名录外的号不出现在结果里，不报错。后台会话日志的「上报账号」用它 |
| GET | `/users/:userId` | 单个用户，不存在 `404` |
| PUT | `/users/:userId` | `{ name }`（最多 200 字），不存在时登记，存在时改名 |
| DELETE | `/users/:userId` | 移除用户，**连同它的所有插件授权** |
| GET | `/users/:userId/plugins` | 只读：用户实际拥有的受限插件及来源 → `{ id, name, registered, organization, notice, items: [{ id, displayName, sources: [{ kind: 'user' } \| { kind: 'organization', id, name }] }] }`。组织授权按访问判定（组织启用、没关掉、没指定成员或名单里有他）；用户不必登记，所属组织向 TokensAPI 查询、不落库。TokensAPI 查不到时已登记用户只列单独授权并在 `notice` 说明，未登记用户 `503`，两边都没有 `404` |

### 会话日志

客户端内置插件 `@tokensapi/dsh-session-log` 把每个会话的事件增量上传到市场，后台按会话列出；详情分「对话」（按轮次读：默认只显示用户的话和模型这一轮最后一条回答，回答按 Markdown 渲染，中断或出错的轮次也照实显示，结束原因另起一行标出；中间过程——思考、中间步骤、工具调用与结果、其他事件——每轮收进一个折叠块，可全部展开 / 收起；内部事件默认隐藏）和「原始 JSON」（整个会话，可下载 JSON / JSONL、复制）两个视图。
**日志不脱敏，含用户的文件内容、命令输出与密钥**：只有平台管理员能看（组织管理员一律 `403`，后台不显示导航），
每次打开会话详情写一条 `session-log.viewed`、每次下载写一条 `session-log.downloaded` 操作记录。

**上传** `POST /v1/session-logs`（不在 `/api/v1` 下，给客户端用，接口规格以 `agent-hub/docs/session-log-upload-contract.md` 为准）：

- 请求体 gzip JSON（`Content-Encoding: gzip`），解压后不超过 8 MiB；解压中一超限就停，回 `413`（解压炸弹防护）。
- 按 `(session.id, sessionFormatVersion, seq)` 去重：重复批次、重叠批次、中间有缺口的批次都回 `200` 并存下新事件；全是已存事件的批次不写任何东西。
- 不按 `type` 白名单过滤，未知类型与字段原样保存。非法 JSON、缺 `session.id` / `sessionFormatVersion` / `events`、事件缺整数 `seq` 回 `400`。
- **不调用任何 TokensAPI 接口认人。** 只记客户端上报的 `account.id`（后台标「未核验」）和 `Authorization: Bearer <Key>`。
  Key 用 `MARKET_KEY_ENCRYPTION_SECRET` 加密（AES-GCM，与 Key 名录同一套 `security/key-vault.js`）后存进索引，后台解密显示完整 Key；
  会话按 Key 指纹归并（HMAC-SHA256，密钥 `MARKET_HMAC_SECRET`，与 Key 名录同一算法，登记过的 Key 还能显示备注）。
  **没配加密密钥时不存 Key，只存指纹**，后台提示「未配置 Key 加密，未保存原文」，接收照常。Key 从不明文落库，也不写对象、不写日志。
  同一会话先后用过几把 Key 都会记下。**不带 Key 照收，记为匿名，从不回 `401`。**
- 限流：每把 Key（匿名时按来源地址）每分钟 `MARKET_SESSION_LOG_RATE_PER_MINUTE` 次（默认 120），超限 `429` + `Retry-After`。只作用于本接口。
- 响应 `200 { ok, stored, duplicates }`；客户端只看状态码。存储未配置时 `503`。

**管理接口**（平台管理员）：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/session-logs?account=&key=&clientVersion=&model=&session=&tag=&anonymous=true&organization=&from=&to=&page=&pageSize=` | 只查索引 → `{ items, total, storedBytes, page, pageSize, keyDisplayReady }`，按最近上传倒序。`storedBytes` 是符合筛选的全部会话（不只本页）已写入的 gzip 字节数之和，与 `total` 同一次查询从索引统计，无结果为 `0`。`pageSize` 为 10 / 20 / 50（缺省）/ 100，其他值 `400`；`page` 超过末页时按末页返回（以响应里的 `page` 为准）。每项另带后台加的 `note`、`tags`、`annotatedAt`；`tag` 精确匹配一个标签。每项的 `key` 是最近一把 Key 的原文（没存原文时为 `null`）。`key` 筛选可给完整 Key、已加密保存的 Key 的开头或指纹前缀，匹配会话用过的任意一把；`from`/`to` 为毫秒时间戳，按会话创建时间筛选。`organization=<组织号>` 或 `organization=none` 按上报账号**当前**所属组织筛选（未核验）：索引里全部数字账号经 TokensAPI 解析（与 `/users/names` 共用 5 分钟缓存和 4 并发上限）后以 `account_id IN (…)` 过滤，匿名会话、非数字账号和 TokensAPI 查无此人的账号都不匹配；账号超过 200 个回 `409`（请改用账号筛选），TokensAPI 未配置或有账号查不到回 `503`，不返回不完整结果；`total`、`storedBytes` 跟随该筛选 |
| GET | `/session-logs/:sessionId/:formatVersion?after=-1&limit=200` | `{ session, keys, keyDisplayReady, events, next }`：`keys` 是会话用过的全部 Key（`key` 原文、`fingerprint`、`label`、首末次使用时间）；从原文对象读出 `after` 之后的事件，按 seq 合并去重；`next` 非空时还有下一页。第一页（不带 `after`）另带 `header`（最新一批上传的 `{ version, sessionFormatVersion, session, client, account }`），**并写一条 `session-log.viewed` 操作记录**；之后翻页不重复记录 |
| GET | `/session-logs/:sessionId/:formatVersion/raw?format=json` | 下载整个会话（`Content-Disposition: attachment`）：`format=json`（缺省）为 `{ version, sessionFormatVersion, session, client, account, events }`，头部与详情第一页的 `header` 相同，`events` 按 seq 合并去重，缩进 2 格，文件名 `<sessionId>.json`；`format=jsonl` 为一行一条事件，文件名 `<sessionId>.jsonl`。原文对象缺失的事件只有 `seq`、`time`、`type` 和 `unavailable: true`。**每次下载写一条 `session-log.downloaded` 操作记录（含格式）** |
| POST | `/session-logs/export` | `{ filters: { from?, to?, account?, session?, key?, organization?, model?, clientVersion?, tag?, anonymous? }, expectedCount, prepare?: true }`。筛选值与列表相同，可为空（全部）或仅含结束日期；不接受分页或未知字段。数量变化 / 无结果返回 `409`，不静默扩大范围。控制台传 `prepare: true`，立即返回 `202` 任务状态 `{ id, scope, state, total, completed, expiresAt, parts, error? }`。同一 actor、同一原始筛选及同一地址/maxSeq/事件数快照重复创建返回同一任务，可安全重试丢失的创建响应。至多 100000 个会话，超限 `413`；同时一个生成任务、每 actor 最多两个临时任务（全局最多 16 个），繁忙 `429`。省略 prepare 保留直接 ZIP 响应兼容（建议改用后台任务；ZIP32 最多 60000 项和约 4 GiB 边界），不再强制开始日期和 1000 条 / 512 MiB 限制。 |
| GET / DELETE | `/session-logs/export/:exportId` | 查询进度或取消并删除临时文件。状态为 `preparing` / `ready` / `failed`；仅 ready 才返回完整分卷清单，每卷 `{ number, filename, bytes, count, sha256 }`，count 总和等于 total。原文缺失、审计失败、索引变化或磁盘不足等返回 failed 和可读原因，清理部分产物；不提供可下载的半批。任务到期或进程重启返回 `410`，请重新生成。DELETE 幂等。 |
| GET | `/session-logs/export/:exportId/:part` | 下载已经完整生成的独立 ZIP，返回 `Content-Length`、`ETag`（SHA-256）、`Accept-Ranges: bytes`。支持单段 `Range: bytes=start-end`、`If-Range`，有效范围 `206`，无效 `416`。每次下载或续传前按该卷会话逐条审计（每批 100 项并让出事件循环），所有批次成功后才输出文件，失败则不开放文件。所有任务接口都仅平台管理员可用，Cookie 写请求必须同源，无缓存。 |
| PATCH | `/session-logs/:sessionId/:formatVersion` | `{ note?, tags? }`：后台给会话加的备注（最多 2000 字，空串或 `null` 清除）和标签（最多 10 个，每个 1-32 字，不含逗号和换行，去首尾空白并去重），可只给其一 → `{ note, tags, annotatedAt }`。日志内容不变，之后的上传也不覆盖。写一条 `session-log.annotated`（记标签和是否有备注，不记备注原文） |
| DELETE | `/session-logs/:sessionId/:formatVersion` | 删除一个会话（先删原文对象，再删索引，**硬删除**，不可恢复），写操作记录 |
| DELETE | `/session-logs` | 两种请求体：`{ sessions: [{ id, formatVersion }] }` 删除勾选的 1-100 个会话 → `{ ok, count, missing }`（已不存在的计入 `missing`），每删一个写一条 `session-log.deleted`；`{ from?, to }` 删除创建时间落在 `[from, to)` 的全部会话，写一条记录（含 `from`、`to`）。后台对每种删除都先弹窗确认 |
| GET | `/session-logs/models?keyword=&page=&pageSize=` | 只读：后台模型筛选用，索引里会话用过的模型去重 → `{ items: [{ value, sessions }], total, page, pageSize }`，按会话数从多到少、再按名称排序；`keyword` 为片段（不区分大小写，可省略，最多 100 字），`pageSize` 1-50（缺省 20） |
| GET | `/session-logs/tags?keyword=&page=&pageSize=` | 只读：后台标签筛选用，会话上的标签去重，返回与参数同上 |
| GET / PUT | `/session-logs/settings` | `{ retentionDays }`：`null` 为永久保留（默认），或 1-36500 天；服务每小时删除最近上传早于该天数的会话，并写 `session-log.purged` 记录 |

后台「下载全部日志 ZIP / 下载筛选结果 ZIP」始终使用**列表已生效条件的所有页**，不受本页、勾选项限制。未筛选时明确确认全部下载；只填结束日期也可导出。未应用的输入显示提醒，下载仍沿用旧条件；真正应用筛选或刷新列表后，须重新确认。加载中/失败、空结果不能生成。日期按本地日历计算次日零点作为不含上界，支持夏令时；预设日期不在下载时重算。数量变化返回 409 并刷新列表，请重新确认，不自动按更大数量重试。

任务复用、找回、状态、删除和下载都按实际平台 principal.actor 隔离；Cookie 平台登录额外按认证会话隔离。Bearer 代操作按 actor.id/组织区分；共享同一个 Bearer 且未声明代操作身份的调用，按现有身份契约属于同一个 token actor。任务 scope 固定为创建时的筛选（Key 打码），即便当前列表筛选改变，仍显示原范围。同一批会话但筛选不同会生成不同任务。失败后可直接重新生成；页面刷新后自动找回本人任务，也可点“找回我的导出任务”。

后台任务先固定地址、maxSeq 和事件数，再分页读事件、每会话只流式 DEFLATE 压缩一次，私有暂存压缩项，不累积原始 JSON、不重新压缩试边界、不将整卷放进内存。取消每卷 250 个会话和原文大小限制，按压缩后完整 ZIP 的实际大小分卷：阈值为 **500 × 1024² 字节**（同页面 sizeText 的 500 MB），只有超过才分卷，等于仍在同一卷。精确包含压缩数据、本地头、两份文件名、数据描述符、中央目录和 22 字节结束记录。单个完整 JSON 连同 ZIP 开销超限时独占一卷，并返回 oversized=true、在界面明确提示；预生成仍受 ZIP32 大小和最多 65534 项技术边界保护，旧直出 API 保留原有 60000 项上限。在生成新卷过程中，现存 ZIP、压缩项暂存与新卷副本合计预算为 8 GiB（同一服务实例的在管任务）；空间不足明确失败并清理，不承诺无限量。一个会话只保留一份 JSON，格式同单条下载，保留原上传协议。任务完整生成后才提供**全部卷**的链接、条数与 SHA-256，单卷直接显示“下载 ZIP”，多卷需逐卷下载。确认框和结果都说明“按压缩后 ZIP 大小分卷，每卷最多 500 MB，单个超大文件除外”。浏览器原生下载与续传，不在页面堆积 Blob，也不把“已生成”误报为“已下载”。真实代理/网络仍可能中断下载，可在 1 小时有效期内重试同一完整卷；状态查询出错可单独刷新，无须重复生成。

临时文件权限为私有，全部 ZIP 生成完成后才开始计算 1 小时下载有效期，生成耗时不计入；生成中 expiresAt=null。生成另设独立 6 小时时限，超时停止并清理部分文件，失败状态自失败起保留 1 小时供查看。重复查询、下载或复用任务不续期。成功文件保留 1 小时供重试，手动清除/取消立即删除，失败删除部分产物；生产服务启动即清理逾期崩溃遗留目录，此后每分钟清理，只处理专用临时目录内匹配的过期导出目录；新任务也执行清理。进程重启不保留任务元数据（410），残留目录按保留期清理；生产仍需监测临时盘容量，崩溃/多进程遗留不计入本实例在管预算。每会话**读取原文前**写 session-log.downloaded（format=json），下载/续传前再次按卷审计；取消保留已开始记录，审计失败不泄露原文。沿用最多 5000 条操作记录的现有保留规则，不是长期合规账本。后台分卷严格拒绝缺失原文或生成中事件数变化，避免静默提供缺项档案；兼容直出接口仍沿用单条下载的 unavailable 标记。固定 maxSeq 不是数据库事务快照，同条数替换、并发回填等仍需按错误重试。

会话摘要里 `missingEvents` = `maxSeq + 1 - eventCount`，即中间没收到的事件数（客户端不会回补缺口）。

### 应用版本发布

桌面应用新版本的灰度发布（方案见 `agent-hub/docs/app-rollout-plan.md` 第 4、6 节）。更新插件问市场「给这台安装哪个版本」，
再到 GitHub 发布列表里按版本号找安装包、照原样下载和校验；市场只回答版本号，不经手安装包。市场不可用时插件退回只看 GitHub 稳定版。

**更新检查** `GET /v1/app/update?version=<当前版本>&platform=&arch=&manual=1`（不在 `/api/v1` 下，给客户端用，匿名可调）：

- 请求头 `X-Installation-Id`：应用安装时随机生成的 UUID，必填，缺失或格式不对 `400`。`Authorization: Bearer <Key>` 可选。
- `version` 必填（`x.y.z`，可带预发布后缀，如 `0.8.0-rc.1`，它低于 `0.8.0`）；`platform`、`arch` 可选（小写字母、数字、下划线，最多 16 位）；参数超过 64 字符 `400`。`manual=1` 表示用户手动点了「检查更新」；它和后台自动检查按同一套规则判断（只记录，不放宽）。应用里能拿到哪个版本完全由下面的规则决定，只有从下载页面自己下载不受控制。
- 响应 `200 { "version": "0.8.0" }` 或 `{ "version": null }`，`Cache-Control: no-store`。只给严格高于 `version` 的版本，从不降级；几个版本都成立时给最高的。
- 判断（每个「发布中」或「全量」的版本，按顺序；**用户的设置优先于其所属组织的设置**）：
  1. 调用者的账号在该版本的**用户暂缓名单** → 不给；
  2. 账号在**用户先发名单** → 给；
  3. 调用者的组织在该版本的**组织暂缓名单** → 不给；
  4. 组织在**组织先发名单** → 给；
  5. 其余所有人（无组织、TokensAPI 查不到、没带 Key 都算这里；没带 Key 的请求既没有账号也没有组织，直接到这一条）：按 `SHA-256(安装标识 + ":" + 版本号)` 前 4 字节取模 100 得到固定分组，小于该版本比例（全量为 100）就给。分组里有版本号，所以每个版本先拿到的不是同一批人。
  - **草稿、已暂停**的版本对谁都不给，先发名单也不例外。
- 账号和组织由 Key → 账号 → 组织解析，与插件权限同一套（`resolveIdentity`，每把 Key 缓存 1 分钟）。TokensAPI 未配置、报错或 3 秒内没答复，按「没有账号、没有组织」继续，更新检查不会因此失败。
- 每次调用记录这台安装：安装标识、当前版本、平台、架构、Key 所属账号号（解析得到时；解析不到保留上次的）、这次给出的版本、首次与最近检查时间。不含硬件信息、Key 和对话内容。写入失败不影响回答。90 天没出现的记录由服务每小时清理。

**管理接口**（平台管理员；组织管理员 `403`）：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/app-releases` | `{ items, installations }`。`items` 按版本号从高到低：`{ version, base, status, percent, note, early, hold, earlyUsers, holdUsers, offered, upgraded, createdAt, updatedAt }`，`early` / `hold` 是组织号；`earlyUsers` / `holdUsers` 是用户 `{ id, name, organization? }`（名称先按「用户」名录、再按 TokensAPI 查得，查不到为 `null`；`organization` 为 TokensAPI 当前给出的所属组织，`null` = 不属于组织，查不到时省略）。`installations` 为 `{ days: 7, total, versions: [{ version, count }], testBuilds }`：最近 7 天检查过更新的安装按当前版本计数；`versions` 只列正式发布的版本号（x.y.z），演练等测试构建（x.y.z-…）合计为 `testBuilds`，`total` 含两者。`base` 为 `official`（0.8.0 起的官方底座，客户端走下文「应用更新源」）或 `legacy`（0.7.x 及更早，客户端走 `/v1/app/update`），两者灰度操作相同 |
| POST | `/app-releases` | `{ version, note? }` 新建草稿（比例 0）。版本号须为稳定版 `x.y.z`（前缀 `v` 会去掉），重复 `409` |
| GET | `/app-releases/available` | `{ items: [{ version, base, prerelease, publishedAt }] }`：GitHub 发布列表 `https://tokensapi.github.io/TokensCowork/releases.json` 里稳定格式的版本，新的在前，最多 50 个；每次都重新读取；读不到 `503`，后台改为手填 |
| GET | `/app-releases/info` | `{ items: [{ version, base, prerelease, publishedAt, summary }] }`：同一份发布列表里各版本的一行信息，`summary` 是发布说明标题下第一段的纯文本（没有为 `""`）。新的在前，最多 100 个；读不到 `503` |
| GET | `/app-releases/:version` | 列表里的一项，另附 `installations`；没有这个版本 `404` |
| GET | `/app-releases/:version/info` | 这一版的发布信息：`{ version, base, prerelease, publishedAt, summary, name, url, highlights: [{ title, items }], components: [{ name, version }], installers: [{ name, size, url }], feeds }`。`highlights` 取发布说明中文部分「## 本次更新」下的 `###` 小节与 `-` 条目，按原顺序（小节之前的条目归入 `title` 为空的一节）；`components` 取「内置组件与插件」表；`installers` 是附件里的安装包（不含校验和、清单、更新清单 `.yml` 与 `.blockmap`）；`feeds` 是 Release 带了更新清单的平台（`win-x64` / `mac-arm64` / `mac-x64`，`legacy` 恒为 `[]`）。全部只取纯文本，不渲染 Markdown。GitHub 上没有这一版 `404`，版本号格式不对 `400`，读不到 `503` |
| PATCH | `/app-releases/:version` | 任意组合 `{ status?, percent?, note?, early?, hold?, earlyUsers?, holdUsers? }`：`status` 为 `draft` / `rolling` / `paused` / `full`；`percent` 0-100 整数；四份名单各自整体替换，组织须已登记，同一组织、同一用户不能同时在先发和暂缓。新加入名单的用户须在「用户」名录里或 TokensAPI 查得到：查不到 `400`（「TokensAPI 中没有用户 #…」；未配置 TokensAPI 用户搜索时只认名录里的用户），TokensAPI 暂时不可用 `503`；已在名单上的用户不再核对。改为 `full` 时比例固定为 100（同时给出别的比例 `400`）；已开始发布的版本不能改回 `draft`（`409`），暂停即可；从暂停改回发布中保留原比例 |
| DELETE | `/app-releases/:version` | 只能删草稿，其他状态 `409` |

**计数口径**（都只算最近 7 天检查过更新的安装）：「已升级」= 当前正运行这个版本的安装；「已提供」= 已升级的，加上最近一次检查得到了这个版本、但还没装上的。
已经通过别的途径（例如直接下载预发布）装上这个版本的安装也算已升级。

每次新建、修改、删除写一条操作记录：`app-release.created`、`app-release.updated`（记修改后的状态、比例、先发与暂缓组织数 `earlyCount` / `holdCount`；版本有过用户名单时另记先发与暂缓用户数 `earlyUserCount` / `holdUserCount`）、`app-release.deleted`。

发布信息（`/info`）的发布列表每个服务进程缓存 5 分钟，读取失败不缓存；版本列表与修改都不依赖它，GitHub 读不到时后台只是不显示版本信息。

用户名单存于 `app_release_rollout_users`（迁移 014，版本 + 用户号 + 先发 / 暂缓），与组织名单 `app_release_rollout_orgs`（迁移 013）分开。

与发版流程的衔接：灰度期间新版本在 GitHub 上保持**预发布**，老客户端（只认稳定版）看不到它；全量后仍按原流程转为稳定版（需要用户点头）。

### 应用更新源（0.8.0 起，官方底座）

0.8.0 起的 TokensCowork 用官方 DeepSeek Harness 桌面端自带的 electron-updater 更新，更新源为
市场自己的域名 `https://market.tokensapi.ai`（与其他市场接口同一个服务，现有反代即可，见 DEPLOY.md）。市场不放静态文件，而是按上面**同一套版本发布记录与规则**为每个调用者生成 yml。

**请求** `GET /dsh-desk/feeds/<target>/<渠道文件>`（匿名，`HEAD` 同样回答，其他方法 `405`）：

- `target`：`win-x64`、`mac-arm64`、`mac-x64`；渠道文件：Windows `stable.yml` / `develop.yml` / `nightly.yml`，macOS `stable-mac.yml` / `develop-mac.yml` / `nightly-mac.yml`。其他组合 `404`（更新器报「找不到渠道文件」）。渠道只用于找文件，**不改变回答**。
- 请求头（官方客户端只在 yml 请求上发送）：`x-client-device-id`（安装的 `.updaterId` UUID；缺时用 `x-user-staging-id`）= 分桶用的安装标识；`x-client-version` = 当前版本；可选 `Authorization: Bearer <Key>`（TokensCowork 0.8 客户端取得到 Key 时带，带了才按账号 / 组织名单）；可选 `X-Client-Locale`（否则看 `Accept-Language`）决定更新说明语言。其余 `x-client-*`、`x-dsh-config-version` 只是客户端标识，不影响回答。
- 规则与 `/v1/app/update` 完全相同（用户暂缓 → 用户先发 → 组织暂缓 → 组织先发 → 比例；全量人人给；草稿、暂停谁都不给；几个版本成立给最高的；只给严格高于当前版本的）。分桶 `SHA-256(设备 ID + ":" + 版本号)`，与 0.7.x 的安装标识分桶同一算法。没有设备 ID 的请求不分桶，只拿全量版本。手动检查与后台检查是同一个请求，回答相同。
- 只考虑 **0.8.0 及以上**、且 GitHub Release `v<版本>` 带有该平台更新清单 `TokensCowork-<版本>-<target>.yml` 的版本；0.7.x 永远不出现在这里。

**响应** `200`，`Content-Type: text/yaml; charset=utf-8`，`Cache-Control: no-store`：

```yaml
version: "0.8.1"
files:
  - url: "https://github.com/TokensAPI/TokensCowork/releases/download/v0.8.1/TokensCowork-0.8.1-win-x64.exe"
    sha512: "<base64>"
    size: 331783556
path: "https://github.com/TokensAPI/TokensCowork/releases/download/v0.8.1/TokensCowork-0.8.1-win-x64.exe"
sha512: "<base64>"
releaseDate: "2026-12-09T21:00:00.000Z"
releaseNotes: "<摘要>\n\n### ✨ 新功能\n- …"
```

- `files`、`sha512`、`size`（及 `blockMapSize`，若有）原样取自 Release 里的更新清单（electron-builder 输出，市场读一次、缓存 1 小时）；相对文件名补成同一 Release 的 GitHub 下载地址（必须是该 Release 的附件），绝对地址须为 https。**不输出 `stagingPercentage`**：灰度已在服务端按人决定，客户端若再按比例筛会二次过滤。
- `releaseNotes`：Release 正文的纯文本要点——中文为标题下第一段摘要 + 「## 本次更新」的小节与条目；英文（`en*`）为「## What's New」的小节与条目，没有英文时退回中文；最多 8000 字。
- 没有可给的版本：`version: "<x-client-version>"` 与 `files: []`（没带版本头则为 `"0.0.0"`），更新器判定为已是最新。
- Release 列表或更新清单读不到、清单格式不对（版本号不符、缺 sha512 / size、引用了 Release 里没有的文件）：`503`，更新器显示检查失败，不会误报已是最新。
- 每次带设备 ID 和版本的检查与 `/v1/app/update` 一样写入安装记录（设备 ID 作安装标识，平台 / 架构取自 `target`），后台计数包含 0.8.x 的安装。

**安装包与差分**：yml 里的地址指向 GitHub Release 附件（302 到 release-assets.githubusercontent.com，单段 `Range` 返回 `206`）。差分下载时更新器把新文件 URL 中的新版本号换成当前版本号再加 `.blockmap` 取旧 blockmap，所以**每个 0.8.x Release 都要保留安装包（macOS 为 zip）对应的 `.blockmap`**。注意 GitHub 对多段 `Range`（`bytes=a-b, c-d`）回 `501`，而官方客户端默认用多段请求，详见 T0127 回执的存放结论。

### 插件版本发布

插件新版本的灰度发布（T0118，方案见 `agent-hub/docs/plugin-rollout-plan.md`），规则与「应用版本发布」相同，同一份代码（`services/rollouts.js`）：每个版本草稿 → 发布中 → 已暂停 → 全量；按顺序判断用户暂缓 → 用户先发 → 组织暂缓 → 组织先发 → 其余按比例。

**开关**：每个插件一个「灰度发布」开关，默认关（`plugin_rollout_settings` 没有这一行）。关着时目录和包元数据与以前逐字节一致，每次请求只多一次小查询。打开时市场重新读取私有 Registry 当时的最新正式版，记为**基线**：基线及更早的版本都算全量，所以打开那一刻谁的版本都不变；此后发布的版本没有设置前都是草稿，谁都拿不到。关闭即恢复「发布即全员可得」，已有的版本设置保留（再打开时以新的基线为准）。只有从私有 Registry 安装的插件可以打开（市场要同时回答它的包元数据）。

**按调用者回答**（同一个函数，三处一致）：

- `GET /v1/plugins`（以及 `/roster.json`）里该插件的 `latestVersion`；
- `GET /registry/<插件>/<包>` 与 `GET /registry/by-package/<包>` 的 `dist-tags.latest`（含无授权、只给版本号的分支）。`versions`、`time` 和其他标签保持完整，pnpm 的锁文件与发布时间检查照常；
- 候选是基线之上、Registry 的 `latest` 及以下、「发布中」或「全量」的版本，新的在前，按上面的规则取第一个；一个都不给时回答基线。Registry 把 `latest` 挪到基线以下时照 Registry 的回答。
- 调用者由 Key → 账号 → 组织解析（与插件权限同一套，每把 Key 缓存 1 分钟；3 秒内没答复按没有账号）。比例按 `SHA-256(账号号 + ":" + 版本号)` 的固定分组，同一个人换电脑结果一致。**没带 Key 或解析不到账号的只拿全量版本**（不进名单、不进比例）。
- 共享的 30 秒版本缓存（`npm-version-service.js`）只存 Registry 自己的 `latest`，按调用者的改写在它之后，不进任何缓存；响应 `Cache-Control: no-store`、`Vary: Authorization`。
- **下载不拦**：tarball 地址只做原有的插件权限检查，不按版本拦。灰度只决定「给谁推荐哪个版本」，应用安装、更新都按这个版本精确安装。

**记录**：开关打开的插件，每次回答一个能解析到账号的调用者，记下「插件 + 账号 → 这次给的版本、首次与最近时间」（`plugin_release_offers`，不含 Key）。写入失败不影响回答；90 天没出现的由服务每小时清理。

**管理接口**（平台管理员；组织管理员 `403`）：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/plugins/:id/releases` | `{ pluginId, package, eligible, enabled, baseline, enabledAt, latest, versionsAvailable, items, offers }`。`eligible`：能否打开；`latest`：Registry 当前的最新正式版（读不到为 `null`）；`items`：开关打开时基线之上的版本，新的在前，每项 `{ version, status, percent, note, early, hold, earlyUsers, holdUsers, offered, publishedAt, createdAt, updatedAt }`（字段同应用版本；没设置过的版本是草稿，`createdAt` / `updatedAt` 为 `null`）；关着时为空。`offers` 为 `{ days: 7, total, versions: [{ version, count }] }`：最近 7 天被回答过的账号按回答的版本计数 |
| PUT | `/plugins/:id/releases` | `{ enabled }` 打开或关闭，回 `{ ok, enabled, baseline }`。与当前状态相同不做改动；不是私有 Registry 插件 `409`；读不到 Registry 最新正式版 `503` |
| GET | `/plugins/:id/releases/:version` | 列表里的一项，另附 `pluginId`、`baseline`、`offers`；开关关着 `409`，没有这个版本 `404`。版本说明用 `GET /plugins/:id/notes/:version`（中英文） |
| PATCH | `/plugins/:id/releases/:version` | 同 `PATCH /app-releases/:version` 的字段与规则。开关关着、或版本不在基线之上 `409`；Registry 上没有这个版本 `404`（版本列表每次重新读取，读不到 `503`）；第一次修改时以草稿建立 |

**计数口径**：「已提供」= 最近 7 天内最近一次被告知「最新版本是它」的账号数。应用不上报已装的插件版本，没有可靠来源，所以**不显示「已升级」**。

每次打开、关闭和修改写一条操作记录：`plugin-release.enabled`（记基线）、`plugin-release.disabled`、`plugin-release.updated`（目标 `插件号:版本`，`details` 同 `app-release.updated`）。

数据在迁移 016：`plugin_rollout_settings`（开关与基线）、`plugin_release_rollouts` / `plugin_release_rollout_orgs` / `plugin_release_rollout_users`（与应用的三张表同结构，多一列插件号）、`plugin_release_offers`。删除插件时一并删除。

### 默认模型、排序与思考强度

平台管理员在「模型 → 模型管理」编辑。管理接口 GET /api/v1/model-policy 返回 preferences 和 inheritsPreferences。PUT /api/v1/model-policy/preferences 按范围整体保存并记录审计。下例仅用于说明。

```json
{ "organizationId": null, "preferences": {
  "defaultModel": "auto",
  "models": [{ "id": "auto", "priority": 100, "defaultEffort": "high" }]
} }
```

- organizationId 为空值时写全局。组织保存后独立使用整套偏好。preferences 传 null 则重置该范围，组织重新继承全局。
- GET /v1/model-policy 在原有 schemaVersion 1 上增加合并后的 preferences。旧客户端忽略新字段。先应用 021 数据库迁移，再升级后台和客户端。
- 按接口返回的完整模型 ID 匹配。priority 是 0–9999 的整数，降序，同权重维持原顺序。defaultEffort 取 off、low、high、max 或 null，未设时沿用客户端默认。已有手动档位优先。思考规则继续负责发送参数的换算。
- 用户手动选定的可用模型优先。跟随时依次选后台默认、内置默认、首个可用对话模型。刷新失败保留原选择。

### 模型显示规则

TokensCowork 里显示哪些 TokensAPI 模型，由后台「模型 → 模型管理」统一决定（T0142；与模型插件共用的约定见 `agent-hub/docs/model-policy-contract.md`）。

**规则**：一条规则是一个 pattern 加「显示 / 隐藏」。pattern 全小写，只允许 `[a-z0-9._-]`，末尾可带一个 `*` 表示前缀，中间不能有 `*`，长度 1-128；和模型 id 去掉 `provider/` 前缀并转小写后的名字比。一个模型命中多条时越具体越优先：精确名优先于前缀，前缀越长越优先；都不命中则显示。规则分两层：组织号为空的是全局规则；某个组织的规则替换同一 pattern 的全局规则，只对该组织的 Key 生效。初始数据（迁移 `017-model-policy.sql`）是全局隐藏 `claude-*`、`gpt-*`、`codex*`。不能对话的模型（向量、语音、生图等）由插件始终隐藏，规则改不了；后台模型表按同一套判断把它们标为隐藏（`services/model-policy.js` 的 `pluginHiddenKind`，须与插件同步修改）。

**客户端接口** `GET /v1/model-policy`（不在 `/api/v1` 下，匿名可调）：

```json
{ "schemaVersion": 1, "updatedAt": "2026-12-15T08:00:00.000Z",
  "rules": [ { "pattern": "claude-*", "visible": false }, { "pattern": "claude-sonnet-5-5", "visible": true } ] }
```

- 带 `Authorization: Bearer <TokensAPI Key>` 时按 Key 所属组织合并（认组织与 `/v1/plugins` 同一套：`resolveIdentity`，每个 Key 进程内缓存 1 分钟），返回合并后的最终列表，客户端不处理组织；按 pattern 排序。
- 不带 Key、个人 Key、市场未登记或已停用的组织、TokensAPI 暂时认不出时，只返回全局规则，不报错。还没有任何组织规则时不查 TokensAPI。
- `updatedAt`：全局规则与该组织规则最近一次变更（含删除）的时间。
- 响应头 `Cache-Control: private, max-age=60`、`Vary: Authorization`，带与 `/v1/plugins` 相同的 CORS 头；数据库不可用 `503`，其他方法 `405`。

**后台接口**（平台管理员专用，每次写入都记操作记录 `model-rule.created` / `model-rule.updated` / `model-rule.deleted`，目标为 `global:<pattern>` 或 `org:<组织号>:<pattern>`，细节只有 `visible`，备注不进操作记录）：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/model-policy?organization=<组织号>` | `{ organizationId, organizationName, updatedAt, rules, overrides, models }`。`rules` 为全局规则，`overrides` 为该组织的规则（不带 `organization` 时为空），每条 `{ id, organizationId, pattern, visible, note, updatedAt, updatedBy }`（`updatedBy` 为 `root:<id>`，初始规则为 `migration`）。`models` 为 `{ available, message, items }`：`items` 是 TokensAPI `/v1/models` 的全部模型，每项 `{ id, name, visible, rule, switchable, pluginHidden }`，`visible` 是 App 里的最终状态，`pluginHidden` 非空（`embedding` / `speech` / `media` / `moderation` / `ocr` / `decision` / `codex`）表示不能对话、模型插件始终隐藏的模型（与插件的 `excludedModelKind` 一致，不含 gpt 规则和 codex 前缀规则；插件先于市场规则应用，规则改不了），这时 `visible: false`、`rule: null`、`switchable: false`；其余模型 `visible` 是合并规则的结果，`rule` 是决定它的规则 `{ id, pattern, organizationId }`（没有命中为 `null`），`switchable` 表示名字能写成精确规则。模型列表用下面的 Key 向 `MARKET_ORGANIZATIONS_BASE_URL` 的 `/v1/models` 取，按 Key 在进程内缓存 1 分钟（换 Key 立即生效）；没有 Key 或取不到时 `available: false`、`message` 说明原因，只给规则。`key` 为 `{ source, hint, updatedAt, updatedBy, encryptionReady }`：`source` 为 `env`（服务器 `.env` 的 `MARKET_MODELS_API_KEY`，优先，后台只读）、`console`（后台保存的）或 `null`（未设置），`hint` 形如 `sk-…abcd`；Key 本身从不返回。组织未登记 `404` |
| POST | `/model-policy/rules` | `{ pattern, visible, organizationId?, note? }` → `{ ok, rule }`。pattern 先去空格、转小写再校验，不合规 `400`；`organizationId` 省略或 `null` 为全局；同一范围内 pattern 重复 `409`；备注最多 200 字 |
| PATCH | `/model-policy/rules/:ruleId` | `{ visible?, note? }` → `{ ok, rule }`，至少给一个；pattern 和范围不能改（删掉重建） |
| DELETE | `/model-policy/rules/:ruleId` | `{ ok }` |
| PUT | `/model-policy/key` | `{ key }` → `{ ok, key }`（`key` 同上，为状态而非 Key）。设置读取模型列表用的 TokensAPI Key：格式须为 `sk-` 开头、无空格（`400`）；先用它调 TokensAPI `/v1/models`，被拒（401/403）`400`、连不上或超时 `502`，都不保存；成功后用 `MARKET_KEY_ENCRYPTION_SECRET` 加密存入（迁移 `018-model-policy-key.sql`，单行，另存指纹、`sk-…` 末四位提示、更新时间与更新人）。服务器已配置 `MARKET_MODELS_API_KEY` 时 `409`；未配置加密密钥 `503`。操作记录 `model-key.updated`，目标 `models`，不含 Key 与提示 |
| DELETE | `/model-policy/key` | `{ ok, key }`：清除后台保存的 Key（服务器 `.env` 的不受影响），操作记录 `model-key.cleared`；没有保存时 `404` |

后台页面上的「一键切换」就是在当前查看的范围（全局或所选组织）写一条该模型的精确规则：已有同名精确规则则 PATCH，没有则 POST。

### 模型思考规则

应用里所有模型统一显示 Off / Low / High / Max 四档思考强度，每一档实际发什么，由同一页「思考规则」表决定（2026-12-22，约定见 `agent-hub/docs/model-policy-contract.md`「思考规则」及「思考规则修订」，取值按 [DeepSeek 文档](https://api-docs.deepseek.com/zh-cn/guides/thinking_mode/) 的 OpenAI 格式）。pattern 的写法、匹配（精确名优先，其次前缀越长越优先）、全局与组织两级、组织规则替换同名全局规则，都与显示规则相同；两种规则各管各的，互不影响。每条规则有 `efforts`，必须恰好是 `off`、`low`、`high`、`max` 四个键，`off` 为 `disabled`（发 `thinking: {type: "disabled"}`，关闭思考）、`low` / `high` / `max` 之一，`low`、`high`、`max` 三档为 `low` / `high` / `max`（发 `reasoning_effort`，只在思考开着时有意义）之一；`disabled` 只用于 off 档，用在其他档按非法值拒收（`400`）；每档也可为 `null`（这一档不发参数）。没有命中的模型按插件内置默认发：Off 发 thinking disabled，Low / High / Max 发 reasoning_effort low / high / max。初始数据（迁移 `019-model-reasoning-rules.sql`，表 `model_reasoning_rules`）是一条全局规则 `glm-5.3*`：Off 发 `low`，其余原样；迁移 `020-model-reasoning-values.sql` 把数据库的取值限制收窄到上面的值（重建表，规则原样保留，不合法的值转为 NULL）。

**客户端接口**：同一个 `GET /v1/model-policy`，返回多一个字段 `reasoningRules: [{ pattern, efforts }]`（合并方式、排序、缓存头与 `rules` 相同，`schemaVersion` 仍为 1，旧插件忽略它）；`updatedAt` 也算思考规则的变更。只要有组织带了任意一种自己的规则，就按 Key 查组织。

**后台接口**（平台管理员专用；`GET /model-policy` 另返回 `reasoningRules`（全局）与 `reasoningOverrides`（该组织的，不带 `organization` 时为空），每条 `{ id, organizationId, pattern, efforts, note, updatedAt, updatedBy }`）。每次写入记操作记录 `reasoning-rule.created` / `reasoning-rule.updated` / `reasoning-rule.deleted`，目标同显示规则（`global:<pattern>` 或 `org:<组织号>:<pattern>`），细节只有保存后（删除时为删除前）的 `efforts`，备注不进操作记录：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/model-policy/reasoning-rules` | `{ pattern, efforts, organizationId?, note? }` → `{ ok, rule }`。pattern 同显示规则先去空格、转小写再校验；`efforts` 不是恰好四档或有不允许的值 `400`；同一范围内 pattern 重复 `409`；组织未登记 `404`；备注最多 200 字 |
| PATCH | `/model-policy/reasoning-rules/:ruleId` | `{ efforts?, note? }` → `{ ok, rule }`，至少给一个；`efforts` 给全四档；pattern 和范围不能改（删掉重建） |
| DELETE | `/model-policy/reasoning-rules/:ruleId` | `{ ok }` |

### 灰度汇总与按人看（只读）

后台「插件 → 版本发布」与「组织 / 用户详情」读的三个只读接口，平台管理员专用。不改任何规则与现有接口：名单取自上面的表，「现在能拿到的版本」由应用检查更新、插件目录与 Registry 回答时用的同一套规则（`services/rollouts.js` 的 `pickVersion`，经 `app-releases.js` / `plugin-releases.js`）算出，不另写判断。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/plugin-releases` | `{ days: 7, items }`：每个打开了灰度发布的插件 `{ pluginId, displayName, package, baseline, enabledAt, offered, versions }`，`versions` 为基线之上有设置的版本，新的在前，每项 `{ version, status, percent, note, early: { organizations, users }, hold: { organizations, users }, offered, updatedAt }`（名单只给人数）。只读市场自己的表，不访问 Registry；发布了但从没设置过的版本是草稿，只在 `GET /plugins/:id/releases` 里列出 |
| GET | `/organizations/:orgId/rollouts` | `{ subject, notice, app, plugins }`：这个组织在应用与各插件名单里的位置，以及本组织一位没被单独点名的成员现在能拿到的版本。`app` 为 `{ lists, version }`，`plugins` 每项 `{ pluginId, displayName, baseline, latest, lists, version }`；`lists` 每项 `{ version, status, percent, kind: early|hold, via: user|organization }`；`version` 为 `{ certain, possible }`：`certain` 不看分桶也一定能拿到（先发名单、全量），`possible` 最多可能拿到（按比例的版本算作能拿到）——应用按每台安装分桶、组织没有账号，所以给范围。读不到 Registry 最新版的插件 `latest` 与版本为 `null`。组织未登记 `404` |
| GET | `/users/:userId/rollouts` | 同上，对象是用户：先看用户本人的名单，再看 TokensAPI 说的所属组织的名单（对用户的设置先于组织）。插件按账号精确分桶，`certain` 与 `possible` 相同；应用仍是范围。名录与 TokensAPI 都没有这个用户 `404`；TokensAPI 暂时查不了时只按用户自己的名单计算，`notice` 说明（名录里也没有则 `503`） |

### 操作记录

`GET /audit` → 最近 100 条，新的在前：`{ items: [{ id, action, target, actor: { kind, id, organizationId }, details, createdAt }] }`。
`actor.kind` 为 `root`（后台口令；`id` 为 `token` 或 `session` 区分 Bearer 与后台登录）或 `tenant`（组织管理员，`id` 为 TokensAPI 用户号）。

每一次写入都与它的审计记录在同一个事务里：审计写不进去，改动本身也回滚（`503`）。审计里只有指纹、组织号和用户号，任何情况下不含 Key 明文或口令；表里只保留最近 5000 条。

## 错误

| 状态 | 含义 |
| --- | --- |
| `400` | 请求体或字段无效（包括不是 JSON 对象的请求体） |
| `401` | 未登录或口令无效 |
| `403` | 组织管理员越权，或 Cookie 写请求不同源 |
| `404` | 插件、组织、Key、用户、会话或路径不存在 |
| `405` | 该路径不支持此方法 |
| `409` | 修订号冲突、状态机顺序不对、重复登记、或缺少明确确认 |
| `429` | 失败限流，见 `Retry-After` |
| `502` | npm 资料读取失败 |
| `503` | 数据库、会话日志存储或上游组织服务未配置/不可用 |

响应体统一为 `{ "error": "中文说明" }`。错误消息面向运维排障，不要用它做程序分支——请用状态码。

**幂等性**：带 `revision` 的写靠它保证不会重复生效——同一个 `revision` 只会成功一次，重试会拿到 `409` 而不是二次写入。
`POST /plugins` 与 `POST /keys` 不幂等：重复创建返回 `409`。

## 改了接口之后

`openapi.json` 是这套路由的第二份描述，所以它不靠自觉维护——`npm run verify` 会从三个方向逼它跟上，
不一致就是红的（`tests/openapi-conformance.test.mjs`）：

| 你改了什么 | 哪个测试会红 |
| --- | --- |
| 加了一条路由 / 加了一个资源名 | 「every resource the router matches on is documented」 |
| 删了或改名了一条路由 | 「every operation in the OpenAPI document reaches a real route」 |
| 改了响应字段：新增、改名、换类型、动了 required | 「what the routes actually answer matches the schema documented for it」 |

第三个测试拿真实响应去比对文档里为**那一条路径、那个方法、那个状态码**声明的 schema，并且**多一个字段也算不一致**。
它只覆盖测试夹具能造出来的响应；要覆盖新端点，在 `probes` 表里加一行即可，schema 是从文档里查出来的，不用重写。

更新渲染器：重新下载 `swagger-ui-dist` 的 `swagger-ui.css` 与 `swagger-ui-bundle.js` 覆盖 `admin/assets/vendor/`，
去掉 CSS 末尾的 `sourceMappingURL` 注释（对应的 `.map` 我们不发），改一下 `api-docs.html` 里的版本号注释。
`ops/market-check.mjs` 不扫 `vendor/`，那是第三方压缩产物。

## 与 TokensAPI 的分工

| 事项 | 归属 |
| --- | --- |
| 用户、登录、组织成员关系 | TokensAPI |
| 组织号与组织名 | TokensAPI（市场按需同步一份只读副本） |
| 谁是某组织的管理员 | TokensAPI 的组织角色（`my_role >= 10`）；市场不维护指派表 |
| 插件资料、上下架状态 | 市场 |
| 用户号、用户名、Key 属于哪个用户 | TokensAPI（市场只存被授权过的用户号和显示名） |
| 插件的访问范围与授权（组织 / Key / 用户） | 市场（TokensAPI 可经本 API 代管） |
| 组织内部对成员的可见性 | 市场的组织开关（组织管理员自行配置） |
