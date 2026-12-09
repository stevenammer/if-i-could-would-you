import { exportText } from './export.mjs';
const text = exportText({});
document.getElementById('guide').textContent = text;
document.getElementById('download').addEventListener('click', () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }));
  a.download = 'build-it-yourself.md';
  document.body.appendChild(a); a.click(); a.remove();
});
