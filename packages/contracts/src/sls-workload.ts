// Decoder-owned keys keep the two Protobuf namespaces distinguishable after flattening.
export const workloadPrefix = "__qolmes_workload.";
export const workloadConflict = workloadPrefix + "conflict";
const aliases = new Map<string, string>();
for (const [field, otel] of [
  ["pod_name", "k8s.pod.name"], ["container_name", "k8s.container.name"],
  ["image_name", "container.image.name"], ["namespace", "k8s.namespace.name"],
] as const) {
  for (const alias of [field, `_${field}_`, `__tag__:_${field}_`, otel]) aliases.set(alias, field);
}

export function captureWorkloadField(record: Record<string, string | number>, source: "Contents" | "LogTags", key: string, value: string) {
  const field = aliases.get(key);
  if (!field || !value) return;
  const own = workloadPrefix + source + "." + field;
  const other = workloadPrefix + (source === "Contents" ? "LogTags" : "Contents") + "." + field;
  if (value.length > 255 || (own in record && record[own] !== value) || (other in record && record[other] !== value))
    record[workloadConflict] = 1;
  if (!(own in record)) record[own] = value.slice(0, 255);
  else if (record[own] !== value) record[own + ".alternate"] = value.slice(0, 255);
}
