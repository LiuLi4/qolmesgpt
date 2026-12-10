# GitLab OAuth 配置

OAuth 连接前，需要在目标 GitLab 实例注册 QolmesGPT 应用。Application ID
由 GitLab 生成，不能使用自定义占位值（如 `local-web-client`）。PAT 连接不需要
OAuth 应用配置。

## 注册 GitLab 应用

1. 登录目标 GitLab，例如 `http://git.quantgroup.cn`。
2. 打开头像 → 用户设置 → 应用（Applications）。不同 GitLab 版本中页面名称
   可能是 Preferences 或 Edit profile → Applications。
3. 创建应用，名称为 `QolmesGPT Local`。
4. Redirect URI 填写 `http://127.0.0.1:5050/api/gitlab/oauth/callback`。
   如果改变服务地址或端口，也要同步设置服务端的 `GITLAB_OAUTH_REDIRECT_URI`。
5. 勾选 `api` 和 `read_user` scope。保持 Confidential（机密应用）选项时，
   需要将生成的 Secret 配置到服务端；选择非机密应用时，当前代码支持 PKCE，
   不需要 Client Secret。
6. 保存 GitLab 生成的 Application ID；机密应用还需要保存 Secret。

创建应用会为 QolmesGPT 建立 OAuth 客户端。用户仍需在授权页面同意授权；
仓库权限受该 GitLab 用户本身的权限限制。

## 本地服务配置

把配置保存在本机仓库外的私有文件中（例如 `~/.qolmesgpt/gitlab-oauth.env`），
限制文件权限为 `600`。不要把 Secret 发到聊天中或提交进仓库。

```bash
GITLAB_OAUTH_CLIENT_ID=GitLab生成的ApplicationID
GITLAB_OAUTH_CLIENT_SECRET=GitLab生成的Secret
GITLAB_OAUTH_REDIRECT_URI=http://127.0.0.1:5050/api/gitlab/oauth/callback
```

非机密应用省略 `GITLAB_OAUTH_CLIENT_SECRET`。文件使用 Node 的 env 文件格式，
无需 `export`。在项目 worktree 中构建后，用该文件重启 Web 服务：

```bash
pnpm build
export DATABASE_URL='postgresql://qolmesgpt:qolmesgpt-dev-only@127.0.0.1:5433/qolmesgpt'
pnpm --filter @qolmesgpt/web exec node --env-file="$HOME/.qolmesgpt/gitlab-oauth.env" dist/index.js
```

本地开发继续复用 `~/.qolmesgpt/credential-key-v1`。生产环境需配置
`QOLMESGPT_CREDENTIAL_KEY_BASE64`。修改环境文件后需要重启进程。

重新打开 `http://127.0.0.1:5050/#projects`，选择目标实例并点击“使用 OAuth 连接”。
OAuth 成功回调后，页面会加载已连接用户的 Group 和项目。

## 报错排查

- `GITLAB_OAUTH_NOT_CONFIGURED`：服务端未设置 Application ID，请完成以上配置。
- `unknown client`：Application ID 不属于当前 GitLab 实例，或该应用已被删除。
- 回调地址错误：GitLab 应用中的 Redirect URI 必须与服务端设置完全一致；
  `localhost` 与 `127.0.0.1` 也视为不同地址。
- Token exchange failed：检查机密应用的 Secret，以及 GitLab 的 PKCE 支持。

HTTP GitLab 实例会明文传输授权码、Token 和代码，应在已确认的可信网络中使用。

## Group Workspace

在 Web UI 选择 GitLab Group 后，QolmesGPT 会通过 Group Projects API 分页同步该 Group 及子 Group 中当前账号可访问的仓库，并把共享 SLS 数据源绑定到 Group Workspace。每个仓库仍保留独立 checkout、状态和锁，供只读调查及审批后的逐仓修复使用。

调查结果必须列出受影响仓库 ID；无法定位仓库时任务可以继续保留证据，但审批按钮保持禁用。审批后只对调查列出的仓库执行代码修改、项目测试和 MR 创建。


工作区顶部的「自动读取日志」开关控制实时日志消费。暂停后保留消费位置，已入队和正在执行的调查继续处理，也可以手动重新调查。

## 调查数据保留期

日志 Worker 启动时和运行期间每小时检查一次本地数据库，即使 Workspace 暂停自动读取日志也会执行。默认保留 30 天，可在日志 Worker 的环境中设置 `QOLMESGPT_RETENTION_DAYS` 为正整数，重启后生效。

任务从最后一次更新起计时。新增关联错误或生成新结论会刷新保留期。到期后删除任务、结论和本地关联的审批、修复及队列记录。错误日志至少从入库起保留相同天数，并在引用它的任务保留期间作为调查证据保存。清理按批次执行。原始日志遵循阿里云 SLS 的保留期。

### 账单调查的后续状态与原件核对

调查 Worker 按日志源、报错仓、服务、环境、租户、商户和账单日追踪。每次最多核对 6 组，从各组最近一次已存失败顺序查询后续 7 天内的 SLS 日志（截至调查时刻，每组最多 3 页，每页 100 行）。报告记录查询截止时间、首个可确认的成功或显式最终失败，以及未见最终状态时最后一条有据可查的记录。

使用账单业务库的只读账号时，在调查 Worker 环境设置以下四项，然后重启 Worker：

| 变量 | 取值 |
| --- | --- |
| `QOLMES_BILL_AUDIT_URL` | 对应业务库的 PostgreSQL 只读连接串，由部署环境注入 |
| `QOLMES_BILL_AUDIT_WORKSPACE` | 授权 Workspace UUID |
| `QOLMES_BILL_AUDIT_PROJECT` | 报错仓库的 QolmesGPT 项目 UUID |
| `QOLMES_BILL_EXECUTION_ENV` | 业务库中的执行环境，如 `prod` |

查询按运行编号、租户、商户、账单日和环境限定，只需读取 `right_bill_sync_run`、`right_bill_sync_attempt`、`right_bill_delivery_check`、`right_bill_batch` 和 `right_bill_original_object` 用于关联的字段与统计。对原件表使用定位字段、摘要、大小和原件内容列，在数据库内校验至多 8 MiB 的原件摘要。原件字节不会发给模型。调查比较当次批次的声明与解析行数、预期与观测笔数，并核对归档摘要、原件字节摘要与批次摘要。逐笔重解析或外部对象存储原件仍需独立证据。未配置、无记录或读取失败会分别进入报告。

Workspace 调查会将报错仓库的已验证日志和代码线索交给 Agent。Agent 每轮选择一次只读查询，查看结果后可继续追查新出现的订单号、退款号、运行号或其他关联字段，最多选择三次。普通日志查询限定在证据所在日志源、同一仓库及业务范围，时间为证据前后各 7 分钟，每次最多返回 30 条候选日志。调查详情的取证记录保存查询条件、结果计数、选择方式和停止原因。

`alipay_bill_lookup` 是调查 Worker 的支付宝账单查询工具，读取上文的 SLS 和业务库证据。已识别的账单调查会运行该工具一次；若 Agent 提前结束或模型暂时不可用，Worker 按默认流程补查并记录来源。该工具查询账单交付和校验情况。向支付宝开放平台查询单笔交易还需对接商户授权的交易查询接口。

### 多轮取证

在调查 Worker 设置 `QOLMESGPT_EVIDENCE_LOOP=1` 后重启，启用 Holmes `/api/chat` 的流式前端工具。模型查看每次查询结果，选择继续补查或提交按错误码、仓库和代码条件的覆盖清单。取证最多 8 轮或 75 秒，连续 2 轮没有获得新证据时提前停止。SLS 初始采集与后续取证合计最多 60 次查询。调查记录保存停止原因和证据缺口，结构化报告使用已收集的证据。

没有 trace ID 时，Worker 从结构化日志和已读取代码中的 HTTP、gRPC、消息配置发现候选仓及该 Workspace 中已启用的映射日志源。跨仓检索限定在 24 小时内，校验仓库归属、环境和至少两个相同的业务维度。报告将这些记录标记为业务关联。代码查询返回已记录提交中的位置与脱敏条件。Go 依赖具有明确的伪版本时优先读取其提交，回退使用所选分支时记录声明版本和实际 SHA。

`apps/workers/test/investigation-replay.test.ts` 可在 CI 中回放由已存调查 `4e126853` 投影的脱敏快照。设置 `QOLMESGPT_REPLAY_HOLMES_URL` 可对同一快照运行真实模型评测，并记录单次报告和多轮取证的证据引用数与摘要长度。两种跑法均使用固定快照，不查询生产 SLS 或账单库。
