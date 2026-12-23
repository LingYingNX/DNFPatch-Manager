import { z } from "zod";
import type { AtomicJsonStore } from "./atomic-json-store";
import { createAtomicJsonStore } from "./atomic-json-store";

export const StartupMigrationsSchema = z.object({
  formatVersion: z.literal(1),
  libraryRoot: z.string().min(1),
  appVersion: z.string().min(1),
});

export type StartupMigrations = z.infer<typeof StartupMigrationsSchema>;

export function createStartupMigrationsStore(file: string): AtomicJsonStore<StartupMigrations> {
  return createAtomicJsonStore(file, StartupMigrationsSchema);
}

export async function startupMigrationsDone(
  store: AtomicJsonStore<StartupMigrations>,
  libraryRoot: string,
  appVersion: string,
): Promise<boolean> {
  const current = await store.read();
  return (
    current.ok &&
    current.value.libraryRoot === libraryRoot &&
    current.value.appVersion === appVersion
  );
}

export async function markStartupMigrationsDone(
  store: AtomicJsonStore<StartupMigrations>,
  libraryRoot: string,
  appVersion: string,
): Promise<boolean> {
  const written = await store.write({ formatVersion: 1, libraryRoot, appVersion });
  return written.ok;
}
