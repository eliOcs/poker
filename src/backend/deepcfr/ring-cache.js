const DEFAULT_SIZE = 32;

/**
 * @template {object} K
 * @template {{ key: string }} T
 * @param {WeakMap<K, { ring: Array<T | undefined>, cursor: number }>} cache
 * @param {K} net
 * @param {string} key
 * @returns {T | undefined}
 */
export function lookupRingCache(cache, net, key) {
  const bucket = cache.get(net);
  if (!bucket) return undefined;
  return bucket.ring.find((entry) => entry?.key === key);
}

/**
 * @template {object} K
 * @template {{ key: string }} T
 * @param {WeakMap<K, { ring: Array<T | undefined>, cursor: number }>} cache
 * @param {K} net
 * @param {T} entry
 * @param {number} [size]
 */
export function storeRingCache(cache, net, entry, size = DEFAULT_SIZE) {
  let bucket = cache.get(net);
  if (!bucket) {
    bucket = { ring: new Array(size).fill(undefined), cursor: 0 };
    cache.set(net, bucket);
  }
  bucket.ring[bucket.cursor] = entry;
  bucket.cursor = (bucket.cursor + 1) % bucket.ring.length;
}
