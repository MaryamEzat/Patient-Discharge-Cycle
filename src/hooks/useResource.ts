import { useCallback, useEffect, useRef, useState } from "react";

// Last loaded value per cache key, kept for this browser session only (in memory). A screen that
// has been opened before shows this immediately and refreshes it in the background, instead of
// a blank loading screen on every visit. Small and recent-first, so it never grows unbounded.
const MAX_CACHED = 60;
const resourceCache = new Map<string, unknown>();

function remember(key: string, value: unknown) {
  resourceCache.delete(key);
  resourceCache.set(key, value);
  while (resourceCache.size > MAX_CACHED)
    resourceCache.delete(resourceCache.keys().next().value as string);
}

/** Seed a screen's data before it opens (e.g. the worklist row the user just clicked). */
export function primeResource<T>(key: string, value: T) {
  remember(key, value);
}

export function cachedResource<T>(key: string): T | undefined {
  return resourceCache.get(key) as T | undefined;
}

export function useResource<T>(
  loader: (signal: AbortSignal) => Promise<T>,
  dependencies: unknown[] = [],
  options: {
    /** Show the last value stored under this key at once, then refresh it in the background. */
    cacheKey?: string;
  } = {},
) {
  const { cacheKey } = options;
  const [state, setState] = useState<{ key?: string; data?: T }>(() => ({
    key: cacheKey,
    data: cacheKey ? cachedResource<T>(cacheKey) : undefined,
  }));
  // A different key on the same component (e.g. another country): show that key's data instead.
  let current = state;
  if (state.key !== cacheKey) {
    current = { key: cacheKey, data: cacheKey ? cachedResource<T>(cacheKey) : undefined };
    setState(current);
  }
  const data = current.data;
  const [error, setError] = useState<unknown>();
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  const sequence = useRef(0);
  const keyRef = useRef(cacheKey);
  keyRef.current = cacheKey;

  const setData = useCallback((value: T | undefined) => {
    const key = keyRef.current;
    if (key && value !== undefined) remember(key, value);
    setState({ key, data: value });
  }, []);

  useEffect(() => {
    const n = ++sequence.current;
    const controller = new AbortController();
    setLoading(true);
    setError(undefined);
    loader(controller.signal)
      .then((value) => {
        if (sequence.current === n) setData(value);
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        console.error("Resource load failed", e);
        if (sequence.current === n) setError(e);
      })
      .finally(() => {
        if (sequence.current === n) setLoading(false);
      });
    return () => {
      sequence.current++;
      controller.abort();
    };
  }, [...dependencies, version, cacheKey]);
  return {
    data,
    setData,
    error,
    loading,
    /** True while a load runs and data from an earlier visit is already on screen. */
    refreshing: loading && data !== undefined,
    refresh: () => setVersion((v) => v + 1),
  };
}
