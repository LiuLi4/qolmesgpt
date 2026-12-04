export const taskFilters = {
  pending: { label: "待调查", statuses: ["INVESTIGATION_PENDING"] },
  open: { label: "进行中", statuses: ["INVESTIGATING", "REPAIRING"] },
  approval: { label: "待审批", statuses: ["AWAITING_APPROVAL"] },
  completed: { label: "已完成", statuses: ["VERIFIED", "CLOSED"] },
} as const;

export type TaskFilter = keyof typeof taskFilters;

export function isTaskFilter(value: string | null): value is TaskFilter {
  return value !== null && Object.hasOwn(taskFilters, value);
}
