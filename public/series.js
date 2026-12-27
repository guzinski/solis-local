// The inverters are sampled at different moments. Estimate the second curve at each
// reading of the first; null where it has no sample close enough to be trusted.
// Returns [ts, total, first, second].
export function combineCurves(first, second, maxGapMs) {
  let next = 0;
  return first.map(([ts, watts]) => {
    while (next < second.length && second[next][0] < ts) next++;
    const a = second[next - 1], b = second[next];
    const nearA = a && ts - a[0] <= maxGapMs, nearB = b && b[0] - ts <= maxGapMs;
    let other = null;
    if (nearA && nearB) other = Math.round(a[1] + (b[1] - a[1]) * (ts - a[0]) / (b[0] - a[0]));
    else if (nearA || nearB) other = Math.round((nearA ? a : b)[1]);
    return [ts, watts + (other ?? 0), watts, other];
  });
}
