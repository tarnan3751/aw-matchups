// Refresh the champion data from mcoc.gg.
//
// 1. Open https://mcoc.gg in a desktop browser and wait for it to load.
// 2. Open the developer console (Cmd+Option+J in Chrome) and paste this whole file.
// 3. It downloads mcoc-gg-data-YYYY-MM-DD.json. Move it into raw/ and run `npm run build`.
//
// mcoc.gg keeps all of its data on a global `_mcoc` object (data_champions,
// data_ability, data_immune, data_tags, ...). This copies those arrays as-is.
(() => {
  const m = window._mcoc;
  if (!m || !m.data_champions) throw new Error("Run this on mcoc.gg after the page has loaded.");
  const out = { source: "https://mcoc.gg", site_version: m.v, exported_at: new Date().toISOString() };
  for (const k of Object.keys(m)) if (k.startsWith("data_") && k !== "data_filtered") out[k] = m[k];
  const blob = new Blob([JSON.stringify(out)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `mcoc-gg-data-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  console.log(`Exported ${out.data_champions.length} champions.`);
})();
