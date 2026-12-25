/** 深比较两个 JSON 值是否一致（不分配 JSON 字符串）。 */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (typeof a === "object" && typeof b === "object") {
    const objA = a as Record<string, unknown>;
    const objB = b as Record<string, unknown>;
    const keysA = Object.keys(objA);
    const keysB = Object.keys(objB);
    if (keysA.length !== keysB.length) return false;
    for (const key of keysA) {
      if (!Object.prototype.hasOwnProperty.call(objB, key)) return false;
      if (!deepEqual(objA[key], objB[key])) return false;
    }
    return true;
  }
  return false;
}

/**
 * 稳定快照引用：值没变的顶层字段复用旧对象/数组引用；
 * 整份内容一致时直接返回 prev，让 React 跳过重渲染。
 */
export function stabilizeSnapshot<T extends object>(
  prev: T | null | undefined,
  next: T,
): T {
  if (!prev) return next;
  const prevRecord = prev as Record<string, unknown>;
  const nextRecord = next as Record<string, unknown>;
  const prevKeys = Object.keys(prevRecord);
  const nextKeys = Object.keys(nextRecord);
  let sameAll = prevKeys.length === nextKeys.length;
  const out: Record<string, unknown> = {};
  for (const key of nextKeys) {
    if (Object.prototype.hasOwnProperty.call(prevRecord, key) && deepEqual(prevRecord[key], nextRecord[key])) {
      out[key] = prevRecord[key];
    } else {
      sameAll = false;
      out[key] = nextRecord[key];
    }
  }
  if (prevKeys.some((key) => !Object.prototype.hasOwnProperty.call(nextRecord, key))) {
    sameAll = false;
  }
  return (sameAll ? prev : out) as T;
}
