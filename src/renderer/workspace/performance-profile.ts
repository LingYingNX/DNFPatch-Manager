export function shouldReduceEffects(
  hardwareConcurrency: number | undefined,
  deviceMemory: number | undefined,
): boolean {
  return (
    (hardwareConcurrency !== undefined && hardwareConcurrency <= 4) ||
    (deviceMemory !== undefined && deviceMemory <= 4)
  );
}

export function applyPerformanceProfile(): void {
  const navigation = navigator as Navigator & { readonly deviceMemory?: number };
  document.documentElement.dataset["performance"] = shouldReduceEffects(
    navigation.hardwareConcurrency,
    navigation.deviceMemory,
  )
    ? "low"
    : "normal";
}
