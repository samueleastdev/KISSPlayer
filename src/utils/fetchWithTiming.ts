export async function fetchWithTiming(url: string) {
  const start = performance.now();
  const res = await fetch(url);
  const data = await res.arrayBuffer();
  const end = performance.now();

  const seconds = (end - start) / 1000;
  const bytes = data.byteLength;

  return { data, bytes, seconds };
}
