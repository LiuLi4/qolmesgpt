# 实施与验收任务

| 状态 | 任务 | 路径和依赖 | Test Scenarios |
|---|---|---|---|
| [x] | T1 控制面与数据库（P1） | apps/control-plane/prisma、integrations/sls、Web API | S1 目录分页、可读验证、两仓多源；S2 越权、冲突与重试；S3 旧源认领保留 ID 和消费进度 |
| [x] | T2 逐仓配置（P2） | apps/web/src、test；使用 T1 接口 | S4 无源仓库、连接复用、多选和重载；S5 旧源与错误反馈 |
| [x] | T3 调查展示（P3） | detection、investigation、workers、任务详情；使用 T1 归属 | S6 两仓相似错误；S7 跨仓代码、文档、日志关联；S8 无证据与旧任务、SHA |
| [x] | T4 交付（P4） | T1–T3 | S9 隔离 PostgreSQL、pnpm、浏览器、服务健康状态 |
