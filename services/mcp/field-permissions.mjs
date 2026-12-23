// A restricted profile grants exact scalar paths. Arrays keep their structure,
// so adding a new property to a report cannot automatically expand a grant.
export function parseFields(value, allowed) {
  if (value === undefined) return {};
  const input = typeof value === 'string' ? JSON.parse(value) : value;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Invalid field permissions.');
  for (const [name, paths] of Object.entries(input)) {
    if (
      !allowed.includes(name) ||
      !Array.isArray(paths) ||
      !paths.length ||
      paths.length > 100 ||
      paths.some((path) => typeof path !== 'string' || !/^[a-zA-Z][a-zA-Z0-9]*(\.[a-zA-Z][a-zA-Z0-9]*){0,6}$/.test(path))
    ) {
      throw Error('Invalid field permissions.');
    }
  }
  return input;
}

/** @returns {unknown} */
export function projectFields(data, paths, prefix = '') {
  if (!paths) return data;
  if (Array.isArray(data)) return data.map((item) => projectFields(item, paths, prefix));
  if (data === null || typeof data !== 'object') return paths.includes(prefix) ? data : undefined;
  const entries = [];
  for (const [key, value] of Object.entries(data)) {
    const path = prefix ? prefix + '.' + key : key;
    if (!prefix && ['truncated', 'total', 'delivered'].includes(key) && typeof value !== 'object') {
      entries.push([key, value]);
    } else if (paths.some((grant) => grant === path || grant.startsWith(path + '.'))) {
      const result = projectFields(value, paths, path);
      if (result !== undefined) entries.push([key, result]);
    }
  }
  return Object.fromEntries(entries);
}
