export function emptyOptionalEnvironmentValue(value: unknown): unknown {
  return value === '' ? undefined : value;
}
