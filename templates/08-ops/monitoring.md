# 可观测性（G10 判定四件事 + 日志字段）

health_url: <待填 http://127.0.0.1:3000/healthz>
metrics_url: <待填 http://127.0.0.1:3000/metrics>
log_fields: ts,level,req_id,route,status,dur_ms,trace_id
alert: <待填 触发条件与通知去向，例：连续 5 分钟 5xx 比例 > 1% 告警到邮箱>
alert: <待填 第二条，例：磁盘 > 85% 告警>
slo: <待填 例：可用性 99.5%/月，P95 < 300ms>

日志字段至少 4 个且必须包含能追到需求的维度（req_id / route）：出了故障要能回答"哪个需求坏了"。
