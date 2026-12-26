// The Console's log lines, without the page. A line may carry a key: the name of a kind of problem ('download', 'board',
// 'lib:IO1'). A new line with a key replaces the old line with that key, and clear(key) removes it when the same thing
// next works. An error with no key has no "fixed" moment: settle() turns it into a plain grey line (level 'info') when the
// next action of the person works. Only errors that are still true are counted.
export const MAX_LINES = 200;

// Add a line (never changes the line given). A key replaces the older line with the same key.
export function add(lines, line, max = MAX_LINES) {
  const out = line.key ? lines.filter((l) => l.key !== line.key) : lines.slice();
  out.push(line);
  while (out.length > max) out.shift();
  return out;
}

// Remove the lines with this key. key may be a name, or a list of names.
export function clear(lines, key) {
  const ks = Array.isArray(key) ? key : [key];
  return lines.filter((l) => !l.key || !ks.includes(l.key));
}

// Errors with no key stop being errors: they stay as grey log lines.
export function settle(lines) {
  return lines.map((l) => (l.level === 'error' && !l.key ? { ...l, level: 'info' } : l));
}

// The errors that are still true. liveErrors: how many problems the program itself shows now.
export function errorCount(lines, liveErrors = 0) {
  return liveErrors + lines.filter((l) => l.level === 'error').length;
}
