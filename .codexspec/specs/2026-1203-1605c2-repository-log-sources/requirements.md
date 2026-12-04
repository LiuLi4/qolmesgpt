# 逐仓配置线上日志与故障调查

2026-12-03 确认记录：用户选择方案 A，并授权后续采用推荐方案完成开发。

| ID | 状态 | 需求 |
|---|---|---|
| NEED-001 | confirmed | 日志数据源列出 Workspace 全部已保存仓库，包括无绑定仓库。 |
| NEED-002 | confirmed | 连接一次 SLS Project，逐仓搜索目录并绑定一个或多个可读 Logstore。 |
| NEED-003 | confirmed | 错误保留触发源和报错仓库，先查该仓已选分支并记录 SHA。 |
| NEED-004 | confirmed | 依据请求与调用线索查其他仓库、仓内文档和日志，区分报错仓、根因与证据不足。 |
| CON-001 | confirmed | Workspace 权限、加密凭据、只读取证、暂停与审批边界不变。 |
| DEC-001 | confirmed | 一个 Workspace 内每条日志流只归属一个仓库；旧源显式认领，保留 ID、历史与消费进度。 |
| OUT-001 | confirmed | 首版不接外部 Wiki，不自动还原事故时部署版本。 |
