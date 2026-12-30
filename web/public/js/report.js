// A self-contained HTML design report that can be printed or sent to a reviewer.
import { layout, dotted } from './ipam.js';

const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const table = (head, rows) => `<table><thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;

export function report({ values, resources, checks, costs, parameterFile, image, date }) {
  const words = { high: 'Fix', warn: 'Review', info: 'Note', pass: 'OK' };
  const addresses = values.networks.flatMap(n => (layout(n)?.parts || []).map(p => [n.name, p.name, p.prefix || `${dotted(p.first)} onwards`, p.count.toLocaleString('en-US'), p.usable === undefined ? '' : p.usable.toLocaleString('en-US')]));
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Azure network design report</title>
<style>
body{font:14px/1.5 "Segoe UI",system-ui,sans-serif;color:#10243f;max-width:900px;margin:0 auto;padding:24px}
header{border-bottom:4px solid #0B3A6E;padding-bottom:8px}h1{margin:0;color:#0B3A6E}h2{color:#0B3A6E;border-bottom:1px solid #0B3A6E;margin-top:28px}
table{border-collapse:collapse;width:100%}th,td{border:1px solid #b9c9de;padding:4px 8px;text-align:left;vertical-align:top;overflow-wrap:anywhere}th{background:#0B3A6E;color:#fff}
img{width:100%;margin-top:16px}pre{background:#f1f5fb;border:1px solid #b9c9de;padding:10px;white-space:pre-wrap;overflow-wrap:anywhere}
@media print{h2{break-after:avoid}tr,img{break-inside:avoid}th{-webkit-print-color-adjust:exact;print-color-adjust:exact}}
</style></head><body>
<header><h1>Azure network design report</h1><p>${esc(date)}. ${resources.length} resources in ${values.networks.length} network${values.networks.length > 1 ? 's' : ''}. Produced by Bicep Planner from the compiled templates; nothing has been deployed.</p></header>
${image ? `<img alt="Topology" src="${esc(image)}">` : ''}
<h2>Address plan</h2>${table(['Network', 'Block', 'Range', 'Addresses', 'Usable'], addresses)}
<h2>Security checks</h2>${table(['Result', 'Check', 'Detail'], checks.map(c => [words[c.level], c.title, c.detail]))}
<h2>What bills</h2>${table(['Kind', 'Resource type', 'Count', 'Note'], costs.map(c => [c.kind, c.type, c.count, c.note]))}
<h2>Resources</h2>${table(['Name', 'Type', 'API version'], resources.map(r => [r.name, r.type, r.apiVersion]))}
<h2>main.bicepparam</h2><pre>${esc(parameterFile)}</pre>
<p>The checks and cost notes are rough guidance, not an audit or a quote. Azure validates the deployment: run what-if first.</p>
<p><strong>Not test deployed:</strong> these templates compile and pass the linter, but this version has not been deployed to Azure. Do a test deployment before relying on them.</p>
</body></html>
`;
}
