/**
 * 有界并发映射：结果顺序与输入一致；全部任务结束后再抛出错误，
 * 避免并发任务在事务补偿开始时仍在写入磁盘。
 */
export async function mapWithConcurrency<T, U>(
  items: readonly T[],
  limit: number,
  mapper: (item: T, index: number) => Promise<U>,
): Promise<U[]> {
  if (items.length === 0) return [];
  const results = new Array<U>(items.length);
  const failures: { readonly index: number; readonly error: unknown }[] = [];
  let nextIndex = 0;
  const workerCount = Math.max(1, Math.min(Math.floor(limit), items.length));
  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      try {
        results[index] = await mapper(items[index] as T, index);
      } catch (error) {
        failures.push({ error, index });
      }
    }
  });
  await Promise.all(workers);
  failures.sort((left, right) => left.index - right.index);
  if (failures.length > 0) throw failures[0]?.error;
  return results;
}
