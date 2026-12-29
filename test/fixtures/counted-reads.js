/** @file Bytes that say how many of them were read. */

/**
 * The bytes as they are; `read` gets the number of bytes of each read: one by its index, or all by a method such as `indexOf`.
 *
 * @param {Uint8Array} bytes
 * @param {(count: number) => void} read
 * @returns {Uint8Array}
 */
export const watched = (bytes, read) => new Proxy(bytes, { get(_target, key) {
  if (typeof key === "string" && /^\d+$/.test(key)) read(1);
  const value = Reflect.get(bytes, key, bytes);
  if (typeof value !== "function" || key === "constructor") return value;
  return (...args) => {
    if (key !== "subarray") read(bytes.length);
    const answer = value.apply(bytes, args);
    return key === "subarray" ? watched(answer, read) : answer;
  };
} });
