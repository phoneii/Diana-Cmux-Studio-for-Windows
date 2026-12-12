/** dist/<version> folder names, newest first: 0.3.0 > 0.3.0-beta.13 > 0.3.0-beta.8 > 0.2.0. Other names are left out. */
export function newestFirst(names) {
  const key = (n) => { const [base, beta] = n.split("-beta."); return [...base.split(".").map(Number), beta === undefined ? Infinity : Number(beta)]; };
  return names.filter((n) => /^\d+\.\d+\.\d+(-beta\.\d+)?$/.test(n)).sort((a, b) => {
    const x = key(a), y = key(b);
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return y[i] - x[i];
    return 0;
  });
}
