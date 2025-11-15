type PlainObject = Record<string, unknown>;

const isPlainObject = (value: unknown): value is PlainObject =>
  typeof value === 'object' &&
  value !== null &&
  Object.getPrototypeOf(value) === Object.prototype;

/**
 * Basit derin birleştirme yardımcı fonksiyonu. Diziler kaynak değeri ile değiştirilir.
 */
export function deepMerge<T extends PlainObject>(target: T, source: PlainObject): T {
  const output: PlainObject = { ...target };

  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) {
      continue;
    }

    if (isPlainObject(value) && isPlainObject(output[key] as unknown)) {
      output[key] = deepMerge(output[key] as PlainObject, value);
    } else {
      output[key] = value;
    }
  }

  return output as T;
}
