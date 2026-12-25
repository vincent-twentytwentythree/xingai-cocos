const startup = String.raw`
(() => {
  const message = document.createElement('div');
  message.setAttribute('role', 'status');
  message.style.cssText = 'position:fixed;inset:0;z-index:9999;display:grid;place-items:center;padding:24px;background:black;color:white;text-align:center;font:16px system-ui';
  function show(text) {
    message.textContent = text;
    if (!message.isConnected) document.body.append(message);
  }
  document.body.style.backgroundColor = 'black';
  if (location.protocol === 'file:') {
    show('Open Xingai over HTTP. Run npm run play from the project directory and use the address it prints.');
    return;
  }
  show('Loading Xingai…');
  const timeout = setTimeout(() => show('Xingai did not start. Check the build files and reload.'), 25000);
  window.addEventListener('xingai-boot', () => {
    clearTimeout(timeout);
    message.remove();
  }, { once: true });
  fetch('assets/resources/config.json', { method: 'HEAD' }).then((bundle) => {
    if (!bundle.ok) throw new Error('Missing resources bundle (assets/resources/config.json). Run npm run xingai:build.');
    return System.import('./index.js');
  }).catch((error) => {
    clearTimeout(timeout);
    show(error.message);
  });
})();`;

export function installWebShell(html) {
  const entry =
    "System.import('./index.js').catch(function(err) { console.error(err); })";
  if (!html.includes(entry))
    throw new Error('Creator did not emit the expected Web Desktop bootstrap');
  return html.replace(entry, startup);
}
