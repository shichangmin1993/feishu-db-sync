# 飞书多维表格数据库定时同步插件

这是一个“飞书 Base 扩展插件 + 本机同步服务”。插件自动读取当前多维表格和数据表，全部连接参数直接在插件界面填写，不需要编辑 `.env`，也不需要填写 Base Token 或 Table ID。

## 工作方式

1. 本机服务监听 `127.0.0.1:3100` 并托管插件页面。
2. 把插件 URL 添加为飞书多维表格的扩展脚本。
3. 插件自动获取当前 `baseId`、`tableId`、表名和字段列表。
4. 在插件中填写飞书应用凭证、PostgreSQL 连接、SQL、字段映射和 Cron。
5. 配置按当前多维表格的 Base ID 分别保存，由后端使用 AES-256-GCM 加密到 `.state/settings/`。
6. 定时同步由后端执行，即使关闭插件页面也会继续运行。

## 启动

要求 Node.js 20 或更高版本。

```powershell
cd C:\Users\GEXPQA\Documents\Codex\2026-11-21\neng\outputs\feishu-db-sync
npm install
powershell -ExecutionPolicy Bypass -File .\scripts\start-service.ps1
```

启动脚本可以重复执行。它只在服务未运行时新建进程，同时会构建最新版插件。

状态与日志：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\status-service.ps1
Get-Content .\.state\service.stdout.log -Tail 50
Get-Content .\.state\service.stderr.log -Tail 50
```

停止：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\stop-service.ps1
```

## 加入飞书多维表格

1. 确认本机服务正在运行。
2. 打开目标多维表格。
3. 点击“扩展脚本” → “新增脚本”。
4. 粘贴插件地址：

   `http://127.0.0.1:3100/plugin/`

5. 点击确认。插件加载后会自动显示当前多维表格、数据表和字段数量。

如果飞书客户端禁止加载 HTTP 或本机地址，需要通过 HTTPS 反向代理或公网隧道发布同一个地址。生产环境必须在反向代理层增加登录认证，不能裸露同步 API。

## 临时公网 HTTPS 发布

本机已安装 `cloudflared` 时，可以使用 Cloudflare Quick Tunnel：

```powershell
cloudflared tunnel --url http://127.0.0.1:3100 --no-autoupdate
```

命令会生成一个 `https://*.trycloudflare.com` 地址。读取本机插件访问密钥：

```powershell
Get-Content .\.state\plugin-access.key
```

飞书扩展脚本使用：

```text
https://生成的域名.trycloudflare.com/plugin/?key=本机插件访问密钥
```

所有 `/api/*` 业务接口都要求 `x-plugin-key`。不携带密钥时返回 HTTP 401。插件访问密钥保存在 `.state/plugin-access.key`，不要发送给无关人员。

Quick Tunnel 适合开发联调，但没有固定域名和可用性保证，电脑休眠或进程退出后地址会失效。正式使用应配置 Cloudflare Named Tunnel、自有 HTTPS 域名和访问策略。

停止临时隧道：

```powershell
$tunnelPid = [int](Get-Content .\.state\tunnel.pid)
Stop-Process -Id $tunnelPid
```

### 加载诊断

后端日志会记录插件资源请求和客户端启动诊断：

```powershell
Get-Content .\.state\service.stdout.log -Tail 100
```

- 没有 `Plugin resource requested`：飞书没有成功请求插件地址，优先检查 URL 是否被 HTTPS、混合内容或企业网络策略拦截。
- `topLevel: true`：插件被当作普通网页打开，不在多维表格 iframe 内。
- 有 `plugin-boot` 但没有上下文注册：页面已加载，但 Base SDK 与飞书宿主的 `postMessage` 握手失败。
- 已出现 `Bitable context registered by plugin`：当前 Base/Table 已成功传给后端。

## 插件界面配置

### 飞书应用

- `App ID`、`App Secret`：企业自建应用凭证。
- 应用需要开通多维表格读写权限，例如 `bitable:app`。
- 应用必须被添加为目标多维表格的可编辑协作者。
- App Secret 保存后不会回显，再次保存时留空表示保持原值。

### PostgreSQL

- `主机`：本机数据库通常填写 `127.0.0.1`。
- `端口`：本机 PostgreSQL 18 当前使用 `5432`。
- `数据库`、`用户名`、`密码`：用于只读查询的业务库连接。
- 密码保存后不会回显，再次保存时留空表示保持原值。

建议创建专用的只读数据库账号，不直接使用超级管理员。

### SQL

填写一条只读查询，例如：

```sql
SELECT id, order_no, customer_name, amount, is_paid, created_at, updated_at
FROM orders
ORDER BY id
```

支持命名参数：

```sql
SELECT id, name, updated_at
FROM projects
WHERE updated_at >= :since
```

插件默认传入空参数对象。需要参数化查询时，可通过后端扩展或 CLI 增加参数。

### 字段映射

JSON 的键是多维表格字段名称，`source` 是对应的 PostgreSQL 查询列：

```json
{
  "同步键": {
    "source": "id",
    "type": "text"
  },
  "订单号": {
    "source": "order_no",
    "type": "text"
  },
  "金额": {
    "source": "amount",
    "type": "number"
  },
  "已支付": {
    "source": "is_paid",
    "type": "boolean"
  },
  "更新时间": {
    "source": "updated_at",
    "type": "datetime"
  }
}
```

支持的类型：

| `type` | 转换规则 |
| --- | --- |
| `text` | 字符串；日期转为 ISO 8601 |
| `number`, `currency`, `progress` | 有限数值 |
| `boolean` | `true/false`、`1/0`、`是/否`、`已支付/未支付` |
| `datetime`, `date`, `timestamp` | 日期字符串或时间戳，写入毫秒时间戳 |
| `url`, `hyperlink` | 绝对 URL，写入 `{link, text}` |
| `multi_select`, `multiselect` | 数组或逗号分隔字符串 |
| `select`, `single_select` | 字符串 |
| `phone`, `email` | 字符串 |

同步键字段本身也必须出现在映射中，且转换后不能为空。

### 调度

- `Cron`：标准五段 Cron 表达式，默认 `*/10 * * * *`。
- `时区`：默认 `Asia/Shanghai`。
- `同步模式`：
  - `upsert`：只新增和更新，不删除。
  - `mirror`：额外删除本次查询结果中不存在的远端记录。
- `启动时执行`：服务启动后是否立即同步。

镜像模式只适合 SQL 每次返回完整数据集的情况。若 SQL 使用增量条件，不能开启镜像删除。

## 日常使用

配置保存后，可以：

- 点击“检查字段”确认飞书字段名称可访问。
- 点击“试运行”查看新增、更新、不变、删除数量，不写入飞书。
- 点击“立即同步”执行真实同步。
- 在“运行状态”查看定时任务的最近结果。

同步任务由后台执行，即使页面等待较久也不会因为浏览器 30 秒超时而取消。插件会轮询运行状态，并在完成后显示结果。按月分表且历史数据较多时，完整检查通常需要 1–3 分钟。

数据库结果为空且远端仍有记录时，镜像模式默认拒绝清空整张表。

## 按月分表

当月度明细可能超过飞书表格行数限制时，可以在插件“按月分表”中启用：

```text
启用按月分表：是
日期来源列：biz_date
目标表名前缀：明细_
自动创建缺失表：按需要开启
```

同步器会按 `biz_date` 把查询结果分组，并查找：

```text
明细_YYYY-MM
```

例如：

```text
明细_2026-10
明细_2026-11
```

开启“自动创建缺失表”后，真实同步会按当前模板表中已映射的字段创建空的月份表。试运行只显示 `wouldCreateTable: true` 和计划行数，不会实际创建。

未开启自动创建时，缺失任何月份表都会中止并列出表名。每个月份表独立使用 `sync_key` 匹配记录；更新和删除不会影响其他月份表。

## 加密与备份

配置文件保存在 `.state/`：

- `settings/`：每个多维表格独立的加密连接、SQL、映射和调度配置；文件名使用 Base ID 的哈希，不直接暴露 Base ID。
- `settings.enc`：升级前或尚未绑定多维表格时使用的兼容配置文件；首次绑定后会自动迁移一份到当前多维表格。
- `settings.key`：本机加密密钥。
- `table-context.json`：当前 Base/Table 名称和标识。
- `service.*.log`：运行日志。

`settings.key` 和 `settings/` 必须一起备份。丢失密钥后无法恢复原配置，只能在插件中重新填写。不要提交或发送这些文件。

## 命令行

插件完成配置后，也可以在本机执行：

```powershell
npm run validate
npm run dry-run
npm run sync
```

命令读取同一份加密配置，不需要环境变量。

## Docker

```powershell
Copy-Item docker-compose.example.yml docker-compose.yml
docker compose up -d --build
```

`.state` 会挂载到宿主机，用于持久化加密配置和当前表格上下文。

## 测试

```powershell
npm test
npm --prefix plugin run build
```

测试覆盖字段转换、同步差异、重复键保护、表格上下文、配置加密和敏感字段脱敏。

## 常见问题

`No plugin settings have been saved`

服务已经运行，但插件中还没有保存完整配置。打开插件填写配置并点击“保存并测试”。

`No Bitable context has been registered`

插件尚未识别当前数据表。在多维表格内重新打开插件或点击“重新识别”。

`password authentication failed`

PostgreSQL 用户名或密码错误。插件不会回显旧密码，需要输入新密码后重新保存。

`Feishu HTTP 403: {"code":91403,"msg":"Forbidden"}`

这表示飞书应用已经能读取目标多维表格，但当前身份没有执行对应写操作的角色权限。`91403` 不是数据库、字段映射或公网隧道错误。

如果“检查字段”和“试运行”正常，而“立即同步”在这个错误上失败，说明失败发生在建表或写记录阶段。需要在飞书开放平台完成两项配置：

1. 在“权限管理”中开通“查看、评论、编辑和管理多维表格”（`bitable:app`），然后创建并发布新的应用版本；企业自建应用可能还需要管理员审批。
2. 把该应用以“可编辑”角色加入目标多维表格的协作者，不能只使用只读分享链接。

修改权限后重新发布应用版本，再在插件中点击“立即同步”。应用未获得记录写权限时，后台定时同步也无法写入飞书；“插件侧自动创建月份表”不会绕过这一限制，因为后续记录仍由同一个应用写入。

`Bitable is missing mapped fields`

字段映射中的名称与多维表格字段名称不完全一致。空格、全角字符和大小写都会影响匹配。

`Bitable contains duplicate values in key field`

多维表格中同一个同步键出现多次。服务会中止，避免随机覆盖，请先清理重复记录。
