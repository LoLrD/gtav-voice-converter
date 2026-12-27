const STEP_SECONDS = 0.02;
const QUIET = 0.005623413251903491;
const BELOW_LOUDNESS = 0.056234132519034905;
const FADE_SECONDS = 0.02;

function levels(samples, rate) {
  const step = Math.floor(rate * STEP_SECONDS);
  const out = new Float64Array(Math.ceil(samples.length / step));
  for (let k = 0; k < out.length; ++k) {
    const end = Math.min((k + 1) * step, samples.length);
    let sum = 0;
    for (let i = k * step; i < end; ++i) sum += samples[i] * samples[i];
    out[k] = Math.sqrt(sum / step);
  }
  return out;
}

export function spokenEnd(samples, rate) {
  const all = levels(samples, rate);
  let sum = 0;
  let count = 0;
  for (const level of all) {
    if (level > QUIET) {
      sum += level * level;
      ++count;
    }
  }
  const least = count ? Math.sqrt(sum / count) * BELOW_LOUDNESS : 0;
  for (let k = all.length - 1; k >= 0; --k) if (all[k] > least) return (k + 1) * STEP_SECONDS;
  return 0;
}

export function fadeEnd(samples, end, rate) {
  const count = Math.min(Math.floor(rate * FADE_SECONDS), end);
  for (let i = 0; i < count; ++i) samples[end - count + i] *= 1 - i / (count - 1);
}

export function peaks(samples, window, count) {
  const found = [];
  for (let at = 0; at < samples.length; at += window) {
    let most = 0;
    const end = Math.min(at + window, samples.length);
    for (let i = at; i < end; ++i) most = Math.max(most, Math.abs(samples[i]));
    found.push(most);
  }
  const values = found.slice(0, count);
  while (values.length < count) values.push(0);
  if (found.length > count) values[count - 1] = Math.max(...found.slice(count - 1));
  return values.map((value) => Math.min(Math.round(value * 65535), 65535));
}
